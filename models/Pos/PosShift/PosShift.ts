import { list } from "@keystone-6/core";
import { integer, relationship, select, text, timestamp } from "@keystone-6/core/fields";
import { posLedgerAccess } from "../../../utils/pos/access";
import { POS_MAX_TAKE, POS_SHIFT_STATUS, POS_SHIFT_STATUS_OPTIONS } from "../constants";
import { posCompanyField, prismaBlock } from "../fields";

/**
 * A shift on a register: opening cash, cash in and out, sales, and the Z cut at the end.
 * `openKey` is the register id while the shift is open and null once closed; its unique index
 * keeps a register from having two open shifts.
 */
export default list({
  access: posLedgerAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Turnos", listView: { initialColumns: ["openedAt", "register", "staff", "status", "differenceCents"] } },
  db: { extendPrismaSchema: prismaBlock("@@unique([openKey])", "@@index([registerId, status])", "@@index([companyId, openedAt])") },
  fields: {
    company: posCompanyField(),
    branch: relationship({ ref: "PosBranch", many: false }),
    register: relationship({ ref: "PosRegister", many: false }),
    staff: relationship({ ref: "PosStaff", many: false }),
    closedBy: relationship({ ref: "PosStaff", many: false }),
    status: select({ type: "string", options: POS_SHIFT_STATUS_OPTIONS, defaultValue: POS_SHIFT_STATUS.OPEN, validation: { isRequired: true } }),
    openKey: text({ db: { isNullable: true }, graphql: { omit: true } }),
    openedAt: timestamp({ defaultValue: { kind: "now" } }),
    closedAt: timestamp(),
    openingCashCents: integer({ defaultValue: 0, validation: { isRequired: true } }),
    expectedCashCents: integer(),
    countedCashCents: integer(),
    differenceCents: integer(),
    closingNote: text(),
  },
});
