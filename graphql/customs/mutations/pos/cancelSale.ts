import type { KeystoneContext } from "@keystone-6/core/types";
import { logPosActivity, mxn } from "../../../../utils/pos/activity";
import { POS_ACTIVITY } from "../../../../models/Pos/constants";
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
 * goes back, and each return writes a `cancellation` movement. If part was sold on credit, the
 * customer's balance goes down by what that sale charged, with a `cancellation` account movement.
 * A loyalty stamp the sale gave is taken back (and the day freed for another visit), a reward it
 * used is given back, with a `void` event on the card. Without `sale.cancel`, a
 * supervisor PIN. A sale charged on the card terminal, or with returns, is not cancelled: its
 * money and stock go back through posReturnSale.
 *
 * Queries: actor 1, sale 1, statement 1, ticket 1.
 */

const typeDefs = ``;

const definition = `
  posCancelSale(saleId: ID!, reason: String!, supervisorPin: String): PosTicket!
`;

const CANCEL_SQL = `
WITH
-- The sale's shift must still be open (FOR SHARE waits for a close in progress and then sees it
-- closed), so a cancellation never changes a cut that was already counted.
lockshift AS (
  SELECT sh."id" FROM "PosShift" sh
  JOIN "PosSale" ps ON ps."shift" = sh."id"
  WHERE ps."id" = $1::text AND ps."company" = $2::text AND sh."status" = 'open'
  FOR SHARE OF sh
),
s AS (
  UPDATE "PosSale"
  SET "status" = 'cancelled', "cancelledAt" = now(), "cancelReason" = $3::text, "cancelledBy" = $4::text
  WHERE "id" = $1::text AND "company" = $2::text AND "status" = 'paid'
    AND "returnedCents" = 0
    AND EXISTS (SELECT 1 FROM lockshift)
  RETURNING "id", "branch", "shift"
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
),
owed AS (
  SELECT cm."customer", sum(cm."amountCents")::int AS "amount"
  FROM "PosCustomerMovement" cm JOIN s ON cm."sale" = s."id"
  WHERE cm."type" = 'sale'
  GROUP BY cm."customer"
),
refund AS (
  UPDATE "PosCustomer" c
  SET "balanceCents" = c."balanceCents" - owed."amount", "updatedAt" = now()
  FROM owed
  WHERE c."id" = owed."customer"
  RETURNING c."id", c."balanceCents", owed."amount"
),
account AS (
  INSERT INTO "PosCustomerMovement" (
    "id", "company", "customer", "type", "amountCents", "resultingBalanceCents",
    "sale", "shift", "branch", "staff", "authorizedBy", "note"
  )
  SELECT gen_random_uuid()::text, $2::text, refund."id", 'cancellation', -refund."amount", refund."balanceCents",
    s."id", s."shift", s."branch", $4::text, $5::text, 'Venta cancelada'
  FROM refund CROSS JOIN s
  RETURNING 1
),
lev AS (
  SELECT e."card",
    sum(CASE WHEN e."type" = 'stamp' THEN 1 ELSE 0 END)::int AS "stamped",
    sum(CASE WHEN e."type" = 'stamp' THEN e."rewardsDelta" ELSE 0 END)::int AS "earned",
    sum(CASE WHEN e."type" = 'redeemed' THEN 1 ELSE 0 END)::int AS "redeemed"
  FROM "PosLoyaltyEvent" e JOIN s ON e."sale" = s."id"
  WHERE e."type" IN ('stamp', 'redeemed')
  GROUP BY e."card"
),
lcard AS (
  UPDATE "PosLoyaltyCard" c
  SET
    "rewardsAvailable" = GREATEST(0, c."rewardsAvailable" + lev."redeemed" - lev."earned"),
    "rewardsRedeemed" = GREATEST(0, c."rewardsRedeemed" - lev."redeemed"),
    -- Undo the stamp. If it completed a card whose reward is still there, the reward goes and
    -- the card comes back one stamp short; if that reward was already used, it stays used.
    "stamps" = CASE
      WHEN lev."stamped" = 0 THEN c."stamps"
      WHEN lev."earned" > 0 AND c."rewardsAvailable" + lev."redeemed" - lev."earned" >= 0 THEN p."stampsRequired" - 1
      WHEN lev."earned" > 0 THEN c."stamps"
      ELSE GREATEST(0, c."stamps" - 1)
    END,
    "lifetimeStamps" = GREATEST(0, c."lifetimeStamps" - lev."stamped"),
    "lastStampDay" = CASE WHEN c."lastStampSale" = s."id" THEN NULL ELSE c."lastStampDay" END,
    "lastStampSale" = CASE WHEN c."lastStampSale" = s."id" THEN NULL ELSE c."lastStampSale" END,
    "updatedAt" = now()
  FROM lev, s, "PosLoyaltyProgram" p
  WHERE c."id" = lev."card" AND p."id" = c."program"
  RETURNING c."id", c."stamps", c."rewardsAvailable", lev."stamped", lev."earned", lev."redeemed"
),
lvoid AS (
  INSERT INTO "PosLoyaltyEvent" (
    "id", "company", "card", "type", "stampsDelta", "rewardsDelta",
    "resultingStamps", "resultingRewards", "sale", "branch", "staff", "note"
  )
  SELECT gen_random_uuid()::text, $2::text, lcard."id", 'void', -lcard."stamped", lcard."redeemed" - lcard."earned",
    lcard."stamps", lcard."rewardsAvailable", s."id", s."branch", $4::text, 'Venta cancelada'
  FROM lcard CROSS JOIN s
  RETURNING 1
)
SELECT s."id", (SELECT count(*)::int FROM movements) AS "movements",
  (SELECT count(*)::int FROM lvoid) AS "loyaltyVoids",
  (SELECT count(*)::int FROM account) AS "accountMovements"
FROM s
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
        select: {
          id: true,
          folio: true,
          status: true,
          branchId: true,
          totalCents: true,
          returnedCents: true,
          shift: { select: { status: true } },
          payments: { where: { provider: { not: null } }, select: { id: true }, take: 1 },
        },
      }),
    ) as any;
    if (!sale) throw posRuleError("No encontramos esa venta.", "no_sale");
    if (sale.branchId) requireBranch(actor, sale.branchId);
    if (sale.status !== "paid") throw posRuleError("Esta venta ya estaba cancelada.", "already_cancelled");
    // Money charged on the terminal only goes back with a refund, and a return already put
    // products back: both are handled by «Devolver», never by cancelling the whole sale.
    if (sale.payments?.length) {
      throw posRuleError("Esta venta se cobró en la terminal Mercado Pago: usa «Devolver productos» para regresar el dinero a la tarjeta.", "card_paid");
    }
    if (sale.returnedCents > 0) throw posRuleError("Esta venta ya tiene devoluciones: devuelve el resto con «Devolver productos».", "has_returns");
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
    if (!result[0]) throw posRuleError("Esta venta ya estaba cancelada o tuvo una devolución hace un momento.", "already_cancelled");

    void logActivity(context, {
      type: ACTIVITY_EVENT.POS_SALE_CANCELLED,
      summary: `Canceló la venta ${sale.folio} (${sale.totalCents / 100} MXN)`,
      entityType: "PosSale",
      entityId: sale.id,
      metadata: { staffId: actor.staffId, authorizedById },
    });
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.SALE_CANCELLED,
      summary: `Canceló la venta ${sale.folio} de ${mxn(sale.totalCents)}: ${cleanReason.slice(0, 120)}`,
      branchId: sale.branchId,
      entityType: "PosSale",
      entityId: sale.id,
      amountCents: sale.totalCents,
      authorizedById,
    });

    const ticket = await loadTicket(prisma, actor.companyId, { id: sale.id });
    if (!ticket) throw posRuleError("No pudimos leer la venta cancelada.", "reload");
    return ticket;
  },
};

export default { typeDefs, definition, resolver };
