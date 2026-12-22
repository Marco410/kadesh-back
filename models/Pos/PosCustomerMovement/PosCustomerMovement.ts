import { list } from "@keystone-6/core";
import { integer, relationship, select, text } from "@keystone-6/core/fields";
import { posPlatformOnlyAccess } from "../../../utils/pos/access";
import { POS_CUSTOMER_MOVEMENT_TYPE_OPTIONS, POS_MAX_TAKE, POS_PAYMENT_METHOD_OPTIONS } from "../constants";
import { createdAtField, posCompanyField, prismaBlock } from "../fields";

/**
 * The account of a customer (estado de cuenta), like the kárdex of a product: one row per change
 * of `PosCustomer.balanceCents`, with the balance it left. `amountCents` is signed: a credit sale
 * adds, an abono and a cancellation take away, an adjustment goes either way.
 *
 * An abono taken at the register carries its shift, so cash abonos add up in the cut.
 * `clientUuid` makes an abono sent twice count once.
 */
export default list({
  // The POS reads it through custom queries (role rules applied); the generated API is Kadesh-only.
  access: posPlatformOnlyAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Estado de cuenta", listView: { initialColumns: ["createdAt", "customer", "type", "amountCents", "resultingBalanceCents"] } },
  db: {
    extendPrismaSchema: prismaBlock(
      "@@index([customerId, createdAt])",
      "@@index([shiftId, type])",
    ),
  },
  fields: {
    company: posCompanyField(),
    customer: relationship({ ref: "PosCustomer.movements", many: false }),
    type: select({ type: "string", options: POS_CUSTOMER_MOVEMENT_TYPE_OPTIONS, validation: { isRequired: true } }),
    amountCents: integer({ validation: { isRequired: true } }),
    resultingBalanceCents: integer({ validation: { isRequired: true } }),
    /** Abonos only: how it was paid. */
    method: select({ type: "string", options: POS_PAYMENT_METHOD_OPTIONS }),
    reference: text(),
    note: text(),
    clientUuid: text({ isIndexed: "unique", db: { isNullable: true } }),
    sale: relationship({ ref: "PosSale.customerMovements", many: false }),
    shift: relationship({ ref: "PosShift", many: false }),
    branch: relationship({ ref: "PosBranch", many: false }),
    staff: relationship({ ref: "PosStaff", many: false }),
    authorizedBy: relationship({ ref: "PosStaff", many: false }),
    createdAt: createdAtField(),
  },
});
