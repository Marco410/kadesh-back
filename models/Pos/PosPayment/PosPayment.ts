import { list } from "@keystone-6/core";
import { integer, json, relationship, select, text } from "@keystone-6/core/fields";
import { posPlatformOnlyAccess } from "../../../utils/pos/access";
import { POS_CARD_PROVIDER_OPTIONS, POS_ITEMS_MAX_TAKE, POS_PAYMENT_METHOD_OPTIONS } from "../constants";
import { createdAtField, posCompanyField, prismaBlock } from "../fields";

/**
 * A payment of a ticket. `amountCents` is what the customer handed over; `changeCents` (cash
 * only) what went back. `shift` is copied from the sale so the cut adds up in one aggregate.
 *
 * A card charged on a connected terminal carries `provider` and the provider's ids and card data
 * (never the full number); a card typed by hand (another terminal) has no provider, only the
 * optional `reference`. The cut tells them apart.
 */
export default list({
  // The POS reads payments through custom queries; summing them through the generated API would
  // reveal a blind cut, so it is Kadesh-only.
  access: posPlatformOnlyAccess,
  graphql: { maxTake: POS_ITEMS_MAX_TAKE },
  ui: { label: "POS · Pagos", listView: { initialColumns: ["sale", "method", "amountCents", "changeCents"] } },
  db: { extendPrismaSchema: prismaBlock("@@index([shiftId, method])", "@@index([providerOrderId])") },
  fields: {
    company: posCompanyField(),
    sale: relationship({ ref: "PosSale.payments", many: false }),
    shift: relationship({ ref: "PosShift", many: false }),
    method: select({ type: "string", options: POS_PAYMENT_METHOD_OPTIONS, validation: { isRequired: true } }),
    amountCents: integer({ validation: { isRequired: true } }),
    changeCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    reference: text(),
    provider: select({ type: "string", options: POS_CARD_PROVIDER_OPTIONS, db: { isNullable: true } }),
    providerOrderId: text({ db: { isNullable: true } }),
    providerPaymentId: text({ db: { isNullable: true } }),
    providerStatus: text({ db: { isNullable: true } }),
    cardLast4: text({ db: { isNullable: true } }),
    cardBrand: text({ db: { isNullable: true } }),
    authorizationCode: text({ db: { isNullable: true } }),
    providerResponse: json(),
    createdAt: createdAtField(),
  },
});
