import { list } from "@keystone-6/core";
import { checkbox, integer, relationship, text } from "@keystone-6/core/fields";
import { posLedgerAccessWith, posSalesFilter } from "../../../utils/pos/access";
import { POS_ITEMS_MAX_TAKE } from "../constants";
import { costFieldAccess, posCompanyField } from "../fields";

/**
 * A line of a ticket. Name, price, cost and taxes are copied at the time of the sale, so changing
 * a product never changes past sales or reports.
 */
export default list({
  access: posLedgerAccessWith(
    posSalesFilter(
      (staffId) => ({ sale: { staff: { id: { equals: staffId } } } }),
      (ids) => ({ sale: { branch: { id: { in: ids } } } }),
    ),
  ),
  graphql: { maxTake: POS_ITEMS_MAX_TAKE },
  ui: { label: "POS · Partidas", listView: { initialColumns: ["sale", "name", "quantityMilli", "unitPriceCents", "lineTotalCents"] } },
    fields: {
    company: posCompanyField(),
    sale: relationship({ ref: "PosSale.items", many: false }),
    variant: relationship({ ref: "PosVariant", many: false }),
    name: text({ validation: { isRequired: true } }),
    sku: text(),
    unit: text(),
    quantityMilli: integer({ validation: { isRequired: true } }),
    unitPriceCents: integer({ validation: { isRequired: true } }),
    unitCostCents: integer({ defaultValue: 0, access: costFieldAccess }),
    taxBps: integer({ defaultValue: 0 }),
    iepsBps: integer({ defaultValue: 0 }),
    discountCents: integer({ defaultValue: 0 }),
    /** All the taxes inside the line (IVA + IEPS); `iepsCents` is the IEPS part. */
    taxCents: integer({ defaultValue: 0 }),
    iepsCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    /** Sold as exempt from VAT (not 0 %), copied from the product. */
    vatExempt: checkbox({ defaultValue: false }),
    lineTotalCents: integer({ validation: { isRequired: true } }),
    /** Quantity already returned (devoluciones), in thousandths; never more than `quantityMilli`. */
    returnedMilli: integer({ defaultValue: 0, validation: { isRequired: true }, graphql: { omit: { create: true, update: true } } }),
  },
});
