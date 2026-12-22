import type { KeystoneContext } from "@keystone-6/core/types";
import { decrypt, encrypt } from "../helpers/encryption";
import {
  POS_CARD_ACCOUNT_STATUS,
  POS_CARD_CHARGE_OPEN,
  POS_CARD_CHARGE_STATUS,
  POS_CARD_PROVIDER,
  type PosCardChargeStatus,
} from "../../models/Pos/constants";
import { checkCharge, CardRuleError, type ChargeDeps, type ChargePatch, type ChargeRepo, type ChargeRow } from "../cardPayments/core";
import { getCardProvider } from "../cardPayments/provider";
import { CardAccountError, getAccessToken, type AccountRepo, type StoredAccount, type TokenDeps } from "../cardPayments/tokens";
import { CardProviderError, type CardProvider } from "../cardPayments/types";
import { commitCheckout, type PreparedCheckout } from "./checkoutCore";
import { posPrisma, posRuleError, unwrap } from "./errors";

/**
 * Database side of card terminals (PosCardProviderAccount, PosCardCharge): the Prisma repositories
 * the core logic runs on (utils/cardPayments/core.ts, tokens.ts), the account state (cached a
 * minute), the sale an approved charge saves, and the GraphQL shapes.
 */

export const POS_CARD_TYPEDEFS = `
  type PosCardAccountInfo {
    "The server can talk to Mercado Pago (its app is configured)."
    available: Boolean!
    "connected | disconnected"
    status: String!
    connected: Boolean!
    "The Mercado Pago account's e-mail or nickname."
    accountLabel: String
    "A test account (sandbox)."
    testMode: Boolean!
    connectedAt: String
    "Why it disconnected, when Mercado Pago refused the token."
    lastError: String
    "The person may connect, disconnect and set terminals (settings.manage)."
    canManage: Boolean!
  }

  type PosCardTerminal {
    "Mercado Pago's id: TYPE__SERIAL."
    id: ID!
    "PDV (integrated), STANDALONE, SELF_SERVICE or UNDEFINED."
    operatingMode: String
    integrated: Boolean!
    "Assigned to a store and a point of sale (caja) in Mercado Pago: needed for the integrated mode."
    assigned: Boolean!
    registerId: ID
    registerName: String
  }

  "A card charge as the register and the panel read it. Not the generated PosCardCharge list type."
  type PosCardChargeView {
    id: ID!
    clientUuid: String!
    attemptKey: String!
    "pending | waiting | approved | paid | rejected | canceled | expired | error | review"
    status: String!
    "What the provider says: created, at_terminal, processed…"
    providerStatus: String
    amountCents: Int!
    saleTotalCents: Int!
    message: String
    cancelRequested: Boolean!
    cardLast4: String
    cardBrand: String
    cardType: String
    installments: Int
    terminalId: String!
    "The sale, once saved (status paid)."
    saleId: ID
    folio: String
    refundedCents: Int!
    providerOrderId: String
    registerName: String
    staffName: String
    createdAt: String!
    expiresAt: String
    "The ticket of the sale, only on the answer that saved it (or when asked by the register)."
    ticket: PosTicket
  }

  type PosCardChargePage {
    items: [PosCardChargeView!]!
    total: Int!
  }

  type PosCardChargeTotals {
    paidCount: Int!
    paidCents: Int!
    rejectedCount: Int!
    canceledCount: Int!
    refundedCents: Int!
    reviewCount: Int!
  }
`;

/* ---------- Account ---------- */

export type CardAccountState = {
  id: string | null;
  status: string;
  connected: boolean;
  accountLabel: string | null;
  testMode: boolean;
  connectedAt: Date | null;
  lastError: string | null;
  providerUserId: string | null;
};

const ACCOUNT_TTL_MS = 60_000;
const accountCache = new Map<string, { at: number; value: CardAccountState }>();

export function clearCardAccountCache(companyId?: string | null): void {
  if (companyId) accountCache.delete(companyId);
  else accountCache.clear();
}

const DISCONNECTED: CardAccountState = {
  id: null,
  status: POS_CARD_ACCOUNT_STATUS.DISCONNECTED,
  connected: false,
  accountLabel: null,
  testMode: false,
  connectedAt: null,
  lastError: null,
  providerUserId: null,
};

/** The business's account as the register and the panel need it (cached a minute). */
export async function loadCardAccount(context: KeystoneContext, companyId: string, options: { fresh?: boolean } = {}): Promise<CardAccountState> {
  const hit = accountCache.get(companyId);
  if (!options.fresh && hit && Date.now() - hit.at < ACCOUNT_TTL_MS) return hit.value;
  const row = unwrap(
    await posPrisma(context).posCardProviderAccount.findFirst({
      where: { key: companyId },
      select: { id: true, status: true, accountLabel: true, liveMode: true, connectedAt: true, lastError: true, providerUserId: true },
    }),
  ) as any;
  const value: CardAccountState = row
    ? {
        id: row.id,
        status: row.status,
        connected: row.status === POS_CARD_ACCOUNT_STATUS.CONNECTED,
        accountLabel: row.accountLabel || null,
        testMode: row.liveMode === "test",
        connectedAt: row.connectedAt ?? null,
        lastError: row.lastError || null,
        providerUserId: row.providerUserId || null,
      }
    : DISCONNECTED;
  accountCache.set(companyId, { at: Date.now(), value });
  return value;
}

/** Card terminals can be used: the server has a provider and the business connected its account. */
export function cardTerminalsAvailable(account: CardAccountState | null): boolean {
  return !!account?.connected && !!getCardProvider();
}

/** Charges can be simulated: a Mercado Pago test account, or the local mock provider. */
export function cardTestMode(account: CardAccountState | null): boolean {
  const provider = getCardProvider();
  return cardTerminalsAvailable(account) && (provider?.key === "mock" || !!account?.testMode);
}

export function requireCardProvider(): CardProvider {
  const provider = getCardProvider();
  if (!provider) throw posRuleError("El cobro con terminal aún no está disponible. Cobra con tarjeta en tu terminal y anota la referencia.", "card_unavailable");
  return provider;
}

function prismaAccountRepo(prisma: any): AccountRepo {
  const select = { id: true, companyId: true, status: true, providerUserId: true, accessTokenEnc: true, refreshTokenEnc: true, tokenExpiresAt: true, tokenVersion: true };
  return {
    async findByCompany(companyId) {
      return (unwrap(await prisma.posCardProviderAccount.findFirst({ where: { key: companyId }, select })) as StoredAccount | null) ?? null;
    },
    async saveTokens(id, expectedVersion, data) {
      const res = unwrap(
        await prisma.posCardProviderAccount.updateMany({
          where: { id, tokenVersion: expectedVersion },
          data: { ...data, tokenVersion: { increment: 1 }, lastError: null },
        }),
      ) as { count: number };
      return res.count > 0;
    },
    async disconnect(id, reason) {
      const row = unwrap(
        await prisma.posCardProviderAccount.update({
          where: { id },
          data: { status: POS_CARD_ACCOUNT_STATUS.DISCONNECTED, lastError: reason, accessTokenEnc: null, refreshTokenEnc: null },
          select: { companyId: true },
        }),
      ) as { companyId: string | null };
      clearCardAccountCache(row?.companyId ?? null);
    },
  };
}

export function tokenDeps(context: KeystoneContext, provider: CardProvider): TokenDeps {
  return { repo: prismaAccountRepo(posPrisma(context)), provider, encrypt, decrypt, now: () => new Date() };
}

/* ---------- Charges ---------- */

const CHARGE_SELECT = {
  id: true,
  companyId: true,
  registerId: true,
  shiftId: true,
  terminalId: true,
  clientUuid: true,
  attemptKey: true,
  saleId: true,
  amountCents: true,
  status: true,
  providerOrderId: true,
  providerPaymentId: true,
  providerStatus: true,
  providerStatusDetail: true,
  cardLast4: true,
  cardBrand: true,
  cardType: true,
  installments: true,
  authorizationCode: true,
  message: true,
  cancelRequested: true,
  finalizeAttempts: true,
  refundedCents: true,
  lastCheckedAt: true,
  expiresAt: true,
  createdAt: true,
} as const;

function toRow(r: any): ChargeRow | null {
  return r ? ({ ...r, status: r.status as PosCardChargeStatus } as ChargeRow) : null;
}

export function prismaChargeRepo(prisma: any): ChargeRepo {
  return {
    async findById(companyId, id) {
      return toRow(unwrap(await prisma.posCardCharge.findFirst({ where: { id, companyId }, select: CHARGE_SELECT })));
    },
    async findByAttempt(companyId, attemptKey) {
      return toRow(unwrap(await prisma.posCardCharge.findFirst({ where: { companyId, attemptKey }, select: CHARGE_SELECT })));
    },
    async findByOrderId(orderId) {
      return toRow(unwrap(await prisma.posCardCharge.findFirst({ where: { providerOrderId: orderId }, select: CHARGE_SELECT })));
    },
    async findOpenForRegister(companyId, registerId) {
      const rows = unwrap(
        await prisma.posCardCharge.findMany({
          where: { companyId, registerId, status: { in: [...POS_CARD_CHARGE_OPEN] } },
          select: CHARGE_SELECT,
          orderBy: { createdAt: "asc" },
          take: 5,
        }),
      ) as any[];
      return rows.map((r) => toRow(r)!);
    },
    async insert(row) {
      const { extra, ...base } = row;
      unwrap(
        await prisma.posCardCharge.create({
          data: {
            id: base.id,
            companyId: base.companyId,
            registerId: base.registerId,
            shiftId: base.shiftId,
            terminalId: base.terminalId,
            clientUuid: base.clientUuid,
            attemptKey: base.attemptKey,
            saleId: base.saleId,
            amountCents: base.amountCents,
            status: base.status,
            lastCheckedAt: base.lastCheckedAt,
            expiresAt: base.expiresAt,
            createdAt: base.createdAt,
            provider: POS_CARD_PROVIDER.MERCADOPAGO,
            accountId: extra.accountId as string,
            branchId: extra.branchId as string,
            staffId: (extra.staffId as string | null) ?? null,
            saleTotalCents: extra.saleTotalCents as number,
            checkout: extra.checkout as object,
            providerRequest: { description: extra.description, amountCents: base.amountCents, terminalId: base.terminalId },
            providerLog: [],
          },
        }),
      );
    },
    async update(companyId, id, patch, guard) {
      const { log, ...rest } = patch as ChargePatch;
      const data: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rest)) if (v !== undefined) data[k] = v;
      const where: Record<string, unknown> = { id, companyId };
      if (guard?.statusIn) where.status = { in: [...guard.statusIn] };
      if (guard?.checkedBefore) where.OR = [{ lastCheckedAt: null }, { lastCheckedAt: { lt: guard.checkedBefore } }];
      const res = unwrap(await prisma.posCardCharge.updateMany({ where, data })) as { count: number };
      if (res.count > 0 && log) {
        // The log is for people reconciling; at most the last 50 entries.
        unwrap(
          await prisma.$executeRawUnsafe(
            `UPDATE "PosCardCharge" SET "providerLog" = (
               SELECT COALESCE(jsonb_agg(e), '[]'::jsonb) FROM (
                 SELECT e FROM jsonb_array_elements(COALESCE("providerLog", '[]'::jsonb) || jsonb_build_array($2::jsonb)) WITH ORDINALITY AS t(e, n)
                 ORDER BY n DESC LIMIT 50
               ) AS last ORDER BY 1
             ) WHERE "id" = $1`,
            id,
            JSON.stringify(log),
          ),
        );
      }
      return res.count > 0;
    },
  };
}

/** Saves the sale of an approved charge: the prepared checkout, with the card's data on its payment. */
async function finalizeSale(context: KeystoneContext, charge: ChargeRow): Promise<void> {
  const prisma = posPrisma(context);
  const row = unwrap(await prisma.posCardCharge.findFirst({ where: { id: charge.id, companyId: charge.companyId }, select: { checkout: true } })) as { checkout: any } | null;
  const stored = row?.checkout as { prepared: PreparedCheckout; terminalPaymentIndex: number } | null;
  if (!stored?.prepared) throw new Error("charge without prepared checkout");
  const prepared: PreparedCheckout = {
    ...stored.prepared,
    payments: stored.prepared.payments.map((p, i) =>
      i === stored.terminalPaymentIndex
        ? {
            ...p,
            reference: charge.cardLast4 ? `•••• ${charge.cardLast4}` : p.reference,
            provider: POS_CARD_PROVIDER.MERCADOPAGO,
            providerOrderId: charge.providerOrderId,
            providerPaymentId: charge.providerPaymentId,
            providerStatus: charge.providerStatus,
            cardLast4: charge.cardLast4,
            cardBrand: charge.cardBrand,
            authorizationCode: charge.authorizationCode,
            providerResponse: { orderId: charge.providerOrderId, paymentId: charge.providerPaymentId, type: charge.cardType, installments: charge.installments, detail: charge.providerStatusDetail },
          }
        : p,
    ),
  };
  await commitCheckout(context, prepared, { force: true });
}

export function chargeDeps(context: KeystoneContext, provider: CardProvider): ChargeDeps {
  const tokens = tokenDeps(context, provider);
  return {
    repo: prismaChargeRepo(posPrisma(context)),
    provider,
    accessToken: (companyId) => getAccessToken(tokens, companyId),
    finalize: (charge) => finalizeSale(context, charge),
    now: () => new Date(),
  };
}

/** Core and token errors as messages for the cashier. */
export function cardError(error: unknown): never {
  if (error instanceof CardRuleError || error instanceof CardAccountError) throw posRuleError(error.message, error.reason);
  if (error instanceof CardProviderError) {
    throw posRuleError(
      error.definitive ? `Mercado Pago no aceptó la solicitud${error.message ? `: ${error.message}` : "."}` : "No pudimos comunicarnos con Mercado Pago. Intenta de nuevo.",
      error.code ?? "provider",
    );
  }
  throw error;
}

/**
 * Open charges of a shift or register, checked with the provider before the cut or the report is
 * read (never failing the read). At most `take` provider calls; most reads make none.
 */
export async function reconcileCardChargesOnRead(
  context: KeystoneContext,
  companyId: string,
  where: { shiftId?: string; registerId?: string; force?: boolean; take?: number },
): Promise<void> {
  const provider = getCardProvider();
  if (!provider) return;
  try {
    const prisma = posPrisma(context);
    const open = unwrap(
      await prisma.posCardCharge.findMany({
        where: {
          companyId,
          status: { in: [...POS_CARD_CHARGE_OPEN] },
          ...(where.shiftId ? { shiftId: where.shiftId } : {}),
          ...(where.registerId ? { registerId: where.registerId } : {}),
        },
        select: { id: true },
        orderBy: { createdAt: "asc" },
        take: where.take ?? 5,
      }),
    ) as Array<{ id: string }>;
    if (!open.length) return;
    const deps = chargeDeps(context, provider);
    for (const c of open) {
      try {
        await checkCharge(deps, companyId, c.id, { force: where.force, source: "read" });
      } catch (error) {
        console.error("[cardPayments] check on read failed", c.id, (error as Error)?.message);
      }
    }
  } catch (error) {
    console.error("[cardPayments] reconcile on read failed", (error as Error)?.message);
  }
}

/** Charges still open in a shift (the cut cannot close with them). */
export async function openChargesOfShift(context: KeystoneContext, companyId: string, shiftId: string): Promise<number> {
  return unwrap(
    await posPrisma(context).posCardCharge.count({ where: { companyId, shiftId, status: { in: [...POS_CARD_CHARGE_OPEN] } } }),
  ) as number;
}

export { POS_CARD_CHARGE_STATUS };
