import type { KeystoneContext } from "@keystone-6/core/types";
import { normalizeSearchText } from "../helpers/normalizeSearchText";
import { POS_PRODUCT_TYPE } from "../../models/Pos/constants";
import { unwrap } from "./errors";
import { resolveVisual } from "./visual";

/**
 * The sellable shape of the catalog: one row per active variant, with what the register needs
 * (price, taxes, unit, stock in the branch). Used by the register search, the barcode lookup
 * and the product list of the panel, always with two queries per page (variants, then the stock
 * of those variants in the branch).
 */

export const POS_CATALOG_TYPEDEFS = `
  type PosCatalogItem {
    variantId: ID!
    productId: ID!
    name: String!
    variantTitle: String!
    sku: String
    barcode: String
    unit: String!
    type: String!
    categoryId: ID
    categoryName: String
    priceCents: Int!
    "Null unless the role has cost.view."
    costCents: Int
    taxBps: Int!
    iepsBps: Int!
    sellWithoutStock: Boolean!
    tracksStock: Boolean!
    "Stock in the branch, in thousandths. Null for services."
    stockMilli: Int
    "False while the stock of this branch was never counted (sin contar)."
    stockCounted: Boolean!
    minMilli: Int
    needsReview: Boolean!
    isActive: Boolean!
    "Signed URL of the product photo; null without one."
    imageUrl: String
    "Icon key shown without a photo: the product's own, its category's or its brand's."
    icon: String
    "Color (#RRGGBB) shown without a photo, resolved like the icon."
    color: String
  }
`;

export type PosCatalogItem = {
  variantId: string;
  productId: string;
  name: string;
  variantTitle: string;
  sku: string | null;
  barcode: string | null;
  unit: string;
  type: string;
  categoryId: string | null;
  categoryName: string | null;
  priceCents: number;
  costCents: number | null;
  taxBps: number;
  iepsBps: number;
  sellWithoutStock: boolean;
  tracksStock: boolean;
  stockMilli: number | null;
  stockCounted: boolean;
  minMilli: number | null;
  needsReview: boolean;
  isActive: boolean;
  imageUrl: string | null;
  icon: string | null;
  color: string | null;
};

export type StockInfo = { quantityMilli: number; minMilli: number | null; counted: boolean };

export const VARIANT_CATALOG_SELECT = {
  id: true,
  title: true,
  sku: true,
  priceCents: true,
  costCents: true,
  isActive: true,
  barcodes: { select: { code: true }, take: 1, orderBy: { createdAt: "asc" } },
  product: {
    select: {
      id: true,
      name: true,
      unit: true,
      type: true,
      taxBps: true,
      iepsBps: true,
      sellWithoutStock: true,
      needsReview: true,
      isActive: true,
      image_id: true,
      image_extension: true,
      icon: true,
      color: true,
      category: { select: { id: true, name: true, icon: true, color: true } },
      brand: { select: { icon: true, color: true } },
    },
  },
} as const;

export function tracksStock(type: string | null | undefined): boolean {
  return type !== POS_PRODUCT_TYPE.SERVICE;
}

/** `where` for a text search: product name (no accents), SKU prefix or exact barcode. */
export function catalogSearchWhere(companyId: string, q: string | null | undefined): Record<string, unknown> {
  const raw = (q ?? "").trim();
  const base: Record<string, unknown> = { companyId };
  if (!raw) return base;
  const normalized = normalizeSearchText(raw);
  return {
    ...base,
    OR: [
      { product: { nameSearch: { contains: normalized } } },
      { sku: { startsWith: raw, mode: "insensitive" } },
      { barcodes: { some: { code: raw } } },
    ],
  };
}

export async function stockForVariants(
  prisma: any,
  companyId: string,
  branchId: string,
  variantIds: string[],
): Promise<Map<string, StockInfo>> {
  const map = new Map<string, StockInfo>();
  if (!variantIds.length) return map;
  const rows = unwrap(
    await prisma.posStock.findMany({
      where: { companyId, branchId, variantId: { in: variantIds } },
      select: { variantId: true, quantityMilli: true, minMilli: true, countedAt: true },
    }),
  ) as Array<{ variantId: string; quantityMilli: number; minMilli: number | null; countedAt: Date | null }>;
  for (const row of rows) {
    map.set(row.variantId, { quantityMilli: row.quantityMilli, minMilli: row.minMilli, counted: !!row.countedAt });
  }
  return map;
}

/**
 * Signed URLs of the product photos of these variants, by product id. Signing is computed here,
 * without a request to storage. A product without a photo is left out.
 */
export async function productImageUrls(context: KeystoneContext, variants: any[]): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  const images = context.images("s3_pos");
  await Promise.all(
    variants.map(async (variant) => {
      const product = variant?.product;
      if (!product?.id || !product.image_id || urls.has(product.id)) return;
      try {
        urls.set(product.id, await images.getUrl(product.image_id, (product.image_extension || "jpg") as "jpg" | "png" | "webp"));
      } catch (error) {
        console.error("[pos] could not sign product image:", product.id, error);
      }
    }),
  );
  return urls;
}

export function toCatalogItem(
  variant: any,
  stock: StockInfo | undefined,
  canSeeCost: boolean,
  imageUrl: string | null = null,
): PosCatalogItem {
  const product = variant.product ?? {};
  const stocked = tracksStock(product.type);
  return {
    variantId: variant.id,
    productId: product.id,
    name: product.name ?? "",
    variantTitle: variant.title ?? "",
    sku: variant.sku ?? null,
    barcode: variant.barcodes?.[0]?.code ?? null,
    unit: product.unit ?? "pz",
    type: product.type ?? POS_PRODUCT_TYPE.PIECE,
    categoryId: product.category?.id ?? null,
    categoryName: product.category?.name ?? null,
    priceCents: variant.priceCents ?? 0,
    costCents: canSeeCost ? variant.costCents ?? 0 : null,
    taxBps: product.taxBps ?? 0,
    iepsBps: product.iepsBps ?? 0,
    sellWithoutStock: !!product.sellWithoutStock,
    tracksStock: stocked,
    stockMilli: stocked ? stock?.quantityMilli ?? 0 : null,
    stockCounted: stocked ? !!stock?.counted : true,
    minMilli: stocked ? stock?.minMilli ?? 0 : null,
    needsReview: !!product.needsReview,
    isActive: !!variant.isActive && !!product.isActive,
    imageUrl,
    ...resolveVisual(product, product.category, product.brand),
  };
}
