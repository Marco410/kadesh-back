import { list } from "@keystone-6/core";
import { integer, relationship, select, text } from "@keystone-6/core/fields";
import { posPlatformOnlyAccess } from "../../../utils/pos/access";
import { POS_CASH_MOVEMENT_TYPE_OPTIONS, POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField } from "../fields";

/** Cash put in or taken out of the drawer during a shift (not a sale). */
export default list({
  // The POS reads it through custom queries (role rules applied); the generated API is Kadesh-only.
  access: posPlatformOnlyAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Movimientos de efectivo", listView: { initialColumns: ["createdAt", "shift", "type", "amountCents", "reason", "staff"] } },
  fields: {
    company: posCompanyField(),
    shift: relationship({ ref: "PosShift", many: false }),
    type: select({ type: "string", options: POS_CASH_MOVEMENT_TYPE_OPTIONS, validation: { isRequired: true } }),
    amountCents: integer({ validation: { isRequired: true } }),
    reason: text(),
    staff: relationship({ ref: "PosStaff", many: false }),
    authorizedBy: relationship({ ref: "PosStaff", many: false }),
    createdAt: createdAtField(),
  },
});
