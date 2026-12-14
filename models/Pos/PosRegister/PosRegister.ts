import { list } from "@keystone-6/core";
import { checkbox, relationship, text } from "@keystone-6/core/fields";
import { forcePosCompany, posSettingsAccess } from "../../../utils/pos/access";
import { POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField } from "../fields";

/** A cash register (a device or a drawer) inside a branch. Shifts open on a register. */
export default list({
  access: posSettingsAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Cajas", listView: { initialColumns: ["company", "branch", "name", "isActive"] } },
  hooks: { resolveInput: forcePosCompany },
  fields: {
    company: posCompanyField(),
    branch: relationship({ ref: "PosBranch.registers", many: false }),
    name: text({ validation: { isRequired: true } }),
    isActive: checkbox({ defaultValue: true }),
    createdAt: createdAtField(),
  },
});
