import { list } from "@keystone-6/core";
import { checkbox, integer, text, timestamp } from "@keystone-6/core/fields";
import { adminOnlyAccess } from "../../../../utils/access/presets";
import { resetStoreSettingsCache } from "../../../../utils/store/settings";
import { STORE_SETTINGS_DEFAULTS, STORE_SUBSCRIPTION_SETTINGS_DEFAULTS } from "../constants";

/**
 * Settings of the store that the team changes without a deploy: shipping, payment methods and the
 * bank account for transfers. One row (singleton). Read with `getStoreSettings`, which keeps it in
 * memory for a minute.
 *
 * Whether the store is open at all is not here: that is the `STORE_ENABLED` env var.
 */
export default list({
  access: adminOnlyAccess,
  isSingleton: true,
  // The list key already reads as a plural: Keystone needs a different name for the plural query.
  graphql: { plural: "ManyStoreSettings" },
  hooks: {
    afterOperation: async () => {
      resetStoreSettingsCache();
    },
  },
  fields: {
    shippingFlatCents: integer({
      defaultValue: STORE_SETTINGS_DEFAULTS.shippingFlatCents,
      validation: { isRequired: true, min: 0 },
      ui: { description: "Envío por pedido, en centavos." },
    }),
    freeShippingMinCents: integer({
      defaultValue: STORE_SETTINGS_DEFAULTS.freeShippingMinCents,
      validation: { min: 0 },
      ui: { description: "Desde este subtotal el envío es gratis. Vacío o 0 = nunca." },
    }),
    cardEnabled: checkbox({ defaultValue: STORE_SETTINGS_DEFAULTS.cardEnabled }),
    transferEnabled: checkbox({ defaultValue: STORE_SETTINGS_DEFAULTS.transferEnabled }),
    bankName: text(),
    bankBeneficiary: text(),
    bankClabe: text({ ui: { description: "18 dígitos." } }),
    bankNote: text({ ui: { displayMode: "textarea", description: "Indicaciones extra para quien transfiere." } }),
    transferExpiryHours: integer({
      defaultValue: STORE_SETTINGS_DEFAULTS.transferExpiryHours,
      validation: { isRequired: true, min: 1, max: 240 },
    }),
    cardExpiryMinutes: integer({
      defaultValue: STORE_SETTINGS_DEFAULTS.cardExpiryMinutes,
      validation: { isRequired: true, min: 10, max: 1440 },
    }),
    subscriptionDiscountPercent: integer({
      defaultValue: STORE_SUBSCRIPTION_SETTINGS_DEFAULTS.subscriptionDiscountPercent,
      validation: { isRequired: true, min: 0, max: 50 },
      ui: { description: "Pedidos recurrentes: % de descuento sobre el subtotal (0 = sin descuento)." },
    }),
    subscriptionFreeShipping: checkbox({
      defaultValue: STORE_SUBSCRIPTION_SETTINGS_DEFAULTS.subscriptionFreeShipping,
      ui: { description: "Pedidos recurrentes: el envío es gratis." },
    }),
    subscriptionReminderDays: integer({
      defaultValue: STORE_SUBSCRIPTION_SETTINGS_DEFAULTS.subscriptionReminderDays,
      validation: { isRequired: true, min: 1, max: 14 },
      ui: { description: "Pedidos recurrentes: cuántos días antes se avisa del siguiente pedido." },
    }),
    subscriptionMaxAutoIncreasePercent: integer({
      defaultValue: STORE_SUBSCRIPTION_SETTINGS_DEFAULTS.subscriptionMaxAutoIncreasePercent,
      validation: { isRequired: true, min: 0, max: 100 },
      ui: {
        description:
          "Pedidos recurrentes: si un precio sube hasta este %, se cobra y se avisa; si sube más, ese producto espera a que la persona acepte el precio nuevo.",
      },
    }),
    returnPolicy: text({ ui: { displayMode: "textarea" } }),
    supportWhatsapp: text({ ui: { description: "10 dígitos, para dudas de un pedido." } }),
    updatedAt: timestamp({ defaultValue: { kind: "now" }, db: { updatedAt: true } }),
  },
});
