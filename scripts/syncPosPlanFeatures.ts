/**
 * Writes the feature list that "Plan y pago" and /precios show on every Kadesh POS plan
 * (`SaasPlan.app = pos`): what its size gives (by `posTier`), then what every plan has.
 * Plans live in the database, so a new POS feature reaches the plan cards with this script.
 * Safe to run again: a plan whose list is already this one is left as is.
 *
 *   pnpm pos:sync-plan-features              # only reports what would change
 *   pnpm pos:sync-plan-features --apply      # saves it
 *   pnpm pos:sync-plan-features:prod --apply # against production (config/.env.prod)
 */
import "../env";
import { PrismaClient } from "@prisma/client";
import { POS_TIER_LIMITS } from "../models/Pos/constants";
import { PLAN_APP } from "../models/Saas/SaasPlan/constants";

const apply = process.argv.includes("--apply");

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
    const features = [...(SIZE[plan.posTier ?? "pro"] ?? SIZE.pro), ...SHARED];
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
