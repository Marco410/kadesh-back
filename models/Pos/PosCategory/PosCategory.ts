import { list } from "@keystone-6/core";
import { checkbox, text } from "@keystone-6/core/fields";
import { forcePosCompany, posCatalogAccess } from "../../../utils/pos/access";
import { POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField } from "../fields";

export default list({
  access: posCatalogAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Categorías", listView: { initialColumns: ["company", "name", "isActive"] } },
  hooks: { resolveInput: forcePosCompany },
  fields: {
    company: posCompanyField(),
    name: text({ validation: { isRequired: true } }),
    color: text(),
    isActive: checkbox({ defaultValue: true }),
    createdAt: createdAtField(),
  },
});
