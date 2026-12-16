import { list } from "@keystone-6/core";
import { posChangeLogHook } from "../../../utils/pos/activityHooks";
import { planLimitHook } from "../../../utils/pos/plan";
import { checkbox, integer, relationship, text, timestamp } from "@keystone-6/core/fields";
import { forcePosCompany, posSettingsAccess } from "../../../utils/pos/access";
import { isSudoContext } from "../../../utils/activity/listActivityHooks";
import { POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField, prismaBlock } from "../fields";

/**
 * A person who works in the POS. Today a cashier only needs a PIN (set with `posSetStaffPin`);
 * `user` is optional and links the staff row to a Kadesh account, so a cashier can also sign in
 * with email and password later without changing anything else.
 *
 * `pinLookup` (HMAC of the PIN, see utils/pos/pin.ts) never leaves the server.
 * `branches` empty = works in every branch.
 */
const staffLimit = planLimitHook("staff");

export default list({
  access: posSettingsAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Personal", labelField: "displayName", listView: { initialColumns: ["company", "displayName", "role", "user", "isActive"] } },
  db: { extendPrismaSchema: prismaBlock("@@unique([companyId, pinLookup])", "@@unique([companyId, userId])") },
  hooks: {
    afterOperation: posChangeLogHook("staff"),
    resolveInput: (args: any) => {
      const data = forcePosCompany(args);
      if (!isSudoContext(args.context)) {
        delete data.pinLookup;
        delete data.pinSetAt;
      }
      return data;
    },
    validateInput: async (args: any) => {
      const { operation, resolvedData, addValidationError } = args;
      if (operation === "delete") return;
      await staffLimit(args);
      const pct = resolvedData.maxDiscountPercent;
      if (typeof pct === "number" && (pct < 0 || pct > 100)) addValidationError("El tope de descuento va de 0 a 100 %.");
    },
  },
  fields: {
    company: posCompanyField(),
    displayName: text({ validation: { isRequired: true } }),
    role: relationship({ ref: "PosRole", many: false }),
    user: relationship({ ref: "User", many: false, ui: { description: "Opcional: cuenta de Kadesh de esta persona." } }),
    pinLookup: text({ db: { isNullable: true }, graphql: { omit: true }, ui: { itemView: { fieldMode: "hidden" }, listView: { fieldMode: "hidden" }, createView: { fieldMode: "hidden" } } }),
    pinSetAt: timestamp({ graphql: { omit: { create: true, update: true } } }),
    branches: relationship({ ref: "PosBranch", many: true }),
    maxDiscountPercent: integer({ defaultValue: 0 }),
    isActive: checkbox({ defaultValue: true }),
    createdAt: createdAtField(),
  },
});
