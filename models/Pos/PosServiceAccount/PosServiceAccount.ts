import { list } from "@keystone-6/core";
import { checkbox, integer, json, text, timestamp } from "@keystone-6/core/fields";
import { isPlatformAdmin } from "../../../utils/access/tenant";
import { clearServiceAccountCache } from "../../../utils/pos/servicePayments";
import { POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField, updatedAtField } from "../fields";

/**
 * A business's services and top-ups account with Red Nacional de Pagos (managed network). One per
 * business (`key` = company id). Services are on for every business: a business without a row
 * uses the defaults, and the row is created the first time it is saved.
 *
 * Kadesh's team creates each store in RNP's portal, which gives its username, password and bank
 * reference; tells RNP which user it is, so they enable selling through the WebService; and makes
 * the store's API key signed in as that store. The username and password of the portal are also the
 * WebService's: with the API key they are the access every call carries. The team types them, the
 * commission, and turns the service on or off from the company's Kadesh POS tab in Negocios
 * (`adminSavePosServiceAccount`). The API key is stored encrypted (AES-256-GCM,
 * utils/helpers/encryption.ts): it is never returned by the API, never shown, never logged; only
 * its last four characters are kept to tell keys apart. The owner or a manager
 * (`services.manage`) sets only the bill fee and the low-balance alerts
 * from the POS panel (`posSaveServiceSettings`). The store deposits its balance at RNP with its bank
 * reference: Kadesh never receives the money. Without the three values of its access the store
 * cannot sell with RNP (the mock needs none). `storeReference` is an old value, never sent to RNP.
 *
 * Services are locked until Kadesh activates the store. The owner or a manager asks for them from
 * the POS (`posRequestServices`: `requestedAt`, `requestName`, `requestEmail`), the team marks the
 * request as started (`reviewStartedAt`) and, when the portal's username, password and bank
 * reference are all saved, `activatedAt` is set and the register can sell. `isActive` is only a
 * pause switch on top of that.
 *
 * It also keeps the store's sign-in to the top-ups portal (`portal*`): username, password and the
 * bank reference the portal gives when the point of sale is created. The store only sees the bank
 * reference, as the concept of its deposits, next to the accounts it transfers to
 * (`*DepositAccounts`). The password is encrypted, and unlike the API key it can be read
 * back, one at a time and with a trace in the activity log (`adminRevealPosPortalPassword`).
 *
 * Only platform admins read or write it through the generated API: the POS reads it through
 * custom queries scoped to the session's business.
 */
const adminOnly = ({ session }: any) => isPlatformAdmin(session);

/** `[{ bank, holder, clabe }]`: empty, or from 2 to 10 (utils/pos/depositAccounts.ts). */
const depositAccountsField = (description: string) =>
  json({
    defaultValue: [],
    graphql: { omit: { create: true, update: true } },
    ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" }, description },
  });

const depositField = (description: string) =>
  text({
    db: { isNullable: true },
    graphql: { omit: { create: true, update: true } },
    ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" }, description },
  });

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
    storeReference: text({ ui: { description: "Referencia anterior de la tienda. La de sus depósitos es la referencia bancaria del portal." } }),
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
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" }, description: "Concepto o referencia bancaria que da el portal. La tienda la ve en su POS para sus depósitos." },
    }),
    /** Where the store transfers to top up each balance. Written only by `adminSavePosDepositAccounts`; the store reads them. */
    rechargesDepositAccounts: depositAccountsField("Cuentas para depositar recargas: banco, beneficiario y CLABE de cada una."),
    servicesDepositAccounts: depositAccountsField("Cuentas para depositar pagos de servicios."),
    /** Old single accounts: a copy of the first of each list, for fronts published before the lists. */
    depositRechargesBank: depositField("Banco de la cuenta para depositar recargas."),
    depositRechargesHolder: depositField("Beneficiario de la cuenta de recargas."),
    depositRechargesClabe: depositField("CLABE de la cuenta de recargas."),
    depositServicesBank: depositField("Banco de la cuenta para depositar pagos de servicios."),
    depositServicesHolder: depositField("Beneficiario de la cuenta de servicios."),
    depositServicesClabe: depositField("CLABE de la cuenta de servicios."),
    /** The store's request to turn services on. Written only by `posRequestServices`. */
    requestedAt: timestamp({
      db: { isNullable: true },
      graphql: { omit: { create: true, update: true } },
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" }, description: "Cuándo pidió la tienda activar servicios y recargas." },
    }),
    requestName: text({
      db: { isNullable: true },
      graphql: { omit: { create: true, update: true } },
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" }, description: "Nombre completo de quien hizo la solicitud." },
    }),
    requestEmail: text({
      db: { isNullable: true },
      graphql: { omit: { create: true, update: true } },
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" }, description: "Correo de la cuenta que hizo la solicitud." },
    }),
    /** Kadesh's team started the registration. */
    reviewStartedAt: timestamp({
      db: { isNullable: true },
      graphql: { omit: { create: true, update: true } },
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" } },
    }),
    /** Null = locked. Set by `adminSavePosPortalAccess` while the three portal values are saved. */
    activatedAt: timestamp({
      db: { isNullable: true },
      graphql: { omit: { create: true, update: true } },
      ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" }, description: "Desde cuándo está activada la tienda. Vacío = bloqueada." },
    }),
    isActive: checkbox({ defaultValue: true, ui: { description: "Apagador: en falso pausa servicios y recargas en una tienda ya activada." } }),
    rechargeCommissionBps: integer({
      defaultValue: 0,
      validation: { isRequired: true, min: 0, max: 699 },
      ui: { description: "Comisión de la tienda en recargas y paquetes, en centésimas de punto (500 = 5 %). Menor al 7 %." },
    }),
    billFeeCents: integer({
      defaultValue: 1000,
      validation: { isRequired: true, min: 701, max: 10_000 },
      ui: { description: "Cuota que la tienda cobra al cliente por cada pago de servicio, en centavos. Mayor a 700: lo que le cuesta cada pago." },
    }),
    lowRechargesCents: integer({ defaultValue: 50_000, validation: { isRequired: true, min: 0 } }),
    lowServicesCents: integer({ defaultValue: 100_000, validation: { isRequired: true, min: 0 } }),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
