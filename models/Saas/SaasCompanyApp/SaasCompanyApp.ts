import { list } from "@keystone-6/core";
import { relationship, select, text, timestamp } from "@keystone-6/core/fields";
import { adminOnly, nobody } from "../../../utils/access/presets";
import { getSessionCompanyId, isPlatformAdmin } from "../../../utils/access/tenant";
import { clearPosAppStateCache } from "../../../utils/pos/app";
import { COMPANY_APP_OPTIONS, COMPANY_APP_STATUS, COMPANY_APP_STATUS_OPTIONS } from "./constants";

/**
 * Which Kadesh apps a company has (POS, Negocios, Pet, Food), with its state. One row per company
 * and app (`@@unique([companyId, app])`). Today only the POS reads it (utils/pos/app.ts).
 *
 * A company reads its own rows; only a platform admin or the server (sudo, e.g. `posActivate`)
 * writes them.
 */
export default list({
  access: {
    operation: {
      query: ({ session }: any) => isPlatformAdmin(session) || !!getSessionCompanyId(session),
      create: adminOnly,
      update: adminOnly,
      delete: nobody,
    },
    filter: {
      query: ({ session }: any) => {
        if (isPlatformAdmin(session)) return true;
        const companyId = getSessionCompanyId(session);
        return companyId ? { company: { id: { equals: companyId } } } : false;
      },
    },
  },
  graphql: { maxTake: 100 },
  ui: {
    label: "Apps de la empresa",
    listView: { initialColumns: ["company", "app", "status", "trialEndsAt", "graceEndsAt", "planName"] },
  },
  db: {
    extendPrismaSchema: (schema) => schema.replace(/\n\}\s*$/, "\n  @@unique([companyId, app])\n}"),
  },
  hooks: {
    afterOperation: ({ item, originalItem }: any) => {
      clearPosAppStateCache(item?.companyId ?? originalItem?.companyId ?? null);
    },
  },
  fields: {
    company: relationship({ ref: "SaasCompany", many: false }),
    app: select({ type: "string", options: COMPANY_APP_OPTIONS, validation: { isRequired: true } }),
    status: select({
      type: "string",
      options: COMPANY_APP_STATUS_OPTIONS,
      defaultValue: COMPANY_APP_STATUS.TRIAL,
      validation: { isRequired: true },
    }),
    trialEndsAt: timestamp(),
    graceEndsAt: timestamp(),
    planName: text(),
    activatedAt: timestamp({ defaultValue: { kind: "now" } }),
    createdAt: timestamp({ defaultValue: { kind: "now" } }),
  },
});
