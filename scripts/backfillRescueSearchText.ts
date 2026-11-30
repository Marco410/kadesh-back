/**
 * Llena `RescueOrganization.searchText` (nombre, ciudad y estado sin acentos ni mayúsculas) en los
 * espacios que ya existían. Los nuevos y los editados lo reciben del hook del list. Se puede volver a
 * correr: solo toca las filas cuyo valor no coincide con el que da `rescueSearchText`.
 *
 * Escribe con SQL directo para no mover `updatedAt`.
 *
 *   pnpm rescue:backfill-search              # solo cuenta y muestra lo que cambiaría
 *   pnpm rescue:backfill-search --apply      # lo guarda
 *   pnpm rescue:backfill-search:prod --apply # contra producción (config/.env.prod)
 */
import "../env";
import { PrismaClient } from "@prisma/client";
import { rescueSearchText } from "../models/Pet/RescueOrganization/RescueOrganization.rules";

const apply = process.argv.includes("--apply");

const prisma = new PrismaClient({
  datasources: {
    postgresql: {
      url: `postgres://${process.env.POSTGRES_USER}:${process.env.POSTGRES_PASSWORD}@${process.env.DB_HOST}:${process.env.DB_PORT}/${process.env.POSTGRES_DB}?connection_limit=2`,
    },
  },
});

async function main() {
  const orgs = (await (prisma as any).rescueOrganization.findMany({
    select: { id: true, name: true, city: true, state: true, searchText: true },
  })) as Array<{ id: string; name: string; city: string; state: string; searchText: string }>;

  const fixes = orgs.map((org) => ({ ...org, next: rescueSearchText(org) })).filter((org) => org.next !== org.searchText);

  console.log(`Espacios: ${orgs.length} (por actualizar: ${fixes.length})`);
  for (const org of fixes.slice(0, 20)) console.log(`  "${org.name}" → "${org.next}"`);
  if (fixes.length > 20) console.log(`  … y ${fixes.length - 20} más`);

  if (!apply) {
    console.log("Modo reporte. Corre con --apply para guardarlos.");
    return;
  }
  let updated = 0;
  for (const org of fixes) {
    await prisma.$executeRaw`UPDATE "RescueOrganization" SET "searchText" = ${org.next} WHERE "id" = ${org.id}`;
    updated += 1;
  }
  console.log(`Actualizados: ${updated}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
