import { list } from "@keystone-6/core";
import { checkbox, integer, relationship, text } from "@keystone-6/core/fields";
import { posLedgerAccess } from "../../../utils/pos/access";
import { POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField, prismaBlock, updatedAtField } from "../fields";

/**
 * A customer's stamp card (one per customer). `stamps` is the progress toward the next reward;
 * `rewardsAvailable` the rewards earned and not used yet. Written only by the POS mutations and
 * the sale statement; every change leaves a `PosLoyaltyEvent`.
 *
 * `serial` is public: it is the barcode the register scans and the card's web address
 * (`/t/<serial>`), so it is random and carries nothing about the customer.
 * `lastStampDay` (the branch's YYYY-MM-DD) keeps it to one stamp per day; `lastStampSale` tells
 * the sale statement whether it stamped, and lets a cancellation give the day back.
 */
export default list({
  access: posLedgerAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Tarjetas de lealtad", labelField: "serial", listView: { initialColumns: ["serial", "customer", "stamps", "rewardsAvailable", "isActive"] } },
  db: {
    extendPrismaSchema: prismaBlock("@@index([companyId, updatedAt])"),
  },
  fields: {
    company: posCompanyField(),
    customer: relationship({ ref: "PosCustomer.loyaltyCard", many: false, db: { foreignKey: true } }),
    program: relationship({ ref: "PosLoyaltyProgram", many: false }),
    serial: text({ isIndexed: "unique", validation: { isRequired: true } }),
    stamps: integer({ defaultValue: 0, validation: { isRequired: true } }),
    rewardsAvailable: integer({ defaultValue: 0, validation: { isRequired: true } }),
    lifetimeStamps: integer({ defaultValue: 0, validation: { isRequired: true } }),
    rewardsRedeemed: integer({ defaultValue: 0, validation: { isRequired: true } }),
    lastStampDay: text({ db: { isNullable: true } }),
    lastStampSale: text({ db: { isNullable: true } }),
    isActive: checkbox({ defaultValue: true }),
    events: relationship({ ref: "PosLoyaltyEvent.card", many: true }),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
