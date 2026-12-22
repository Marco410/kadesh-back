import { list } from "@keystone-6/core";
import { integer, relationship, timestamp } from "@keystone-6/core/fields";
import { forcePosCompany, posEditableAccess } from "../../../utils/pos/access";
import { POS_ITEMS_MAX_TAKE } from "../constants";
import { posCompanyField, prismaBlock, updatedAtField } from "../fields";
import { POS_PERMISSION } from "../permissions";

/**
 * Stock of a variant in a branch, in thousandths (1 piece = 1000). One row per pair.
 *
 * `countedAt` empty = "sin contar": the store started selling before counting this product, so
 * the register does not block a sale for lack of stock (the quantity can go below zero). The first
 * count (posAdjustStock with mode "set") or an import with stock sets it.
 *
 * `quantityMilli` changes only through movements: every sale, cancellation, adjustment or import
 * writes a `PosStockMovement` and moves this number in the same SQL statement. The API can only
 * set the minimum and maximum.
 */
export default list({
  access: posEditableAccess(POS_PERMISSION.STOCK_EDIT),
  graphql: { maxTake: POS_ITEMS_MAX_TAKE },
  ui: { label: "POS · Existencias", listView: { initialColumns: ["company", "variant", "branch", "quantityMilli", "minMilli"] } },
  db: { extendPrismaSchema: prismaBlock("@@unique([variantId, branchId])", "@@index([branchId, companyId])") },
  hooks: { resolveInput: forcePosCompany },
  fields: {
    company: posCompanyField(),
    variant: relationship({ ref: "PosVariant", many: false, graphql: { omit: { update: true } } }),
    branch: relationship({ ref: "PosBranch", many: false, graphql: { omit: { update: true } } }),
    quantityMilli: integer({ defaultValue: 0, validation: { isRequired: true }, graphql: { omit: { create: true, update: true } } }),
    minMilli: integer({ defaultValue: 0 }),
    maxMilli: integer(),
    countedAt: timestamp({ graphql: { omit: { create: true, update: true } } }),
    updatedAt: updatedAtField(),
  },
});
