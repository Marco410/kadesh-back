import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_ACTIVITY, POS_RETURN_REFUND_METHOD, POS_RETURN_STATUS, POS_SHIFT_STATUS, type PosReturnRefundMethod } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { logPosActivity, mxn } from "../../../../utils/pos/activity";
import { authorizeAction, requireBranch, requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { createReturn } from "../../../../utils/pos/returns";

/**
 * posReturnSale: products of a paid sale come back (a return / devolución). The cashier picks
 * the lines and quantities, whether each goes back on the shelf, and where the money goes: cash
 * from the open shift, the card it was charged on (terminal), another way outside the POS, or the
 * customer's balance. Without `sale.cancel`, a supervisor's PIN. See utils/pos/returns.ts.
 *
 * Queries: actor 1, sale 1, shift 1, checks 1-2, one transaction (2 + 2 per line + 2 per
 * restocked line), and for a card 1 provider refund + 1-2 provider reads.
 */

const typeDefs = `
  input PosReturnLineInput {
    "The ticket line (PosTicketLine.id)."
    itemId: ID!
    "Thousandths, as in the sale."
    quantityMilli: Int!
    "Put it back on the shelf (stock goes up). False for a damaged product."
    restock: Boolean!
  }

  input PosReturnSaleInput {
    saleId: ID!
    lines: [PosReturnLineInput!]!
    "cash | card | other | credit"
    refundMethod: String!
    reason: String!
    "The open shift of this register: required for cash; recorded otherwise."
    shiftId: ID
    supervisorPin: String
  }

  type PosReturnResult {
    id: ID!
    "done | refund_pending | failed"
    status: String!
    totalCents: Int!
    message: String
  }
`;

const definition = `
  posReturnSale(input: PosReturnSaleInput!): PosReturnResult!
`;

const METHODS = new Set<string>(Object.values(POS_RETURN_REFUND_METHOD));

const resolver = {
  posReturnSale: async (
    _root: unknown,
    { input }: { input: { saleId: string; lines: Array<{ itemId: string; quantityMilli: number; restock: boolean }>; refundMethod: string; reason: string; shiftId?: string | null; supervisorPin?: string | null } },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SALE_CREATE, "Tu rol no puede hacer devoluciones.");
    if (!actor.staffId) throw posRuleError("Da de alta tu usuario en Personal para hacer devoluciones.", "no_staff");
    await assertPosWritable(context, actor.companyId);
    if (!METHODS.has(input.refundMethod)) throw posRuleError("Elige cómo se devuelve el dinero.", "bad_method");
    const reason = (input.reason ?? "").trim().slice(0, 200);
    if (!reason) throw posRuleError("Escribe el motivo de la devolución.", "no_reason");
    if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > 100) throw posRuleError("Elige al menos un producto a devolver.", "empty");

    const prisma = posPrisma(context);
    const sale = unwrap(
      await prisma.posSale.findFirst({ where: { id: input.saleId, companyId: actor.companyId }, select: { id: true, folio: true, branchId: true } }),
    ) as { id: string; folio: string; branchId: string | null } | null;
    if (!sale) throw posRuleError("No encontramos esa venta.", "no_sale");
    if (sale.branchId) requireBranch(actor, sale.branchId);

    let shiftId: string | null = null;
    if (input.shiftId) {
      const shift = unwrap(
        await prisma.posShift.findFirst({ where: { id: input.shiftId, companyId: actor.companyId }, select: { id: true, status: true, staffId: true, branchId: true } }),
      ) as { id: string; status: string; staffId: string | null; branchId: string | null } | null;
      if (!shift || shift.status !== POS_SHIFT_STATUS.OPEN) throw posRuleError("Abre un turno en esta caja para hacer la devolución.", "no_shift");
      if (shift.staffId !== actor.staffId && !actor.permissions.has(POS_PERMISSION.SHIFT_MANAGE_ANY)) {
        throw posRuleError("Este turno es de otra persona. Abre el tuyo para devolver.", "not_your_shift");
      }
      if (shift.branchId) requireBranch(actor, shift.branchId);
      shiftId = shift.id;
    }

    const authorizedById = await authorizeAction(
      context,
      actor,
      POS_PERMISSION.SALE_CANCEL,
      input.supervisorPin,
      "Una devolución necesita el PIN de un gerente.",
    );

    const result = await createReturn(context, {
      saleId: sale.id,
      lines: input.lines.map((l) => ({ itemId: l.itemId, quantityMilli: l.quantityMilli, restock: !!l.restock })),
      refundMethod: input.refundMethod as PosReturnRefundMethod,
      reason,
      shiftId,
      staffId: actor.staffId,
      authorizedById,
      companyId: actor.companyId,
    });

    if (result.status !== POS_RETURN_STATUS.FAILED) {
      logPosActivity(context, actor, {
        action: POS_ACTIVITY.SALE_RETURNED,
        summary: `Devolvió ${mxn(result.totalCents)} de la venta ${sale.folio}: ${reason.slice(0, 120)}`,
        branchId: sale.branchId,
        entityType: "PosSale",
        entityId: sale.id,
        amountCents: result.totalCents,
        authorizedById,
      });
    }
    return result;
  },
};

export default { typeDefs, definition, resolver };
