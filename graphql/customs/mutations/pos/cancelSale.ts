import type { KeystoneContext } from "@keystone-6/core/types";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import { POS_SHIFT_STATUS } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { logActivity } from "../../../../utils/activity/logActivity";
import { authorizeAction, requireBranch, requirePosActor } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { loadTicket, type PosTicket } from "../../../../utils/pos/tickets";

/**
 * posCancelSale: cancels a whole ticket of a shift that is still open (after the Z cut, a
 * mistake is a return, which comes in phase 2). One SQL statement: the sale changes state only
 * if it is still paid (so two cancels cannot both win), the stock taken by its `sale` movements
 * goes back, and each return writes a `cancellation` movement. Without `sale.cancel`, a
 * supervisor PIN.
 *
 * Queries: actor 1, sale 1, statement 1, ticket 1.
 */

const typeDefs = ``;

const definition = `
  posCancelSale(saleId: ID!, reason: String!, supervisorPin: String): PosTicket!
`;

const CANCEL_SQL = `
WITH
s AS (
  UPDATE "PosSale"
  SET "status" = 'cancelled', "cancelledAt" = now(), "cancelReason" = $3::text, "cancelledBy" = $4::text
  WHERE "id" = $1::text AND "company" = $2::text AND "status" = 'paid'
  RETURNING "id", "branch"
),
agg AS (
  SELECT m."variant", -sum(m."quantityMilli")::int AS "q", max(m."unitCostCents") AS "cost"
  FROM "PosStockMovement" m JOIN s ON m."sale" = s."id"
  WHERE m."type" = 'sale'
  GROUP BY m."variant"
),
stock AS (
  UPDATE "PosStock" st
  SET "quantityMilli" = st."quantityMilli" + agg."q", "updatedAt" = now()
  FROM agg, s
  WHERE st."variant" = agg."variant" AND st."branch" = s."branch"
  RETURNING st."variant", st."quantityMilli"
),
movements AS (
  INSERT INTO "PosStockMovement" (
    "id", "company", "type", "quantityMilli", "resultingMilli", "unitCostCents",
    "variant", "branch", "staff", "authorizedBy", "sale", "reason"
  )
  SELECT gen_random_uuid()::text, $2::text, 'cancellation', agg."q", stock."quantityMilli", agg."cost",
    agg."variant", s."branch", $4::text, $5::text, s."id", 'Venta cancelada'
  FROM agg JOIN stock ON stock."variant" = agg."variant" CROSS JOIN s
  RETURNING 1
)
SELECT s."id", (SELECT count(*)::int FROM movements) AS "movements" FROM s
`;

const resolver = {
  posCancelSale: async (
    _root: unknown,
    { saleId, reason, supervisorPin }: { saleId: string; reason: string; supervisorPin?: string | null },
    context: KeystoneContext,
  ): Promise<PosTicket> => {
    const actor = await requirePosActor(context);
    if (!actor.staffId) throw posRuleError("Da de alta tu usuario en Personal para cancelar.", "no_staff");
    await assertPosWritable(context, actor.companyId);
    const cleanReason = (reason ?? "").trim().slice(0, 200);
    if (!cleanReason) throw posRuleError("Escribe el motivo de la cancelación.", "no_reason");

    const prisma = posPrisma(context);
    const sale = unwrap(
      await prisma.posSale.findFirst({
        where: { id: saleId, companyId: actor.companyId },
        select: { id: true, folio: true, status: true, branchId: true, totalCents: true, shift: { select: { status: true } } },
      }),
    ) as any;
    if (!sale) throw posRuleError("No encontramos esa venta.", "no_sale");
    if (sale.branchId) requireBranch(actor, sale.branchId);
    if (sale.status !== "paid") throw posRuleError("Esta venta ya estaba cancelada.", "already_cancelled");
    if (sale.shift?.status !== POS_SHIFT_STATUS.OPEN) {
      throw posRuleError("El turno de esta venta ya se cerró: regístrala como devolución.", "shift_closed");
    }

    const authorizedById = await authorizeAction(
      context,
      actor,
      POS_PERMISSION.SALE_CANCEL,
      supervisorPin,
      "Cancelar una venta necesita el PIN de un gerente.",
    );

    const result = unwrap(
      await prisma.$queryRawUnsafe(CANCEL_SQL, sale.id, actor.companyId, cleanReason, actor.staffId, authorizedById),
    ) as any[];
    if (!result[0]) throw posRuleError("Esta venta ya estaba cancelada.", "already_cancelled");

    void logActivity(context, {
      type: ACTIVITY_EVENT.POS_SALE_CANCELLED,
      summary: `Canceló la venta ${sale.folio} (${sale.totalCents / 100} MXN)`,
      entityType: "PosSale",
      entityId: sale.id,
      metadata: { staffId: actor.staffId, authorizedById },
    });

    const ticket = await loadTicket(prisma, actor.companyId, { id: sale.id });
    if (!ticket) throw posRuleError("No pudimos leer la venta cancelada.", "reload");
    return ticket;
  },
};

export default { typeDefs, definition, resolver };
