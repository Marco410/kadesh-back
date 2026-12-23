import type { KeystoneContext } from "@keystone-6/core/types";
import {
  POS_ACTIVITY,
  POS_SERVICE_ATTEMPTS_PER_MINUTE,
  POS_SERVICE_MAX_FEE_CENTS,
  POS_SERVICE_REQUEST_ATTEMPTS,
  POS_SHIFT_STATUS,
} from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { logPosActivity, mxn } from "../../../../utils/pos/activity";
import { requireBranch, requirePosActor, requirePosPermission, type PosActor } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import {
  balanceInfo,
  clearServiceAccountCache,
  depositInfo,
  loadPaymentNames,
  paymentInfo,
  prismaServicePaymentRepo,
  ensureServiceAccountRow,
  requireServiceAccount,
  requireServicesOn,
  toServiceError,
} from "../../../../utils/pos/servicePayments";
import { notifyServiceRequest, saveServiceRequest } from "../../../../utils/pos/serviceRequest";
import {
  findProduct,
  refreshServicePayment,
  sellService,
  ServicePaymentError,
  storeOf,
  type ServiceDeps,
  type ServicePaymentRow,
} from "../../../../utils/servicePayments/core";
import { getServiceProvider } from "../../../../utils/servicePayments/provider";
import type { ServicePaymentProvider } from "../../../../utils/servicePayments/types";
import { createRateLimiter } from "../../../../utils/security/rateLimit";

/**
 * Services and top-ups at the register (Red Nacional de Pagos, managed network). Rules and flow
 * in utils/servicePayments/core.ts. Every mutation checks, in the back, that the POS can sell and
 * that the business has services on; selling needs `sale.create`, the settings `services.manage`.
 *
 * Queries per sale: actor 1, account 1 (cached a minute), shift 1, idempotency 1, insert 1,
 * update 1-2, plus the provider: balance before, the sale, a status check only on a timeout, and
 * the balance after (shown at the register). Nothing on stock or the kárdex.
 */

const typeDefs = `
  input PosServicePayInput {
    "Made by the register once per operation and reused on every retry or double click."
    clientUuid: String!
    shiftId: ID!
    productId: ID!
    reference: String!
    amountCents: Int!
  }

  "The recharge commission is set by RNP's contract: Kadesh's team types it in Negocios, not the business."
  input PosServiceSettingsInput {
    billFeeCents: Int!
    lowRechargesCents: Int!
    lowServicesCents: Int!
  }
`;

const definition = `
  posServiceQueryDebt(productId: ID!, reference: String!): PosServiceDebt!
  posServicePay(input: PosServicePayInput!): PosServicePayResult!
  "Asks how an unconfirmed operation ended. The server keeps the schedule: asking sooner returns it as it is."
  posServiceCheck(paymentId: ID!): PosServicePaymentView!
  posSaveServiceSettings(input: PosServiceSettingsInput!): PosServiceAccountInfo!
  "Asks Kadesh to turn services on, or corrects the name of a request still open. The email is the signed-in account's."
  posRequestServices(fullName: String!): PosServiceRequestInfo!
`;

const attemptsPerCompany = createRateLimiter(POS_SERVICE_ATTEMPTS_PER_MINUTE);
const requestsPerCompany = createRateLimiter(POS_SERVICE_REQUEST_ATTEMPTS);
const UUID_RE = /^[0-9a-zA-Z-]{8,64}$/;

function requireProvider(): ServicePaymentProvider {
  const provider = getServiceProvider();
  if (!provider) throw posRuleError("Los servicios aún no están disponibles. Escríbenos a soporte.", "not_ready");
  return provider;
}

async function sellerContext(context: KeystoneContext) {
  const actor = await requirePosActor(context);
  requirePosPermission(actor, POS_PERMISSION.SALE_CREATE, "Tu rol no puede cobrar.");
  await assertPosWritable(context, actor.companyId);
  const account = await requireServiceAccount(context, actor.companyId);
  return { actor, account, provider: requireProvider() };
}

function rateLimit(companyId: string) {
  if (!attemptsPerCompany.hit(companyId).ok) throw posRuleError("Demasiadas operaciones seguidas. Espera un minuto.", "rate_limited");
}

async function paymentResult(context: KeystoneContext, actor: PosActor, row: ServicePaymentRow) {
  const names = await loadPaymentNames(context, actor.companyId, [row]);
  return paymentInfo(row, names(row), actor.permissions.has(POS_PERMISSION.COST_VIEW));
}

function logReview(actor: PosActor, row: ServicePaymentRow, context: KeystoneContext) {
  logPosActivity(context, actor, {
    action: POS_ACTIVITY.SERVICE_PAYMENT_REVIEW,
    summary: `Pago de ${row.carrier ?? "servicio"} por ${mxn(row.amountCents + row.feeCents)} quedó en revisión: la compañía no contestó en 30 minutos`,
    branchId: row.branchId,
    registerId: row.registerId,
    entityType: "PosServicePayment",
    entityId: row.id,
    amountCents: row.amountCents + row.feeCents,
  });
}

const resolver = {
  posServiceQueryDebt: async (_root: unknown, { productId, reference }: { productId: string; reference: string }, context: KeystoneContext) => {
    const { actor, account, provider } = await sellerContext(context);
    rateLimit(actor.companyId);
    try {
      const product = await findProduct(provider, storeOf(account), productId);
      if (!product.supportsDebtQuery) return { available: false, amountCents: null, dueDate: null, holderName: null };
      const result = await provider.queryDebt(storeOf(account), productId, reference.trim());
      if (!result.available) return { available: false, amountCents: null, dueDate: null, holderName: null };
      return { available: true, amountCents: result.amountCents, dueDate: result.dueDate, holderName: result.holderName };
    } catch (error) {
      if (error instanceof ServicePaymentError) toServiceError(error);
      // The lookup is a convenience: the cashier can still type the amount.
      return { available: false, amountCents: null, dueDate: null, holderName: null };
    }
  },

  posServicePay: async (
    _root: unknown,
    { input }: { input: { clientUuid: string; shiftId: string; productId: string; reference: string; amountCents: number } },
    context: KeystoneContext,
  ) => {
    if (!UUID_RE.test(input.clientUuid ?? "")) throw posRuleError("Operación no válida.", "bad_input");
    const { actor, account, provider } = await sellerContext(context);
    if (!actor.staffId) throw posRuleError("Da de alta tu usuario en Personal para cobrar.", "no_staff");
    const prisma = posPrisma(context);
    const shift = unwrap(
      await prisma.posShift.findFirst({
        where: { id: input.shiftId, companyId: actor.companyId },
        select: { id: true, status: true, staffId: true, registerId: true, branchId: true },
      }),
    ) as { id: string; status: string; staffId: string | null; registerId: string | null; branchId: string | null } | null;
    if (!shift?.branchId || !shift.registerId) throw posRuleError("No encontramos el turno de esta caja.", "no_shift");
    if (shift.status !== POS_SHIFT_STATUS.OPEN) throw posRuleError("El turno ya se cerró. Abre uno nuevo para cobrar.", "shift_closed");
    if (shift.staffId !== actor.staffId && !actor.permissions.has(POS_PERMISSION.SHIFT_MANAGE_ANY)) {
      throw posRuleError("Este turno es de otra persona. Abre el tuyo para cobrar.", "not_your_shift");
    }
    requireBranch(actor, shift.branchId);
    rateLimit(actor.companyId);

    // The first operation of a business stores its row with the defaults, so payments link to it.
    const accountId = account.id ?? (await ensureServiceAccountRow(context, actor.companyId));
    const deps: ServiceDeps = { repo: prismaServicePaymentRepo(context, accountId), provider, apiKey: account.apiKey };
    let row: ServicePaymentRow;
    try {
      row = await sellService(deps, {
        account,
        clientUuid: input.clientUuid,
        productId: input.productId,
        reference: input.reference ?? "",
        amountCents: input.amountCents,
        shiftId: shift.id,
        registerId: shift.registerId,
        branchId: shift.branchId,
        staffId: actor.staffId,
      });
    } catch (error) {
      toServiceError(error);
    }
    // The balances the register shows, after the operation. Best effort: the sale already ended.
    const balance = await provider
      .getBalance(storeOf(account))
      .then((b) => balanceInfo(b, account))
      .catch(() => null);
    return { payment: await paymentResult(context, actor, row), balance };
  },

  posServiceCheck: async (_root: unknown, { paymentId }: { paymentId: string }, context: KeystoneContext) => {
    const { actor, account, provider } = await sellerContext(context);
    const deps: ServiceDeps = { repo: prismaServicePaymentRepo(context, account.id), provider, apiKey: account.apiKey };
    const before = await deps.repo.findById(actor.companyId, paymentId);
    if (!before) throw posRuleError("No encontramos esa operación.", "not_found");
    const row = (await refreshServicePayment(deps, actor.companyId, paymentId)) ?? before;
    if (!before.needsManualReview && row.needsManualReview) logReview(actor, row, context);
    return paymentResult(context, actor, row);
  },

  posRequestServices: async (_root: unknown, { fullName }: { fullName: string }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SERVICES_MANAGE, "Solo el dueño o un gerente piden activar servicios y recargas.");
    await assertPosWritable(context, actor.companyId);
    if (!requestsPerCompany.hit(actor.companyId).ok) throw posRuleError("Demasiados intentos. Espera unos minutos.", "rate_limited");
    const { request, isNew, accountId } = await saveServiceRequest(context, actor, fullName);
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.SERVICES_REQUESTED,
      summary: isNew ? "Pidió activar servicios y recargas" : "Corrigió la solicitud de servicios y recargas",
      entityType: "PosServiceAccount",
      entityId: accountId,
    });
    if (isNew) {
      void notifyServiceRequest(context, { companyId: actor.companyId, accountId, fullName: request.fullName, email: request.email });
    }
    return request;
  },

  posSaveServiceSettings: async (
    _root: unknown,
    { input }: { input: { billFeeCents: number; lowRechargesCents: number; lowServicesCents: number } },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SERVICES_MANAGE, "Solo el dueño o un gerente cambian la configuración de servicios.");
    await assertPosWritable(context, actor.companyId);
    const account = await requireServicesOn(context, actor.companyId);
    const int = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max;
    if (!int(input.billFeeCents, 0, POS_SERVICE_MAX_FEE_CENTS)) throw posRuleError(`La cuota va de $0 a ${mxn(POS_SERVICE_MAX_FEE_CENTS)}.`, "bad_fee");
    if (!int(input.lowRechargesCents, 0, 100_000_000) || !int(input.lowServicesCents, 0, 100_000_000)) {
      throw posRuleError("Revisa los avisos de saldo bajo.", "bad_threshold");
    }
    const accountId = account.id ?? (await ensureServiceAccountRow(context, actor.companyId));
    unwrap(
      await posPrisma(context).posServiceAccount.update({
        where: { id: accountId },
        data: {
          billFeeCents: input.billFeeCents,
          lowRechargesCents: input.lowRechargesCents,
          lowServicesCents: input.lowServicesCents,
        },
      }),
    );
    clearServiceAccountCache(actor.companyId);
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.SERVICE_SETTINGS_CHANGED,
      summary: `Cambió servicios y recargas: cuota ${mxn(input.billFeeCents)}`,
      entityType: "PosServiceAccount",
      entityId: accountId,
      metadata: { ...input },
    });
    return {
      active: true,
      storeReference: account.storeReference,
      ...depositInfo(account),
      rechargeCommissionBps: account.rechargeCommissionBps,
      ...input,
      billProviderCostCents: 700,
      canManage: true,
    };
  },

};


export default { typeDefs, definition, resolver };
