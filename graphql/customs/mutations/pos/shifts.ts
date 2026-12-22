import { randomUUID } from "crypto";
import type { KeystoneContext } from "@keystone-6/core/types";
import { logPosActivity, mxn } from "../../../../utils/pos/activity";
import { POS_ACTIVITY } from "../../../../models/Pos/constants";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import { POS_CASH_MOVEMENT_TYPE, POS_SHIFT_STATUS } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { logActivity } from "../../../../utils/activity/logActivity";
import { isUniqueViolation } from "../../../../utils/store/orders";
import {
  authorizeAction,
  requireBranch,
  requirePosActor,
  requirePosPermission,
  type PosActor,
} from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { buildShiftSummary, computeShiftNumbers, loadShift } from "../../../../utils/pos/shifts";
import { reconcileOnRead } from "../../../../utils/pos/servicePayments";
import { reconcileCardChargesOnRead } from "../../../../utils/pos/cardPayments";

/**
 * Shifts and cash.
 *
 * - posOpenShift: opens a shift on a register with the opening cash. One open shift per register
 *   (`PosShift.openKey` is unique).
 * - posCashMovement: cash in or out of the drawer. Without `cash.move`, a supervisor PIN.
 * - posCloseShift (Z cut): the cashier types what they counted; the server works out the
 *   expected cash and the difference. With a blind cut the answer does not show them.
 *
 * Queries: open 2; cash movement 2; close 1 + 3 grouped + 1 update.
 */

const typeDefs = `
  type PosOpenShiftResult {
    shiftId: ID!
    openedAt: String!
    alreadyOpen: Boolean!
  }

  type PosCashMovementResult {
    id: ID!
    type: String!
    amountCents: Int!
  }
`;

const definition = `
  posOpenShift(registerId: ID!, openingCashCents: Int!): PosOpenShiftResult!
  posCashMovement(shiftId: ID!, type: String!, amountCents: Int!, reason: String!, supervisorPin: String): PosCashMovementResult!
  posCloseShift(shiftId: ID!, countedCashCents: Int!, note: String): PosShiftSummary!
`;

const MAX_CASH_CENTS = 100_000_000; // $1,000,000

function requireStaff(actor: PosActor): string {
  if (!actor.staffId) throw posRuleError("Da de alta tu usuario en Personal para abrir caja.", "no_staff");
  return actor.staffId;
}

const CASH_MOVEMENT_SQL = `
WITH lockshift AS (
  SELECT "id" FROM "PosShift"
  WHERE "id" = $3::text AND "company" = $2::text AND "status" = 'open'
  FOR SHARE
)
INSERT INTO "PosCashMovement" ("id", "company", "shift", "type", "amountCents", "reason", "staff", "authorizedBy")
SELECT $1::text, $2::text, $3::text, $4::text, $5::int, $6::text, $7::text, $8::text
FROM lockshift
RETURNING "id", "type", "amountCents"
`;

const resolver = {
  posOpenShift: async (
    _root: unknown,
    { registerId, openingCashCents }: { registerId: string; openingCashCents: number },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SHIFT_MANAGE, "Tu rol no puede abrir caja.");
    const staffId = requireStaff(actor);
    await assertPosWritable(context, actor.companyId);
    if (!Number.isInteger(openingCashCents) || openingCashCents < 0 || openingCashCents > MAX_CASH_CENTS) {
      throw posRuleError("Fondo inicial no válido.", "bad_amount");
    }
    const prisma = posPrisma(context);
    const register = unwrap(
      await prisma.posRegister.findFirst({
        where: { id: registerId, companyId: actor.companyId, isActive: true },
        select: { id: true, branchId: true },
      }),
    ) as { id: string; branchId: string | null } | null;
    if (!register?.branchId) throw posRuleError("Esta caja no existe o está desactivada.", "no_register");
    requireBranch(actor, register.branchId);

    const created = await prisma.posShift.create({
      data: {
        company: { connect: { id: actor.companyId } },
        branch: { connect: { id: register.branchId } },
        register: { connect: { id: register.id } },
        staff: { connect: { id: staffId } },
        status: POS_SHIFT_STATUS.OPEN,
        openKey: register.id,
        openingCashCents,
      },
      select: { id: true, openedAt: true },
    });
    if (created instanceof Error) {
      if (!isUniqueViolation(created)) throw created;
      const open = unwrap(
        await prisma.posShift.findFirst({
          where: { openKey: register.id },
          select: { id: true, openedAt: true, staffId: true },
        }),
      ) as { id: string; openedAt: Date; staffId: string | null } | null;
      if (!open) throw posRuleError("No pudimos abrir el turno. Intenta de nuevo.", "race");
      if (open.staffId !== staffId && !actor.permissions.has(POS_PERMISSION.SHIFT_MANAGE_ANY)) {
        throw posRuleError("Esta caja ya tiene un turno abierto de otra persona. Pide que lo cierre.", "open_by_other");
      }
      return { shiftId: open.id, openedAt: open.openedAt.toISOString(), alreadyOpen: true };
    }
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.SHIFT_OPENED,
      summary: `Abrió turno con ${mxn(openingCashCents)} de fondo`,
      branchId: register.branchId,
      registerId: register.id,
      entityType: "PosShift",
      entityId: created.id,
      amountCents: openingCashCents,
    });
    return { shiftId: created.id, openedAt: created.openedAt.toISOString(), alreadyOpen: false };
  },

  posCashMovement: async (
    _root: unknown,
    args: { shiftId: string; type: string; amountCents: number; reason: string; supervisorPin?: string | null },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SHIFT_MANAGE, "Tu rol no maneja efectivo.");
    const staffId = requireStaff(actor);
    await assertPosWritable(context, actor.companyId);
    if (args.type !== POS_CASH_MOVEMENT_TYPE.IN && args.type !== POS_CASH_MOVEMENT_TYPE.OUT) {
      throw posRuleError("Tipo de movimiento no válido.", "bad_type");
    }
    if (!Number.isInteger(args.amountCents) || args.amountCents <= 0 || args.amountCents > MAX_CASH_CENTS) {
      throw posRuleError("Monto no válido.", "bad_amount");
    }
    const reason = (args.reason ?? "").trim().slice(0, 200);
    if (!reason) throw posRuleError("Escribe el motivo del movimiento.", "no_reason");

    const prisma = posPrisma(context);
    const shift = await loadShift(prisma, actor.companyId, args.shiftId);
    if (shift.status !== POS_SHIFT_STATUS.OPEN) throw posRuleError("El turno ya está cerrado.", "shift_closed");
    if (shift.staffId !== staffId && !actor.permissions.has(POS_PERMISSION.SHIFT_MANAGE_ANY)) {
      throw posRuleError("Este turno es de otra persona.", "not_your_shift");
    }
    const authorizedById = await authorizeAction(
      context,
      actor,
      POS_PERMISSION.CASH_MOVE,
      args.supervisorPin,
      "Las entradas y salidas de efectivo necesitan el PIN de un gerente.",
    );

    // Inserted only while the shift is open: FOR SHARE waits for a close in progress, so cash never
    // moves in a shift whose cut was already counted.
    const inserted = unwrap(
      await prisma.$queryRawUnsafe(
        CASH_MOVEMENT_SQL,
        randomUUID(),
        actor.companyId,
        shift.id,
        args.type,
        args.amountCents,
        reason,
        staffId,
        authorizedById,
      ),
    ) as Array<{ id: string; type: string; amountCents: number }>;
    const row = inserted[0];
    if (!row) throw posRuleError("El turno ya está cerrado.", "shift_closed");

    void logActivity(context, {
      type: ACTIVITY_EVENT.POS_CASH_MOVED,
      summary: `${args.type === POS_CASH_MOVEMENT_TYPE.IN ? "Entrada" : "Salida"} de efectivo de ${args.amountCents / 100} MXN`,
      entityType: "PosCashMovement",
      entityId: row.id,
      metadata: { shiftId: shift.id, staffId, authorizedById },
    });
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.CASH_MOVED,
      summary: `${args.type === POS_CASH_MOVEMENT_TYPE.IN ? "Metió" : "Sacó"} ${mxn(args.amountCents)} de la caja: ${args.reason.trim().slice(0, 120)}`,
      branchId: shift.branchId,
      registerId: shift.registerId,
      entityType: "PosCashMovement",
      entityId: row.id,
      amountCents: args.type === POS_CASH_MOVEMENT_TYPE.IN ? args.amountCents : -args.amountCents,
      authorizedById,
    });
    return row;
  },

  posCloseShift: async (
    _root: unknown,
    { shiftId, countedCashCents, note }: { shiftId: string; countedCashCents: number; note?: string | null },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SHIFT_MANAGE, "Tu rol no puede cerrar caja.");
    const staffId = requireStaff(actor);
    await assertPosWritable(context, actor.companyId);
    if (!Number.isInteger(countedCashCents) || countedCashCents < 0 || countedCashCents > MAX_CASH_CENTS) {
      throw posRuleError("Efectivo contado no válido.", "bad_amount");
    }
    const prisma = posPrisma(context);
    const shift = await loadShift(prisma, actor.companyId, shiftId);
    if (shift.status !== POS_SHIFT_STATUS.OPEN) throw posRuleError("Este turno ya se cerró.", "shift_closed");
    if (shift.staffId !== staffId && !actor.permissions.has(POS_PERMISSION.SHIFT_MANAGE_ANY)) {
      throw posRuleError("Solo quien abrió el turno o un gerente puede cerrarlo.", "not_your_shift");
    }

    // Every service payment of this shift still waiting for an answer is asked about now (not
    // inside the transaction: the provider may take seconds). One still without answer blocks below.
    await reconcileOnRead(context, actor.companyId, { shiftId: shift.id, force: true });
    // Same for card charges at the terminal: an approved one saves its sale now, into this cut.
    await reconcileCardChargesOnRead(context, actor.companyId, { shiftId: shift.id, force: true, take: 5 });

    // The cut is counted holding the shift row (FOR UPDATE): a sale, cancellation, cash movement
    // or abono in flight finishes first and is counted; one that comes later sees the shift
    // closed and is refused (they take FOR SHARE). If two people close at once, only one wins.
    const closedAt = new Date();
    const closed = (await prisma.$transaction(
      async (tx: any) => {
        // unwrap: errors come back as values, and one unnoticed here would report a cut never saved.
        const locked = unwrap(await tx.$queryRawUnsafe(
          `SELECT "id" FROM "PosShift" WHERE "id" = $1::text AND "company" = $2::text AND "status" = 'open' FOR UPDATE`,
          shift.id,
          actor.companyId,
        )) as Array<{ id: string }>;
        if (!locked.length) return null;
        const numbers = await computeShiftNumbers(tx, shift.id, shift.openingCashCents);
        if (numbers.services.pendingCount > 0) {
          throw posRuleError(
            numbers.services.pendingCount === 1
              ? "Hay un pago de servicio esperando respuesta de la compañía. Espera a que se confirme para cerrar el turno."
              : `Hay ${numbers.services.pendingCount} pagos de servicio esperando respuesta de la compañía. Espera a que se confirmen para cerrar el turno.`,
            "services_pending",
          );
        }
        if (numbers.cardPendingCount > 0) {
          throw posRuleError(
            "Hay un cobro con tarjeta esperando en la terminal. Termínalo o cancélalo para cerrar el turno.",
            "card_pending",
          );
        }
        const differenceCents = countedCashCents - numbers.expectedCashCents;
        unwrap(await tx.posShift.update({
          where: { id: shift.id },
          data: {
            status: POS_SHIFT_STATUS.CLOSED,
            openKey: null,
            closedAt,
            closedById: staffId,
            expectedCashCents: numbers.expectedCashCents,
            countedCashCents,
            differenceCents,
            closingNote: (note ?? "").trim().slice(0, 500),
          },
        }));
        return { numbers, differenceCents };
      },
      { timeout: 20_000, maxWait: 20_000 },
    )) as { numbers: Awaited<ReturnType<typeof computeShiftNumbers>>; differenceCents: number } | null;
    if (!closed) throw posRuleError("Este turno ya se cerró.", "shift_closed");
    const { numbers, differenceCents } = closed;

    void logActivity(context, {
      type: ACTIVITY_EVENT.POS_SHIFT_CLOSED,
      summary: `Corte Z: diferencia de ${differenceCents / 100} MXN`,
      entityType: "PosShift",
      entityId: shift.id,
      metadata: { staffId, salesCount: numbers.salesCount, differenceCents },
    });
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.SHIFT_CLOSED,
      summary:
        differenceCents === 0
          ? `Cerró turno: el efectivo cuadró (${mxn(countedCashCents)})`
          : `Cerró turno con ${differenceCents < 0 ? "faltante" : "sobrante"} de ${mxn(Math.abs(differenceCents))} (contó ${mxn(countedCashCents)}, esperado ${mxn(numbers.expectedCashCents)})`,
      branchId: shift.branchId,
      registerId: shift.registerId,
      entityType: "PosShift",
      entityId: shift.id,
      amountCents: differenceCents,
      metadata: { salesCount: numbers.salesCount, expectedCashCents: numbers.expectedCashCents, countedCashCents },
    });

    return buildShiftSummary(
      actor,
      { ...shift, status: POS_SHIFT_STATUS.CLOSED, closedAt, countedCashCents, differenceCents, expectedCashCents: numbers.expectedCashCents },
      numbers,
    );
  },
};

export default { typeDefs, definition, resolver };
