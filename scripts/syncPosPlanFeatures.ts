/**
 * Writes the feature list that "Plan y pago" and /precios show on every Kadesh POS plan
 * (`SaasPlan.app = pos`): what its size gives (by `posTier`), then what every plan has.
 * The list is in `utils/seed/pos_plans.ts`. Plans live in the database, so a new POS feature reaches the plan cards with this script.
 * Safe to run again: a plan whose list is already this one is left as is.
 *
 *   pnpm pos:sync-plan-features              # only reports what would change
 *   pnpm pos:sync-plan-features --apply      # saves it
 *   pnpm pos:sync-plan-features:prod --apply # against production (config/.env.prod)
 */
import "../env";
import { PrismaClient } from "@prisma/client";
import { PLAN_APP } from "../models/Saas/SaasPlan/constants";
import { posPlanFeatures } from "../utils/seed/pos_plans";

const apply = process.argv.includes("--apply");

const prisma = new PrismaClient({
  datasources: {
    postgresql: {
      url: `postgres://${process.env.POSTGRES_USER}:${process.env.POSTGRES_PASSWORD}@${process.env.DB_HOST}:${process.env.DB_PORT}/${process.env.POSTGRES_DB}?connection_limit=2`,
    },
  },
});

async function main() {
  const plans = (await (prisma as any).saasPlan.findMany({
    where: { app: PLAN_APP.POS },
    select: { id: true, name: true, planFeatures: true, posTier: true },
    take: 20,
  })) as Array<{ id: string; name: string | null; planFeatures: unknown; posTier: string | null }>;
  let changed = 0;
  for (const plan of plans) {
    const features = posPlanFeatures(plan.posTier);
    if (JSON.stringify(plan.planFeatures ?? null) === JSON.stringify(features)) continue;
    changed++;
    console.log(`${plan.name ?? plan.id}: ${features.length} features`);
    if (apply) await (prisma as any).saasPlan.update({ where: { id: plan.id }, data: { planFeatures: features } });
  }
  console.log(`${changed} of ${plans.length} plan(s) ${apply ? "updated" : "would change (run with --apply)"}.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
