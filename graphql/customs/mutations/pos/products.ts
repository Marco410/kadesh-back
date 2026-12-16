import { randomUUID } from "crypto";
import type { KeystoneContext } from "@keystone-6/core/types";
import { logPosActivity, mxn } from "../../../../utils/pos/activity";
import { POS_ACTIVITY } from "../../../../models/Pos/constants";
import {
  POS_DEFAULT_TAX_BPS,
  POS_IMPORT_MAX_ROWS,
  POS_PRODUCT_TYPE,
  POS_PRODUCT_TYPE_OPTIONS,
  POS_STOCK_MOVEMENT_TYPE,
  POS_UNIT_OPTIONS,
} from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { normalizeSearchText } from "../../../../utils/helpers/normalizeSearchText";
import { isUniqueViolation } from "../../../../utils/store/orders";
import { requireBranch, requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { applyStockChange } from "../../../../utils/pos/stock";
import { stockForVariants, toCatalogItem, VARIANT_CATALOG_SELECT } from "../../../../utils/pos/catalog";

/**
 * Catalog writes that the generated API makes awkward.
 *
 * - posSaveProduct: create or edit a product with its variants and barcodes in one call. A
 *   variant left out of an edit is deactivated (never deleted: past sales point at it).
 * - posImportProducts: up to `POS_IMPORT_MAX_ROWS` rows from a CSV/Excel (the front splits the
 *   file). A row matches an existing variant by SKU or barcode and updates its price and cost;
 *   otherwise it creates the product. Initial stock goes through the kárdex (`initial`).
 *
 * - posQuickAddProduct: at the counter, a code that is not in the catalog is added with just a
 *   name and a price, without stopping the sale. Anyone who can sell can do it; the product is
 *   marked `needsReview` so the owner completes category, cost and stock later. Its stock starts
 *   "sin contar", so it sells right away.
 *
 * Queries: save ~4–8 (one per variant written); import ~8 per batch, whatever its size;
 * quick add 3–4.
 */

const typeDefs = `
  input PosVariantInput {
    id: ID
    title: String
    sku: String
    priceCents: Int!
    costCents: Int
    barcodes: [String!]
    isActive: Boolean
  }

  input PosProductInput {
    id: ID
    name: String!
    description: String
    type: String
    unit: String
    taxBps: Int
    iepsBps: Int
    satProductKey: String
    satUnitKey: String
    sellWithoutStock: Boolean
    categoryId: ID
    brandId: ID
    isActive: Boolean
    variants: [PosVariantInput!]!
  }

  type PosSaveProductResult {
    productId: ID!
    variantIds: [ID!]!
  }

  input PosImportRowInput {
    name: String!
    sku: String
    barcode: String
    priceCents: Int!
    costCents: Int
    category: String
    brand: String
    unit: String
    type: String
    taxBps: Int
    "Initial stock in thousandths (only for new products)."
    stockMilli: Int
    minMilli: Int
  }

  type PosImportError {
    row: Int!
    message: String!
  }

  type PosImportResult {
    created: Int!
    updated: Int!
    skipped: Int!
    errors: [PosImportError!]!
  }
`;

const definition = `
  posQuickAddProduct(branchId: ID!, name: String!, priceCents: Int!, barcode: String, type: String, unit: String): PosCatalogItem!
  posSaveProduct(input: PosProductInput!): PosSaveProductResult!
  posImportProducts(branchId: ID!, rows: [PosImportRowInput!]!): PosImportResult!
`;

const TYPES = new Set<string>(POS_PRODUCT_TYPE_OPTIONS.map((o) => o.value));
const UNITS = new Set<string>(POS_UNIT_OPTIONS.map((o) => o.value));
const MAX_PRICE = 100_000_000;

type VariantInput = {
  id?: string | null;
  title?: string | null;
  sku?: string | null;
  priceCents: number;
  costCents?: number | null;
  barcodes?: string[] | null;
  isActive?: boolean | null;
};

type ProductInput = {
  id?: string | null;
  name: string;
  description?: string | null;
  type?: string | null;
  unit?: string | null;
  taxBps?: number | null;
  iepsBps?: number | null;
  satProductKey?: string | null;
  satUnitKey?: string | null;
  sellWithoutStock?: boolean | null;
  categoryId?: string | null;
  brandId?: string | null;
  isActive?: boolean | null;
  variants: VariantInput[];
};

function cleanCode(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  return v ? v.slice(0, 64) : null;
}

function checkMoney(value: number | null | undefined, label: string): void {
  if (value == null) return;
  if (!Number.isInteger(value) || value < 0 || value > MAX_PRICE) throw posRuleError(`${label} no válido.`, "bad_money");
}

function checkBps(value: number | null | undefined, label: string): void {
  if (value == null) return;
  if (!Number.isInteger(value) || value < 0 || value > 10_000) throw posRuleError(`${label} no válido.`, "bad_tax");
}

function connectOrNull(id: string | null | undefined, isUpdate: boolean) {
  if (id) return { connect: { id } };
  return isUpdate ? { disconnect: true } : undefined;
}

const resolver = {
  posQuickAddProduct: async (
    _root: unknown,
    args: { branchId: string; name: string; priceCents: number; barcode?: string | null; type?: string | null; unit?: string | null },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    if (!actor.permissions.has(POS_PERMISSION.SALE_CREATE) && !actor.permissions.has(POS_PERMISSION.CATALOG_EDIT)) {
      throw posRuleError("Tu rol no puede dar de alta productos.", "forbidden");
    }
    await assertPosWritable(context, actor.companyId);
    requireBranch(actor, args.branchId);
    const name = (args.name ?? "").trim().slice(0, 160);
    if (!name) throw posRuleError("Escribe el nombre del producto.", "no_name");
    checkMoney(args.priceCents, "Precio");
    if (args.type && !TYPES.has(args.type)) throw posRuleError("Tipo de producto no válido.", "bad_type");
    if (args.unit && !UNITS.has(args.unit)) throw posRuleError("Unidad no válida.", "bad_unit");
    const code = cleanCode(args.barcode);
    const prisma = posPrisma(context);
    const companyId = actor.companyId;
    const canSeeCost = actor.permissions.has(POS_PERMISSION.COST_VIEW);

    const existingByCode = async () => {
      if (!code) return null;
      const found = unwrap(
        await prisma.posBarcode.findUnique({
          where: { companyId_code: { companyId, code } },
          select: { variant: { select: VARIANT_CATALOG_SELECT } },
        }),
      ) as { variant: any } | null;
      if (!found?.variant) return null;
      const stock = await stockForVariants(prisma, companyId, args.branchId, [found.variant.id]);
      return toCatalogItem(found.variant, stock.get(found.variant.id), canSeeCost);
    };
    // Someone else added it a moment ago (two registers, same new product).
    const already = await existingByCode();
    if (already) return already;

    const type = args.type || POS_PRODUCT_TYPE.PIECE;
    const variantId = randomUUID();
    const created = await prisma.posProduct.create({
      data: {
        company: { connect: { id: companyId } },
        name,
        nameSearch: normalizeSearchText(name),
        type,
        unit: args.unit || (type === POS_PRODUCT_TYPE.BULK ? "kg" : type === POS_PRODUCT_TYPE.SERVICE ? "serv" : "pz"),
        taxBps: POS_DEFAULT_TAX_BPS,
        needsReview: true,
        variants: {
          create: [
            {
              id: variantId,
              company: { connect: { id: companyId } },
              priceCents: args.priceCents,
              ...(code ? { barcodes: { create: [{ code, company: { connect: { id: companyId } } }] } } : {}),
            },
          ],
        },
      },
      select: { id: true },
    });
    if (created instanceof Error) {
      if (isUniqueViolation(created)) {
        const raced = await existingByCode();
        if (raced) return raced;
      }
      throw created;
    }
    const variant = unwrap(await prisma.posVariant.findUnique({ where: { id: variantId }, select: VARIANT_CATALOG_SELECT }));
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.PRODUCT_CREATED,
      summary: `Dio de alta «${name}» desde la caja a ${mxn(args.priceCents)}`,
      branchId: args.branchId,
      entityType: "PosProduct",
      entityId: (created as { id: string }).id,
      amountCents: args.priceCents,
    });
    return toCatalogItem(variant, undefined, canSeeCost);
  },

  posSaveProduct: async (_root: unknown, { input }: { input: ProductInput }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.CATALOG_EDIT, "Tu rol no puede editar productos.");
    await assertPosWritable(context, actor.companyId);

    const name = (input.name ?? "").trim().slice(0, 160);
    if (!name) throw posRuleError("Escribe el nombre del producto.", "no_name");
    if (input.type && !TYPES.has(input.type)) throw posRuleError("Tipo de producto no válido.", "bad_type");
    if (input.unit && !UNITS.has(input.unit)) throw posRuleError("Unidad no válida.", "bad_unit");
    checkBps(input.taxBps, "IVA");
    checkBps(input.iepsBps, "IEPS");
    if (!input.variants?.length) throw posRuleError("El producto necesita al menos un precio.", "no_variants");
    if (input.variants.length > 50) throw posRuleError("Hasta 50 variantes por producto.", "too_many_variants");
    const allCodes: string[] = [];
    for (const v of input.variants) {
      checkMoney(v.priceCents, "Precio");
      checkMoney(v.costCents, "Costo");
      for (const code of v.barcodes ?? []) {
        const c = cleanCode(code);
        if (c) allCodes.push(c);
      }
    }
    if (new Set(allCodes).size !== allCodes.length) throw posRuleError("Hay un código de barras repetido.", "dup_barcode");

    const prisma = posPrisma(context);
    const companyId = actor.companyId;
    const isUpdate = !!input.id;

    // Category and brand must be of the same company.
    const [category, brand, existing] = await Promise.all([
      input.categoryId ? prisma.posCategory.findFirst({ where: { id: input.categoryId, companyId }, select: { id: true } }) : null,
      input.brandId ? prisma.posBrand.findFirst({ where: { id: input.brandId, companyId }, select: { id: true } }) : null,
      isUpdate
        ? prisma.posProduct.findFirst({
            where: { id: input.id, companyId },
            select: { id: true, name: true, isActive: true, variants: { select: { id: true, title: true, priceCents: true, costCents: true } } },
          })
        : null,
    ]);
    if (input.categoryId && !unwrap(category)) throw posRuleError("Esa categoría no existe.", "bad_category");
    if (input.brandId && !unwrap(brand)) throw posRuleError("Esa marca no existe.", "bad_brand");
    if (isUpdate && !unwrap(existing)) throw posRuleError("No encontramos ese producto.", "no_product");
    const existingVariantIds = new Set<string>(((unwrap(existing) as any)?.variants ?? []).map((v: { id: string }) => v.id));

    const productData: Record<string, unknown> = {
      name,
      nameSearch: normalizeSearchText(name),
      description: (input.description ?? "").slice(0, 2000),
      ...(input.type ? { type: input.type } : {}),
      ...(input.unit ? { unit: input.unit } : {}),
      taxBps: input.taxBps ?? POS_DEFAULT_TAX_BPS,
      iepsBps: input.iepsBps ?? 0,
      satProductKey: (input.satProductKey ?? "").slice(0, 20),
      satUnitKey: (input.satUnitKey ?? "").slice(0, 10),
      sellWithoutStock: !!input.sellWithoutStock,
      isActive: input.isActive ?? true,
      // Saved from the panel = reviewed (clears the flag of a quick add at the register).
      needsReview: false,
    };
    const categoryRel = connectOrNull(input.categoryId, isUpdate);
    const brandRel = connectOrNull(input.brandId, isUpdate);
    if (categoryRel) productData.category = categoryRel;
    if (brandRel) productData.brand = brandRel;

    try {
      const product = isUpdate
        ? unwrap(await prisma.posProduct.update({ where: { id: input.id }, data: productData, select: { id: true } }))
        : unwrap(
            await prisma.posProduct.create({
              data: { ...productData, company: { connect: { id: companyId } } },
              select: { id: true },
            }),
          );
      const productId = (product as { id: string }).id;

      const variantIds: string[] = [];
      const keep = new Set<string>();
      for (const [index, v] of input.variants.entries()) {
        const data = {
          title: (v.title ?? "").trim().slice(0, 80),
          sku: cleanCode(v.sku),
          priceCents: v.priceCents,
          ...(v.costCents != null && actor.permissions.has(POS_PERMISSION.COST_VIEW) ? { costCents: v.costCents } : {}),
          order: index + 1,
          isActive: v.isActive ?? true,
        };
        const codes = [...new Set((v.barcodes ?? []).map(cleanCode).filter((c): c is string => !!c))];
        let variantId: string;
        if (v.id && existingVariantIds.has(v.id)) {
          variantId = v.id;
          unwrap(
            await prisma.posVariant.update({
              where: { id: v.id },
              data: {
                ...data,
                barcodes: { deleteMany: {}, create: codes.map((code) => ({ code, company: { connect: { id: companyId } } })) },
              },
              select: { id: true },
            }),
          );
        } else {
          const created = unwrap(
            await prisma.posVariant.create({
              data: {
                ...data,
                ...(v.costCents != null ? { costCents: v.costCents } : {}),
                company: { connect: { id: companyId } },
                product: { connect: { id: productId } },
                barcodes: { create: codes.map((code) => ({ code, company: { connect: { id: companyId } } })) },
              },
              select: { id: true },
            }),
          ) as { id: string };
          variantId = created.id;
        }
        keep.add(variantId);
        variantIds.push(variantId);
      }
      const dropped = [...existingVariantIds].filter((id) => !keep.has(id));
      if (dropped.length) {
        unwrap(await prisma.posVariant.updateMany({ where: { id: { in: dropped }, companyId }, data: { isActive: false } }));
      }
      logProductSave(context, actor, productId, name, input, unwrap(existing) as any);
      return { productId, variantIds };
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw posRuleError("Ese SKU o código de barras ya lo tiene otro producto.", "duplicate");
      }
      throw error;
    }
  },

  posImportProducts: async (
    _root: unknown,
    { branchId, rows }: { branchId: string; rows: any[] },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.CATALOG_EDIT, "Tu rol no puede importar productos.");
    await assertPosWritable(context, actor.companyId);
    requireBranch(actor, branchId);
    if (!rows.length) return { created: 0, updated: 0, skipped: 0, errors: [] };
    if (rows.length > POS_IMPORT_MAX_ROWS) throw posRuleError(`Hasta ${POS_IMPORT_MAX_ROWS} filas por lote.`, "too_many_rows");

    const prisma = posPrisma(context);
    const companyId = actor.companyId;
    const branch = unwrap(await prisma.posBranch.findFirst({ where: { id: branchId, companyId }, select: { id: true } }));
    if (!branch) throw posRuleError("No encontramos esa sucursal.", "no_branch");

    const errors: Array<{ row: number; message: string }> = [];
    type Clean = {
      row: number;
      name: string;
      sku: string | null;
      barcode: string | null;
      priceCents: number;
      costCents: number;
      category: string | null;
      brand: string | null;
      unit: string;
      type: string;
      taxBps: number;
      stockMilli: number;
      // The file gave a stock (0 included): that is a count, so the product does not stay "sin contar".
      stockGiven: boolean;
      minMilli: number;
    };
    const clean: Clean[] = [];
    const seenSku = new Set<string>();
    const seenCode = new Set<string>();
    rows.forEach((r, i) => {
      const row = i + 1;
      const name = String(r.name ?? "").trim().slice(0, 160);
      const sku = cleanCode(r.sku);
      const barcode = cleanCode(r.barcode);
      if (!name) return errors.push({ row, message: "Falta el nombre." });
      if (!Number.isInteger(r.priceCents) || r.priceCents < 0 || r.priceCents > MAX_PRICE) return errors.push({ row, message: "Precio no válido." });
      if ((sku && seenSku.has(sku)) || (barcode && seenCode.has(barcode))) return errors.push({ row, message: "SKU o código repetido en el archivo." });
      const type = r.type && TYPES.has(r.type) ? r.type : POS_PRODUCT_TYPE.PIECE;
      if (sku) seenSku.add(sku);
      if (barcode) seenCode.add(barcode);
      clean.push({
        row,
        name,
        sku,
        barcode,
        priceCents: r.priceCents,
        costCents: Number.isInteger(r.costCents) && r.costCents >= 0 ? Math.min(r.costCents, MAX_PRICE) : 0,
        category: String(r.category ?? "").trim().slice(0, 80) || null,
        brand: String(r.brand ?? "").trim().slice(0, 80) || null,
        unit: r.unit && UNITS.has(r.unit) ? r.unit : type === POS_PRODUCT_TYPE.SERVICE ? "serv" : "pz",
        type,
        taxBps: Number.isInteger(r.taxBps) && r.taxBps >= 0 && r.taxBps <= 10_000 ? r.taxBps : POS_DEFAULT_TAX_BPS,
        stockMilli: Number.isInteger(r.stockMilli) && r.stockMilli > 0 && type !== POS_PRODUCT_TYPE.SERVICE ? r.stockMilli : 0,
        stockGiven: Number.isInteger(r.stockMilli) && r.stockMilli >= 0 && type !== POS_PRODUCT_TYPE.SERVICE,
        minMilli: Number.isInteger(r.minMilli) && r.minMilli > 0 ? r.minMilli : 0,
      });
    });

    // Existing variants by SKU or barcode (two queries for the whole batch).
    const skus = clean.map((c) => c.sku).filter((s): s is string => !!s);
    const codes = clean.map((c) => c.barcode).filter((s): s is string => !!s);
    const [bySku, byCode] = await Promise.all([
      skus.length ? prisma.posVariant.findMany({ where: { companyId, sku: { in: skus } }, select: { id: true, sku: true } }) : [],
      codes.length ? prisma.posBarcode.findMany({ where: { companyId, code: { in: codes } }, select: { code: true, variantId: true } }) : [],
    ]);
    const skuToVariant = new Map<string, string>((unwrap(bySku) as any[]).map((v) => [v.sku, v.id]));
    const codeToVariant = new Map<string, string>((unwrap(byCode) as any[]).map((b) => [b.code, b.variantId]));

    const updates: Array<{ id: string; priceCents: number; costCents: number }> = [];
    const toCreate: Clean[] = [];
    for (const c of clean) {
      const existingId = (c.sku && skuToVariant.get(c.sku)) || (c.barcode && codeToVariant.get(c.barcode)) || null;
      if (existingId) updates.push({ id: existingId, priceCents: c.priceCents, costCents: c.costCents });
      else toCreate.push(c);
    }

    // Categories and brands by name: create the missing ones, then read all (4 queries).
    async function namesToIds(model: "posCategory" | "posBrand", names: string[]): Promise<Map<string, string>> {
      const unique = [...new Set(names)];
      if (!unique.length) return new Map();
      const found = unwrap(await prisma[model].findMany({ where: { companyId, name: { in: unique } }, select: { id: true, name: true } })) as any[];
      const have = new Set(found.map((f) => f.name));
      const missing = unique.filter((n) => !have.has(n));
      if (missing.length) {
        const created = missing.map((name) => ({ id: randomUUID(), companyId, name }));
        unwrap(await prisma[model].createMany({ data: created }));
        found.push(...created);
      }
      return new Map(found.map((f) => [f.name, f.id]));
    }
    const [categoryIds, brandIds] = await Promise.all([
      namesToIds("posCategory", toCreate.map((c) => c.category).filter((n): n is string => !!n)),
      namesToIds("posBrand", toCreate.map((c) => c.brand).filter((n): n is string => !!n)),
    ]);

    let created = 0;
    if (toCreate.length) {
      const products: any[] = [];
      const variants: any[] = [];
      const barcodes: any[] = [];
      const stockLines: Array<{ variantId: string; valueMilli: number; unitCostCents: number }> = [];
      // Rows without a kárdex movement: a minimum, or a stock of exactly 0 (counted, nothing to move).
      const minLines: Array<{ variantId: string; minMilli: number; counted: boolean }> = [];
      for (const c of toCreate) {
        const productId = randomUUID();
        const variantId = randomUUID();
        products.push({
          id: productId,
          companyId,
          name: c.name,
          nameSearch: normalizeSearchText(c.name),
          type: c.type,
          unit: c.unit,
          taxBps: c.taxBps,
          categoryId: c.category ? categoryIds.get(c.category) ?? null : null,
          brandId: c.brand ? brandIds.get(c.brand) ?? null : null,
        });
        variants.push({ id: variantId, companyId, productId, sku: c.sku, priceCents: c.priceCents, costCents: c.costCents });
        if (c.barcode) barcodes.push({ id: randomUUID(), companyId, variantId, code: c.barcode });
        if (c.stockMilli > 0) stockLines.push({ variantId, valueMilli: c.stockMilli, unitCostCents: c.costCents });
        const countedZero = c.stockGiven && c.stockMilli === 0;
        if (c.minMilli > 0 || countedZero) minLines.push({ variantId, minMilli: c.minMilli, counted: countedZero });
      }
      unwrap(await prisma.posProduct.createMany({ data: products }));
      unwrap(await prisma.posVariant.createMany({ data: variants }));
      if (barcodes.length) unwrap(await prisma.posBarcode.createMany({ data: barcodes }));
      if (stockLines.length) {
        await applyStockChange(prisma, {
          companyId,
          branchId,
          mode: "add",
          type: POS_STOCK_MOVEMENT_TYPE.INITIAL,
          reason: "import",
          note: "Importación",
          staffId: actor.staffId,
          markCounted: true,
          lines: stockLines,
        });
      }
      if (minLines.length) {
        unwrap(
          await prisma.$executeRawUnsafe(
            `INSERT INTO "PosStock" ("id", "company", "variant", "branch", "quantityMilli", "minMilli", "updatedAt", "countedAt")
             SELECT gen_random_uuid()::text, $1::text, m."variant", $2::text, 0, m."min", now(), CASE WHEN m."counted" THEN now() ELSE NULL END
             FROM jsonb_to_recordset($3::jsonb) AS m("variant" text, "min" int, "counted" boolean)
             ON CONFLICT ("variant", "branch") DO UPDATE SET "minMilli" = EXCLUDED."minMilli"`,
            companyId,
            branchId,
            JSON.stringify(minLines.map((m) => ({ variant: m.variantId, min: m.minMilli, counted: m.counted }))),
          ),
        );
      }
      created = toCreate.length;
    }

    // Price and cost of the matched variants: one statement.
    if (updates.length) {
      unwrap(
        await prisma.$executeRawUnsafe(
          `UPDATE "PosVariant" v SET "priceCents" = u."price", "costCents" = CASE WHEN u."cost" > 0 THEN u."cost" ELSE v."costCents" END, "updatedAt" = now()
           FROM jsonb_to_recordset($1::jsonb) AS u("id" text, "price" int, "cost" int)
           WHERE v."id" = u."id" AND v."company" = $2::text`,
          JSON.stringify(updates.map((u) => ({ id: u.id, price: u.priceCents, cost: u.costCents }))),
          companyId,
        ),
      );
    }

    if (created || updates.length) {
      logPosActivity(context, actor, {
        action: POS_ACTIVITY.PRODUCTS_IMPORTED,
        summary: `Importó productos: ${created} nuevos, ${updates.length} con precio actualizado`,
        branchId,
        metadata: { created, updated: updates.length, skipped: errors.length },
      });
    }
    return { created, updated: updates.length, skipped: errors.length, errors };
  },
};

export default { typeDefs, definition, resolver };

type ExistingProduct = { name: string; isActive: boolean; variants: Array<{ id: string; title: string; priceCents: number; costCents: number }> } | null;

/** A product saved from the panel: price changes go as their own action (what an owner looks for). */
function logProductSave(context: KeystoneContext, actor: Parameters<typeof logPosActivity>[1], productId: string, name: string, input: ProductInput, before: ExistingProduct) {
  if (!before) {
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.PRODUCT_CREATED,
      summary: `Dio de alta «${name}» a ${mxn(input.variants[0]?.priceCents ?? 0)}`,
      entityType: "PosProduct",
      entityId: productId,
    });
    return;
  }
  const old = new Map(before.variants.map((v) => [v.id, v]));
  const prices = input.variants
    .filter((v) => v.id && old.has(v.id) && old.get(v.id)!.priceCents !== v.priceCents)
    .map((v) => {
      const o = old.get(v.id!)!;
      return { title: (v.title ?? o.title ?? "").trim(), from: o.priceCents, to: v.priceCents };
    });
  if (prices.length) {
    const label = (p: { title: string }) => (p.title ? `«${name} ${p.title}»` : `«${name}»`);
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.PRICE_CHANGED,
      summary:
        prices.length === 1
          ? `Cambió el precio de ${label(prices[0])} de ${mxn(prices[0].from)} a ${mxn(prices[0].to)}`
          : `Cambió el precio de ${prices.length} variantes de «${name}»`,
      entityType: "PosProduct",
      entityId: productId,
      metadata: { prices },
    });
  }
  const other = [
    before.name !== name ? `nombre «${before.name}» → «${name}»` : null,
    input.isActive === false && before.isActive ? "lo desactivó" : input.isActive !== false && !before.isActive ? "lo reactivó" : null,
  ].filter(Boolean);
  if (other.length || !prices.length) {
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.PRODUCT_UPDATED,
      summary: other.length ? `Cambió «${name}»: ${other.join(", ")}` : `Editó «${name}»`,
      entityType: "PosProduct",
      entityId: productId,
    });
  }
}
