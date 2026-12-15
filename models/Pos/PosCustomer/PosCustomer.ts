import { list } from "@keystone-6/core";
import { checkbox, integer, relationship, text } from "@keystone-6/core/fields";
import { posLedgerAccess } from "../../../utils/pos/access";
import { POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField, prismaBlock, updatedAtField } from "../fields";

/**
 * A customer of the business: who buys on credit (fiado) and whose purchases are kept.
 * Read through the API; written only by the POS mutations (`posSaveCustomer`, `posCheckout`,
 * `posCustomerPayment`, `posAdjustCustomerBalance`, `posCancelSale`), so the balance never
 * changes by hand: every change leaves a `PosCustomerMovement` with the resulting balance.
 *
 * `balanceCents` is what the customer owes. It only goes below zero when a sale already paid off is
 * cancelled (the business then owes the customer). `creditLimitCents` 0 means no
 * credit. `nameSearch` is `normalizeSearchText(name)`, so the search ignores accents and case.
 */
export default list({
  access: posLedgerAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Clientes", listView: { initialColumns: ["company", "name", "phone", "balanceCents", "creditLimitCents", "isActive"] } },
  db: {
    extendPrismaSchema: prismaBlock(
      "@@index([companyId, nameSearch])",
      "@@index([companyId, phone])",
      "@@index([companyId, balanceCents])",
    ),
  },
  fields: {
    company: posCompanyField(),
    name: text({ validation: { isRequired: true } }),
    nameSearch: text({ ui: { createView: { fieldMode: "hidden" }, itemView: { fieldMode: "read" } } }),
    phone: text(),
    email: text(),
    /** Tax data, for invoices later (phase 4). */
    rfc: text(),
    legalName: text(),
    taxRegime: text(),
    taxZipCode: text(),
    notes: text(),
    creditLimitCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    balanceCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    isActive: checkbox({ defaultValue: true }),
    movements: relationship({ ref: "PosCustomerMovement.customer", many: true }),
    loyaltyCard: relationship({ ref: "PosLoyaltyCard.customer", many: false }),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
