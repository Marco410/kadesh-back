/**
 * Creates or updates the Kadesh POS plans: Básico, Pro and Negocio, monthly and annual
 * (`SaasPlan.app = pos`, `posTier`), with their Stripe product and recurring prices. Limits per
 * tier live in `POS_TIER_LIMITS`; the feature list each card shows comes from
 * `pnpm pos:sync-plan-features`. Safe to run again: plans are matched by tier and frequency (a POS
 * plan without a tier is taken as Pro), and a Stripe price is only created when Stripe has none for
 * that amount (Stripe prices cannot be edited; the old one stays for whoever has it).
 * The plans live in `utils/seed/pos_plans.ts`; `pnpm db:seed` adds the missing ones, this overwrites.
 *
 *   pnpm pos:seed-plans              # only reports what would change
 *   pnpm pos:seed-plans --apply      # creates the Stripe prices and saves the plans
 *   pnpm pos:seed-plans:prod --apply # against production (config/.env.prod, live Stripe key)
 */
import "../env";
import { PrismaClient } from "@prisma/client";
import { PLAN_APP } from "../models/Saas/SaasPlan/constants";
import {
  createPosStripePrice, findPosStripePrice, listPosStripePrices, matchPosPlans, posPlanData, POS_PLAN_ROW_SELECT, type PosPlanRow,
} from "../utils/seed/pos_plans";

const apply = process.argv.includes("--apply");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

const prisma = new PrismaClient({
  datasources: {
    postgresql: {
      url: `postgres://${process.env.POSTGRES_USER}:${process.env.POSTGRES_PASSWORD}@${process.env.DB_HOST}:${process.env.DB_PORT}/${process.env.POSTGRES_DB}?connection_limit=2`,
    },
  },
});

async function main() {
  if (!process.env.STRIPE_SECRET_KEY) throw new Error("STRIPE_SECRET_KEY is missing");
  const rows = (await (prisma as any).saasPlan.findMany({
    where: { app: PLAN_APP.POS },
    select: POS_PLAN_ROW_SELECT,
    take: 50,
  })) as PosPlanRow[];
  const prices = await listPosStripePrices(stripe);

  for (const plan of matchPosPlans(rows)) {
    const found = findPosStripePrice(prices, plan);
    console.log(
      `${plan.existing ? "update" : "create"} ${plan.name}: ${plan.cost} MXN/${plan.interval}` +
        (found ? " (Stripe price ok)" : " (new Stripe price)"),
    );
    if (!apply) continue;
    const data = { ...posPlanData(plan), ...(found ?? (await createPosStripePrice(stripe, prices, plan))) };
    if (plan.existing) await (prisma as any).saasPlan.update({ where: { id: plan.existing.id }, data });
    else await (prisma as any).saasPlan.create({ data });
  }
  console.log(apply ? "Done. Now run pnpm pos:sync-plan-features --apply." : "Dry run (run with --apply).");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
