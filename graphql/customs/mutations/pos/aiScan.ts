import type { KeystoneContext } from "@keystone-6/core/types";
import { counted, logPosActivity } from "../../../../utils/pos/activity";
import { POS_ACTIVITY } from "../../../../models/Pos/constants";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import {
  POS_AI_SCAN_CREDITS,
  POS_AI_SCAN_KIND,
  POS_AI_SCAN_MAX_BYTES,
  POS_AI_SCAN_MAX_LINES,
  POS_AI_SCAN_STATUS,
  POS_AI_SCAN_TIMEOUT_MS,
  POS_AI_SCANS_PER_DAY,
  POS_AI_SCAN_ATTEMPTS_PER_DAY,
  POS_AI_SCAN_ATTEMPTS_PER_MINUTE,
  POS_AI_SCAN_MODEL,
  POS_STOCK_MOVEMENT_TYPE,
} from "../../../../models/Pos/constants";
import { createRateLimiter } from "../../../../utils/security/rateLimit";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { COMPANY_CREDIT_LEDGER_TYPE } from "../../../../models/Saas/SaasCompanyCreditLedger/constants";
import { logActivity } from "../../../../utils/activity/logActivity";
import { callCompanyAi } from "../../../../utils/ai";
import { AI_BILLING_MODE, AI_FEATURE } from "../../../../utils/ai/constants";
import {
  AiInsufficientCreditsError,
  AiPlatformNotConfiguredError,
  AiProviderError,
  AiRateLimitError,
} from "../../../../utils/ai/errors";
import { requireBranch, requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import {
  AI_SCAN_SELECT,
  createScanProducts,
  matchScanLines,
  parseScanAnswer,
  scanPrompt,
  toAiScan,
  type AiScanKind,
  type AiScanLine,
  type NewScanProduct,
} from "../../../../utils/pos/aiScan";
import { assertPosWritable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { applyStockChange } from "../../../../utils/pos/stock";
import { imageExtension, readCapped, type FileUpload } from "../../../../utils/pos/upload";
import { consumeCompanyCredits } from "../../../../utils/saas/companyCredits";

/**
 * Kadesh AI reads a photo for the POS and proposes lines; nothing changes until they are applied.
 *
 * - posAiScanPhoto(branchId, kind, image): a shelf ("what is there to register") or a supplier
 *   receipt ("what came in"). The photo is read in memory (4 MB cap) and never stored. It costs
 *   POS_AI_SCAN_CREDITS, charged only when the AI found at least one line. 40 readings a day per
 *   business; attempts (empty and failed ones too) are counted before the AI call: one at a time
 *   per business, 5 a minute, 60 a day. Runs on POS_AI_SCAN_MODEL. Queries: ~9 plus the AI call
 *   (company, credits, rate limit, daily count, branch, catalog match 2–3, insert, charge).
 * - posApplyAiScan(scanId, lines): what the owner kept after reviewing. Creates the new products,
 *   then writes the stock in one statement per kind of movement: a shelf counts ("set", the rows
 *   become counted), a receipt adds ("purchase") and can update the cost. Applied once: the scan
 *   is claimed before writing. Queries: ~6 whatever the number of lines (at most 100).
 * - posDiscardAiScan(scanId).
 */

const typeDefs = `
  input PosAiScanNewProductInput {
    name: String!
    priceCents: Int!
    barcode: String
    unit: String
  }

  input PosAiScanApplyLineInput {
    lineId: ID
    "An existing product; leave it out and send newProduct to create one."
    variantId: ID
    newProduct: PosAiScanNewProductInput
    quantityMilli: Int!
    "Price paid per unit (receipts)."
    unitCostCents: Int
    "Receipts: also save unitCostCents as the product's cost."
    updateCost: Boolean
  }

  type PosAiScanApplyResult {
    scan: PosAiScanInfo!
    created: Int!
    stocked: Int!
    costsUpdated: Int!
  }
`;

const definition = `
  posAiScanPhoto(branchId: ID!, kind: String!, image: Upload!): PosAiScanInfo!
  posApplyAiScan(scanId: ID!, lines: [PosAiScanApplyLineInput!]!): PosAiScanApplyResult!
  posDiscardAiScan(scanId: ID!): PosAiScanInfo!
`;

const KINDS = new Set<string>(Object.values(POS_AI_SCAN_KIND));
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PRICE = 100_000_000;
const MAX_QTY_MILLI = 100_000_000;

const MEDIA_TYPE = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" } as const;

/** The provider refused the key or its account (no balance, billing, permissions): retrying won't help. */
function isProviderAccountError(error: unknown): boolean {
  if (!(error instanceof AiProviderError)) return false;
  if (error.status === 401 || error.status === 402 || error.status === 403) return true;
  return /depleted|billing|api key/i.test(error.message);
}

/** What the person sees when the AI could not do it. Nothing is charged in any of these. */
function aiErrorMessage(error: unknown): string {
  if (error instanceof AiInsufficientCreditsError) {
    return `Leer una foto cuesta ${POS_AI_SCAN_CREDITS} créditos y no te alcanzan. Compra un paquete en Plan y pago.`;
  }
  if (error instanceof AiPlatformNotConfiguredError || isProviderAccountError(error)) {
    return "Kadesh IA no está disponible por ahora. Intenta más tarde.";
  }
  if (error instanceof AiRateLimitError) return "Kadesh IA está muy ocupada. Espera un minuto e intenta de nuevo.";
  if ((error as Error)?.name === "TimeoutError" || (error as Error)?.name === "AbortError") {
    return "La foto tardó demasiado en leerse. Intenta de nuevo, de preferencia con buena luz.";
  }
  return "No pudimos leer la foto. Intenta de nuevo.";
}

type ApplyLine = {
  lineId?: string | null;
  variantId?: string | null;
  newProduct?: { name: string; priceCents: number; barcode?: string | null; unit?: string | null } | null;
  quantityMilli: number;
  unitCostCents?: number | null;
  updateCost?: boolean | null;
};

const scanAttemptsPerMinute = createRateLimiter(POS_AI_SCAN_ATTEMPTS_PER_MINUTE);
const scanAttemptsPerDay = createRateLimiter(POS_AI_SCAN_ATTEMPTS_PER_DAY);
/** Businesses with a photo being read right now: one at a time each. */
const scanning = new Set<string>();

const resolver = {
  posAiScanPhoto: async (
    _root: unknown,
    args: { branchId: string; kind: string; image: Promise<FileUpload> },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.STOCK_EDIT, "Tu rol no puede cambiar el inventario.");
    await assertPosWritable(context, actor.companyId);
    requireBranch(actor, args.branchId);
    if (!KINDS.has(args.kind)) throw posRuleError("Tipo de foto no válido.", "bad_kind");
    const kind = args.kind as AiScanKind;
    const prisma = posPrisma(context);
    const companyId = actor.companyId;

    const [today, branch] = await Promise.all([
      prisma.posAiScan.count({ where: { companyId, createdAt: { gte: new Date(Date.now() - DAY_MS) } } }),
      prisma.posBranch.findFirst({ where: { id: args.branchId, companyId, isActive: true }, select: { id: true } }),
    ]);
    if (!unwrap(branch)) throw posRuleError("Esa sucursal no existe.", "no_branch");
    if (Number(unwrap(today)) >= POS_AI_SCANS_PER_DAY) {
      throw posRuleError(`Ya se leyeron ${POS_AI_SCANS_PER_DAY} fotos en las últimas 24 horas. Intenta mañana.`, "scan_limit");
    }
    // Every attempt counts before the AI is called: empty or failed readings cost tokens too, and
    // requests sent at once must not all pass the checks above.
    if (scanning.has(companyId)) throw posRuleError("Ya se está leyendo una foto. Espera a que termine.", "scan_busy");
    const key = `co:${companyId}`;
    for (const limiter of [scanAttemptsPerMinute, scanAttemptsPerDay]) {
      const state = limiter.peek(key);
      if (!state.ok) throw posRuleError(`Demasiadas fotos seguidas. Espera ${state.retryAfterSec} s.`, "scan_limit");
    }
    scanAttemptsPerMinute.hit(key);
    scanAttemptsPerDay.hit(key);
    scanning.add(companyId);
    try {
      return await scanPhoto(context, actor, args, kind);
    } finally {
      scanning.delete(companyId);
    }
  },

  posApplyAiScan: async (
    _root: unknown,
    { scanId, lines }: { scanId: string; lines: ApplyLine[] },
    context: KeystoneContext,
  ) => {
    return applyScan(context, scanId, lines);
  },
};

async function scanPhoto(
  context: KeystoneContext,
  actor: Awaited<ReturnType<typeof requirePosActor>>,
  args: { branchId: string; kind: string; image: Promise<FileUpload> },
  kind: AiScanKind,
) {
  const prisma = posPrisma(context);
  const companyId = actor.companyId;
  const upload = await args.image;
  if (!upload) throw posRuleError("Falta la foto.", "no_image");
  const buffer = await readCapped(upload, POS_AI_SCAN_MAX_BYTES, "La foto pesa más de 4 MB. Tómala de nuevo o usa una más ligera.");
  const extension = imageExtension(buffer);

  const prompt = scanPrompt(kind);
  let answer: string;
  let managed = true;
  try {
    const result = await callCompanyAi({
      context,
      companyId,
      feature: kind === POS_AI_SCAN_KIND.RECEIPT ? AI_FEATURE.POS_RECEIPT_SCAN : AI_FEATURE.POS_SHELF_SCAN,
      featurePrompt: prompt.system,
      userPrompt: prompt.user,
      images: [{ mediaType: MEDIA_TYPE[extension], base64: buffer.toString("base64") }],
      // Claude Opus 5.5 always thinks and that counts here: room for the reasoning plus up to 100 lines.
      maxTokens: 16_000,
      timeoutMs: POS_AI_SCAN_TIMEOUT_MS,
      flatCredits: POS_AI_SCAN_CREDITS,
      plainSystemPrompt: true,
      managedAnthropicModel: POS_AI_SCAN_MODEL,
    });
    answer = result.text;
    managed = result.billingMode === AI_BILLING_MODE.MANAGED;
  } catch (error) {
    console.error("[pos] AI scan failed", error);
    throw posRuleError(aiErrorMessage(error), "ai_failed");
  }

  const reading = parseScanAnswer(answer);
  if (!reading.lines.length) {
    throw posRuleError(
      reading.note ? `No encontramos productos en la foto: ${reading.note}` : "No encontramos productos en la foto. Tómala más de cerca y con buena luz.",
      "nothing_found",
    );
  }
  const lines = await matchScanLines(prisma, companyId, args.branchId, kind, reading.lines);

  // Saved first and charged after, so a failed save never costs credits; a failed charge removes
  // the scan. Charged only on Kadesh's key (with the business's own key it is free).
  const credits = managed ? POS_AI_SCAN_CREDITS : 0;
  const created = await prisma.posAiScan.create({
    data: {
      companyId,
      branchId: args.branchId,
      staffId: actor.staffId,
      kind,
      status: POS_AI_SCAN_STATUS.REVIEW,
      lines,
      lineCount: lines.length,
      // Text columns are NOT NULL ('' when empty); toAiScan turns '' back into null.
      supplier: reading.supplier ?? "",
      folio: reading.folio ?? "",
      receiptDate: reading.date ?? "",
      receiptTotalCents: reading.totalCents,
      aiNote: reading.note ?? "",
      creditsCharged: credits,
    },
    select: AI_SCAN_SELECT,
  });
  if (created instanceof Error) {
    console.error("[pos] AI scan save failed", created);
    throw posRuleError("No pudimos guardar la lectura. No se cobró la foto; intenta de nuevo.", "save_failed");
  }
  const scan = created;

  const charge = await consumeCompanyCredits(context, {
    companyId,
    amount: credits,
    ledgerType: COMPANY_CREDIT_LEDGER_TYPE.CONSUME_AI,
    referenceType: "ai",
    referenceId: (scan as any).id,
    notes: kind === POS_AI_SCAN_KIND.RECEIPT ? "Kadesh POS: ticket de compra" : "Kadesh POS: foto de estante",
    metadata: { feature: kind, lines: lines.length, flat: true },
  });
  if (!charge.success) {
    await prisma.posAiScan.delete({ where: { id: (scan as any).id }, select: { id: true } });
    throw posRuleError(aiErrorMessage(new AiInsufficientCreditsError()), "no_credits");
  }

  void logActivity(context, {
    type: ACTIVITY_EVENT.POS_AI_SCANNED,
    companyId,
    entityType: "PosAiScan",
    entityId: (scan as any).id,
    summary: kind === POS_AI_SCAN_KIND.RECEIPT ? `Leyó un ticket de compra con IA (${counted(lines.length, "partida", "partidas")})` : `Leyó un estante con IA (${counted(lines.length, "producto", "productos")})`,
    metadata: { kind, lines: lines.length, credits },
  });
  return toAiScan(scan, actor.permissions.has(POS_PERMISSION.COST_VIEW));
}

async function applyScan(context: KeystoneContext, scanId: string, lines: ApplyLine[]) {
  const actor = await requirePosActor(context);
  requirePosPermission(actor, POS_PERMISSION.STOCK_EDIT, "Tu rol no puede cambiar el inventario.");
  await assertPosWritable(context, actor.companyId);
  if (!lines.length) throw posRuleError("No hay renglones para aplicar.", "no_lines");
  if (lines.length > POS_AI_SCAN_MAX_LINES) throw posRuleError(`Hasta ${POS_AI_SCAN_MAX_LINES} renglones.`, "too_many_lines");
  const companyId = actor.companyId;
  const prisma = posPrisma(context);
  const canSeeCost = actor.permissions.has(POS_PERMISSION.COST_VIEW);

  const scan = unwrap(
    await prisma.posAiScan.findFirst({ where: { id: scanId, companyId }, select: { id: true, kind: true, status: true, branchId: true, supplier: true, folio: true, lines: true } }),
  ) as { id: string; kind: AiScanKind; status: string; branchId: string | null; supplier: string | null; folio: string | null; lines: unknown } | null;
  if (!scan || !scan.branchId) throw posRuleError("No encontramos ese escaneo.", "no_scan");
  requireBranch(actor, scan.branchId);
  if (scan.status !== POS_AI_SCAN_STATUS.REVIEW) throw posRuleError("Este escaneo ya se aplicó o se descartó.", "scan_closed");
  const receipt = scan.kind === POS_AI_SCAN_KIND.RECEIPT;

  // Check every line before claiming the scan.
  const newProducts: Array<{ index: number; item: NewScanProduct }> = [];
  lines.forEach((line, index) => {
    const row = index + 1;
    if (!Number.isInteger(line.quantityMilli) || line.quantityMilli < 0 || line.quantityMilli > MAX_QTY_MILLI) {
    throw posRuleError(`Renglón ${row}: cantidad no válida.`, "bad_quantity");
  }
  if (line.unitCostCents != null && (!Number.isInteger(line.unitCostCents) || line.unitCostCents < 0 || line.unitCostCents > MAX_PRICE)) {
    throw posRuleError(`Renglón ${row}: costo no válido.`, "bad_cost");
  }
  if (line.variantId) return;
  const p = line.newProduct;
  if (!p) throw posRuleError(`Renglón ${row}: elige un producto o dalo de alta.`, "no_product");
  const name = String(p.name ?? "").trim().slice(0, 160);
  if (!name) throw posRuleError(`Renglón ${row}: falta el nombre.`, "no_name");
  if (!Number.isInteger(p.priceCents) || p.priceCents < 0 || p.priceCents > MAX_PRICE) throw posRuleError(`Renglón ${row}: precio no válido.`, "bad_price");
  const barcode = p.barcode ? String(p.barcode).replace(/\s/g, "").slice(0, 64) || null : null;
  const unit = p.unit === "kg" || p.unit === "l" ? p.unit : "pz";
  if (unit === "pz" && line.quantityMilli % 1000 !== 0) throw posRuleError(`Renglón ${row}: las piezas van enteras.`, "bad_quantity");
  newProducts.push({ index, item: { name, priceCents: p.priceCents, costCents: line.unitCostCents ?? 0, barcode, unit } });
  });
  if (newProducts.length) requirePosPermission(actor, POS_PERMISSION.CATALOG_EDIT, "Tu rol no puede dar de alta productos.");

  const variantNames = new Map<string, string>();
  const existingIds = [...new Set(lines.map((l) => l.variantId).filter((id): id is string => !!id))];
  if (existingIds.length) {
  const found = unwrap(
    await prisma.posVariant.findMany({
      where: { companyId, id: { in: existingIds } },
      select: { id: true, title: true, product: { select: { name: true } } },
    }),
  ) as Array<{ id: string; title: string | null; product: { name: string } | null }>;
  if (found.length !== existingIds.length) throw posRuleError("Uno de los productos ya no existe. Vuelve a elegirlo.", "no_variant");
  for (const v of found) variantNames.set(v.id, [v.product?.name, v.title].filter(Boolean).join(" · "));
  }

  // Claim: only one request applies it.
  const claimed = unwrap(
  await prisma.posAiScan.updateMany({
    where: { id: scan.id, companyId, status: POS_AI_SCAN_STATUS.REVIEW },
    data: { status: POS_AI_SCAN_STATUS.APPLIED, appliedAt: new Date(), appliedById: actor.staffId },
  }),
  ) as { count: number };
  if (!claimed.count) throw posRuleError("Este escaneo ya se aplicó o se descartó.", "scan_closed");

  try {
  const createdIds = await createScanProducts(prisma, companyId, newProducts.map((n) => n.item));
  const variantOf = lines.map((l) => l.variantId ?? null);
  newProducts.forEach((n, i) => {
    variantOf[n.index] = createdIds[i];
  });

  const stockLines = lines
    .map((l, i) => ({ variantId: variantOf[i]!, valueMilli: l.quantityMilli, unitCostCents: l.unitCostCents ?? 0 }))
    .filter((l) => l.variantId && (receipt ? l.valueMilli > 0 : true));
  const note = receipt
    ? ["Compra (Kadesh IA)", scan.supplier, scan.folio ? `folio ${scan.folio}` : null].filter(Boolean).join(" · ").slice(0, 200)
    : "Conteo por foto (Kadesh IA)";
  const moved = stockLines.length
    ? await applyStockChange(prisma, {
        companyId,
        branchId: scan.branchId,
        mode: receipt ? "add" : "set",
        type: receipt ? POS_STOCK_MOVEMENT_TYPE.PURCHASE : POS_STOCK_MOVEMENT_TYPE.ADJUSTMENT,
        reason: receipt ? "purchase" : "count",
        note,
        staffId: actor.staffId,
        markCounted: !receipt,
        lines: stockLines,
      })
    : [];

  // Receipts: the cost paid becomes the product's cost where the owner asked (one statement).
  const costs = receipt
    ? lines
        .map((l, i) => ({ id: variantOf[i]!, cost: l.unitCostCents ?? 0, update: !!l.updateCost && !l.newProduct }))
        .filter((c) => c.update && c.cost > 0)
    : [];
  if (costs.length) {
    unwrap(
      await prisma.$executeRawUnsafe(
        `UPDATE "PosVariant" v SET "costCents" = u."cost", "updatedAt" = now()
         FROM jsonb_to_recordset($1::jsonb) AS u("id" text, "cost" int)
         WHERE v."id" = u."id" AND v."company" = $2::text`,
        JSON.stringify(costs.map((c) => ({ id: c.id, cost: c.cost }))),
        companyId,
      ),
    );
  }

  // Keep what each line became (product, quantity, cost) and which were left out, so the closed
  // scan shows what was applied rather than what the AI read.
  const results = new Map<string, NonNullable<AiScanLine["result"]>>();
  lines.forEach((l, i) => {
    if (!l.lineId || !variantOf[i]) return;
    results.set(l.lineId, {
      variantId: variantOf[i]!,
      name: l.newProduct ? String(l.newProduct.name).trim().slice(0, 160) : (variantNames.get(variantOf[i]!) ?? ""),
      quantityMilli: l.quantityMilli,
      unitCostCents: l.unitCostCents ?? null,
      created: !!l.newProduct,
    });
  });
  const stored = (Array.isArray(scan.lines) ? scan.lines : []) as AiScanLine[];
  const row = unwrap(
    await prisma.posAiScan.update({
      where: { id: scan.id },
      data: { lines: stored.map((l) => ({ ...l, applied: results.has(l.id), result: results.get(l.id) ?? null })) },
      select: AI_SCAN_SELECT,
    }),
  );
  void logActivity(context, {
    type: ACTIVITY_EVENT.POS_AI_SCAN_APPLIED,
    companyId,
    entityType: "PosAiScan",
    entityId: scan.id,
    summary: receipt ? `Aplicó una compra leída con IA (${counted(moved.length, "producto", "productos")})` : `Aplicó un conteo leído con IA (${counted(moved.length, "producto", "productos")})`,
    metadata: { kind: scan.kind, created: newProducts.length, stocked: moved.length, costsUpdated: costs.length },
  });
  logPosActivity(context, actor, {
    action: POS_ACTIVITY.AI_SCAN_APPLIED,
    summary: `${receipt ? "Cargó una compra leída" : "Aplicó un conteo leído"} con IA: ${counted(moved.length, "producto", "productos")} al inventario${newProducts.length ? `, ${counted(newProducts.length, "nuevo", "nuevos")}` : ""}`,
    branchId: scan.branchId,
    entityType: "PosAiScan",
    entityId: scan.id,
  });
  return { scan: toAiScan(row, canSeeCost), created: newProducts.length, stocked: moved.length, costsUpdated: costs.length };
  } catch (error) {
  // Give the scan back so it can be applied again; what was written stays in the kárdex.
  await prisma.posAiScan.updateMany({
    where: { id: scan.id, companyId },
    data: { status: POS_AI_SCAN_STATUS.REVIEW, appliedAt: null, appliedById: null },
  });
  throw error;
  }
}

const discardResolver = {
  posDiscardAiScan: async (_root: unknown, { scanId }: { scanId: string }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.STOCK_EDIT, "Tu rol no puede cambiar el inventario.");
    const prisma = posPrisma(context);
    const updated = unwrap(
      await prisma.posAiScan.updateMany({
        where: { id: scanId, companyId: actor.companyId, status: POS_AI_SCAN_STATUS.REVIEW },
        data: { status: POS_AI_SCAN_STATUS.DISCARDED },
      }),
    ) as { count: number };
    if (!updated.count) throw posRuleError("Este escaneo ya se aplicó o se descartó.", "scan_closed");
    const row = unwrap(await prisma.posAiScan.findFirst({ where: { id: scanId }, select: AI_SCAN_SELECT }));
    return toAiScan(row, actor.permissions.has(POS_PERMISSION.COST_VIEW));
  },
};

export default { typeDefs, definition, resolver: { ...resolver, ...discardResolver } };
