import { list } from "@keystone-6/core";
import { checkbox, integer, text, timestamp } from "@keystone-6/core/fields";
import { isPlatformAdmin } from "../../../utils/access/tenant";
import { clearServiceAccountCache } from "../../../utils/pos/servicePayments";
import { POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField, updatedAtField } from "../fields";

/**
 * A business's services and top-ups account with Red Nacional de Pagos (managed network). One per
 * business (`key` = company id). Services are on for every business: a business without a row
 * uses the defaults, and the row is created the first time it is saved.
 *
 * RNP registers each store: Kadesh sends the store's data and the commission assigned to it, and
 * RNP answers with the store's reference and its own API key. Kadesh's team types both, the
 * commission, and turns the service on or off from the company's Kadesh POS tab in Negocios
 * (`adminSavePosServiceAccount`). The API key is stored encrypted (AES-256-GCM,
 * utils/helpers/encryption.ts): it is never returned by the API, never shown, never logged; only
 * its last four characters are kept to tell keys apart. The owner or a manager
 * (`services.manage`) sets only the bill fee and the low-balance alerts
 * from the POS panel (`posSaveServiceSettings`). The store deposits its balance at RNP with that
 * reference: Kadesh never receives the money. Without a reference the store cannot sell with RNP
 * (the mock needs none).
 *
 * It also keeps the store's sign-in to the top-ups portal (`portal*`): username, password and the
 * bank reference the portal gives when the point of sale is created. It is Kadesh's team's own
 * record: the POS never reads it. The password is encrypted, and unlike the API key it can be read
 * back, one at a time and with a trace in the activity log (`adminRevealPosPortalPassword`).
 *
 * Only platform admins read or write it through the generated API: the POS reads it through
 * custom queries scoped to the session's business.
 */
const adminOnly = ({ session }: any) => isPlatformAdmin(session);

export default list({
  access: {
    operation: { query: adminOnly, create: adminOnly, update: adminOnly, delete: () => false },
    filter: { query: adminOnly },
  },
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Servicios y recargas (cuentas)", labelField: "key", listView: { initialColumns: ["company", "storeReference", "isActive", "updatedAt"] } },
  hooks: {
    // One per business: the key is always the company's id.
    resolveInput: async ({ resolvedData, item }) => {
      const companyId = (resolvedData as any).company?.connect?.id ?? (item as any)?.companyId ?? null;
      return companyId ? { ...resolvedData, key: companyId } : resolvedData;
    },
    afterOperation: async ({ item, originalItem }) => {
      clearServiceAccountCache(((item ?? originalItem) as any)?.companyId ?? null);
    },
  },
  fields: {
    company: posCompanyField(),
    key: text({
      isIndexed: "unique",
      validation: { isRequired: true },
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" }, description: "El id del negocio: lo pone el servidor (uno por negocio)." },
    }),
    storeReference: text({ ui: { description: "Referencia de la tienda con RNP: con ella deposita su saldo. Vacía mientras no esté dada de alta." } }),
    /** The store's own API key with RNP, encrypted. Written only by `adminSavePosServiceAccount`. */
    apiKeyEnc: text({
      db: { isNullable: true },
      graphql: { omit: true },
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "hidden" }, listView: { fieldMode: "hidden" } },
    }),
    apiKeyLast4: text({
      db: { isNullable: true },
      graphql: { omit: { create: true, update: true } },
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" }, description: "Últimos 4 caracteres de la API Key de RNP, para distinguirla." },
    }),
    apiKeySetAt: timestamp({
      db: { isNullable: true },
      graphql: { omit: { create: true, update: true } },
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" } },
    }),
    /** Sign-in to the top-ups portal. Written only by `adminSavePosPortalAccess`. */
    portalUsername: text({
      db: { isNullable: true },
      graphql: { omit: { create: true, update: true } },
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" }, description: "Usuario de la tienda en el portal de recargas. Solo lo ve el equipo de Kadesh." },
    }),
    portalPasswordEnc: text({
      db: { isNullable: true },
      graphql: { omit: true },
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "hidden" }, listView: { fieldMode: "hidden" } },
    }),
    portalPasswordSetAt: timestamp({
      db: { isNullable: true },
      graphql: { omit: { create: true, update: true } },
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" } },
    }),
    portalBankReference: text({
      db: { isNullable: true },
      graphql: { omit: { create: true, update: true } },
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" }, description: "Concepto o referencia bancaria que da el portal. Solo lo ve el equipo de Kadesh." },
    }),
    isActive: checkbox({ defaultValue: true, ui: { description: "Servicios y recargas en la caja de este negocio (prendido por omisión)." } }),
    rechargeCommissionBps: integer({
      defaultValue: 0,
      validation: { isRequired: true, min: 0, max: 699 },
      ui: { description: "Comisión de la tienda en recargas y paquetes, en centésimas de punto (500 = 5 %). Menor al 7 %." },
    }),
    billFeeCents: integer({
      defaultValue: 1000,
      validation: { isRequired: true, min: 0, max: 10_000 },
      ui: { description: "Cuota que la tienda cobra al cliente por cada pago de servicio, en centavos." },
    }),
    lowRechargesCents: integer({ defaultValue: 50_000, validation: { isRequired: true, min: 0 } }),
    lowServicesCents: integer({ defaultValue: 100_000, validation: { isRequired: true, min: 0 } }),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
