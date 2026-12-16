import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_MAX_TAKE, POS_SEARCH_MAX_TAKE } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { clampInt } from "../admin/shared";
import { canUseBranch, requirePosActor } from "../../../../utils/pos/actor";
import { assertPosReadable } from "../../../../utils/pos/app";
import {
  catalogSearchWhere,
  stockForVariants,
  toCatalogItem,
  VARIANT_CATALOG_SELECT,
  productImageUrls,
} from "../../../../utils/pos/catalog";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";

/**
 * Catalog reads of the register and the panel, flattened to one row per variant.
 *
 * - posCatalog: search (name without accents, SKU prefix, exact barcode) with pages.
 *   Register: `take` up to 20 with a 300 ms debounce in the front. Panel: up to 100 + total.
 * - posFindByBarcode: exact code from the scanner (unique index per company).
 * - posCatalogVariant: one variant by id, for the register to add a loyalty reward product.
 *
 * Queries: catalog 3 (variants, count, stock), plus 1 exact SKU/barcode lookup on page one; barcode 2 (code + variant, stock); variant 2.
 */

const typeDefs = `
  type PosCatalogPage {
    items: [PosCatalogItem!]!
    total: Int!
  }
`;

const definition = `
  posCatalog(branchId: ID!, q: String, categoryId: ID, includeInactive: Boolean, take: Int, skip: Int): PosCatalogPage!
  posFindByBarcode(branchId: ID!, code: String!): PosCatalogItem
  posCatalogVariant(branchId: ID!, variantId: ID!): PosCatalogItem
`;

const resolver = {
  posCatalog: async (
    _root: unknown,
    args: { branchId: string; q?: string | null; categoryId?: string | null; includeInactive?: boolean | null; take?: number | null; skip?: number | null },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    if (!canUseBranch(actor, args.branchId)) throw posRuleError("No trabajas en esta sucursal.", "branch");
    const take = clampInt(args.take, 1, POS_MAX_TAKE, POS_SEARCH_MAX_TAKE);
    const skip = clampInt(args.skip, 0, 100_000, 0);
    const where: Record<string, any> = catalogSearchWhere(actor.companyId, args.q);
    if (!args.includeInactive) {
      where.isActive = true;
      where.product = { ...(where.product ?? {}), isActive: true };
    }
    if (args.categoryId) where.product = { ...(where.product ?? {}), categoryId: args.categoryId };

    const prisma = posPrisma(context);
    // An exact SKU or barcode goes first on the first page (the list is in name order, so
    // "QA-M-17" would come after "QA-M-171"). One extra indexed lookup, only on page one.
    const raw = (args.q ?? "").trim();
    const exactWhere =
      raw && !skip && raw.length <= 64 && !/\s/.test(raw)
        ? {
            ...where,
            OR: undefined,
            AND: [where.OR ? { OR: where.OR } : {}, { OR: [{ sku: raw }, { sku: raw.toUpperCase() }, { barcodes: { some: { code: raw } } }] }],
          }
        : null;
    const [variants, total, exact] = await Promise.all([
      prisma.posVariant.findMany({
        where,
        select: VARIANT_CATALOG_SELECT,
        orderBy: [{ product: { name: "asc" } }, { order: "asc" }],
        take,
        skip,
      }),
      prisma.posVariant.count({ where }),
      exactWhere ? prisma.posVariant.findFirst({ where: exactWhere, select: VARIANT_CATALOG_SELECT }) : null,
    ]);
    let rows = unwrap(variants) as any[];
    const exactRow = exact ? (unwrap(exact) as any) : null;
    if (exactRow) rows = [exactRow, ...rows.filter((v) => v.id !== exactRow.id)].slice(0, take);
    const stock = await stockForVariants(prisma, actor.companyId, args.branchId, rows.map((v) => v.id));
    const canSeeCost = actor.permissions.has(POS_PERMISSION.COST_VIEW);
    const images = await productImageUrls(context, rows);
    return {
      items: rows.map((v) => toCatalogItem(v, stock.get(v.id), canSeeCost, images.get(v.product?.id) ?? null)),
      total: Number(unwrap(total)),
    };
  },

  posFindByBarcode: async (
    _root: unknown,
    { branchId, code }: { branchId: string; code: string },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    if (!canUseBranch(actor, branchId)) throw posRuleError("No trabajas en esta sucursal.", "branch");
    const clean = (code ?? "").trim();
    if (!clean || clean.length > 64) return null;

    const prisma = posPrisma(context);
    const barcode = unwrap(
      await prisma.posBarcode.findUnique({
        where: { companyId_code: { companyId: actor.companyId, code: clean } },
        select: { variant: { select: VARIANT_CATALOG_SELECT } },
      }),
    ) as { variant: any } | null;
    let variant = barcode?.variant ?? null;
    if (!variant) {
      // Scanners can also read a SKU label.
      variant = unwrap(
        await prisma.posVariant.findUnique({
          where: { companyId_sku: { companyId: actor.companyId, sku: clean } },
          select: VARIANT_CATALOG_SELECT,
        }),
      );
    }
    if (!variant) return null;
    return catalogItem(context, actor, branchId, variant);
  },

  posCatalogVariant: async (
    _root: unknown,
    { branchId, variantId }: { branchId: string; variantId: string },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    if (!canUseBranch(actor, branchId)) throw posRuleError("No trabajas en esta sucursal.", "branch");
    const prisma = posPrisma(context);
    const variant = unwrap(
      await prisma.posVariant.findFirst({ where: { id: variantId, companyId: actor.companyId }, select: VARIANT_CATALOG_SELECT }),
    ) as any;
    if (!variant) return null;
    return catalogItem(context, actor, branchId, variant);
  },
};

/** One variant as a register row: its stock in the branch and its photo. */
async function catalogItem(context: KeystoneContext, actor: { companyId: string; permissions: Set<string> }, branchId: string, variant: any) {
  const prisma = posPrisma(context);
  const [stock, images] = await Promise.all([
    stockForVariants(prisma, actor.companyId, branchId, [variant.id]),
    productImageUrls(context, [variant]),
  ]);
  return toCatalogItem(variant, stock.get(variant.id), actor.permissions.has(POS_PERMISSION.COST_VIEW), images.get(variant.product?.id) ?? null);
}

export default { typeDefs, definition, resolver };
