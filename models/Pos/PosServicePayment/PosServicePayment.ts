import { list } from "@keystone-6/core";
import { checkbox, integer, json, relationship, select, text, timestamp } from "@keystone-6/core/fields";
import { posPlatformOnlyAccess } from "../../../utils/pos/access";
import { POS_MAX_TAKE, POS_SERVICE_STATUS, POS_SERVICE_STATUS_OPTIONS, POS_SERVICE_TYPE_OPTIONS } from "../constants";
import { createdAtField, posCompanyField, prismaBlock, updatedAtField } from "../fields";

/**
 * One service payment, top-up, package or gift card sold at the register through the provider.
 * It is not a sale: it touches neither stock nor the kárdex. The cash it takes (amount + fee)
 * goes into the shift's own "Servicios y recargas" section of the cut; the profit is only the fee
 * and the commission, less what the provider charges ($7 per bill).
 *
 * `externalId` is our id, made before calling the provider; `clientUuid` the register's id for
 * the operation (a double click or a retry returns the same row). The provider's requests and
 * answers are kept (`providerRequest`, `providerResponse`, `providerLog`) for reconciliation.
 * Written only by the POS mutations and their checks (utils/servicePayments/core.ts).
 * With a provider that cannot be asked how a sale ended, one without an answer waits
 * (`needsManualReview`) until the owner or a manager settles it, with the balance before and after.
 * An approved operation cannot be cancelled from the POS.
 */
export default list({
  // The POS reads it through custom queries scoped to the session's business.
  access: posPlatformOnlyAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: {
    label: "POS · Servicios y recargas (operaciones)",
    labelField: "externalId",
    listView: { initialColumns: ["createdAt", "company", "type", "carrier", "amountCents", "status", "needsManualReview"] },
  },
  db: {
    extendPrismaSchema: prismaBlock(
      "@@unique([companyId, clientUuid])",
      "@@index([companyId, createdAt])",
      "@@index([status, nextCheckAt])",
      "@@index([companyId, reference, createdAt])",
    ),
  },
  fields: {
    company: posCompanyField(),
    account: relationship({ ref: "PosServiceAccount", many: false }),
    branch: relationship({ ref: "PosBranch", many: false }),
    register: relationship({ ref: "PosRegister", many: false }),
    shift: relationship({ ref: "PosShift", many: false }),
    staff: relationship({ ref: "PosStaff", many: false }),
    clientUuid: text({ validation: { isRequired: true } }),
    externalId: text({ isIndexed: "unique", validation: { isRequired: true } }),
    storeReference: text({ validation: { isRequired: true } }),
    type: select({ type: "string", options: POS_SERVICE_TYPE_OPTIONS, validation: { isRequired: true } }),
    productId: text({ validation: { isRequired: true } }),
    productName: text(),
    carrier: text(),
    reference: text({ validation: { isRequired: true } }),
    amountCents: integer({ validation: { isRequired: true } }),
    feeCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    providerCostCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    commissionCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    status: select({ type: "string", options: POS_SERVICE_STATUS_OPTIONS, defaultValue: POS_SERVICE_STATUS.PENDING, validation: { isRequired: true } }),
    folio: text({ db: { isNullable: true } }),
    message: text({ db: { isNullable: true } }),
    retryable: checkbox({ defaultValue: false }),
    needsManualReview: checkbox({ defaultValue: false }),
    checkAttempts: integer({ defaultValue: 0, validation: { isRequired: true } }),
    nextCheckAt: timestamp({ db: { isNullable: true } }),
    providerRequest: json(),
    providerResponse: json(),
    providerLog: json(),
    providerSaleId: text({ db: { isNullable: true }, ui: { description: "Número de venta del proveedor. El folio es la autorización de la compañía." } }),
    redeemCode: text({ db: { isNullable: true }, ui: { description: "Código que canjea el cliente (tarjetas de regalo)." } }),
    providerDate: text({ db: { isNullable: true } }),
    balanceBeforeCents: integer({ ui: { description: "Saldo con el que se paga, antes de la operación." } }),
    balanceAfterCents: integer({ ui: { description: "El mismo saldo, después." } }),
    resolvedAfterClose: checkbox({ defaultValue: false, ui: { description: "Se confirmó con el turno ya cerrado: ese corte no cambia." } }),
    resolvedAt: timestamp({ db: { isNullable: true } }),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
