import { list } from "@keystone-6/core";
import { checkbox, integer, json, relationship, select, text, timestamp } from "@keystone-6/core/fields";
import { posPlatformOnlyAccess } from "../../../utils/pos/access";
import { POS_CARD_CHARGE_STATUS, POS_CARD_CHARGE_STATUS_OPTIONS, POS_CARD_PROVIDER, POS_CARD_PROVIDER_OPTIONS, POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField, prismaBlock, updatedAtField } from "../fields";

/**
 * One attempt to charge a card on a connected terminal (a Mercado Pago Point "order").
 *
 * The register prices the sale as in `posCheckout` and the result is kept here (`checkout`): the
 * sale is not saved, no folio is taken and no stock moves until the terminal approves. Then the
 * same statement as `posCheckout` saves it with the id made beforehand (`saleId`), whoever learns
 * of the approval first: the webhook, the register asking, the cut or the report. A rejected,
 * cancelled or expired charge leaves nothing behind and the cart stays in the register.
 *
 * `id` is the order's `external_reference` and `attemptKey` (one per press of "Cobrar") its
 * idempotency key: a double click or a retry gets the same row and the same order. A register has
 * at most one open charge (pending, waiting or approved), so a second order is never sent while
 * the first may still be charged.
 *
 * The provider's requests and answers are kept (`providerRequest`, `providerResponse`,
 * `providerLog`) for reconciliation.
 */
export default list({
  access: posPlatformOnlyAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: {
    label: "POS · Cobros con terminal",
    labelField: "attemptKey",
    listView: { initialColumns: ["createdAt", "company", "amountCents", "status", "providerOrderId", "terminalId"] },
  },
  db: {
    extendPrismaSchema: prismaBlock(
      "@@unique([companyId, attemptKey])",
      "@@index([companyId, createdAt])",
      "@@index([registerId, status])",
      "@@index([shiftId, status])",
      "@@index([companyId, clientUuid])",
    ),
  },
  fields: {
    company: posCompanyField(),
    account: relationship({ ref: "PosCardProviderAccount", many: false }),
    provider: select({ type: "string", options: POS_CARD_PROVIDER_OPTIONS, defaultValue: POS_CARD_PROVIDER.MERCADOPAGO, validation: { isRequired: true } }),
    branch: relationship({ ref: "PosBranch", many: false }),
    register: relationship({ ref: "PosRegister", many: false }),
    shift: relationship({ ref: "PosShift", many: false }),
    staff: relationship({ ref: "PosStaff", many: false }),
    terminalId: text({ validation: { isRequired: true } }),
    /** The register's id for the sale (`PosSale.clientUuid` once saved). */
    clientUuid: text({ validation: { isRequired: true } }),
    /** The register's id for this press of "Cobrar"; the order's idempotency key. */
    attemptKey: text({ validation: { isRequired: true } }),
    /** The sale's id, made before charging; the sale exists only when `status` is paid. */
    saleId: text({ isIndexed: "unique", validation: { isRequired: true } }),
    amountCents: integer({ validation: { isRequired: true } }),
    /** Total of the sale (cash or other payments may cover the rest). */
    saleTotalCents: integer({ validation: { isRequired: true } }),
    status: select({ type: "string", options: POS_CARD_CHARGE_STATUS_OPTIONS, defaultValue: POS_CARD_CHARGE_STATUS.PENDING, validation: { isRequired: true } }),
    providerOrderId: text({ isIndexed: "unique", db: { isNullable: true } }),
    providerPaymentId: text({ db: { isNullable: true } }),
    providerStatus: text({ db: { isNullable: true } }),
    providerStatusDetail: text({ db: { isNullable: true } }),
    cardLast4: text({ db: { isNullable: true } }),
    cardBrand: text({ db: { isNullable: true } }),
    cardType: text({ db: { isNullable: true } }),
    installments: integer({ db: { isNullable: true } }),
    authorizationCode: text({ db: { isNullable: true } }),
    /** What the cashier sees (why it was rejected, what to do). */
    message: text({ db: { isNullable: true } }),
    cancelRequested: checkbox({ defaultValue: false }),
    /** The priced sale, ready for the checkout statement (utils/pos/checkoutCore.ts). */
    checkout: json({ graphql: { omit: true } }),
    providerRequest: json(),
    providerResponse: json(),
    providerLog: json(),
    finalizeAttempts: integer({ defaultValue: 0, validation: { isRequired: true } }),
    refundedCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    lastCheckedAt: timestamp({ db: { isNullable: true } }),
    expiresAt: timestamp({ db: { isNullable: true } }),
    resolvedAt: timestamp({ db: { isNullable: true } }),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
