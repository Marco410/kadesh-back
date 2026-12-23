import type { KeystoneContext } from "@keystone-6/core/types";
import {
  POS_ACTIVITY,
  POS_SERVICE_ATTEMPTS_PER_MINUTE,
  POS_SERVICE_BILL_PROVIDER_COST_CENTS,
  POS_SERVICE_MAX_FEE_CENTS,
  POS_SERVICE_REQUEST_ATTEMPTS,
  POS_SERVICE_STATUS,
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
  reviewLogger,
  toServiceError,
} from "../../../../utils/pos/servicePayments";
import { notifyServiceRequest, saveServiceRequest } from "../../../../utils/pos/serviceRequest";
import {
  findProduct,
  refreshServicePayment,
  resolveServicePayment,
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
 * Queries per sale: actor 1, account 1 (cached a minute), shift 1, idempotency 1, repeated number
 * 1 (by index), insert 1, update 1-2, plus the provider: balance before, the sale, and the balance
 * after (shown at the register, or kept as evidence when there was no answer). Nothing on stock or
 * the kárdex.
 */

const typeDefs = `
  input PosServicePayInput {
    "Made by the register once per operation and reused on every retry or double click."
    clientUuid: String!
    shiftId: ID!
    productId: ID!
    reference: String!
    amountCents: Int!
    "The customer's email for the receipt of a bill or a gift card. Without it, the store's is used."
    email: String
  }

  enum PosServiceOutcome {
    approved
    rejected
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
  "The owner or a manager says how an operation the company never answered ended. Only once."
  posResolveServicePayment(paymentId: ID!, outcome: PosServiceOutcome!, folio: String, note: String): PosServicePaymentView!
  posSaveServiceSettings(input: PosServiceSettingsInput!): PosServiceAccountInfo!
  "Asks Kadesh to turn services on, or corrects the name of a request still open. The email is the signed-in account's."
  posRequestServices(fullName: String!): PosServiceRequestInfo!
`;

const attemptsPerCompany = createRateLimiter(POS_SERVICE_ATTEMPTS_PER_MINUTE);
const requestsPerCompany = createRateLimiter(POS_SERVICE_REQUEST_ATTEMPTS);
const UUID_RE = /^[0-9a-zA-Z-]{8,64}$/;
const MAX_FOLIO = 60;
const MAX_NOTE = 300;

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
  return paymentInfo(row, names(row), actor.permissions.has(POS_PERMISSION.COST_VIEW), actor.permissions.has(POS_PERMISSION.SERVICES_MANAGE));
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
    { input }: { input: { clientUuid: string; shiftId: string; productId: string; reference: string; amountCents: number; email?: string | null } },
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
    const deps: ServiceDeps = {
      repo: prismaServicePaymentRepo(context, accountId),
      provider,
      credentials: account.credentials,
      onReview: reviewLogger(context),
    };
    let row: ServicePaymentRow;
    try {
      row = await sellService(deps, {
        account,
        clientUuid: input.clientUuid,
        productId: input.productId,
        reference: input.reference ?? "",
        amountCents: input.amountCents,
        email: input.email,
        shiftId: shift.id,
        registerId: shift.registerId,
        branchId: shift.branchId,
        staffId: actor.staffId,
      });
    } catch (error) {
      toServiceError(error);
    }
    // The balances the register shows, after the operation. Best effort, and only if it ended:
    // while the provider is still working on it the balance says nothing.
    const balance =
      row.status === POS_SERVICE_STATUS.PENDING
        ? null
        : await provider
            .getBalance(storeOf(account))
            .then((b) => balanceInfo(b, account))
            .catch(() => null);
    return { payment: await paymentResult(context, actor, row), balance };
  },

  posServiceCheck: async (_root: unknown, { paymentId }: { paymentId: string }, context: KeystoneContext) => {
    const { actor, account, provider } = await sellerContext(context);
    const deps: ServiceDeps = {
      repo: prismaServicePaymentRepo(context, account.id),
      provider,
      credentials: account.credentials,
      onReview: reviewLogger(context),
    };
    const before = await deps.repo.findById(actor.companyId, paymentId);
    if (!before) throw posRuleError("No encontramos esa operación.", "not_found");
    const row = (await refreshServicePayment(deps, actor.companyId, paymentId)) ?? before;
    return paymentResult(context, actor, row);
  },

  posResolveServicePayment: async (
    _root: unknown,
    { paymentId, outcome, folio, note }: { paymentId: string; outcome: "approved" | "rejected"; folio?: string | null; note?: string | null },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SERVICES_MANAGE, "Solo el dueño o un gerente confirman un pago sin respuesta.");
    await assertPosWritable(context, actor.companyId);
    const cleanFolio = (folio ?? "").trim().slice(0, MAX_FOLIO) || null;
    const cleanNote = (note ?? "").trim().slice(0, MAX_NOTE) || null;

    // With the shift's row held (FOR SHARE), so a close in progress either counts it or finds it
    // still in review: never half of each.
    const done = (await posPrisma(context).$transaction(async (tx: any) => {
      const repo = prismaServicePaymentRepo(context, null, tx);
      const row = await repo.findById(actor.companyId, paymentId);
      if (!row) throw posRuleError("No encontramos esa operación.", "not_found");
      if (row.branchId) requireBranch(actor, row.branchId);
      const open = row.shiftId
        ? (unwrap(
            await tx.$queryRawUnsafe(
              `SELECT "id" FROM "PosShift" WHERE "id" = $1::text AND "company" = $2::text AND "status" = 'open' FOR SHARE`,
              row.shiftId,
              actor.companyId,
            ),
          ) as Array<{ id: string }>)
        : [];
      return resolveServicePayment(
        repo,
        row,
        { outcome, folio: cleanFolio, note: cleanNote, by: actor.staffId ?? actor.userId ?? "", afterClose: !open.length },
        new Date(),
      );
    })) as ServicePaymentRow | null;
    if (!done) throw posRuleError("Esa operación ya se confirmó o todavía espera respuesta. Actualiza la lista.", "not_in_review");

    logPosActivity(context, actor, {
      action: POS_ACTIVITY.SERVICE_PAYMENT_RESOLVED,
      summary:
        `Confirmó que el pago de ${done.carrier || "servicio"} por ${mxn(done.amountCents + done.feeCents)} ${outcome === "approved" ? "sí se aplicó" : "no se aplicó"}` +
        (done.resolvedAfterClose ? ", con el turno ya cerrado" : ""),
      branchId: done.branchId,
      registerId: done.registerId,
      entityType: "PosServicePayment",
      entityId: done.id,
      amountCents: done.amountCents + done.feeCents,
      metadata: { outcome, folio: cleanFolio, note: cleanNote, reference: done.reference },
    });
    return paymentResult(context, actor, done);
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
    // It must leave the store something: more than what each bill costs it.
    if (!int(input.billFeeCents, POS_SERVICE_BILL_PROVIDER_COST_CENTS + 1, POS_SERVICE_MAX_FEE_CENTS)) {
      throw posRuleError(`La comisión por pago de servicio debe ser mayor a ${mxn(POS_SERVICE_BILL_PROVIDER_COST_CENTS)} y de hasta ${mxn(POS_SERVICE_MAX_FEE_CENTS)}.`, "bad_fee");
    }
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
      billProviderCostCents: POS_SERVICE_BILL_PROVIDER_COST_CENTS,
      canManage: true,
    };
  },

};


export default { typeDefs, definition, resolver };
