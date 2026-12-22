import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_QUICK_KEYS_MAX, POS_QUICK_KEYS_TOP_DAYS, POS_QUICK_KEYS_TOP_TTL_MS, POS_SALE_STATUS } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { canUseBranch, requirePosActor } from "../../../../utils/pos/actor";
import { assertPosReadable } from "../../../../utils/pos/app";
import { productImageUrls, stockForVariants, toCatalogItem, VARIANT_CATALOG_SELECT } from "../../../../utils/pos/catalog";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";

/**
 * posQuickKeys: the tiles of the register under the search box. First the products the branch
 * pinned (`PosBranch.quickKeys`, in their order), then its best sellers of the last 30 days to
 * fill up to 24. Works from the first sale with nothing set up.
 *
 * Asked once when the register opens (cache-first in the front). Queries: branch 1, best sellers
 * 1 (an aggregate over the branch's sales of 30 days on the (branch, createdAt) index, LIMIT 48,
 * kept 10 minutes in memory per branch), variants 1, stock 1. At most 24 rows come back.
 */

const typeDefs = `
  type PosQuickKeys {
    "Pinned by the branch, in order."
    pinned: [PosCatalogItem!]!
    "Best sellers of the branch that are not pinned, filling up to 24 tiles."
    top: [PosCatalogItem!]!
  }
`;

const definition = `
  posQuickKeys(branchId: ID!): PosQuickKeys!
`;

// Best-seller ids per branch. Bounded: the oldest entry goes when it is full.
const TOP_CACHE_MAX = 500;
const topCache = new Map<string, { at: number; ids: string[] }>();

async function topVariantIds(prisma: any, companyId: string, branchId: string): Promise<string[]> {
  const hit = topCache.get(branchId);
  if (hit && Date.now() - hit.at < POS_QUICK_KEYS_TOP_TTL_MS) return hit.ids;
  const since = new Date(Date.now() - POS_QUICK_KEYS_TOP_DAYS * 24 * 60 * 60 * 1000);
  const rows = unwrap(
    await prisma.$queryRawUnsafe(
      `SELECT i."variant" AS "variantId"
       FROM "PosSaleItem" i JOIN "PosSale" s ON s."id" = i."sale"
       WHERE s."company" = $1::text AND s."branch" = $2::text AND s."status" = $3::text AND s."createdAt" >= $4 AND i."variant" IS NOT NULL
       GROUP BY 1 ORDER BY COUNT(DISTINCT s."id") DESC, SUM(i."lineTotalCents") DESC LIMIT ${POS_QUICK_KEYS_MAX * 2}`,
      companyId,
      branchId,
      POS_SALE_STATUS.PAID,
      since,
    ),
  ) as Array<{ variantId: string }>;
  const ids = rows.map((r) => r.variantId);
  if (topCache.size >= TOP_CACHE_MAX) topCache.delete(topCache.keys().next().value as string);
  topCache.set(branchId, { at: Date.now(), ids });
  return ids;
}

/** Pinned ids as stored: strings only, no repeats, at most the cap. */
export function cleanQuickKeyIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= 64))].slice(0, POS_QUICK_KEYS_MAX);
}

/** The tiles of a branch: pinned first, then best sellers. Shared with posSaveQuickKeys's answer. */
export async function readQuickKeys(context: KeystoneContext, actor: { companyId: string; permissions: Set<string> }, branchId: string) {
  const prisma = posPrisma(context);
  const branch = unwrap(
    await prisma.posBranch.findFirst({ where: { id: branchId, companyId: actor.companyId }, select: { quickKeys: true } }),
  ) as { quickKeys: unknown } | null;
  if (!branch) throw posRuleError("No encontramos esa sucursal.", "no_branch");
  const pinnedIds = cleanQuickKeyIds(branch.quickKeys);
  const topIds = (await topVariantIds(prisma, actor.companyId, branchId)).filter((id) => !pinnedIds.includes(id));
  const wanted = [...pinnedIds, ...topIds];
  if (!wanted.length) return { pinned: [], top: [] };

  const variants = unwrap(
    await prisma.posVariant.findMany({
      where: { id: { in: wanted }, companyId: actor.companyId, isActive: true, product: { isActive: true } },
      select: VARIANT_CATALOG_SELECT,
    }),
  ) as any[];
  const byId = new Map(variants.map((v) => [v.id, v]));
  const pinnedRows = pinnedIds.map((id) => byId.get(id)).filter(Boolean);
  const topRows = topIds
    .map((id) => byId.get(id))
    .filter(Boolean)
    .slice(0, Math.max(0, POS_QUICK_KEYS_MAX - pinnedRows.length));
  const rows = [...pinnedRows, ...topRows];
  const [stock, images] = await Promise.all([
    stockForVariants(prisma, actor.companyId, branchId, rows.map((v) => v.id)),
    productImageUrls(context, rows),
  ]);
  const canSeeCost = actor.permissions.has(POS_PERMISSION.COST_VIEW);
  const item = (v: any) => toCatalogItem(v, stock.get(v.id), canSeeCost, images.get(v.product?.id) ?? null);
  return { pinned: pinnedRows.map(item), top: topRows.map(item) };
}

const resolver = {
  posQuickKeys: async (_root: unknown, { branchId }: { branchId: string }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    if (!canUseBranch(actor, branchId)) throw posRuleError("No trabajas en esta sucursal.", "branch");
    return readQuickKeys(context, actor, branchId);
  },
};

export default { typeDefs, definition, resolver };
