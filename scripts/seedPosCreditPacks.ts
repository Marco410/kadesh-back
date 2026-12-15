/**
 * Creates or updates the Kadesh AI credit packages sold in Kadesh POS (`SaasCredit.app = pos`).
 * The charge is a PaymentIntent for the package's `cost`, so no Stripe product or price is needed.
 * Safe to run again: packages are matched by slug.
 *
 *   pnpm pos:seed-credit-packs              # only reports what would change
 *   pnpm pos:seed-credit-packs --apply      # saves it
 *   pnpm pos:seed-credit-packs:prod --apply # against production (config/.env.prod)
 */
import "../env";
import { PrismaClient } from "@prisma/client";
import { PLAN_APP } from "../models/Saas/SaasPlan/constants";

const apply = process.argv.includes("--apply");

const PACKS = [
  { slug: "pos-ia-100", name: "100 créditos de Kadesh IA", creditsToAdd: 100, cost: 99, bestSeller: false },
  { slug: "pos-ia-500", name: "500 créditos de Kadesh IA", creditsToAdd: 500, cost: 449, bestSeller: true },
];

const prisma = new PrismaClient({
  datasources: {
    postgresql: {
      url: `postgres://${process.env.POSTGRES_USER}:${process.env.POSTGRES_PASSWORD}@${process.env.DB_HOST}:${process.env.DB_PORT}/${process.env.POSTGRES_DB}?connection_limit=2`,
    },
  },
});

async function main() {
  for (const pack of PACKS) {
    const data = { ...pack, app: PLAN_APP.POS, currency: "mxn", frequency: "once", active: true };
    const existing = await (prisma as any).saasCredit.findUnique({ where: { slug: pack.slug }, select: { id: true } });
    console.log(`${existing ? "update" : "create"} ${pack.slug}: ${pack.creditsToAdd} credits for ${pack.cost} MXN`);
    if (!apply) continue;
    if (existing) await (prisma as any).saasCredit.update({ where: { id: existing.id }, data });
    else await (prisma as any).saasCredit.create({ data });
  }
  console.log(apply ? "Done." : "Dry run (run with --apply).");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
