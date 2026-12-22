import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_RETURN_STATUS } from "../../../../models/Pos/constants";
import { canUseBranch, requirePosActor } from "../../../../utils/pos/actor";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { syncReturnRefunds } from "../../../../utils/pos/returns";

/**
 * posReturnsOfSale: the returns of one sale (the sale's detail shows them). A card refund still
 * pending is asked to Mercado Pago first (1 provider call, only then). 2 queries.
 */

const typeDefs = `
  type PosReturnItem {
    saleItemId: ID!
    name: String!
    quantityMilli: Int!
    amountCents: Int!
    restock: Boolean!
  }

  type PosSaleReturnView {
    id: ID!
    createdAt: String!
    totalCents: Int!
    "cash | card | other | credit"
    refundMethod: String!
    "done | refund_pending | failed"
    status: String!
    reason: String!
    message: String
    staffName: String
    authorizedByName: String
    items: [PosReturnItem!]!
  }
`;

const definition = `
  posReturnsOfSale(saleId: ID!): [PosSaleReturnView!]!
`;

const resolver = {
  posReturnsOfSale: async (_root: unknown, { saleId }: { saleId: string }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    const prisma = posPrisma(context);
    const select = {
      id: true,
      createdAt: true,
      totalCents: true,
      refundMethod: true,
      status: true,
      reason: true,
      message: true,
      items: true,
      branchId: true,
      cardCharge: { select: { providerOrderId: true } },
      staff: { select: { displayName: true } },
      authorizedBy: { select: { displayName: true } },
    };
    let rows = unwrap(
      await prisma.posSaleReturn.findMany({ where: { companyId: actor.companyId, saleId }, select, orderBy: { createdAt: "asc" }, take: 50 }),
    ) as any[];
    if (rows.some((r) => r.branchId && !canUseBranch(actor, r.branchId))) throw posRuleError("No trabajas en esta sucursal.", "branch");
    const pendingOrder = rows.find((r) => r.status === POS_RETURN_STATUS.REFUND_PENDING && r.cardCharge?.providerOrderId)?.cardCharge?.providerOrderId;
    if (pendingOrder) {
      await syncReturnRefunds(context, actor.companyId, pendingOrder);
      rows = unwrap(await prisma.posSaleReturn.findMany({ where: { companyId: actor.companyId, saleId }, select, orderBy: { createdAt: "asc" }, take: 50 })) as any[];
    }
    return rows.map((r) => ({
      id: r.id,
      createdAt: new Date(r.createdAt).toISOString(),
      totalCents: r.totalCents,
      refundMethod: r.refundMethod,
      status: r.status,
      reason: r.reason,
      message: r.message ?? null,
      staffName: r.staff?.displayName ?? null,
      authorizedByName: r.authorizedBy?.displayName ?? null,
      items: Array.isArray(r.items) ? r.items : [],
    }));
  },
};

export default { typeDefs, definition, resolver };
