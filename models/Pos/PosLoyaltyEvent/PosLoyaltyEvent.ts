import { list } from "@keystone-6/core";
import { integer, relationship, select, text } from "@keystone-6/core/fields";
import { posPlatformOnlyAccess } from "../../../utils/pos/access";
import { POS_LOYALTY_EVENT_TYPE_OPTIONS, POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField, prismaBlock } from "../fields";

/** The kárdex of a stamp card: one row per change, with what it left. */
export default list({
  // The POS reads it through custom queries (role rules applied); the generated API is Kadesh-only.
  access: posPlatformOnlyAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Sellos", listView: { initialColumns: ["createdAt", "card", "type", "stampsDelta", "rewardsDelta"] } },
  db: {
    extendPrismaSchema: prismaBlock("@@index([cardId, createdAt])"),
  },
  fields: {
    company: posCompanyField(),
    card: relationship({ ref: "PosLoyaltyCard.events", many: false }),
    type: select({ type: "string", options: POS_LOYALTY_EVENT_TYPE_OPTIONS, validation: { isRequired: true } }),
    stampsDelta: integer({ defaultValue: 0, validation: { isRequired: true } }),
    rewardsDelta: integer({ defaultValue: 0, validation: { isRequired: true } }),
    resultingStamps: integer({ defaultValue: 0, validation: { isRequired: true } }),
    resultingRewards: integer({ defaultValue: 0, validation: { isRequired: true } }),
    sale: relationship({ ref: "PosSale.loyaltyEvents", many: false }),
    branch: relationship({ ref: "PosBranch", many: false }),
    staff: relationship({ ref: "PosStaff", many: false }),
    note: text(),
    createdAt: createdAtField(),
  },
});
