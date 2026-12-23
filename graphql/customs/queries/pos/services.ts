import type { KeystoneContext } from "@keystone-6/core/types";
import {
  POS_DEFAULT_TIME_ZONE,
  POS_SERVICE_BILL_PROVIDER_COST_CENTS,
  POS_SERVICE_EXPORT_MAX_ROWS,
  POS_SERVICE_PAGE_TAKE,
} from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { clampInt } from "../admin/shared";
import { requirePosActor, requirePosPermission, type PosActor } from "../../../../utils/pos/actor";
import { assertPosReadable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import {
  balanceInfo,
  loadPaymentNames,
  loadServiceAccount,
  paymentInfo,
  productInfo,
  requireServiceAccount,
  reconcileOnRead,
  requireServicesOn,
  servicesAvailable,
  depositInfo,
} from "../../../../utils/pos/servicePayments";
import { readServiceRequest } from "../../../../utils/pos/serviceRequest";
import { storeOf } from "../../../../utils/servicePayments/core";
import { getServiceCatalog, getServiceProvider } from "../../../../utils/servicePayments/provider";
import { isDayString, localDayRange, localToday } from "../../../../utils/pos/time";
import { servicePaymentsWhere, type ServicePaymentsFilter as Filter } from "../../../../utils/servicePayments/where";

/**
 * Services and top-ups, read side. Every query is scoped to the session's business, and the
 * operations of a business are never visible to another (`servicePaymentsWhere` always carries
 * the company). Balances are asked to the provider (one call); the catalog is cached an hour.
 *
 * Operations report: with `reports.view`, the branches the person works in; without it, only what
 * that person charged. 50 per page; the Excel export takes up to 5,000 rows of the range.
 */

const typeDefs = `
  input PosServicePaymentsFilter {
    "YYYY-MM-DD in the business's time zone. Default: today."
    from: String
    to: String
    status: String
    staffId: ID
    shiftId: ID
    "Only the ones the owner or a manager has to settle. Without dates, it takes them all."
    needsReview: Boolean
    "These operations only (at most 20)."
    ids: [ID!]
  }
`;

const definition = `
  posServiceSettings: PosServiceAccountInfo!
  "The request to turn services on (services.manage)."
  posServiceRequest: PosServiceRequestInfo!
  posServiceBalance: PosServiceBalance!
  posServiceCatalog: [PosServiceProduct!]!
  posServiceOperations(filter: PosServicePaymentsFilter, take: Int, skip: Int): PosServicePaymentPage!
  posServiceOperationsExport(filter: PosServicePaymentsFilter): [PosServicePaymentView!]!
`;

const MAX_RANGE_DAYS = 366;

async function listContext(context: KeystoneContext) {
  const actor = await requirePosActor(context);
  await assertPosReadable(context, actor.companyId);
  await requireServicesOn(context, actor.companyId);
  return actor;
}

async function rangeOf(context: KeystoneContext, actor: PosActor, filter: Filter) {
  const branch = unwrap(
    await posPrisma(context).posBranch.findFirst({
      where: { companyId: actor.companyId, ...(actor.branchIds ? { id: { in: actor.branchIds } } : {}) },
      orderBy: { createdAt: "asc" },
      select: { timeZone: true },
    }),
  ) as { timeZone: string | null } | null;
  const timeZone = branch?.timeZone || POS_DEFAULT_TIME_ZONE;
  const today = localToday(timeZone);
  const from = isDayString(filter.from) ? filter.from : today;
  const to = isDayString(filter.to) ? filter.to : from;
  if (to < from) throw posRuleError("La fecha final es antes de la inicial.", "bad_range");
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (days > MAX_RANGE_DAYS) throw posRuleError("Elige hasta un año.", "bad_range");
  return localDayRange(from, to, timeZone);
}

async function listPayments(context: KeystoneContext, actor: PosActor, filter: Filter, take: number, skip: number, withTotal: boolean) {
  const canSeeAll = actor.permissions.has(POS_PERMISSION.REPORTS_VIEW);
  // Operations still waiting for an answer are asked about first (the register's list of its
  // shift and the panel's report): there is no scheduled job.
  await reconcileOnRead(context, actor.companyId, filter.shiftId ? { shiftId: filter.shiftId } : {});
  // What is left to settle matters whatever its date.
  const allDates = !!filter.needsReview && !filter.from && !filter.to;
  const range = filter.shiftId || allDates ? null : await rangeOf(context, actor, filter);
  const where = servicePaymentsWhere({ ...actor, canSeeAll }, filter, range);
  const prisma = posPrisma(context);
  const [rows, total] = await Promise.all([
    prisma.posServicePayment.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take,
      skip,
      select: {
        id: true,
        companyId: true,
        clientUuid: true,
        type: true,
        productName: true,
        carrier: true,
        reference: true,
        amountCents: true,
        feeCents: true,
        providerCostCents: true,
        commissionCents: true,
        status: true,
        folio: true,
        message: true,
        retryable: true,
        needsManualReview: true,
        redeemCode: true,
        balanceBeforeCents: true,
        balanceAfterCents: true,
        nextCheckAt: true,
        createdAt: true,
        resolvedAt: true,
        staffId: true,
        registerId: true,
        branchId: true,
      },
    }),
    withTotal ? prisma.posServicePayment.count({ where }) : Promise.resolve(0),
  ]);
  const list = unwrap(rows) as any[];
  const names = await loadPaymentNames(context, actor.companyId, list);
  const canSeeProfit = actor.permissions.has(POS_PERMISSION.COST_VIEW);
  const canResolve = actor.permissions.has(POS_PERMISSION.SERVICES_MANAGE);
  return { total: unwrap(total) as number, items: list.map((row) => paymentInfo(row, names(row), canSeeProfit, canResolve)) };
}

const resolver = {
  posServiceSettings: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    const account = await loadServiceAccount(context, actor.companyId);
    const active = servicesAvailable(account);
    return {
      active,
      storeReference: active ? account.storeReference : null,
      ...(active ? depositInfo(account) : { rechargesDeposits: [], servicesDeposits: [] }),
      rechargeCommissionBps: account.rechargeCommissionBps,
      billFeeCents: account.billFeeCents,
      lowRechargesCents: account.lowRechargesCents,
      lowServicesCents: account.lowServicesCents,
      billProviderCostCents: POS_SERVICE_BILL_PROVIDER_COST_CENTS,
      canManage: actor.permissions.has(POS_PERMISSION.SERVICES_MANAGE),
    };
  },

  posServiceRequest: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SERVICES_MANAGE, "Solo el dueño o un gerente ven la solicitud de servicios.");
    await assertPosReadable(context, actor.companyId);
    return readServiceRequest(context, actor);
  },

  posServiceBalance: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SALE_CREATE, "Tu rol no puede cobrar servicios.");
    await assertPosReadable(context, actor.companyId);
    const account = await requireServiceAccount(context, actor.companyId);
    const provider = getServiceProvider();
    if (!provider) throw posRuleError("Los servicios aún no están disponibles. Escríbenos a soporte.", "not_ready");
    try {
      return balanceInfo(await provider.getBalance(storeOf(account)), account);
    } catch {
      throw posRuleError("No pudimos consultar tu saldo. Inténtalo en un momento.", "balance_unavailable");
    }
  },

  posServiceCatalog: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SALE_CREATE, "Tu rol no puede cobrar servicios.");
    await assertPosReadable(context, actor.companyId);
    const account = await requireServiceAccount(context, actor.companyId);
    const provider = getServiceProvider();
    if (!provider) throw posRuleError("Los servicios aún no están disponibles. Escríbenos a soporte.", "not_ready");
    try {
      return (await getServiceCatalog(provider, storeOf(account))).map(productInfo);
    } catch {
      throw posRuleError("No pudimos cargar las compañías. Inténtalo en un momento.", "catalog_unavailable");
    }
  },

  posServiceOperations: async (
    _root: unknown,
    { filter, take, skip }: { filter?: Filter | null; take?: number | null; skip?: number | null },
    context: KeystoneContext,
  ) => {
    const actor = await listContext(context);
    return listPayments(
      context,
      actor,
      filter ?? {},
      clampInt(take, 1, POS_SERVICE_PAGE_TAKE, POS_SERVICE_PAGE_TAKE),
      clampInt(skip, 0, 100_000, 0),
      true,
    );
  },

  posServiceOperationsExport: async (_root: unknown, { filter }: { filter?: Filter | null }, context: KeystoneContext) => {
    const actor = await listContext(context);
    requirePosPermission(actor, POS_PERMISSION.REPORTS_VIEW, "Tu rol no puede exportar reportes.");
    const { items } = await listPayments(context, actor, filter ?? {}, POS_SERVICE_EXPORT_MAX_ROWS, 0, false);
    return items;
  },
};

export default { typeDefs, definition, resolver };
