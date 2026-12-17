import type { KeystoneContext } from "@keystone-6/core/types";
import { counted, logPosActivity, mxn } from "../../../../utils/pos/activity";
import { POS_ACTIVITY } from "../../../../models/Pos/constants";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import {
  POS_ADJUST_MAX_LINES,
  POS_ADJUSTMENT_REASON_LABELS,
  POS_ADJUSTMENT_REASONS,
  POS_INCOMING_REASONS,
  POS_PRODUCT_TYPE,
  POS_QTY_SCALE,
  POS_STOCK_MOVEMENT_TYPE,
  type PosAdjustmentReason,
} from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { logActivity } from "../../../../utils/activity/logActivity";
import { requireBranch, requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { applyStockChange } from "../../../../utils/pos/stock";

/**
 * posAdjustStock: stock adjustments and counts with a reason (merma, robo, conteo…), up to
 * `POS_ADJUST_MAX_LINES` lines per call. Never edits `PosStock` by hand: utils/pos/stock.ts
 * writes the movement and the new quantity in one statement.
 *
 * Queries: actor 1, branch + variants 2 (parallel), statement 1.
 */

const typeDefs = `
  input PosStockAdjustLineInput {
    variantId: ID!
    "Thousandths. SET: what was counted. ADD: what to add (negative takes away)."
    valueMilli: Int!
  }

  type PosStockAdjustResultLine {
    variantId: ID!
    deltaMilli: Int!
    resultingMilli: Int!
  }

  type PosStockAdjustResult {
    changed: Int!
    lines: [PosStockAdjustResultLine!]!
  }
`;

const definition = `
  posAdjustStock(branchId: ID!, mode: String!, reason: String!, note: String, lines: [PosStockAdjustLineInput!]!): PosStockAdjustResult!
`;

const resolver = {
  posAdjustStock: async (
    _root: unknown,
    args: { branchId: string; mode: string; reason: string; note?: string | null; lines: Array<{ variantId: string; valueMilli: number }> },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.STOCK_EDIT, "Tu rol no puede ajustar inventario.");
    await assertPosWritable(context, actor.companyId);
    requireBranch(actor, args.branchId);
    if (args.mode !== "set" && args.mode !== "add") throw posRuleError("Modo de ajuste no válido.", "bad_mode");
    if (!(POS_ADJUSTMENT_REASONS as readonly string[]).includes(args.reason)) throw posRuleError("Motivo no válido.", "bad_reason");
    const reasonLabel = POS_ADJUSTMENT_REASON_LABELS[args.reason as PosAdjustmentReason];
    if (!args.lines.length) throw posRuleError("Agrega al menos un producto.", "empty");
    if (args.lines.length > POS_ADJUST_MAX_LINES) {
      throw posRuleError(`Hasta ${POS_ADJUST_MAX_LINES} productos por ajuste.`, "too_many_lines");
    }
    for (const line of args.lines) {
      if (!Number.isInteger(line.valueMilli) || Math.abs(line.valueMilli) > 1_000_000_000) {
        throw posRuleError("Hay una cantidad no válida.", "bad_quantity");
      }
      if (args.mode === "set" && line.valueMilli < 0) throw posRuleError("Un conteo no puede ser negativo.", "bad_quantity");
      if (line.valueMilli < 0 && POS_INCOMING_REASONS.includes(args.reason)) {
        throw posRuleError(`El motivo «${reasonLabel}» solo suma existencia.`, "bad_quantity");
      }
    }

    const prisma = posPrisma(context);
    const variantIds = [...new Set(args.lines.map((l) => l.variantId))];
    const [branch, variants] = await Promise.all([
      prisma.posBranch.findFirst({ where: { id: args.branchId, companyId: actor.companyId }, select: { id: true } }),
      prisma.posVariant.findMany({
        where: { id: { in: variantIds }, companyId: actor.companyId },
        select: { id: true, costCents: true, product: { select: { type: true, name: true } } },
      }),
    ]);
    if (!unwrap(branch)) throw posRuleError("No encontramos esa sucursal.", "no_branch");
    const byId = new Map<string, any>((unwrap(variants) as any[]).map((v) => [v.id, v]));
    for (const line of args.lines) {
      const variant = byId.get(line.variantId);
      if (!variant) throw posRuleError("Un producto del ajuste no existe.", "no_variant");
      if (variant.product?.type === POS_PRODUCT_TYPE.SERVICE) {
        throw posRuleError(`«${variant.product.name}» es un servicio: no lleva existencia.`, "service");
      }
      if (variant.product?.type !== POS_PRODUCT_TYPE.BULK && line.valueMilli % POS_QTY_SCALE !== 0) {
        throw posRuleError(`«${variant.product?.name}» se cuenta por pieza: usa cantidades enteras.`, "fraction");
      }
    }

    const changed = await applyStockChange(prisma, {
      companyId: actor.companyId,
      branchId: args.branchId,
      mode: args.mode,
      type: POS_STOCK_MOVEMENT_TYPE.ADJUSTMENT,
      reason: args.reason,
      note: (args.note ?? "").trim().slice(0, 300),
      staffId: actor.staffId,
      // A count ("set") or the initial stock turns "sin contar" into a real stock.
      markCounted: args.mode === "set" || args.reason === "initial",
      lines: args.lines.map((l) => ({ variantId: l.variantId, valueMilli: l.valueMilli, unitCostCents: byId.get(l.variantId)?.costCents ?? 0 })),
    });

    if (changed.length) {
      void logActivity(context, {
        type: ACTIVITY_EVENT.POS_STOCK_ADJUSTED,
        summary: `Ajuste de inventario (${reasonLabel}): ${counted(changed.length, "producto", "productos")}`,
        entityType: "PosBranch",
        entityId: args.branchId,
        metadata: { mode: args.mode, reason: args.reason, lines: changed.length, staffId: actor.staffId },
      });
      const first = byId.get(changed[0].variant)?.product?.name ?? "";
      logPosActivity(context, actor, {
        action: POS_ACTIVITY.STOCK_ADJUSTED,
        summary: `${args.mode === "set" ? "Contó" : "Ajustó"} inventario (${reasonLabel}): ${changed.length === 1 ? `«${first}»` : `${changed.length} productos`}`,
        branchId: args.branchId,
        entityType: "PosBranch",
        entityId: args.branchId,
        metadata: {
          mode: args.mode,
          reason: args.reason,
          lines: changed.slice(0, 20).map((c) => ({ name: byId.get(c.variant)?.product?.name ?? "", deltaMilli: c.deltaMilli, resultingMilli: c.resultingMilli })),
        },
      });
    }
    return {
      changed: changed.length,
      lines: changed.map((c) => ({ variantId: c.variant, deltaMilli: c.deltaMilli, resultingMilli: c.resultingMilli })),
    };
  },
};

export default { typeDefs, definition, resolver };
