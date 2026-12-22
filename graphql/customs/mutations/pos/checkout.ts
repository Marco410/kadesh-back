import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { commitCheckout, prepareCheckout, validateCheckoutInput, type CheckoutInput } from "../../../../utils/pos/checkoutCore";
import { posPrisma, posRuleError } from "../../../../utils/pos/errors";
import { loadTicket, type PosTicket } from "../../../../utils/pos/tickets";

/**
 * posCheckout: one sale, all or nothing.
 *
 * 1. Same `clientUuid` already saved → return that sale (the register retried).
 * 2. Read the shift, the variants and their stock; price everything here (never trust the
 *    front's totals), check discounts and payments. If the register showed another price, nothing
 *    is charged and it gets the current ones (`price_changed`): the customer was told another total.
 * 3. ONE SQL statement with data-modifying CTEs: take the folio, insert sale, lines, payments,
 *    move stock and write the kárdex. Postgres runs a statement atomically, so a failure undoes
 *    all of it, folio included. No interactive transaction (see utils/store/orders.ts): one
 *    connection, one round trip.
 *
 * Fiado: a `credit` payment needs `customerId` and `sale.credit`. Over the customer's limit (or
 * with no limit) it needs a supervisor PIN with `customers.edit`. The charge to the customer's
 * balance is part of the same statement, and the folio only advances when that charge fits the
 * limit at that very moment (two registers cannot both use the last of a limit).
 *
 * Loyalty: with a customer who has a stamp card, the same statement adds the visit's stamp (one
 * per business day, from the program's minimum purchase) and, with `redeemReward`, uses one
 * reward. The reward's discount is worked out here (utils/pos/loyalty.ts), does not count against
 * the cashier's discount cap, and the folio only advances if the reward was still there.
 *
 * A product whose stock was never counted ("sin contar", `PosStock.countedAt` empty) sells
 * without the stock check; its quantity can go below zero until the first count.
 *
 * Two registers selling the last piece at the same time: the check in step 2 passes for both
 * and the second leaves the stock below zero, marked `needsReview` in the kárdex, instead of
 * failing a customer at the counter.
 *
 * The work is in utils/pos/checkoutCore.ts (prepare + commit), shared with the card terminal.
 *
 * Queries: actor 1, idempotency 1, shift 1, variants + stock (+ customer, card, open card charge)
 * in parallel, statement 1, ticket 1.
 * The activity log only records sales with a supervisor-authorized discount.
 */

const typeDefs = `
  input PosCheckoutLineInput {
    variantId: ID!
    "Thousandths: 1 piece = 1000, 0.250 kg = 250."
    quantityMilli: Int!
    discountCents: Int
    "The price the register showed. If it is not the current one, nothing is charged (price_changed)."
    unitPriceCents: Int
  }

  input PosCheckoutPaymentInput {
    method: String!
    amountCents: Int!
    reference: String
  }

  input PosCheckoutInput {
    "Created by the register once per sale and reused on every retry."
    clientUuid: String!
    shiftId: ID!
    lines: [PosCheckoutLineInput!]!
    payments: [PosCheckoutPaymentInput!]!
    "Who buys. Required when a payment is on credit (fiado)."
    customerId: ID
    "Use one of the customer's loyalty rewards in this sale."
    redeemReward: Boolean
    "PIN of a supervisor: a discount over the cashier's cap, or credit over the customer's limit."
    supervisorPin: String
  }
`;

const definition = `
  posCheckout(input: PosCheckoutInput!): PosTicket!
`;

const resolver = {
  posCheckout: async (_root: unknown, { input }: { input: CheckoutInput }, context: KeystoneContext): Promise<PosTicket> => {
    validateCheckoutInput(input);
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SALE_CREATE, "Tu rol no puede vender.");
    if (!actor.staffId) throw posRuleError("Da de alta tu usuario en Personal para vender.", "no_staff");
    await assertPosWritable(context, actor.companyId);

    // 1. Retry of a sale that already went through.
    const existing = await loadTicket(posPrisma(context), actor.companyId, { clientUuid: input.clientUuid });
    if (existing) return existing;

    // 2. Read and check; 3. the statement.
    const prepared = await prepareCheckout(context, actor, input);
    return commitCheckout(context, prepared);
  },
};

export default { typeDefs, definition, resolver };
