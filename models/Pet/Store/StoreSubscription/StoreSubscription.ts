import { list } from "@keystone-6/core";
import { calendarDay, integer, relationship, select, text, timestamp } from "@keystone-6/core/fields";
import { adminOnlyAccess } from "../../../../utils/access/presets";
import {
  STORE_SUBSCRIPTION_FREQUENCY_UNIT,
  STORE_SUBSCRIPTION_FREQUENCY_UNIT_OPTIONS,
  STORE_SUBSCRIPTION_STATUS,
  STORE_SUBSCRIPTION_STATUS_OPTIONS,
} from "../constants";

/**
 * A recurring order («Pedido recurrente»): products a person buys every N weeks or months. Any
 * signed-in person can have one; the pet is optional (set when it was created from a pet's page).
 *
 * The daily cron (`runStoreSubscriptions`) creates a regular `StoreOrder` on `nextRunDate` and
 * charges it off-session to the saved card. Failed charges are retried twice; then the order is
 * cancelled and this goes to `payment_failed`. See README.md («Pedidos recurrentes»).
 *
 * The shipping address is a copy (`ship*`), like an order's: deleting a saved address never breaks
 * a recurring order. Nothing writes it through the generated API: everything goes through
 * `utils/store/subscriptions.ts` and the `*StoreSubscription*` mutations.
 */
export default list({
  access: adminOnlyAccess,
  graphql: { maxTake: 100, omit: { create: true, update: true, delete: true } },
  db: {
    extendPrismaSchema: (schema) =>
      schema.replace(/\n\}\s*$/, "\n  @@index([status, nextRunDate])\n  @@index([status, nextRetryAt])\n}"),
  },
  ui: {
    labelField: "name",
    listView: {
      initialColumns: ["name", "user", "pet", "status", "frequencyUnit", "frequencyInterval", "nextRunDate"],
      initialSort: { field: "createdAt", direction: "DESC" },
    },
  },
  fields: {
    user: relationship({ ref: "User", many: false }),
    pet: relationship({ ref: "Pet", many: false, ui: { description: "Opcional." } }),
    name: text({ ui: { description: "Opcional, lo pone la persona («Croquetas del mes»)." } }),

    status: select({
      type: "string",
      options: STORE_SUBSCRIPTION_STATUS_OPTIONS,
      defaultValue: STORE_SUBSCRIPTION_STATUS.ACTIVE,
      validation: { isRequired: true },
    }),
    frequencyUnit: select({
      type: "string",
      options: STORE_SUBSCRIPTION_FREQUENCY_UNIT_OPTIONS,
      defaultValue: STORE_SUBSCRIPTION_FREQUENCY_UNIT.MONTH,
      validation: { isRequired: true },
    }),
    frequencyInterval: integer({ defaultValue: 1, validation: { isRequired: true, min: 1, max: 12 } }),
    /**
     * Day of the month the monthly cycles fall on (1–31). A recurring order of the 31st runs on the
     * last day of shorter months and goes back to the 31st after.
     */
    anchorDay: integer({ defaultValue: 1, validation: { min: 1, max: 31 } }),
    nextRunDate: calendarDay({ ui: { description: "Día (hora de CDMX) en que se crea y cobra el siguiente pedido." } }),
    /** The upcoming-order reminder was already sent for this `nextRunDate`. */
    reminderSentFor: calendarDay(),

    stripePaymentMethodId: text({ ui: { itemView: { fieldMode: "read" } } }),
    cardBrand: text(),
    cardLast4: text(),
    cardExpMonth: integer(),
    cardExpYear: integer(),

    /** Order of the cycle in progress while it is unpaid; empty once paid or given up. */
    currentOrder: relationship({ ref: "StoreOrder", many: false }),
    /** Failed charges of the current cycle. */
    failedAttempts: integer({ defaultValue: 0, validation: { isRequired: true } }),
    nextRetryAt: timestamp(),
    lastFailureReason: text(),
    pausedReason: text(),
    cancelledAt: timestamp(),

    shipRecipientName: text(),
    shipPhone: text(),
    shipStreet: text(),
    shipExteriorNumber: text(),
    shipInteriorNumber: text(),
    shipNeighborhood: text(),
    shipCity: text(),
    shipStateCode: text(),
    shipPostalCode: text(),
    shipReferences: text(),

    items: relationship({ ref: "StoreSubscriptionItem.subscription", many: true }),
    orders: relationship({ ref: "StoreOrder.subscription", many: true }),

    createdAt: timestamp({ defaultValue: { kind: "now" } }),
    updatedAt: timestamp({ defaultValue: { kind: "now" }, db: { updatedAt: true } }),
  },
});
