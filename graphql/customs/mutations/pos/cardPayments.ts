import { createHash, randomBytes } from "crypto";
import type { KeystoneContext } from "@keystone-6/core/types";
import {
  POS_ACTIVITY,
  POS_CARD_ACCOUNT_STATUS,
  POS_CARD_ATTEMPTS_PER_MINUTE,
  POS_CARD_CHARGE_OPEN,
  POS_CARD_MAX_AMOUNT_CENTS,
  POS_CARD_OAUTH_STATE_TTL_MS,
  POS_PAYMENT_METHOD,
} from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { logPosActivity, mxn } from "../../../../utils/pos/activity";
import { requireBranch, requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { encrypt } from "../../../../utils/helpers/encryption";
import { cancelCharge, startCharge } from "../../../../utils/cardPayments/core";
import { getAccessToken } from "../../../../utils/cardPayments/tokens";
import { oauthRedirectUri } from "../../../../utils/cardPayments/provider";
import {
  cardError,
  chargeDeps,
  clearCardAccountCache,
  loadCardAccount,
  requireCardProvider,
  tokenDeps,
} from "../../../../utils/pos/cardPayments";
import { chargeView } from "../../../../utils/pos/cardChargeView";
import { prepareCheckout, validateCheckoutInput, type CheckoutInput } from "../../../../utils/pos/checkoutCore";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { loadTicket } from "../../../../utils/pos/tickets";
import { createRateLimiter } from "../../../../utils/security/rateLimit";

/**
 * Card terminals (Mercado Pago Point), write side. See utils/cardPayments/core.ts for the rules
 * and models/Pos/README.md for the whole flow.
 *
 * - posCardConnectUrl / posCardDisconnect: the owner connects the store's Mercado Pago account
 *   (OAuth with PKCE; the callback is webhooks/mercadoPago.ts) or disconnects it. settings.manage.
 * - posCardSetTerminalIntegrated: turns a terminal to the integrated mode (PDV). settings.manage.
 * - posSetRegisterTerminal: the terminal a register charges on. settings.manage.
 * - posStartCardCharge: prices the sale like posCheckout and sends the card part to the terminal.
 *   Nothing is saved as a sale until the terminal approves. sale.create.
 * - posCancelCardCharge: the cashier cancels a charge still at the terminal. sale.create.
 * - posSimulateCardCharge: test accounts and the mock only, moves the order as the terminal would.
 *
 * Queries: start = actor 1, open charge 1 + prepare (see checkoutCore) + insert 1 + 1 provider call
 * + update 1-2; cancel = 2-4 + 1-2 provider calls.
 */

const typeDefs = `
  input PosStartCardChargeInput {
    "The sale, as for posCheckout."
    checkout: PosCheckoutInput!
    "Which payment of checkout.payments goes to the terminal (a card one)."
    terminalPaymentIndex: Int!
    "New for each press of Cobrar; the same on a retry of that press."
    attemptKey: String!
  }
`;

const definition = `
  posCardConnectUrl: String!
  posCardDisconnect: PosCardAccountInfo!
  posCardSetTerminalIntegrated(terminalId: String!): Boolean!
  posSetRegisterTerminal(registerId: ID!, terminalId: String): Boolean!
  posStartCardCharge(input: PosStartCardChargeInput!): PosCardChargeView!
  posCancelCardCharge(id: ID!): PosCardChargeView!
  posSimulateCardCharge(id: ID!, status: String!): PosCardChargeView!
`;

const attemptsPerRegister = createRateLimiter(POS_CARD_ATTEMPTS_PER_MINUTE);
const KEY_RE = /^[0-9a-zA-Z-]{8,64}$/;

function base64Url(buffer: Buffer): string {
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function settingsActor(context: KeystoneContext) {
  const actor = await requirePosActor(context);
  requirePosPermission(actor, POS_PERMISSION.SETTINGS_MANAGE, "Solo el dueño o quien configura el negocio puede cambiar el cobro con tarjeta.");
  return actor;
}

const resolver = {
  posCardConnectUrl: async (_root: unknown, _args: unknown, context: KeystoneContext): Promise<string> => {
    const actor = await settingsActor(context);
    const provider = requireCardProvider();
    const state = base64Url(randomBytes(24));
    const verifier = base64Url(randomBytes(48));
    const challenge = base64Url(createHash("sha256").update(verifier).digest());
    const data = {
      oauthState: state,
      oauthVerifierEnc: encrypt(verifier),
      oauthStateExpiresAt: new Date(Date.now() + POS_CARD_OAUTH_STATE_TTL_MS),
      connectedById: actor.staffId,
    };
    unwrap(
      await posPrisma(context).posCardProviderAccount.upsert({
        where: { key: actor.companyId },
        create: { key: actor.companyId, companyId: actor.companyId, status: POS_CARD_ACCOUNT_STATUS.DISCONNECTED, ...data },
        update: data,
      }),
    );
    return provider.authorizeUrl({ state, codeChallenge: challenge, redirectUri: oauthRedirectUri() });
  },

  posCardDisconnect: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const actor = await settingsActor(context);
    const prisma = posPrisma(context);
    const open = unwrap(await prisma.posCardCharge.count({ where: { companyId: actor.companyId, status: { in: [...POS_CARD_CHARGE_OPEN] } } })) as number;
    if (open) throw posRuleError("Hay cobros esperando en una terminal. Termínalos antes de desconectar la cuenta.", "charges_open");
    unwrap(
      await prisma.posCardProviderAccount.updateMany({
        where: { key: actor.companyId },
        data: { status: POS_CARD_ACCOUNT_STATUS.DISCONNECTED, accessTokenEnc: null, refreshTokenEnc: null, tokenExpiresAt: null, lastError: null, oauthState: null },
      }),
    );
    clearCardAccountCache(actor.companyId);
    logPosActivity(context, actor, { action: POS_ACTIVITY.CARD_ACCOUNT_DISCONNECTED, summary: "Desconectó la cuenta de Mercado Pago" });
    const account = await loadCardAccount(context, actor.companyId, { fresh: true });
    return { ...account, available: true, connectedAt: null, canManage: true };
  },

  posCardSetTerminalIntegrated: async (_root: unknown, { terminalId }: { terminalId: string }, context: KeystoneContext): Promise<boolean> => {
    const actor = await settingsActor(context);
    const provider = requireCardProvider();
    try {
      const token = await getAccessToken(tokenDeps(context, provider), actor.companyId);
      await provider.setTerminalIntegrated(token, terminalId);
    } catch (error: any) {
      if (error?.code === "terminal_not_allowed_action") {
        throw posRuleError("Este modelo de terminal no admite el modo integrado. Necesitas una Point Smart.", "terminal_not_allowed");
      }
      if (error?.code === "store_pos_not_found") {
        throw posRuleError("Primero asigna la terminal a una sucursal y una caja en tu cuenta de Mercado Pago (paso 3 de la guía).", "store_pos_not_found");
      }
      if (error?.httpStatus === 412) {
        throw posRuleError("Esa caja de Mercado Pago ya tiene otra terminal en modo integrado. Usa una caja por terminal.", "pos_has_pdv");
      }
      cardError(error);
    }
    logPosActivity(context, actor, { action: POS_ACTIVITY.CARD_TERMINAL_CHANGED, summary: `Activó el modo integrado en la terminal ${terminalId.split("__").pop()}` });
    return true;
  },

  posSetRegisterTerminal: async (
    _root: unknown,
    { registerId, terminalId }: { registerId: string; terminalId?: string | null },
    context: KeystoneContext,
  ): Promise<boolean> => {
    const actor = await settingsActor(context);
    const prisma = posPrisma(context);
    const register = unwrap(
      await prisma.posRegister.findFirst({ where: { id: registerId, companyId: actor.companyId }, select: { id: true, name: true, branchId: true } }),
    ) as { id: string; name: string; branchId: string | null } | null;
    if (!register) throw posRuleError("No encontramos esa caja.", "no_register");
    const open = unwrap(await prisma.posCardCharge.count({ where: { companyId: actor.companyId, registerId, status: { in: [...POS_CARD_CHARGE_OPEN] } } })) as number;
    if (open) throw posRuleError("Esta caja tiene un cobro en la terminal. Termínalo antes de cambiarla.", "charges_open");

    const clean = terminalId?.trim() || null;
    if (clean) {
      // The terminal must be one of the connected account's.
      const provider = requireCardProvider();
      let terminals;
      try {
        terminals = await provider.listTerminals(await getAccessToken(tokenDeps(context, provider), actor.companyId));
      } catch (error) {
        cardError(error);
      }
      if (!terminals.some((t) => t.id === clean)) throw posRuleError("Esa terminal no está en tu cuenta de Mercado Pago.", "terminal_not_found");
      // One register per terminal.
      unwrap(await prisma.posRegister.updateMany({ where: { companyId: actor.companyId, cardTerminalId: clean, id: { not: registerId } }, data: { cardTerminalId: null, cardTerminalLabel: null } }));
    }
    unwrap(
      await prisma.posRegister.update({
        where: { id: registerId },
        data: { cardTerminalId: clean, cardTerminalLabel: clean ? clean.split("__").pop() : null },
      }),
    );
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.CARD_TERMINAL_CHANGED,
      summary: clean ? `Asignó la terminal ${clean.split("__").pop()} a la caja ${register.name}` : `Quitó la terminal de la caja ${register.name}`,
      branchId: register.branchId,
      registerId,
    });
    return true;
  },

  posStartCardCharge: async (
    _root: unknown,
    { input }: { input: { checkout: CheckoutInput; terminalPaymentIndex: number; attemptKey: string } },
    context: KeystoneContext,
  ) => {
    const checkout = input.checkout;
    validateCheckoutInput(checkout);
    if (typeof input.attemptKey !== "string" || !KEY_RE.test(input.attemptKey)) throw posRuleError("Cobro sin identificador. Vuelve a intentar.", "bad_key");
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SALE_CREATE, "Tu rol no puede vender.");
    if (!actor.staffId) throw posRuleError("Da de alta tu usuario en Personal para vender.", "no_staff");
    await assertPosWritable(context, actor.companyId);
    const provider = requireCardProvider();
    const prisma = posPrisma(context);

    const already = await loadTicket(prisma, actor.companyId, { clientUuid: checkout.clientUuid });
    if (already) throw posRuleError(`Esta venta ya se cobró (folio ${already.folio}).`, "already_paid");

    const pay = checkout.payments[input.terminalPaymentIndex];
    if (!pay || pay.method !== POS_PAYMENT_METHOD.CARD) throw posRuleError("Elige el pago con tarjeta que va a la terminal.", "bad_terminal_payment");
    if (checkout.payments.filter((p) => p.method === POS_PAYMENT_METHOD.CARD).length > 1) {
      throw posRuleError("Con la terminal se cobra una sola tarjeta por venta. Junta los pagos con tarjeta en uno.", "one_card");
    }
    if (!Number.isInteger(pay.amountCents) || pay.amountCents <= 0 || pay.amountCents > POS_CARD_MAX_AMOUNT_CENTS) {
      throw posRuleError(`El cobro con tarjeta debe ser de $0.01 a ${mxn(POS_CARD_MAX_AMOUNT_CENTS)}.`, "bad_amount");
    }

    const shift = unwrap(
      await prisma.posShift.findFirst({
        where: { id: checkout.shiftId, companyId: actor.companyId },
        select: { registerId: true, branchId: true, register: { select: { cardTerminalId: true } } },
      }),
    ) as { registerId: string | null; branchId: string | null; register: { cardTerminalId: string | null } | null } | null;
    if (!shift?.registerId || !shift.branchId) throw posRuleError("No encontramos el turno de esta caja.", "no_shift");
    requireBranch(actor, shift.branchId);
    const terminalId = shift.register?.cardTerminalId;
    if (!terminalId) throw posRuleError("Esta caja no tiene terminal asignada. Asígnala en Configuración → Cobro con tarjeta.", "no_terminal");
    const account = await loadCardAccount(context, actor.companyId);
    if (!account.connected || !account.id) throw posRuleError("La cuenta de Mercado Pago no está conectada. Cobra con tarjeta en otra terminal o conéctala en el panel.", "not_connected");
    if (!attemptsPerRegister.hit(shift.registerId).ok) throw posRuleError("Demasiados cobros seguidos. Espera un minuto.", "rate_limited");

    // Prices, stock, discounts, credit and loyalty, exactly as posCheckout. Nothing is written.
    const prepared = await prepareCheckout(context, actor, checkout, { forCardCharge: true });
    const terminalPayment = prepared.payments.find((p) => p.id.endsWith(`:p${input.terminalPaymentIndex}`));
    const terminalPaymentIndex = terminalPayment ? prepared.payments.indexOf(terminalPayment) : -1;
    if (terminalPaymentIndex < 0) throw posRuleError("Elige el pago con tarjeta que va a la terminal.", "bad_terminal_payment");

    try {
      const charge = await startCharge(chargeDeps(context, provider), {
        companyId: actor.companyId,
        registerId: shift.registerId,
        shiftId: checkout.shiftId,
        terminalId,
        clientUuid: checkout.clientUuid,
        attemptKey: input.attemptKey,
        saleId: prepared.saleId,
        amountCents: prepared.payments[terminalPaymentIndex].amountCents,
        description: "Venta en Kadesh POS",
        extra: {
          accountId: account.id,
          branchId: shift.branchId,
          staffId: actor.staffId,
          saleTotalCents: prepared.totals.totalCents,
          checkout: { prepared, terminalPaymentIndex },
        },
      });
      return chargeView(context, actor.companyId, charge.id, { withTicket: true });
    } catch (error) {
      cardError(error);
    }
  },

  posCancelCardCharge: async (_root: unknown, { id }: { id: string }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SALE_CREATE, "Tu rol no puede cobrar.");
    const provider = requireCardProvider();
    try {
      await cancelCharge(chargeDeps(context, provider), actor.companyId, id);
    } catch (error) {
      cardError(error);
    }
    return chargeView(context, actor.companyId, id, { withTicket: true });
  },

  posSimulateCardCharge: async (_root: unknown, { id, status }: { id: string; status: string }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SALE_CREATE, "Tu rol no puede cobrar.");
    const provider = requireCardProvider();
    const account = await loadCardAccount(context, actor.companyId);
    if (provider.key !== "mock" && !account.testMode) throw posRuleError("Solo se simula con una cuenta de prueba.", "not_test");
    if (!["processed", "failed", "canceled", "expired", "action_required"].includes(status)) throw posRuleError("Estado no válido.", "bad_status");
    const row = unwrap(await posPrisma(context).posCardCharge.findFirst({ where: { id, companyId: actor.companyId }, select: { providerOrderId: true } })) as { providerOrderId: string | null } | null;
    if (!row?.providerOrderId) throw posRuleError("Ese cobro aún no llega a la terminal.", "no_order");
    try {
      await provider.simulate?.(await getAccessToken(tokenDeps(context, provider), actor.companyId), row.providerOrderId, status);
    } catch (error) {
      cardError(error);
    }
    return chargeView(context, actor.companyId, id, { withTicket: true, force: true });
  },
};

export default { typeDefs, definition, resolver };
