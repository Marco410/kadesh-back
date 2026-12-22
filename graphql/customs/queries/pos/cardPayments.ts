import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_CARD_CHARGE_STATUS, POS_CARD_EXPORT_MAX_ROWS, POS_CARD_PAGE_TAKE } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosReadable } from "../../../../utils/pos/app";
import { getAccessToken } from "../../../../utils/cardPayments/tokens";
import { getCardProvider } from "../../../../utils/cardPayments/provider";
import { cardError, loadCardAccount, reconcileCardChargesOnRead, requireCardProvider, tokenDeps } from "../../../../utils/pos/cardPayments";
import { CHARGE_VIEW_SELECT, chargeView, toChargeView } from "../../../../utils/pos/cardChargeView";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { isDayString, localDayStart, shiftDayString } from "../../../../utils/pos/time";
import { POS_DEFAULT_TIME_ZONE } from "../../../../models/Pos/constants";

/**
 * Card terminals, read side.
 *
 * - posCardAccount: the connection, for the panel and the register. 1 query (cached a minute).
 * - posCardTerminals: the account's terminals and the register each one charges for. Asks
 *   Mercado Pago each time (only the panel's settings page, opened by hand): 1 provider call + 1 query.
 * - posCardChargeStatus: what "Cobra en la terminal" asks every few seconds while it is open. Answered
 *   from the database; Mercado Pago is asked only when its webhook has been quiet for 10 s.
 * - posCardChargesReport: the card charges report (date, register/terminal, status), 50 per page or up
 *   to 5,000 for the Excel export, with its totals. Open charges are checked first (at most 5
 *   provider calls). 5 queries (time zone, page, count, totals, folios).
 */

const typeDefs = `
  input PosCardChargesFilter {
    "YYYY-MM-DD, in the business's time zone (inclusive)."
    from: String
    to: String
    terminalId: String
    registerId: ID
    "pending | waiting | approved | paid | rejected | canceled | expired | error | review"
    status: String
  }

  type PosCardChargesReport {
    items: [PosCardChargeView!]!
    total: Int!
    totals: PosCardChargeTotals!
  }
`;

const definition = `
  posCardAccount: PosCardAccountInfo!
  posCardTerminals: [PosCardTerminal!]!
  posCardChargeStatus(id: ID!, withTicket: Boolean): PosCardChargeView!
  posCardChargesReport(filter: PosCardChargesFilter, take: Int, skip: Int, forExport: Boolean): PosCardChargesReport!
`;

/** Days of the business's first branch's time zone (the panel's dates). */
function dayRange(from: string | null | undefined, to: string | null | undefined, timeZone: string): { gte?: Date; lt?: Date } {
  const out: { gte?: Date; lt?: Date } = {};
  if (isDayString(from)) out.gte = localDayStart(from, timeZone);
  if (isDayString(to)) out.lt = localDayStart(shiftDayString(to, 1), timeZone);
  return out;
}

const resolver = {
  posCardAccount: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    const account = await loadCardAccount(context, actor.companyId);
    return {
      ...account,
      available: !!getCardProvider(),
      connectedAt: account.connectedAt ? new Date(account.connectedAt).toISOString() : null,
      canManage: actor.permissions.has(POS_PERMISSION.SETTINGS_MANAGE),
    };
  },

  posCardTerminals: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SETTINGS_MANAGE, "Solo quien configura el negocio ve las terminales.");
    const provider = requireCardProvider();
    let terminals;
    try {
      terminals = await provider.listTerminals(await getAccessToken(tokenDeps(context, provider), actor.companyId));
    } catch (error) {
      cardError(error);
    }
    const registers = unwrap(
      await posPrisma(context).posRegister.findMany({
        where: { companyId: actor.companyId, cardTerminalId: { in: terminals.map((t) => t.id) } },
        select: { id: true, name: true, cardTerminalId: true },
        take: 200,
      }),
    ) as Array<{ id: string; name: string; cardTerminalId: string }>;
    const byTerminal = new Map(registers.map((r) => [r.cardTerminalId, r]));
    return terminals.map((t) => ({
      id: t.id,
      operatingMode: t.operatingMode,
      integrated: t.operatingMode === "PDV",
      assigned: !!t.posId && !!t.storeId,
      registerId: byTerminal.get(t.id)?.id ?? null,
      registerName: byTerminal.get(t.id)?.name ?? null,
    }));
  },

  posCardChargeStatus: async (_root: unknown, { id, withTicket }: { id: string; withTicket?: boolean | null }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SALE_CREATE, "Tu rol no puede cobrar.");
    return chargeView(context, actor.companyId, id, { withTicket: !!withTicket });
  },

  posCardChargesReport: async (
    _root: unknown,
    { filter, take, skip, forExport }: { filter?: Record<string, string | null> | null; take?: number | null; skip?: number | null; forExport?: boolean | null },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.REPORTS_VIEW, "Tu rol no puede ver reportes.");
    await assertPosReadable(context, actor.companyId);
    const status = filter?.status || null;
    if (status && !Object.values(POS_CARD_CHARGE_STATUS).includes(status as any)) throw posRuleError("Estado no válido.", "bad_status");

    await reconcileCardChargesOnRead(context, actor.companyId, { registerId: filter?.registerId || undefined, take: 5 });

    const prisma = posPrisma(context);
    const branch = unwrap(await prisma.posBranch.findFirst({ where: { companyId: actor.companyId }, orderBy: { createdAt: "asc" }, select: { timeZone: true } })) as { timeZone: string | null } | null;
    const where: Record<string, unknown> = { companyId: actor.companyId };
    const createdAt = dayRange(filter?.from, filter?.to, branch?.timeZone || POS_DEFAULT_TIME_ZONE);
    if (createdAt.gte || createdAt.lt) where.createdAt = createdAt;
    if (filter?.terminalId) where.terminalId = filter.terminalId;
    if (filter?.registerId) where.registerId = filter.registerId;
    if (actor.branchIds) where.branchId = { in: actor.branchIds };
    const listWhere = status ? { ...where, status } : where;

    const max = forExport ? POS_CARD_EXPORT_MAX_ROWS : POS_CARD_PAGE_TAKE;
    const [rows, total, groups] = await Promise.all([
      prisma.posCardCharge.findMany({
        where: listWhere,
        select: CHARGE_VIEW_SELECT,
        orderBy: { createdAt: "desc" },
        take: Math.min(Math.max(take ?? max, 1), max),
        skip: Math.max(skip ?? 0, 0),
      }),
      prisma.posCardCharge.count({ where: listWhere }),
      prisma.posCardCharge.groupBy({ by: ["status"], where, _sum: { amountCents: true, refundedCents: true }, _count: { _all: true } }),
    ]);
    const items = unwrap(rows) as any[];
    const paidIds = items.filter((r) => r.status === POS_CARD_CHARGE_STATUS.PAID).map((r) => r.saleId);
    const sales = paidIds.length
      ? (unwrap(await prisma.posSale.findMany({ where: { companyId: actor.companyId, id: { in: paidIds } }, select: { id: true, folio: true } })) as Array<{ id: string; folio: string }>)
      : [];
    const folioById = new Map(sales.map((s) => [s.id, s.folio]));
    const totals = { paidCount: 0, paidCents: 0, rejectedCount: 0, canceledCount: 0, refundedCents: 0, reviewCount: 0 };
    for (const g of unwrap(groups) as any[]) {
      const n = g._count._all as number;
      if (g.status === POS_CARD_CHARGE_STATUS.PAID) {
        totals.paidCount += n;
        totals.paidCents += g._sum.amountCents ?? 0;
        totals.refundedCents += g._sum.refundedCents ?? 0;
      } else if (g.status === POS_CARD_CHARGE_STATUS.REJECTED) totals.rejectedCount += n;
      else if (g.status === POS_CARD_CHARGE_STATUS.CANCELED || g.status === POS_CARD_CHARGE_STATUS.EXPIRED) totals.canceledCount += n;
      else if (g.status === POS_CARD_CHARGE_STATUS.REVIEW) totals.reviewCount += n;
    }
    return { items: items.map((r) => toChargeView(r, folioById.get(r.saleId) ?? null)), total: unwrap(total) as number, totals };
  },
};

export default { typeDefs, definition, resolver };
