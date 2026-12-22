import { list } from "@keystone-6/core";
import { checkbox, integer, relationship, select, text, timestamp } from "@keystone-6/core/fields";
import { posLedgerAccessWith, posSalesFilter } from "../../../utils/pos/access";
import { POS_MAX_TAKE, POS_SALE_STATUS, POS_SALE_STATUS_OPTIONS } from "../constants";
import { createdAtField, posCompanyField, prismaBlock } from "../fields";

/**
 * A ticket. Written only by `posCheckout` (one SQL statement with its lines, payments, stock and
 * folio) and `posCancelSale`. `clientUuid` comes from the register: the same sale sent twice
 * returns the first one. Never deleted: cancelling keeps the row and returns the stock.
 */
export default list({
  access: posLedgerAccessWith(
    posSalesFilter(
      (staffId) => ({ staff: { id: { equals: staffId } } }),
      (ids) => ({ branch: { id: { in: ids } } }),
    ),
  ),
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Ventas", labelField: "folio", listView: { initialColumns: ["createdAt", "folio", "branch", "staff", "totalCents", "status"] } },
  db: {
    extendPrismaSchema: prismaBlock(
      "@@unique([branchId, folio])",
      "@@index([branchId, createdAt])",
      "@@index([companyId, createdAt])",
      "@@index([customerId, createdAt])",
    ),
  },
  fields: {
    company: posCompanyField(),
    folio: text({ validation: { isRequired: true } }),
    clientUuid: text({ isIndexed: "unique", validation: { isRequired: true } }),
    status: select({ type: "string", options: POS_SALE_STATUS_OPTIONS, defaultValue: POS_SALE_STATUS.PAID, validation: { isRequired: true } }),
    subtotalCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    /** IVA + IEPS inside the total; `iepsCents` is the IEPS part (IVA = taxCents − iepsCents). */
    taxCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    iepsCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    discountCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    totalCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    changeCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    branch: relationship({ ref: "PosBranch", many: false }),
    register: relationship({ ref: "PosRegister", many: false }),
    shift: relationship({ ref: "PosShift", many: false }),
    staff: relationship({ ref: "PosStaff", many: false }),
    authorizedBy: relationship({ ref: "PosStaff", many: false }),
    /** Who bought, when the register picked a customer; required for a credit payment. */
    customer: relationship({ ref: "PosCustomer", many: false }),
    customerMovements: relationship({ ref: "PosCustomerMovement.sale", many: true }),
    loyaltyEvents: relationship({ ref: "PosLoyaltyEvent.sale", many: true }),
    /** The sale used a loyalty reward (its discount is in the lines). */
    loyaltyRedeemed: checkbox({ defaultValue: false }),
    items: relationship({ ref: "PosSaleItem.sale", many: true }),
    payments: relationship({ ref: "PosPayment.sale", many: true }),
    /** Money already given back through returns (devoluciones). */
    returnedCents: integer({ defaultValue: 0, validation: { isRequired: true }, graphql: { omit: { create: true, update: true } } }),
    cancelledAt: timestamp(),
    cancelReason: text(),
    cancelledBy: relationship({ ref: "PosStaff", many: false }),
    createdAt: createdAtField(),
  },
});
