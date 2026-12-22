import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_TIER, POS_TIER_LIMITS, type PosTier } from "../../models/Pos/constants";
import { PLAN_APP } from "../../models/Saas/SaasPlan/constants";
import { posPrisma, unwrap } from "../pos/errors";
import { isProductionSeed } from "./environment";

/**
 * What Kadesh POS sells: plans, the feature list of each card and the Kadesh AI credit packages.
 * `pnpm db:seed` adds what is missing and leaves the rest alone, because Operaciones edits it. To
 * overwrite with the values here: `pnpm pos:seed-plans`, `pos:sync-plan-features` and
 * `pos:seed-credit-packs`, each with `--apply`.
 */

/** Prices in MXN. Annual = 10 months (2 free). */
export const POS_PLANS: Array<{ tier: PosTier; name: string; monthly: number; annual: number; bestSeller: boolean }> = [
  { tier: POS_TIER.BASIC, name: "Kadesh POS Básico", monthly: 199, annual: 1990, bestSeller: false },
  { tier: POS_TIER.PRO, name: "Kadesh POS Pro", monthly: 299, annual: 2990, bestSeller: true },
  { tier: POS_TIER.BUSINESS, name: "Kadesh POS Negocio", monthly: 549, annual: 5490, bestSeller: false },
];

const FREQUENCIES = [
  { frequency: "monthly", interval: "month", suffix: "" },
  { frequency: "annual", interval: "year", suffix: " Anual" },
] as const;

/** What changes with the size of the plan: it goes first on each card. Same for monthly and annual. */
const SIZE: Record<string, Array<{ key: string; name: string; included: boolean }>> = {
  basic: [
    { key: "pos_size", name: "1 sucursal y 1 caja", included: true },
    { key: "pos_users", name: "Hasta 3 usuarios", included: true },
    { key: "pos_ai_scan", name: `Kadesh IA: ${POS_TIER_LIMITS.basic.aiCredits} créditos al mes`, included: true },
  ],
  pro: [
    { key: "pos_size", name: "1 sucursal con cajas ilimitadas", included: true },
    { key: "pos_users", name: "Usuarios ilimitados", included: true },
    { key: "pos_ai_scan", name: `Kadesh IA: ${POS_TIER_LIMITS.pro.aiCredits} créditos al mes`, included: true },
  ],
  business: [
    { key: "pos_size", name: "Sucursales y cajas ilimitadas", included: true },
    { key: "pos_users", name: "Usuarios ilimitados", included: true },
    { key: "pos_ai_scan", name: `Kadesh IA: ${POS_TIER_LIMITS.business.aiCredits} créditos al mes`, included: true },
  ],
};

/** Every plan has all of this, most convincing first. The panel shows it once, below the cards. */
const SHARED = [
  { key: "pos_barcode", name: "Cobra rápido con lector de código de barras", included: true },
  { key: "pos_bulk", name: "Venta a granel por peso o medida", included: true },
  { key: "pos_mixed_payment", name: "Pago mixto: efectivo, tarjeta y transferencia", included: true },
  { key: "pos_inventory", name: "Inventario y kárdex", included: true },
  { key: "pos_scan", name: "Escanea anaqueles y tickets de compra con Kadesh IA", included: true },
  { key: "pos_reports", name: "Cortes de caja a ciegas y reportes", included: true },
  { key: "pos_dashboard", name: "Resumen con gráficas: horas fuertes, categorías y utilidad", included: true },
  { key: "pos_staff", name: "Personal con PIN y permisos", included: true },
  { key: "pos_devices", name: "Dispositivos ilimitados: celular, tableta o computadora", included: true },
  { key: "pos_activity", name: "Registro de actividad: quién hizo qué y en qué dispositivo", included: true },
  { key: "pos_credit", name: "Clientes y fiado con estado de cuenta", included: true },
  { key: "pos_loyalty", name: "Tarjeta de lealtad con sellos", included: true },
  { key: "pos_branding", name: "Tickets de 58 y 80 mm con tu logo y tus colores", included: true },
  { key: "pos_whatsapp_ticket", name: "Tickets por WhatsApp", included: true },
  { key: "pos_import", name: "Importa tu catálogo desde Excel", included: true },
];

/** Feature list of a plan. A POS plan without a tier counts as Pro. */
export const posPlanFeatures = (tier: string | null) => [...(SIZE[tier ?? POS_TIER.PRO] ?? SIZE.pro), ...SHARED];

export const POS_CREDIT_PACKS = [
  { slug: "pos-ia-100", name: "100 créditos de Kadesh IA", creditsToAdd: 100, cost: 99, bestSeller: false },
  { slug: "pos-ia-500", name: "500 créditos de Kadesh IA", creditsToAdd: 500, cost: 449, bestSeller: true },
];

export const posCreditPackData = (pack: (typeof POS_CREDIT_PACKS)[number]) => ({
  ...pack,
  app: PLAN_APP.POS,
  currency: "mxn",
  frequency: "once",
  active: true,
});

export type PosPlanRow = {
  id: string;
  name: string;
  frequency: string | null;
  cost: number | null;
  posTier: string | null;
  planFeatures: unknown;
  stripePriceId: string | null;
  stripeProductId: string | null;
};

export const POS_PLAN_ROW_SELECT = {
  id: true, name: true, frequency: true, cost: true, posTier: true, planFeatures: true, stripePriceId: true, stripeProductId: true,
};

/** The six plans to sell, each with the row it already has. */
export function matchPosPlans(rows: PosPlanRow[]) {
  return POS_PLANS.flatMap((plan) =>
    FREQUENCIES.map((f) => {
      const tierRows = rows.filter((r) => (r.posTier ?? POS_TIER.PRO) === plan.tier);
      return {
        tier: plan.tier,
        productName: plan.name,
        name: `${plan.name}${f.suffix}`,
        bestSeller: plan.bestSeller,
        frequency: f.frequency as string,
        interval: f.interval as string,
        cost: f.frequency === "monthly" ? plan.monthly : plan.annual,
        existing: tierRows.find((r) => r.frequency === f.frequency) ?? null,
        productId: tierRows.find((r) => r.stripeProductId)?.stripeProductId ?? null,
      };
    }),
  );
}

export type PosPlanToSell = ReturnType<typeof matchPosPlans>[number];
export type StripeIds = { stripePriceId: string; stripeProductId: string };
type StripePrice = {
  id: string;
  product: string | { id: string; active?: boolean };
  active: boolean;
  currency: string;
  unit_amount: number | null;
  recurring: { interval: string; interval_count: number } | null;
  metadata: Record<string, string>;
};

const productOf = (price: StripePrice) => (typeof price.product === "string" ? price.product : price.product.id);

/**
 * Recurring prices of the POS that Stripe already has (they carry `metadata.app = pos`). A database
 * that was reset finds its prices here instead of creating them again.
 */
export async function listPosStripePrices(stripe: any): Promise<StripePrice[]> {
  const found: StripePrice[] = [];
  for await (const price of stripe.prices.list({ active: true, type: "recurring", limit: 100, expand: ["data.product"] })) {
    const usable = typeof price.product === "string" || price.product?.active;
    if (price.metadata?.app === PLAN_APP.POS && usable) found.push(price);
  }
  return found;
}

/** The Stripe price that charges exactly what the plan says; the one the plan already uses wins. */
export function findPosStripePrice(prices: StripePrice[], plan: PosPlanToSell, cost = plan.cost): StripeIds | null {
  const matches = prices.filter(
    (p) =>
      p.metadata.tier === plan.tier &&
      p.currency === "mxn" &&
      p.unit_amount === Math.round(cost * 100) &&
      p.recurring?.interval === plan.interval &&
      p.recurring.interval_count === 1,
  );
  const price = matches.find((p) => p.id === plan.existing?.stripePriceId) ?? matches[0];
  return price ? { stripePriceId: price.id, stripeProductId: productOf(price) } : null;
}

/** Creates the price, under the product its tier already has in the database or in Stripe. */
export async function createPosStripePrice(
  stripe: any,
  prices: StripePrice[],
  plan: PosPlanToSell,
  cost = plan.cost,
): Promise<StripeIds> {
  const sameTier = prices.find((p) => p.metadata.tier === plan.tier);
  const productId: string =
    (sameTier && productOf(sameTier)) ??
    plan.productId ??
    (await stripe.products.create({ name: plan.productName, metadata: { app: PLAN_APP.POS, tier: plan.tier } })).id;
  const price: StripePrice = await stripe.prices.create({
    product: productId,
    currency: "mxn",
    unit_amount: Math.round(cost * 100),
    recurring: { interval: plan.interval },
    nickname: plan.name,
    metadata: { app: PLAN_APP.POS, tier: plan.tier, frequency: plan.frequency },
  });
  // So the other frequency of this tier finds the product.
  prices.push(price);
  return { stripePriceId: price.id, stripeProductId: productId };
}

export const posPlanData = (plan: PosPlanToSell) => ({
  name: plan.name,
  app: PLAN_APP.POS,
  posTier: plan.tier,
  frequency: plan.frequency,
  cost: plan.cost,
  currency: "mxn",
  active: true,
  bestSeller: plan.bestSeller,
});

/**
 * `pnpm db:seed`: adds the POS plans that are missing, and the Stripe price or the feature list of
 * one that has none. With a live Stripe key it creates nothing in Stripe: a plan without a price
 * there is skipped, and `pnpm pos:seed-plans:prod --apply` is the step that creates it.
 */
export async function createPosPlans(context: KeystoneContext): Promise<void> {
  const prisma = posPrisma(context);
  const rows = unwrap(
    await prisma.saasPlan.findMany({ where: { app: PLAN_APP.POS }, select: POS_PLAN_ROW_SELECT, take: 50 }),
  ) as PosPlanRow[];
  const plans = matchPosPlans(rows);
  const production = isProductionSeed();

  let stripe: any = null;
  let prices: StripePrice[] = [];
  if (process.env.STRIPE_SECRET_KEY && plans.some((p) => !p.existing?.stripePriceId)) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);
      prices = await listPosStripePrices(stripe);
    } catch (error) {
      stripe = null;
      console.warn(`⚠️  Stripe did not answer: ${(error as Error).message}`);
    }
  }

  let added = 0;
  let completed = 0;
  for (const plan of plans) {
    const { existing } = plan;
    let ids: StripeIds | null = null;
    if (stripe && !existing?.stripePriceId) {
      const cost = existing?.cost ?? plan.cost;
      try {
        ids = findPosStripePrice(prices, plan, cost) ?? (production ? null : await createPosStripePrice(stripe, prices, plan, cost));
      } catch (error) {
        console.warn(`⚠️  ${plan.name}: Stripe refused the price: ${(error as Error).message}`);
      }
    }
    if (!ids && !existing?.stripePriceId) {
      const skipped = production && !existing;
      console.warn(
        `⚠️  ${plan.name} has no Stripe price${skipped ? " and was not added" : ": it shows, but cannot be bought"}. ` +
          `Run pnpm pos:seed-plans${production ? ":prod" : ""} --apply.`,
      );
      if (skipped) continue;
    }
    if (!existing) {
      unwrap(await prisma.saasPlan.create({ data: { ...posPlanData(plan), planFeatures: posPlanFeatures(plan.tier), ...ids } }));
      added += 1;
      continue;
    }
    const noFeatures = !Array.isArray(existing.planFeatures) || existing.planFeatures.length === 0;
    if (!ids && !noFeatures) continue;
    unwrap(
      await prisma.saasPlan.update({
        where: { id: existing.id },
        data: { ...ids, ...(noFeatures && { planFeatures: posPlanFeatures(existing.posTier) }) },
      }),
    );
    completed += 1;
  }
  console.log(`✅ Kadesh POS plans: ${added} added, ${completed} completed, ${rows.length} already there.`);
}

/** `pnpm db:seed`: adds the missing credit packages. They are charged by `cost`, without a Stripe price. */
export async function createPosCreditPacks(context: KeystoneContext): Promise<void> {
  const prisma = posPrisma(context);
  const { count } = unwrap(
    await prisma.saasCredit.createMany({ data: POS_CREDIT_PACKS.map(posCreditPackData), skipDuplicates: true }),
  ) as { count: number };
  console.log(`✅ Kadesh POS credit packages: ${count} added.`);
}
