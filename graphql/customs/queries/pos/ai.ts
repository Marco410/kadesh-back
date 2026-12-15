import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_AI_SCAN_CREDITS, POS_AI_SCAN_STATUS, POS_MAX_TAKE } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { clampInt } from "../admin/shared";
import { requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { listPosCreditPacks, posCreditBalance } from "../../../../utils/pos/aiCredits";
import { AI_SCAN_SELECT, toAiScan } from "../../../../utils/pos/aiScan";
import { assertPosReadable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { requireBillingAdmin } from "./billing";

/**
 * Kadesh AI in the POS, read side.
 *
 * - posAiCredits: balance, what the POS includes and the packages on sale. Anyone who can scan
 *   (stock.edit) sees the balance; it is read when opening "Escanear con IA" or "Plan y pago".
 *   Queries: 2–3 (period, packages), plus the month's POS credits the first time.
 * - posAiCreditMovements: the company's credit ledger, 20 per page. Owner only. 2 queries.
 * - posAiScanHistory: the scans, newest first, without their lines. 2 queries.
 * - posAiScanReview: one scan with its lines, to review it. 1 query.
 */

const typeDefs = `
  type PosAiCreditMovement {
    id: ID!
    type: String!
    referenceType: String
    amount: Int!
    balanceAfter: Int
    notes: String
    createdAt: String!
  }

  type PosAiCreditMovementPage {
    items: [PosAiCreditMovement!]!
    total: Int!
  }

  type PosAiScanPage {
    items: [PosAiScanInfo!]!
    total: Int!
  }
`;

const definition = `
  posAiCredits: PosAiCredits!
  posAiCreditMovements(take: Int, skip: Int): PosAiCreditMovementPage!
  posAiScanHistory(status: String, take: Int, skip: Int): PosAiScanPage!
  posAiScanReview(scanId: ID!): PosAiScanInfo
`;

const STATUSES = new Set<string>(Object.values(POS_AI_SCAN_STATUS));

const resolver = {
  posAiCredits: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    // The owner has every permission, so this covers "Plan y pago" too.
    requirePosPermission(actor, POS_PERMISSION.STOCK_EDIT, "Tu rol no usa Kadesh IA.");
    const [balance, packs] = await Promise.all([posCreditBalance(context, actor.companyId), listPosCreditPacks(context)]);
    return { ...balance, scanCredits: POS_AI_SCAN_CREDITS, packs };
  },

  posAiCreditMovements: async (_root: unknown, args: { take?: number | null; skip?: number | null }, context: KeystoneContext) => {
    const { companyId } = await requireBillingAdmin(context);
    const take = clampInt(args.take, 1, 50, 20);
    const skip = clampInt(args.skip, 0, 100_000, 0);
    const prisma = posPrisma(context);
    const [rows, total] = await Promise.all([
      prisma.saasCompanyCreditLedger.findMany({
        where: { companyId },
        orderBy: { createdAt: "desc" },
        take,
        skip,
        select: { id: true, type: true, referenceType: true, amount: true, balanceAfter: true, notes: true, createdAt: true },
      }),
      prisma.saasCompanyCreditLedger.count({ where: { companyId } }),
    ]);
    return {
      items: (unwrap(rows) as any[]).map((r) => ({ ...r, createdAt: new Date(r.createdAt ?? Date.now()).toISOString() })),
      total: Number(unwrap(total)),
    };
  },

  posAiScanHistory: async (
    _root: unknown,
    args: { status?: string | null; take?: number | null; skip?: number | null },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.STOCK_EDIT, "Tu rol no puede cambiar el inventario.");
    await assertPosReadable(context, actor.companyId);
    const take = clampInt(args.take, 1, POS_MAX_TAKE, 20);
    const skip = clampInt(args.skip, 0, 100_000, 0);
    const where: Record<string, unknown> = { companyId: actor.companyId };
    if (args.status && STATUSES.has(args.status)) where.status = args.status;
    const prisma = posPrisma(context);
    const { lines: _lines, ...listSelect } = AI_SCAN_SELECT;
    const [rows, total] = await Promise.all([
      prisma.posAiScan.findMany({ where, orderBy: { createdAt: "desc" }, take, skip, select: listSelect }),
      prisma.posAiScan.count({ where }),
    ]);
    const canSeeCost = actor.permissions.has(POS_PERMISSION.COST_VIEW);
    return { items: (unwrap(rows) as any[]).map((r) => toAiScan(r, canSeeCost, false)), total: Number(unwrap(total)) };
  },

  posAiScanReview: async (_root: unknown, { scanId }: { scanId: string }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.STOCK_EDIT, "Tu rol no puede cambiar el inventario.");
    await assertPosReadable(context, actor.companyId);
    const row = unwrap(
      await posPrisma(context).posAiScan.findFirst({ where: { id: scanId, companyId: actor.companyId }, select: AI_SCAN_SELECT }),
    );
    if (!row) throw posRuleError("No encontramos ese escaneo.", "no_scan");
    return toAiScan(row, actor.permissions.has(POS_PERMISSION.COST_VIEW));
  },
};

export default { typeDefs, definition, resolver };
