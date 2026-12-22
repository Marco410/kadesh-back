/**
 * Adds to the system roles of companies that already have the POS the permission keys that
 * POS_SYSTEM_ROLES gained later (phase 2: `sale.credit` for manager and cashier,
 * `customers.edit` for manager; services and top-ups: `services.manage` for manager). It only adds keys and never removes any. Run it right after
 * deploying: run again later, it would give back a key an owner took away from a role on purpose.
 * A role that already has the keys is left as is.
 *
 *   pnpm pos:backfill-role-permissions              # only reports what would change
 *   pnpm pos:backfill-role-permissions --apply      # saves it
 *   pnpm pos:backfill-role-permissions:prod --apply # against production (config/.env.prod)
 */
import "../env";
import { PrismaClient } from "@prisma/client";
import { POS_PERMISSION, POS_SYSTEM_ROLES } from "../models/Pos/permissions";

const apply = process.argv.includes("--apply");

/** The keys this run adds. Older keys are left alone, so a choice the owner made stays. */
const NEW_KEYS: string[] = [POS_PERMISSION.SALE_CREDIT, POS_PERMISSION.CUSTOMERS_EDIT, POS_PERMISSION.SERVICES_MANAGE];

const prisma = new PrismaClient({
  datasources: {
    postgresql: {
      url: `postgres://${process.env.POSTGRES_USER}:${process.env.POSTGRES_PASSWORD}@${process.env.DB_HOST}:${process.env.DB_PORT}/${process.env.POSTGRES_DB}?connection_limit=2`,
    },
  },
});

async function main() {
  let changed = 0;
  for (const def of POS_SYSTEM_ROLES) {
    const wanted = NEW_KEYS.filter((k) => (def.permissions as string[]).includes(k));
    if (!wanted.length) continue;
    const roles = (await (prisma as any).posRole.findMany({
      where: { key: def.key, isSystem: true },
      select: { id: true, permissions: true },
    })) as Array<{ id: string; permissions: unknown }>;
    for (const role of roles) {
      const current = Array.isArray(role.permissions) ? (role.permissions as string[]) : [];
      const missing = wanted.filter((k) => !current.includes(k));
      if (!missing.length) continue;
      changed++;
      console.log(`${def.key} ${role.id}: + ${missing.join(", ")}`);
      if (apply) {
        await (prisma as any).posRole.update({ where: { id: role.id }, data: { permissions: [...current, ...missing] } });
      }
    }
  }
  console.log(`${changed} role(s) ${apply ? "updated" : "would change (run with --apply)"}.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
