import { list } from "@keystone-6/core";
import { checkbox, text } from "@keystone-6/core/fields";
import { forcePosCompany, posCatalogAccess } from "../../../utils/pos/access";
import { validateVisualInput } from "../../../utils/pos/visual";
import { POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField } from "../fields";

export default list({
  access: posCatalogAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Categorías", listView: { initialColumns: ["company", "name", "isActive"] } },
  hooks: { resolveInput: forcePosCompany, validateInput: validateVisualInput },
  fields: {
    company: posCompanyField(),
    name: text({ validation: { isRequired: true } }),
    icon: text({ ui: { description: "Clave del icono en la caja, p. ej. soft-drink." } }),
    color: text({ ui: { description: "Color en la caja, #RRGGBB." } }),
    isActive: checkbox({ defaultValue: true }),
    createdAt: createdAtField(),
  },
});
