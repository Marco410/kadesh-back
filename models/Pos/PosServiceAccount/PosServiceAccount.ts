import { list } from "@keystone-6/core";
import { checkbox, integer, text } from "@keystone-6/core/fields";
import { isPlatformAdmin } from "../../../utils/access/tenant";
import { clearServiceAccountCache } from "../../../utils/pos/servicePayments";
import { POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField, updatedAtField } from "../fields";

/**
 * A business's services and top-ups account with Red Nacional de Pagos (managed network). One per
 * business (`key` = company id). Kadesh's team turns it on and types the store's reference with
 * RNP in the Admin UI; the owner or a manager (`services.manage`) sets the fee, the commission and
 * the low-balance alerts from the POS panel (`posSaveServiceSettings`). The store deposits its
 * balance at RNP with that reference: Kadesh never receives the money.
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
  ui: { label: "POS · Servicios y recargas (cuentas)", labelField: "storeReference", listView: { initialColumns: ["company", "storeReference", "isActive", "updatedAt"] } },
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
    storeReference: text({ validation: { isRequired: true }, ui: { description: "Referencia de la tienda con RNP: con ella deposita su saldo." } }),
    isActive: checkbox({ defaultValue: false, ui: { description: "Prende servicios y recargas en la caja de este negocio." } }),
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
