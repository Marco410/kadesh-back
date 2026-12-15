/**
 * Writes the feature list that "Plan y pago" shows on every Kadesh POS plan (`SaasPlan.app = pos`).
 * Plans live in the database, so a new POS feature reaches the plan cards with this script.
 * Safe to run again: a plan whose list is already this one is left as is.
 *
 *   pnpm pos:sync-plan-features              # only reports what would change
 *   pnpm pos:sync-plan-features --apply      # saves it
 *   pnpm pos:sync-plan-features:prod --apply # against production (config/.env.prod)
 */
import "../env";
import { PrismaClient } from "@prisma/client";
import { PLAN_APP } from "../models/Saas/SaasPlan/constants";

const apply = process.argv.includes("--apply");

/** Same for monthly and annual. The front shows up to 8. */
const FEATURES = [
  { key: "pos_register", name: "Cajas y sucursales ilimitadas", included: true },
  { key: "pos_inventory", name: "Inventario y kárdex", included: true },
  { key: "pos_reports", name: "Reportes y cortes de caja", included: true },
  { key: "pos_staff", name: "Personal con PIN y permisos", included: true },
  { key: "pos_credit", name: "Clientes y fiado con estado de cuenta", included: true },
  { key: "pos_loyalty", name: "Tarjeta de lealtad con sellos", included: true },
  { key: "pos_import", name: "Importa tu catálogo desde Excel", included: true },
  { key: "pos_whatsapp_ticket", name: "Tickets por WhatsApp", included: true },
];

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
    select: { id: true, name: true, planFeatures: true },
    take: 20,
  })) as Array<{ id: string; name: string | null; planFeatures: unknown }>;
  const wanted = JSON.stringify(FEATURES);
  let changed = 0;
  for (const plan of plans) {
    if (JSON.stringify(plan.planFeatures ?? null) === wanted) continue;
    changed++;
    console.log(`${plan.name ?? plan.id}: ${FEATURES.length} features`);
    if (apply) await (prisma as any).saasPlan.update({ where: { id: plan.id }, data: { planFeatures: FEATURES } });
  }
  console.log(`${changed} of ${plans.length} plan(s) ${apply ? "updated" : "would change (run with --apply)"}.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
