import { list } from "@keystone-6/core";
import { integer, json, relationship, text } from "@keystone-6/core/fields";
import { isPlatformAdmin } from "../../../utils/access/tenant";
import { createdAtField, posCompanyField, prismaBlock } from "../fields";

const platformOnly = ({ session }: any) => isPlatformAdmin(session);
const nothing = () => false;

/**
 * What each person did in the POS, for the owner ("Actividad" in the panel): sign-ins, PINs,
 * shifts, cash, cancellations, authorizations, prices, stock, credit, staff and settings.
 * Ordinary sales are not copied here: they already live in `PosSale` with who sold them.
 *
 * Append-only: written by `logPosActivity` (utils/pos/activity.ts) with sudo, read by
 * `posActivityLog` (`settings.manage`). Through the generated API only platform admins read it.
 * `staffName` is a copy at the time, so renaming or removing someone never rewrites history.
 * Kept POS_ACTIVITY_RETENTION_DAYS days (`pnpm pos:prune-activity`, from an external trigger).
 */
export default list({
  access: {
    operation: { query: platformOnly, create: nothing, update: nothing, delete: nothing },
    filter: { query: platformOnly },
  },
  ui: { label: "POS · Actividad", listView: { initialColumns: ["createdAt", "company", "staffName", "action", "summary"] } },
  db: {
    extendPrismaSchema: prismaBlock(
      "@@index([companyId, createdAt])",
      "@@index([companyId, staffId, createdAt])",
      "@@index([companyId, category, createdAt])",
      "@@index([deviceId, createdAt])",
    ),
  },
  fields: {
    company: posCompanyField(),
    branch: relationship({ ref: "PosBranch", many: false }),
    register: relationship({ ref: "PosRegister", many: false }),
    staff: relationship({ ref: "PosStaff", many: false }),
    /** Who, as they were named at the time (the account name when there is no staff row). */
    staffName: text(),
    /** The Kadesh account signed in on the device. */
    user: relationship({ ref: "User", many: false }),
    device: relationship({ ref: "PosDevice", many: false }),
    /** `POS_ACTIVITY` key, e.g. `shift.closed`. */
    action: text({ validation: { isRequired: true } }),
    /** `POS_ACTIVITY_CATEGORY`: the panel's filter. */
    category: text({ validation: { isRequired: true } }),
    /** One sentence in Spanish, ready to show. */
    summary: text({ validation: { isRequired: true } }),
    entityType: text(),
    entityId: text(),
    /** Money involved, when there is (cash out, cancelled total, discount, balance adjusted). */
    amountCents: integer({ db: { isNullable: true } }),
    /** Small extra facts (before/after, reason). Never PINs, tokens or passwords. */
    metadata: json(),
    ip: text(),
    createdAt: createdAtField(),
  },
});
