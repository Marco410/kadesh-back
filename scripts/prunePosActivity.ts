/**
 * Deletes POS activity (PosActivity) older than POS_ACTIVITY_RETENTION_DAYS (180), in batches of
 * 5,000 rows so no statement holds the table long. Meant for an external trigger (GitHub Actions,
 * once a day or a week), never a timer inside the server. Safe to run again at any time.
 *
 *   pnpm pos:prune-activity            # dry run: says how many rows would go
 *   pnpm pos:prune-activity --apply    # deletes them
 */
import "../env";
import { PrismaClient } from "@prisma/client";
import { POS_ACTIVITY_RETENTION_DAYS } from "../models/Pos/constants";

const apply = process.argv.includes("--apply");
const BATCH = 5000;

const prisma = new PrismaClient({
  datasources: {
    postgresql: {
      url: `postgres://${process.env.POSTGRES_USER}:${process.env.POSTGRES_PASSWORD}@${process.env.DB_HOST}:${process.env.DB_PORT}/${process.env.POSTGRES_DB}?connection_limit=2`,
    },
  },
});

async function main() {
  const before = new Date(Date.now() - POS_ACTIVITY_RETENTION_DAYS * 86_400_000);
  const old = await prisma.posActivity.count({ where: { createdAt: { lt: before } } });
  console.log(`${old} actividades anteriores al ${before.toISOString().slice(0, 10)}.`);
  if (!apply || !old) {
    if (!apply) console.log("Dry run: corre con --apply para borrarlas.");
    return;
  }
  let deleted = 0;
  for (;;) {
    const n = await prisma.$executeRawUnsafe(
      `DELETE FROM "PosActivity" WHERE "id" IN (SELECT "id" FROM "PosActivity" WHERE "createdAt" < $1 LIMIT ${BATCH})`,
      before,
    );
    deleted += n;
    if (n < BATCH) break;
  }
  console.log(`Borradas ${deleted}.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
