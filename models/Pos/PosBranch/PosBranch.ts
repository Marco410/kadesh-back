import { list } from "@keystone-6/core";
import { posChangeLogHook } from "../../../utils/pos/activityHooks";
import { checkbox, integer, json, relationship, text } from "@keystone-6/core/fields";
import { forcePosCompany, posSettingsAccess } from "../../../utils/pos/access";
import { POS_DEFAULT_TIME_ZONE, POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField } from "../fields";
import { planLimitHook } from "../../../utils/pos/plan";

/**
 * A store of the business. Sales take their folio from here: `folioSeries` + `nextFolio`, which
 * only `posCheckout` moves (one atomic UPDATE inside the sale statement), so it is not writable
 * through the API.
 */
const planLimit = planLimitHook("branches");

export default list({
  access: posSettingsAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Sucursales", listView: { initialColumns: ["company", "name", "folioSeries", "nextFolio", "isActive"] } },
  hooks: {
    afterOperation: posChangeLogHook("branch"),
    resolveInput: forcePosCompany,
    validateInput: async (args: any) => {
      const { operation, resolvedData, addValidationError } = args;
      if (operation === "delete") return;
      await planLimit(args);
      const series = resolvedData.folioSeries;
      if (typeof series === "string" && !/^[A-Z0-9]{1,6}$/.test(series)) {
        addValidationError("La serie del folio usa de 1 a 6 letras mayúsculas o números.");
      }
      const tz = resolvedData.timeZone;
      if (typeof tz === "string") {
        try {
          new Intl.DateTimeFormat("es-MX", { timeZone: tz });
        } catch {
          addValidationError("Zona horaria no válida.");
        }
      }
    },
  },
  fields: {
    company: posCompanyField(),
    name: text({ validation: { isRequired: true } }),
    address: text(),
    phone: text(),
    timeZone: text({ defaultValue: POS_DEFAULT_TIME_ZONE }),
    folioSeries: text({ defaultValue: "A" }),
    nextFolio: integer({ defaultValue: 1, validation: { isRequired: true }, graphql: { omit: { create: true, update: true } } }),
    ticketHeader: text({ ui: { displayMode: "textarea" } }),
    ticketFooter: text({ ui: { displayMode: "textarea" } }),
    isActive: checkbox({ defaultValue: true }),
    /**
     * Variant ids pinned as quick keys in this branch's register, in order (at most
     * POS_QUICK_KEYS_MAX). Written only by `posSaveQuickKeys`; read by `posQuickKeys`, which
     * skips ids of deleted or inactive products.
     */
    quickKeys: json({ defaultValue: [], graphql: { omit: { create: true, update: true } } }),
    registers: relationship({ ref: "PosRegister.branch", many: true }),
    createdAt: createdAtField(),
  },
});
