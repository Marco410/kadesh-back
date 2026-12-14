import { list } from "@keystone-6/core";
import { integer, relationship, select, text } from "@keystone-6/core/fields";
import { posLedgerAccessWith, posSalesFilter } from "../../../utils/pos/access";
import { POS_ITEMS_MAX_TAKE, POS_PAYMENT_METHOD_OPTIONS } from "../constants";
import { createdAtField, posCompanyField, prismaBlock } from "../fields";

/**
 * A payment of a ticket. `amountCents` is what the customer handed over; `changeCents` (cash
 * only) what went back. `shift` is copied from the sale so the cut adds up in one aggregate.
 */
export default list({
  access: posLedgerAccessWith(
    posSalesFilter(
      (staffId) => ({ sale: { staff: { id: { equals: staffId } } } }),
      (ids) => ({ sale: { branch: { id: { in: ids } } } }),
    ),
  ),
  graphql: { maxTake: POS_ITEMS_MAX_TAKE },
  ui: { label: "POS · Pagos", listView: { initialColumns: ["sale", "method", "amountCents", "changeCents"] } },
  db: { extendPrismaSchema: prismaBlock("@@index([shiftId, method])") },
  fields: {
    company: posCompanyField(),
    sale: relationship({ ref: "PosSale.payments", many: false }),
    shift: relationship({ ref: "PosShift", many: false }),
    method: select({ type: "string", options: POS_PAYMENT_METHOD_OPTIONS, validation: { isRequired: true } }),
    amountCents: integer({ validation: { isRequired: true } }),
    changeCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    reference: text(),
    createdAt: createdAtField(),
  },
});
