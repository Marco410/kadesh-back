import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_CARD_CHARGE_STATUS } from "../../models/Pos/constants";
import { checkCharge } from "../cardPayments/core";
import { getCardProvider } from "../cardPayments/provider";
import { chargeDeps } from "./cardPayments";
import { posPrisma, posRuleError, unwrap } from "./errors";
import { loadTicket, type PosTicket } from "./tickets";

/** The shape of `PosCardChargeView` (utils/pos/cardPayments.ts) and how rows become it. */

export const CHARGE_VIEW_SELECT = {
  id: true,
  clientUuid: true,
  attemptKey: true,
  status: true,
  providerStatus: true,
  amountCents: true,
  saleTotalCents: true,
  message: true,
  cancelRequested: true,
  cardLast4: true,
  cardBrand: true,
  cardType: true,
  installments: true,
  terminalId: true,
  saleId: true,
  refundedCents: true,
  providerOrderId: true,
  createdAt: true,
  expiresAt: true,
  register: { select: { name: true } },
  staff: { select: { displayName: true } },
} as const;

export function toChargeView(row: any, folio: string | null, ticket: PosTicket | null = null) {
  const paid = row.status === POS_CARD_CHARGE_STATUS.PAID;
  return {
    id: row.id,
    clientUuid: row.clientUuid,
    attemptKey: row.attemptKey,
    status: row.status,
    providerStatus: row.providerStatus ?? null,
    amountCents: row.amountCents,
    saleTotalCents: row.saleTotalCents,
    message: row.message ?? null,
    cancelRequested: !!row.cancelRequested,
    cardLast4: row.cardLast4 ?? null,
    cardBrand: row.cardBrand ?? null,
    cardType: row.cardType ?? null,
    installments: row.installments ?? null,
    terminalId: row.terminalId,
    saleId: paid ? row.saleId : null,
    folio: paid ? folio : null,
    refundedCents: row.refundedCents ?? 0,
    providerOrderId: row.providerOrderId ?? null,
    registerName: row.register?.name ?? null,
    staffName: row.staff?.displayName ?? null,
    createdAt: new Date(row.createdAt).toISOString(),
    expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
    ticket,
  };
}

/**
 * One charge for the register: checked with the provider only when it is open and the webhook
 * has been quiet (core rule 5), then read. With `withTicket`, a paid charge brings its ticket.
 */
export async function chargeView(
  context: KeystoneContext,
  companyId: string,
  id: string,
  options: { withTicket?: boolean; force?: boolean } = {},
) {
  const provider = getCardProvider();
  if (provider) {
    try {
      await checkCharge(chargeDeps(context, provider), companyId, id, { force: options.force, source: "register" });
    } catch (error: any) {
      if (error?.reason === "no_charge") throw posRuleError("No encontramos ese cobro.", "no_charge");
      // Any other failure: answer with what the database knows.
    }
  }
  const prisma = posPrisma(context);
  const row = unwrap(await prisma.posCardCharge.findFirst({ where: { id, companyId }, select: CHARGE_VIEW_SELECT })) as any;
  if (!row) throw posRuleError("No encontramos ese cobro.", "no_charge");
  let ticket: PosTicket | null = null;
  if (row.status === POS_CARD_CHARGE_STATUS.PAID) ticket = await loadTicket(prisma, companyId, { id: row.saleId });
  return toChargeView(row, ticket?.folio ?? null, options.withTicket ? ticket : null);
}
