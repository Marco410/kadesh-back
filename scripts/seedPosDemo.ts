/**
 * Only the demo store of Kadesh POS (`utils/seed/pos_demo.ts`), without the rest of `pnpm db:seed`.
 *
 *   pnpm pos:seed-demo            # dev database (config/.env.dev)
 */
import { getContext } from "@keystone-6/core/context";
import * as PrismaModule from "@prisma/client";
import config from "../keystone";
import { createPosDemoStore } from "../utils/seed/pos_demo";

async function main() {
  const context = getContext(config, PrismaModule);
  try {
    await createPosDemoStore(context);
  } finally {
    await ((context.sudo().prisma as any).$disconnect?.() ?? Promise.resolve());
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
