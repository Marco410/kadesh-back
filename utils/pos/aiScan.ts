import { randomUUID } from "crypto";
import { POS_AI_SCAN_KIND, POS_AI_SCAN_MAX_LINES, POS_PRODUCT_TYPE } from "../../models/Pos/constants";
import { normalizeSearchText } from "../helpers/normalizeSearchText";
import { stockForVariants } from "./catalog";
import { unwrap } from "./errors";

/**
 * Kadesh AI reading photos for the POS: what it is asked, how its answer is read, and how each
 * line it found is matched against the business's catalog. See graphql/customs/mutations/pos/aiScan.ts.
 */

export type AiScanKind = (typeof POS_AI_SCAN_KIND)[keyof typeof POS_AI_SCAN_KIND];

/** One proposed line, as it is stored in `PosAiScan.lines` and shown for review. */
export type AiScanLine = {
  id: string;
  /** As the AI read it (name + presentation). */
  name: string;
  brand: string | null;
  barcode: string | null;
  quantityMilli: number;
  unit: "pz" | "kg" | "l";
  /** From a receipt: price paid per unit, and the line's total. */
  unitCostCents: number | null;
  lineTotalCents: number | null;
  /** The AI was not sure (blurry, cut off). */
  uncertain: boolean;
  /** Best catalog match, if any. */
  match: {
    variantId: string;
    name: string;
    priceCents: number;
    costCents: number;
    /** Stock in the branch when the photo was read (shelf). */
    stockMilli: number | null;
    /** How the match was found. */
    by: "barcode" | "name";
  } | null;
  /** Set when the scan is applied: whether this line was part of it, and what it became. */
  applied?: boolean | null;
  result?: {
    variantId: string;
    name: string;
    quantityMilli: number;
    unitCostCents: number | null;
    created: boolean;
  } | null;
};

export type AiScanReading = {
  lines: AiScanLine[];
  supplier: string | null;
  folio: string | null;
  date: string | null;
  totalCents: number | null;
  note: string | null;
};

const JSON_SHAPE = `{
  "items": [
    {
      "name": "nombre del producto con su presentación, p. ej. Coca-Cola 600 ml",
      "brand": "marca o null",
      "barcode": "código de barras si se lee completo, o null",
      "quantity": 0,
      "unit": "pz | kg | l",
      "unitCost": null,
      "lineTotal": null,
      "uncertain": false
    }
  ],
  "supplier": null,
  "folio": null,
  "date": null,
  "total": null,
  "note": null
}`;

const SHELF_PROMPT = `Eres el asistente de inventario de una tienda pequeña en México (abarrotes, papelería, farmacia, etc.).
Recibes UNA foto de un estante, anaquel, refrigerador o mostrador. Haz la lista de los productos que se ven y cuántas piezas hay de cada uno.
Reglas:
- Un renglón por producto distinto (misma marca, nombre y presentación). Si hay varias piezas iguales, súmalas en "quantity".
- Cuenta solo lo que se ve; si una fila se pierde hacia atrás, cuenta lo visible y pon "uncertain": true.
- "name": marca, producto y presentación como se leen en la etiqueta (p. ej. "Sabritas Original 45 g"). No inventes presentaciones.
- "unit": "pz" para piezas; "kg" o "l" solo si es producto a granel.
- "unitCost" y "lineTotal" van en null (un estante no trae precios de compra).
- Si no hay productos o la foto no se entiende, devuelve "items": [] y explica en "note".
- "note" va en una o dos frases cortas (máximo 250 caracteres).
- Máximo ${POS_AI_SCAN_MAX_LINES} renglones.
Responde SOLO con un objeto JSON con esta forma, sin texto antes ni después:
${JSON_SHAPE}`;

const RECEIPT_PROMPT = `Eres el asistente de compras de una tienda pequeña en México.
Recibes UNA foto de un ticket, nota o factura de un proveedor (lo que la tienda compró para revender).
Haz la lista de los productos comprados.
Reglas:
- Un renglón por partida del ticket. "quantity" es lo que se compró, en piezas (si dice "caja de 12", pon 12 piezas y el costo por pieza).
- "unitCost": precio pagado por pieza (o por kg/l), en pesos, con decimales y CON IVA incluido. "lineTotal": importe de la partida en pesos, también con IVA.
- Si el documento trae los precios sin IVA y lo suma al final (subtotal, IVA, total), agrega a cada partida el IVA que le toca según el documento; las partidas con tasa 0 o exentas quedan igual. Si no queda claro qué partidas llevan IVA, deja su precio como viene y márcalas con "uncertain": true.
- "name": producto y presentación como vienen; expande abreviaturas obvias (p. ej. "COCA 600" → "Coca-Cola 600 ml") solo si es claro.
- "supplier": nombre del proveedor; "folio": número del ticket o factura; "date": fecha en formato AAAA-MM-DD; "total": total del ticket en pesos.
- Si algo no se lee bien, pon tu mejor lectura con "uncertain": true. No inventes partidas.
- Si no es un ticket de compra o no se entiende, devuelve "items": [] y explica en "note".
- "note" va en una o dos frases cortas (máximo 250 caracteres).
- Máximo ${POS_AI_SCAN_MAX_LINES} renglones.
Responde SOLO con un objeto JSON con esta forma, sin texto antes ni después:
${JSON_SHAPE}`;

export function scanPrompt(kind: AiScanKind): { system: string; user: string } {
  return kind === POS_AI_SCAN_KIND.RECEIPT
    ? { system: RECEIPT_PROMPT, user: "Lee el ticket de compra de la foto." }
    : { system: SHELF_PROMPT, user: "Lee el estante de la foto." };
}

const text = (value: unknown, max: number): string | null => {
  if (value == null) return null;
  const t = String(value).replace(/\s+/g, " ").trim().slice(0, max);
  return t && t.toLowerCase() !== "null" ? t : null;
};

/** Pesos (number or "$1,234.50") to cents; null when it is not a sane amount. */
function pesosToCents(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return null;
  return Math.round(n * 100);
}

/**
 * The AI's answer as lines. Tolerates text around the JSON. Lines without a name or a quantity
 * are dropped; quantities are rounded to whole pieces unless the unit is kg or l.
 */
export function parseScanAnswer(answer: string): Omit<AiScanReading, "lines"> & { lines: Array<Omit<AiScanLine, "match">> } {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  let data: any = null;
  if (start >= 0 && end > start) {
    try {
      data = JSON.parse(answer.slice(start, end + 1));
    } catch {
      data = null;
    }
  }
  const items: any[] = Array.isArray(data?.items) ? data.items.slice(0, POS_AI_SCAN_MAX_LINES) : [];
  const lines: Array<Omit<AiScanLine, "match">> = [];
  for (const item of items) {
    const name = text(item?.name, 160);
    const quantity = Number(item?.quantity);
    if (!name || !Number.isFinite(quantity) || quantity <= 0 || quantity > 100_000) continue;
    const unit = item?.unit === "kg" || item?.unit === "l" ? item.unit : "pz";
    const quantityMilli = unit === "pz" ? Math.max(1, Math.round(quantity)) * 1000 : Math.round(quantity * 1000);
    const barcode = text(item?.barcode, 32);
    lines.push({
      id: randomUUID(),
      name,
      brand: text(item?.brand, 80),
      barcode: barcode && /^\d{6,14}$/.test(barcode) ? barcode : null,
      quantityMilli,
      unit,
      unitCostCents: pesosToCents(item?.unitCost),
      lineTotalCents: pesosToCents(item?.lineTotal),
      uncertain: item?.uncertain === true,
    });
  }
  const date = text(data?.date, 10);
  return {
    lines,
    supplier: text(data?.supplier, 120),
    folio: text(data?.folio, 60),
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    totalCents: pesosToCents(data?.total),
    note: text(data?.note, 500),
  };
}

const STOP_WORDS = new Set(["de", "la", "el", "con", "sin", "para", "por", "del", "los", "las", "y", "en", "pz", "pza", "pzas"]);

function words(value: string): string[] {
  return normalizeSearchText(value)
    .replace(/[^a-z0-9 ]/g, " ")
    .split(" ")
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

/** Share of the line's words found in the product's name (0–1), with sizes like "600" weighing double. */
function similarity(lineWords: string[], productWords: Set<string>): number {
  if (!lineWords.length) return 0;
  let hit = 0;
  let total = 0;
  for (const w of lineWords) {
    const weight = /\d/.test(w) ? 2 : 1;
    total += weight;
    if (productWords.has(w)) hit += weight;
  }
  return hit / total;
}

const NAME_MATCH_MIN = 0.6;
const CANDIDATES_TAKE = 500;

/**
 * Finds each line in the catalog: by barcode first (one query), then by name (one query for all
 * the lines, at most 500 candidates, scored here). Shelf scans also bring the branch's stock.
 * Queries: 2–3 whatever the number of lines.
 */
export async function matchScanLines(
  prisma: any,
  companyId: string,
  branchId: string,
  kind: AiScanKind,
  lines: Array<Omit<AiScanLine, "match">>,
): Promise<AiScanLine[]> {
  const select = { id: true, title: true, priceCents: true, costCents: true, product: { select: { name: true } } };
  const codes = [...new Set(lines.map((l) => l.barcode).filter((c): c is string => !!c))];
  const tokens = [...new Set(lines.flatMap((l) => words(l.name).filter((w) => w.length >= 4 && !/^\d+$/.test(w))))].slice(0, 60);

  const [byCode, byName] = await Promise.all([
    codes.length
      ? prisma.posBarcode.findMany({
          where: { companyId, code: { in: codes }, variant: { isActive: true } },
          select: { code: true, variant: { select } },
        })
      : [],
    tokens.length
      ? prisma.posVariant.findMany({
          where: { companyId, isActive: true, product: { isActive: true, OR: tokens.map((t) => ({ nameSearch: { contains: t } })) } },
          select,
          take: CANDIDATES_TAKE,
        })
      : [],
  ]);
  type Variant = { id: string; title: string | null; priceCents: number; costCents: number; product: { name: string } };
  const label = (v: Variant) => [v.product.name, v.title].filter(Boolean).join(" ");
  const codeToVariant = new Map<string, Variant>((unwrap(byCode) as any[]).map((b) => [b.code, b.variant]));
  const candidates = (unwrap(byName) as Variant[]).map((v) => ({ v, words: new Set(words(label(v))) }));

  const matched = lines.map((line) => {
    const byBarcode = line.barcode ? codeToVariant.get(line.barcode) : undefined;
    if (byBarcode) return { line, variant: byBarcode, by: "barcode" as const };
    const lineWords = words([line.brand, line.name].filter(Boolean).join(" "));
    let best: { v: Variant; score: number } | null = null;
    for (const c of candidates) {
      const score = similarity(lineWords, c.words);
      if (score >= NAME_MATCH_MIN && (!best || score > best.score)) best = { v: c.v, score };
    }
    return { line, variant: best?.v ?? null, by: "name" as const };
  });

  const ids = [...new Set(matched.map((m) => m.variant?.id).filter((id): id is string => !!id))];
  const stock = kind === POS_AI_SCAN_KIND.SHELF ? await stockForVariants(prisma, companyId, branchId, ids) : new Map();

  return matched.map(({ line, variant, by }) => ({
    ...line,
    match: variant
      ? {
          variantId: variant.id,
          name: label(variant),
          priceCents: variant.priceCents,
          costCents: variant.costCents,
          stockMilli: kind === POS_AI_SCAN_KIND.SHELF ? stock.get(variant.id)?.quantityMilli ?? 0 : null,
          by,
        }
      : null,
  }));
}

/** A product to create while applying a scan. */
export type NewScanProduct = {
  name: string;
  priceCents: number;
  costCents: number;
  barcode: string | null;
  unit: "pz" | "kg" | "l";
};

/**
 * Creates products (one variant each) for the lines the owner marked as new. A barcode that
 * already exists points to that product instead of creating a twin. Returns the variant id of
 * each input, in order. Queries: 1 lookup + up to 3 inserts.
 */
export async function createScanProducts(prisma: any, companyId: string, items: NewScanProduct[]): Promise<string[]> {
  if (!items.length) return [];
  const codes = [...new Set(items.map((i) => i.barcode).filter((c): c is string => !!c))];
  const existing = codes.length
    ? (unwrap(await prisma.posBarcode.findMany({ where: { companyId, code: { in: codes } }, select: { code: true, variantId: true } })) as Array<{
        code: string;
        variantId: string;
      }>)
    : [];
  const codeToVariant = new Map(existing.map((b) => [b.code, b.variantId]));
  const products: any[] = [];
  const variants: any[] = [];
  const barcodes: any[] = [];
  const ids = items.map((item) => {
    const known = item.barcode ? codeToVariant.get(item.barcode) : undefined;
    if (known) return known;
    const productId = randomUUID();
    const variantId = randomUUID();
    const bulk = item.unit !== "pz";
    products.push({
      id: productId,
      companyId,
      name: item.name,
      nameSearch: normalizeSearchText(item.name),
      type: bulk ? POS_PRODUCT_TYPE.BULK : POS_PRODUCT_TYPE.PIECE,
      unit: item.unit,
      // Created from a photo: the owner should glance at it in the catalog.
      needsReview: true,
    });
    variants.push({ id: variantId, companyId, productId, priceCents: item.priceCents, costCents: item.costCents });
    if (item.barcode) {
      barcodes.push({ id: randomUUID(), companyId, variantId, code: item.barcode });
      codeToVariant.set(item.barcode, variantId);
    }
    return variantId;
  });
  if (products.length) {
    unwrap(await prisma.posProduct.createMany({ data: products }));
    unwrap(await prisma.posVariant.createMany({ data: variants }));
    if (barcodes.length) unwrap(await prisma.posBarcode.createMany({ data: barcodes, skipDuplicates: true }));
  }
  return ids;
}

export const POS_AI_SCAN_TYPEDEFS = `
  type PosAiScanMatch {
    variantId: ID!
    name: String!
    priceCents: Int!
    costCents: Int
    stockMilli: Int
    by: String!
  }

  type PosAiScanLine {
    id: ID!
    name: String!
    brand: String
    barcode: String
    quantityMilli: Int!
    unit: String!
    unitCostCents: Int
    lineTotalCents: Int
    uncertain: Boolean!
    match: PosAiScanMatch
    "Once applied: whether this line was part of it (null while in review)."
    applied: Boolean
    "Once applied: the product it went to, with the quantity and cost used."
    result: PosAiScanLineResult
  }

  type PosAiScanLineResult {
    variantId: ID!
    name: String!
    quantityMilli: Int!
    unitCostCents: Int
    created: Boolean!
  }

  type PosAiScanInfo {
    id: ID!
    kind: String!
    status: String!
    branchId: ID
    staffName: String
    lines: [PosAiScanLine!]!
    lineCount: Int!
    supplier: String
    folio: String
    receiptDate: String
    receiptTotalCents: Int
    aiNote: String
    creditsCharged: Int!
    createdAt: String!
    appliedAt: String
  }
`;

export const AI_SCAN_SELECT = {
  id: true,
  kind: true,
  status: true,
  branchId: true,
  staff: { select: { displayName: true } },
  lines: true,
  lineCount: true,
  supplier: true,
  folio: true,
  receiptDate: true,
  receiptTotalCents: true,
  aiNote: true,
  creditsCharged: true,
  createdAt: true,
  appliedAt: true,
} as const;

/** A scan row as the API returns it. Costs are hidden from roles without `cost.view`. */
export function toAiScan(row: any, canSeeCost: boolean, withLines = true) {
  const lines = (Array.isArray(row.lines) ? row.lines : []) as AiScanLine[];
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    branchId: row.branchId ?? null,
    staffName: row.staff?.displayName ?? null,
    lines: withLines
      ? lines.map((l) => ({
          ...l,
          applied: l.applied ?? null,
          result: l.result ? { ...l.result, unitCostCents: canSeeCost ? l.result.unitCostCents : null } : null,
          unitCostCents: canSeeCost ? l.unitCostCents : null,
          lineTotalCents: canSeeCost ? l.lineTotalCents : null,
          match: l.match ? { ...l.match, costCents: canSeeCost ? l.match.costCents : null } : null,
        }))
      : [],
    lineCount: row.lineCount ?? lines.length,
    supplier: row.supplier || null,
    folio: row.folio || null,
    receiptDate: row.receiptDate || null,
    receiptTotalCents: canSeeCost ? row.receiptTotalCents ?? null : null,
    aiNote: row.aiNote || null,
    creditsCharged: row.creditsCharged ?? 0,
    createdAt: new Date(row.createdAt).toISOString(),
    appliedAt: row.appliedAt ? new Date(row.appliedAt).toISOString() : null,
  };
}
