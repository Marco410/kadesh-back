import { list } from "@keystone-6/core";
import { checkbox, integer, json, relationship, text } from "@keystone-6/core/fields";
import { forcePosCompany, posCatalogAccess } from "../../../utils/pos/access";
import { POS_ITEMS_MAX_TAKE } from "../constants";
import { costFieldAccess, createdAtField, posCompanyField, prismaBlock, updatedAtField } from "../fields";

/**
 * What is actually sold and counted: price, cost, SKU, barcodes and stock hang from here.
 * Money in MXN cents, taxes included, also `costCents` (what the supplier charged, with VAT). Only
 * roles with `cost.view` read the cost.
 */
export default list({
  access: posCatalogAccess,
  graphql: { maxTake: POS_ITEMS_MAX_TAKE },
  ui: { label: "POS · Variantes", listView: { initialColumns: ["company", "product", "title", "sku", "priceCents", "isActive"] } },
  db: { extendPrismaSchema: prismaBlock("@@unique([companyId, sku])") },
  hooks: {
    resolveInput: (args: any) => {
      const data = forcePosCompany(args);
      if (typeof data.sku === "string") data.sku = data.sku.trim() || null;
      return data;
    },
    validateInput: ({ operation, resolvedData, addValidationError }: any) => {
      if (operation === "delete") return;
      for (const field of ["priceCents", "costCents"]) {
        const value = resolvedData[field];
        if (typeof value === "number" && value < 0) addValidationError(`${field} no puede ser negativo.`);
      }
    },
  },
  fields: {
    company: posCompanyField(),
    product: relationship({ ref: "PosProduct.variants", many: false }),
    title: text({ ui: { description: "Por ejemplo «Talla M / Rojo». Vacío si el producto no tiene opciones." } }),
    options: json({ ui: { description: 'Opciones como objeto plano: { "Talla": "M" }' } }),
    sku: text({ db: { isNullable: true } }),
    priceCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    costCents: integer({ defaultValue: 0, access: costFieldAccess }),
    barcodes: relationship({ ref: "PosBarcode.variant", many: true }),
    order: integer({ defaultValue: 1 }),
    isActive: checkbox({ defaultValue: true }),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
