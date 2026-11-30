import { list } from "@keystone-6/core";
import { integer, relationship, select, timestamp } from "@keystone-6/core/fields";
import { adminOnlyAccess } from "../../../../utils/access/presets";
import { STORE_SUBSCRIPTION_PRICE_STATUS, STORE_SUBSCRIPTION_PRICE_STATUS_OPTIONS } from "../constants";

/**
 * A line of a recurring order: a variant and how many. `acceptedUnitPriceCents` is the price the
 * person agreed to; each cycle compares the current price against it (see README.md, «Cambios de
 * precio»).
 */
export default list({
  access: adminOnlyAccess,
  graphql: { maxTake: 100, omit: { create: true, update: true, delete: true } },
  ui: {
    listView: { initialColumns: ["subscription", "variant", "quantity", "acceptedUnitPriceCents", "priceStatus"] },
  },
  fields: {
    subscription: relationship({ ref: "StoreSubscription.items", many: false }),
    variant: relationship({ ref: "StoreProductVariant", many: false }),
    quantity: integer({ defaultValue: 1, validation: { isRequired: true, min: 1, max: 20 } }),
    acceptedUnitPriceCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    priceStatus: select({
      type: "string",
      options: STORE_SUBSCRIPTION_PRICE_STATUS_OPTIONS,
      defaultValue: STORE_SUBSCRIPTION_PRICE_STATUS.OK,
      validation: { isRequired: true },
    }),
    createdAt: timestamp({ defaultValue: { kind: "now" } }),
  },
});
