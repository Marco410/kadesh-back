import { list } from "@keystone-6/core";
import { relationship, text } from "@keystone-6/core/fields";
import { forcePosCompany, posCatalogAccess } from "../../../utils/pos/access";
import { POS_ITEMS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField, prismaBlock } from "../fields";

/** A barcode of a variant. A variant can have several; a code is unique inside a business. */
export default list({
  access: posCatalogAccess,
  graphql: { maxTake: POS_ITEMS_MAX_TAKE },
  ui: { label: "POS · Códigos de barras", labelField: "code", listView: { initialColumns: ["company", "code", "variant"] } },
  db: { extendPrismaSchema: prismaBlock("@@unique([companyId, code])") },
  hooks: {
    resolveInput: (args: any) => {
      const data = forcePosCompany(args);
      if (typeof data.code === "string") data.code = data.code.trim();
      return data;
    },
  },
  fields: {
    company: posCompanyField(),
    code: text({ validation: { isRequired: true } }),
    variant: relationship({ ref: "PosVariant.barcodes", many: false }),
    createdAt: createdAtField(),
  },
});
