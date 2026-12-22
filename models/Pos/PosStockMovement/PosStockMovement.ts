import { list } from "@keystone-6/core";
import { checkbox, integer, relationship, select, text } from "@keystone-6/core/fields";
import { posPermissionLedgerAccess } from "../../../utils/pos/access";
import { POS_PERMISSION } from "../permissions";
import { POS_ITEMS_MAX_TAKE, POS_STOCK_MOVEMENT_TYPE_OPTIONS } from "../constants";
import { costFieldAccess, createdAtField, posCompanyField, prismaBlock } from "../fields";

/**
 * Kárdex: one row per change of stock, with sign (sale = negative). `resultingMilli` is the stock
 * right after it. `needsReview` marks a sale that left the stock below zero. Never edited or
 * deleted: a mistake is fixed with another movement.
 */
export default list({
  // The kárdex in Inventario: whoever adjusts stock, edits the catalog or sees reports, in their branches.
  access: posPermissionLedgerAccess(
    [POS_PERMISSION.STOCK_EDIT, POS_PERMISSION.CATALOG_EDIT, POS_PERMISSION.REPORTS_VIEW],
    (ids) => ({ branch: { id: { in: ids } } }),
  ),
  graphql: { maxTake: POS_ITEMS_MAX_TAKE },
  ui: { label: "POS · Kárdex", listView: { initialColumns: ["createdAt", "type", "variant", "branch", "quantityMilli", "resultingMilli", "staff"] } },
  db: { extendPrismaSchema: prismaBlock("@@index([variantId, branchId, createdAt])", "@@index([companyId, createdAt])") },
  fields: {
    company: posCompanyField(),
    type: select({ type: "string", options: POS_STOCK_MOVEMENT_TYPE_OPTIONS, validation: { isRequired: true } }),
    quantityMilli: integer({ validation: { isRequired: true } }),
    resultingMilli: integer({ validation: { isRequired: true } }),
    unitCostCents: integer({ defaultValue: 0, access: costFieldAccess }),
    reason: text(),
    note: text(),
    needsReview: checkbox({ defaultValue: false }),
    variant: relationship({ ref: "PosVariant", many: false }),
    branch: relationship({ ref: "PosBranch", many: false }),
    staff: relationship({ ref: "PosStaff", many: false }),
    authorizedBy: relationship({ ref: "PosStaff", many: false }),
    sale: relationship({ ref: "PosSale", many: false }),
    createdAt: createdAtField(),
  },
});
