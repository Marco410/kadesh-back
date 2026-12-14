import { relationship, timestamp } from "@keystone-6/core/fields";
import { isPlatformAdmin } from "../../utils/access/tenant";
import { getPosActor } from "../../utils/pos/actor";
import { POS_PERMISSION } from "./permissions";

/** Shared pieces of the `Pos*` lists. */

/** Every POS row belongs to one company. Set by `forcePosCompany` (or sudo), never by the front. */
export const posCompanyField = () =>
  relationship({
    ref: "SaasCompany",
    many: false,
    ui: { hideCreate: true, description: "Negocio dueño de esta fila. Lo pone el servidor." },
  });

export const createdAtField = () => timestamp({ defaultValue: { kind: "now" }, graphql: { omit: { create: true, update: true } } });

export const updatedAtField = () =>
  timestamp({ db: { updatedAt: true }, graphql: { omit: { create: true, update: true } } });

/** Costs and profit: only roles with `cost.view` (and platform admins) read them. */
export const costFieldAccess = {
  read: async ({ session, context }: any) => {
    if (isPlatformAdmin(session)) return true;
    const { actor } = await getPosActor(context);
    return !!actor?.permissions.has(POS_PERMISSION.COST_VIEW);
  },
};

/** Appends Prisma block attributes (`@@unique`, `@@index`) to the generated model. */
export const prismaBlock = (...lines: string[]) => (schema: string) =>
  schema.replace(/\n\}\s*$/, `\n${lines.map((l) => `  ${l}`).join("\n")}\n}`);
