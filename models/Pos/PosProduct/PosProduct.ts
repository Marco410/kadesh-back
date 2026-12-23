import { list } from "@keystone-6/core";
import { checkbox, image, integer, relationship, select, text } from "@keystone-6/core/fields";
import { normalizeSearchText } from "../../../utils/helpers/normalizeSearchText";
import { forcePosCompany, posCatalogAccess } from "../../../utils/pos/access";
import { visualError } from "../../../utils/pos/visual";
import { POS_DEFAULT_TAX_BPS, POS_MAX_TAKE, POS_PRODUCT_TYPE, POS_PRODUCT_TYPE_OPTIONS, POS_UNIT_OPTIONS } from "../constants";
import { createdAtField, posCompanyField, prismaBlock, updatedAtField } from "../fields";

/**
 * What the business sells. Prices, costs, stock and barcodes live on its variants
 * (`PosVariant`): a product without options has one variant with an empty title.
 *
 * Taxes are in basis points and prices include them (1600 = 16 % VAT). `nameSearch` is
 * `normalizeSearchText(name)`, kept by this hook, so search ignores accents and case.
 */
export default list({
  access: posCatalogAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Productos", listView: { initialColumns: ["company", "name", "type", "category", "isActive"] } },
  db: { extendPrismaSchema: prismaBlock("@@index([companyId, nameSearch])") },
  hooks: {
    resolveInput: (args: any) => {
      const data = forcePosCompany(args);
      if (typeof data.name === "string") data.nameSearch = normalizeSearchText(data.name);
      return data;
    },
    validateInput: ({ operation, resolvedData, addValidationError }: any) => {
      if (operation === "delete") return;
      const badVisual = visualError(resolvedData);
      if (badVisual) addValidationError(badVisual);
      for (const field of ["taxBps", "iepsBps"]) {
        const value = resolvedData[field];
        if (typeof value === "number" && (value < 0 || value > 10_000)) addValidationError(`${field} va de 0 a 10000.`);
      }
    },
  },
  fields: {
    company: posCompanyField(),
    name: text({ validation: { isRequired: true } }),
    nameSearch: text({ graphql: { omit: { create: true, update: true } }, ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" } } }),
    description: text({ ui: { displayMode: "textarea" } }),
    type: select({ type: "string", options: POS_PRODUCT_TYPE_OPTIONS, defaultValue: POS_PRODUCT_TYPE.PIECE, validation: { isRequired: true } }),
    unit: select({ type: "string", options: POS_UNIT_OPTIONS, defaultValue: "pz", validation: { isRequired: true } }),
    taxBps: integer({ defaultValue: POS_DEFAULT_TAX_BPS, validation: { isRequired: true }, ui: { description: "IVA en puntos base: 1600 = 16 %, 0 = tasa cero." } }),
    iepsBps: integer({ defaultValue: 0, validation: { isRequired: true }, ui: { description: "IEPS en puntos base." } }),
    vatExempt: checkbox({ defaultValue: false, ui: { description: "Exento de IVA (distinto de tasa 0 %). Con exento, taxBps es 0." } }),
    satProductKey: text({ ui: { description: "Clave de producto o servicio del SAT (para facturar en fase 4)." } }),
    satUnitKey: text({ ui: { description: "Clave de unidad del SAT, p. ej. H87 (pieza) o KGM." } }),
    sellWithoutStock: checkbox({ defaultValue: false, ui: { description: "Se vende aunque no haya existencia." } }),
    image: image({ storage: "s3_pos" }),
    icon: text({ ui: { description: "Icono propio mientras no hay foto. Vacío: el de su categoría o marca." } }),
    color: text({ ui: { description: "Color propio, #RRGGBB. Vacío: el de su categoría o marca." } }),
    category: relationship({ ref: "PosCategory", many: false }),
    brand: relationship({ ref: "PosBrand", many: false }),
    variants: relationship({ ref: "PosVariant.product", many: true }),
    needsReview: checkbox({ defaultValue: false, ui: { description: "Dado de alta rápido en la caja: falta revisar categoría, costo y existencia." } }),
    isActive: checkbox({ defaultValue: true }),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
