import { list } from "@keystone-6/core";
import { integer, json, relationship, select, text } from "@keystone-6/core/fields";
import { posPlatformOnlyAccess } from "../../../utils/pos/access";
import { POS_MAX_TAKE, POS_RETURN_REFUND_METHOD_OPTIONS, POS_RETURN_STATUS, POS_RETURN_STATUS_OPTIONS } from "../constants";
import { createdAtField, posCompanyField, prismaBlock, updatedAtField } from "../fields";

/**
 * A return (devolución): some products of a paid sale come back, and their money goes back to the
 * customer in cash (out of this shift's drawer), to the card through the terminal's provider, by
 * another way outside the POS, or off the customer's balance (fiado).
 *
 * `items` lists what came back: `[{ saleItemId, name, quantityMilli, amountCents, restock }]`.
 * A product the cashier puts back on the shelf (`restock`) returns to stock with a `return`
 * movement in the kárdex; one that is damaged does not. `PosSaleItem.returnedMilli` and
 * `PosSale.returnedCents` go up in the same statement, which refuses to return more than was sold.
 *
 * A card refund is sent after the return is saved (`refund_pending`). If the provider refuses it,
 * the return is undone (`failed`): stock and returned quantities go back, nothing else changed.
 * `shift` is the shift where the money went out, not the sale's: the cut of that shift shows it.
 * Without `sale.cancel`, a supervisor's PIN (`authorizedBy`).
 */
export default list({
  access: posPlatformOnlyAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Devoluciones", listView: { initialColumns: ["createdAt", "sale", "totalCents", "refundMethod", "status"] } },
  db: { extendPrismaSchema: prismaBlock("@@index([shiftId, refundMethod])", "@@index([companyId, createdAt])") },
  fields: {
    company: posCompanyField(),
    sale: relationship({ ref: "PosSale", many: false }),
    shift: relationship({ ref: "PosShift", many: false }),
    branch: relationship({ ref: "PosBranch", many: false }),
    register: relationship({ ref: "PosRegister", many: false }),
    staff: relationship({ ref: "PosStaff", many: false }),
    authorizedBy: relationship({ ref: "PosStaff", many: false }),
    cardCharge: relationship({ ref: "PosCardCharge", many: false }),
    reason: text({ validation: { isRequired: true } }),
    totalCents: integer({ validation: { isRequired: true } }),
    refundMethod: select({ type: "string", options: POS_RETURN_REFUND_METHOD_OPTIONS, validation: { isRequired: true } }),
    status: select({ type: "string", options: POS_RETURN_STATUS_OPTIONS, defaultValue: POS_RETURN_STATUS.DONE, validation: { isRequired: true } }),
    items: json({ defaultValue: [] }),
    providerRefundId: text({ db: { isNullable: true } }),
    providerStatus: text({ db: { isNullable: true } }),
    providerResponse: json(),
    message: text({ db: { isNullable: true } }),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
