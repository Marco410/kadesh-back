import { list } from "@keystone-6/core";
import { posChangeLogHook } from "../../../utils/pos/activityHooks";
import { planLimitHook } from "../../../utils/pos/plan";
import { checkbox, relationship, text } from "@keystone-6/core/fields";
import { forcePosCompany, posSettingsAccess } from "../../../utils/pos/access";
import { POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField } from "../fields";

/** A cash register (a device or a drawer) inside a branch. Shifts open on a register. */
export default list({
  access: posSettingsAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Cajas", listView: { initialColumns: ["company", "branch", "name", "isActive"] } },
  hooks: { resolveInput: forcePosCompany, validateInput: planLimitHook("registers"), afterOperation: posChangeLogHook("register") },
  fields: {
    company: posCompanyField(),
    branch: relationship({ ref: "PosBranch.registers", many: false }),
    name: text({ validation: { isRequired: true } }),
    isActive: checkbox({ defaultValue: true }),
    /**
     * The card terminal this register charges on (Mercado Pago's "TYPE__SERIAL" id). Empty: card
     * payments are typed by hand. Set only by `posSetRegisterTerminal`.
     */
    cardTerminalId: text({ isIndexed: true, db: { isNullable: true }, graphql: { omit: { create: true, update: true } } }),
    cardTerminalLabel: text({ db: { isNullable: true }, graphql: { omit: { create: true, update: true } } }),
    createdAt: createdAtField(),
  },
});
