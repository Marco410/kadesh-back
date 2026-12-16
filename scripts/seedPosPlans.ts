/**
 * Creates or updates the Kadesh POS plans: Básico, Pro and Negocio, monthly and annual
 * (`SaasPlan.app = pos`, `posTier`), with their Stripe product and recurring prices. Limits per
 * tier live in `POS_TIER_LIMITS`; the feature list each card shows comes from
 * `pnpm pos:sync-plan-features`. Safe to run again: plans are matched by tier and frequency (a POS
 * plan without a tier is taken as Pro), and a Stripe price is only created when the plan has none
 * or its amount changed (Stripe prices cannot be edited; the old one stays for whoever has it).
 *
 *   pnpm pos:seed-plans              # only reports what would change
 *   pnpm pos:seed-plans --apply      # creates the Stripe prices and saves the plans
 *   pnpm pos:seed-plans:prod --apply # against production (config/.env.prod, live Stripe key)
 */
import "../env";
import { PrismaClient } from "@prisma/client";
import { POS_TIER, type PosTier } from "../models/Pos/constants";
import { PLAN_APP } from "../models/Saas/SaasPlan/constants";

const apply = process.argv.includes("--apply");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

/** Prices in MXN. Annual = 10 months (2 free). */
const PLANS: Array<{ tier: PosTier; name: string; monthly: number; annual: number; bestSeller: boolean }> = [
  { tier: POS_TIER.BASIC, name: "Kadesh POS Básico", monthly: 199, annual: 1990, bestSeller: false },
  { tier: POS_TIER.PRO, name: "Kadesh POS Pro", monthly: 299, annual: 2990, bestSeller: true },
  { tier: POS_TIER.BUSINESS, name: "Kadesh POS Negocio", monthly: 549, annual: 5490, bestSeller: false },
];

const FREQUENCIES = [
  { frequency: "monthly", interval: "month", suffix: "" },
  { frequency: "annual", interval: "year", suffix: " Anual" },
] as const;

const prisma = new PrismaClient({
  datasources: {
    postgresql: {
      url: `postgres://${process.env.POSTGRES_USER}:${process.env.POSTGRES_PASSWORD}@${process.env.DB_HOST}:${process.env.DB_PORT}/${process.env.POSTGRES_DB}?connection_limit=2`,
    },
  },
});

type Row = { id: string; name: string; frequency: string | null; cost: number | null; posTier: string | null; stripePriceId: string | null; stripeProductId: string | null };

async function priceMatches(priceId: string | null, cents: number, interval: string): Promise<boolean> {
  if (!priceId) return false;
  try {
    const price = await stripe.prices.retrieve(priceId);
    return price.active && price.unit_amount === cents && price.currency === "mxn" && price.recurring?.interval === interval;
  } catch {
    return false;
  }
}

async function main() {
  if (apply && !process.env.STRIPE_SECRET_KEY) throw new Error("STRIPE_SECRET_KEY is missing");
  const rows = (await (prisma as any).saasPlan.findMany({
    where: { app: PLAN_APP.POS },
    select: { id: true, name: true, frequency: true, cost: true, posTier: true, stripePriceId: true, stripeProductId: true },
    take: 50,
  })) as Row[];

  for (const plan of PLANS) {
    const tierRows = rows.filter((r) => (r.posTier ?? POS_TIER.PRO) === plan.tier);
    // One Stripe product per tier: the one its plans already use, else a new one.
    let productId = tierRows.find((r) => r.stripeProductId)?.stripeProductId ?? null;

    for (const f of FREQUENCIES) {
      const cost = f.frequency === "monthly" ? plan.monthly : plan.annual;
      const name = `${plan.name}${f.suffix}`;
      const existing = tierRows.find((r) => r.frequency === f.frequency) ?? null;
      const samePrice = await priceMatches(existing?.stripePriceId ?? null, cost * 100, f.interval);
      console.log(
        `${existing ? "update" : "create"} ${name}: ${cost} MXN/${f.interval}` +
          (samePrice ? " (Stripe price ok)" : " (new Stripe price)"),
      );
      if (!apply) continue;

      if (!productId) {
        const product = await stripe.products.create({ name: plan.name, metadata: { app: "pos", tier: plan.tier } });
        productId = product.id as string;
      }
      let priceId = existing?.stripePriceId ?? null;
      if (!samePrice) {
        const price = await stripe.prices.create({
          product: productId,
          currency: "mxn",
          unit_amount: cost * 100,
          recurring: { interval: f.interval },
          nickname: name,
          metadata: { app: "pos", tier: plan.tier, frequency: f.frequency },
        });
        priceId = price.id as string;
      }
      const data = {
        name,
        app: PLAN_APP.POS,
        posTier: plan.tier,
        frequency: f.frequency,
        cost,
        currency: "mxn",
        active: true,
        bestSeller: plan.bestSeller,
        stripePriceId: priceId,
        stripeProductId: productId,
      };
      if (existing) await (prisma as any).saasPlan.update({ where: { id: existing.id }, data });
      else await (prisma as any).saasPlan.create({ data });
    }
  }
  console.log(apply ? "Done. Now run pnpm pos:sync-plan-features --apply." : "Dry run (run with --apply).");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
