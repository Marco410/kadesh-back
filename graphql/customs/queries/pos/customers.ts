import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_MAX_TAKE } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { normalizeSearchText } from "../../../../utils/helpers/normalizeSearchText";
import { clampInt } from "../admin/shared";
import { hasPosPermission, requirePosActor } from "../../../../utils/pos/actor";
import { assertPosReadable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { CUSTOMER_DETAIL_SELECT, loadCustomerDetail, toCustomerDetail } from "../../mutations/pos/customers";

/**
 * Read side of customers.
 *
 * - posSearchCustomers: search by name (no accents) or phone, paged; `withBalance` only those who owe.
 *   The register's picker asks with take ≤ 20 and a 300 ms debounce. 2 queries (page + count).
 * - posCustomerSummary: what all customers owe and how many owe (1 aggregate).
 * - posCustomerProfile: one customer (the generated posCustomer is the raw list item).
 * - posCustomerStatement: the account of a customer, newest first, paged (1 query + count).
 *
 * Anyone in the POS can find a customer (the cashier needs them to sell on credit). The total
 * receivable and the statement need sale.credit, customers.edit or reports.view.
 */

const typeDefs = `
  type PosCustomerPage {
    items: [PosCustomerDetail!]!
    total: Int!
  }

  type PosCustomerSummary {
    receivableCents: Int!
    customersOwing: Int!
    "The business owes them (cancelled sales already paid)."
    creditBalanceCents: Int!
  }

  type PosCustomerMovementRow {
    id: ID!
    type: String!
    amountCents: Int!
    resultingBalanceCents: Int!
    method: String
    reference: String
    note: String
    saleId: ID
    saleFolio: String
    staffName: String
    authorizedByName: String
    createdAt: String!
  }

  type PosCustomerStatement {
    customer: PosCustomerDetail!
    items: [PosCustomerMovementRow!]!
    total: Int!
  }
`;

const definition = `
  posSearchCustomers(q: String, withBalance: Boolean, includeInactive: Boolean, inactiveOnly: Boolean, take: Int, skip: Int): PosCustomerPage!
  posCustomerSummary: PosCustomerSummary!
  posCustomerProfile(id: ID!): PosCustomerDetail!
  posCustomerStatement(customerId: ID!, take: Int, skip: Int): PosCustomerStatement!
`;

function requireAccountView(actor: any) {
  if (
    !hasPosPermission(actor, POS_PERMISSION.SALE_CREDIT) &&
    !hasPosPermission(actor, POS_PERMISSION.CUSTOMERS_EDIT) &&
    !hasPosPermission(actor, POS_PERMISSION.REPORTS_VIEW)
  ) {
    throw posRuleError("Tu rol no puede ver estados de cuenta.", "forbidden");
  }
}

const resolver = {
  posSearchCustomers: async (
    _root: unknown,
    args: { q?: string | null; withBalance?: boolean | null; includeInactive?: boolean | null; inactiveOnly?: boolean | null; take?: number; skip?: number },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    const take = clampInt(args.take, 1, POS_MAX_TAKE, 20);
    const skip = clampInt(args.skip, 0, 100_000, 0);
    const where: Record<string, unknown> = { companyId: actor.companyId };
    if (args.inactiveOnly) where.isActive = false;
    else if (!args.includeInactive) where.isActive = true;
    if (args.withBalance) where.balanceCents = { gt: 0 };
    const raw = (args.q ?? "").trim();
    if (raw) {
      const digits = raw.replace(/\D/g, "");
      where.OR = [
        { nameSearch: { contains: normalizeSearchText(raw) } },
        ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
      ];
    }
    const prisma = posPrisma(context);
    const [rows, total] = await Promise.all([
      prisma.posCustomer.findMany({
        where,
        select: CUSTOMER_DETAIL_SELECT,
        orderBy: args.withBalance ? [{ balanceCents: "desc" }, { name: "asc" }] : [{ name: "asc" }],
        take,
        skip,
      }),
      prisma.posCustomer.count({ where }),
    ]);
    return { items: (unwrap(rows) as any[]).map(toCustomerDetail), total: unwrap(total) as number };
  },

  posCustomerSummary: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requireAccountView(actor);
    await assertPosReadable(context, actor.companyId);
    const prisma = posPrisma(context);
    const [owing, credit] = await Promise.all([
      prisma.posCustomer.aggregate({
        where: { companyId: actor.companyId, balanceCents: { gt: 0 } },
        _sum: { balanceCents: true },
        _count: { _all: true },
      }),
      prisma.posCustomer.aggregate({
        where: { companyId: actor.companyId, balanceCents: { lt: 0 } },
        _sum: { balanceCents: true },
      }),
    ]);
    const o = unwrap(owing) as any;
    const c = unwrap(credit) as any;
    return {
      receivableCents: o._sum.balanceCents ?? 0,
      customersOwing: o._count._all ?? 0,
      creditBalanceCents: -(c._sum.balanceCents ?? 0),
    };
  },

  posCustomerProfile: async (_root: unknown, { id }: { id: string }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    return loadCustomerDetail(posPrisma(context), actor.companyId, id);
  },

  posCustomerStatement: async (
    _root: unknown,
    args: { customerId: string; take?: number; skip?: number },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requireAccountView(actor);
    await assertPosReadable(context, actor.companyId);
    const take = clampInt(args.take, 1, POS_MAX_TAKE, 30);
    const skip = clampInt(args.skip, 0, 100_000, 0);
    const prisma = posPrisma(context);
    const where = { customerId: args.customerId, companyId: actor.companyId };
    const [customer, rows, total] = await Promise.all([
      loadCustomerDetail(prisma, actor.companyId, args.customerId),
      prisma.posCustomerMovement.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take,
        skip,
        select: {
          id: true,
          type: true,
          amountCents: true,
          resultingBalanceCents: true,
          method: true,
          reference: true,
          note: true,
          createdAt: true,
          sale: { select: { id: true, folio: true } },
          staff: { select: { displayName: true } },
          authorizedBy: { select: { displayName: true } },
        },
      }),
      prisma.posCustomerMovement.count({ where }),
    ]);
    return {
      customer,
      total: unwrap(total) as number,
      items: (unwrap(rows) as any[]).map((r) => ({
        id: r.id,
        type: r.type,
        amountCents: r.amountCents,
        resultingBalanceCents: r.resultingBalanceCents,
        method: r.method || null,
        reference: r.reference || null,
        note: r.note || null,
        saleId: r.sale?.id ?? null,
        saleFolio: r.sale?.folio ?? null,
        staffName: r.staff?.displayName ?? null,
        authorizedByName: r.authorizedBy?.displayName ?? null,
        createdAt: new Date(r.createdAt).toISOString(),
      })),
    };
  },
};

export default { typeDefs, definition, resolver };
