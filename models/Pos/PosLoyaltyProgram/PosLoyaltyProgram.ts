import { list } from "@keystone-6/core";
import { checkbox, integer, relationship, select, text } from "@keystone-6/core/fields";
import { posLedgerAccess } from "../../../utils/pos/access";
import { POS_LOYALTY_REWARD_TYPE, POS_LOYALTY_REWARD_TYPE_OPTIONS, POS_LOYALTY_STAMPS_DEFAULT } from "../constants";
import { createdAtField, posCompanyField, updatedAtField } from "../fields";

/**
 * The stamp card of a business: one per company (`key` = companyId). Written only by
 * `posSaveLoyaltyProgram`. A visit (a paid sale with the customer identified, at most one per
 * business day, at least `minPurchaseCents`) adds a stamp; `stampsRequired` stamps give a reward.
 * `joinSlug` is the public id of the counter QR (`/unirse/<slug>`); regenerating it retires old posters.
 */
export default list({
  access: posLedgerAccess,
  ui: { label: "POS · Programa de lealtad", listView: { initialColumns: ["company", "cardTitle", "stampsRequired", "rewardType", "isActive"] } },
  fields: {
    company: posCompanyField(),
    key: text({ isIndexed: "unique", validation: { isRequired: true } }),
    isActive: checkbox({ defaultValue: true }),
    cardTitle: text({ defaultValue: "Tarjeta de cliente frecuente" }),
    stampsRequired: integer({ defaultValue: POS_LOYALTY_STAMPS_DEFAULT, validation: { isRequired: true } }),
    minPurchaseCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    rewardType: select({ type: "string", options: POS_LOYALTY_REWARD_TYPE_OPTIONS, defaultValue: POS_LOYALTY_REWARD_TYPE.PRODUCT, validation: { isRequired: true } }),
    rewardVariant: relationship({ ref: "PosVariant", many: false }),
    rewardPercent: integer({ defaultValue: 0 }),
    rewardAmountCents: integer({ defaultValue: 0 }),
    /** What the customer reads: "Un café gratis". */
    rewardLabel: text(),
    brandColor: text({ defaultValue: "#D7263D" }),
    terms: text(),
    joinSlug: text({ isIndexed: "unique", validation: { isRequired: true } }),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
