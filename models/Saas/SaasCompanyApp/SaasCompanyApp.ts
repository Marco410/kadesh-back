import { list } from "@keystone-6/core";
import { checkbox, float, relationship, select, text, timestamp } from "@keystone-6/core/fields";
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
    listView: {
      initialColumns: ["company", "app", "status", "trialEndsAt", "graceEndsAt", "planName", "currentPeriodEnd"],
    },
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
    /**
     * Paid plan (Stripe subscription). Only the server writes these: `posSubscribe` and the Stripe
     * webhook (utils/pos/billing.ts). `plan*` are a snapshot of what was contracted.
     */
    plan: relationship({ ref: "SaasPlan", many: false }),
    planCost: float(),
    planFrequency: text(),
    planCurrency: text(),
    planStripePriceId: text(),
    /** Who pays: the account whose card and Stripe customer are used. */
    billingUser: relationship({ ref: "User", many: false }),
    paymentMethod: relationship({ ref: "SaasPaymentMethod", many: false }),
    stripeCustomerId: text({ db: { isNullable: true } }),
    stripeSubscriptionId: text({ isIndexed: "unique", db: { isNullable: true } }),
    currentPeriodEnd: timestamp(),
    /** The owner cancelled: it keeps working until `currentPeriodEnd`, then turns read-only. */
    cancelAtPeriodEnd: checkbox({ defaultValue: false }),
    activatedAt: timestamp({ defaultValue: { kind: "now" } }),
    /**
     * First day of the paid plan. Its monthly AI credits renew on this day, not on the 1st
     * (utils/pos/creditCycle.ts). Empty during the trial. Written by `applyPosSubscription`.
     */
    creditsAnchorAt: timestamp({ db: { isNullable: true } }),
    createdAt: timestamp({ defaultValue: { kind: "now" } }),
  },
});
