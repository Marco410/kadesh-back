import { list } from "@keystone-6/core";
import { relationship, text, timestamp } from "@keystone-6/core/fields";
import { isPlatformAdmin } from "../../../utils/access/tenant";
import { createdAtField, posCompanyField, prismaBlock } from "../fields";

const platformOnly = ({ session }: any) => isPlatformAdmin(session);
const nothing = () => false;

/**
 * A browser that opened the POS of the business. The browser makes up its own random `key`
 * (localStorage) and sends it in the `x-pos-device` header; the plans have no device limit,
 * this is only so the owner sees who signs in where.
 *
 * Written by `touchPosDevice` (utils/pos/device.ts): when someone signs in, unlocks with a PIN
 * or opens the app (at most once every 10 minutes per device). `name` is the owner's label
 * ("Caja del mostrador"), set with `posRenameDevice`; `label` is worked out from the browser.
 */
export default list({
  access: {
    operation: { query: platformOnly, create: nothing, update: nothing, delete: nothing },
    filter: { query: platformOnly },
  },
  ui: { label: "POS · Dispositivos", listView: { initialColumns: ["company", "name", "label", "lastStaffName", "lastSeenAt"] } },
  db: { extendPrismaSchema: prismaBlock("@@unique([companyId, key])", "@@index([companyId, lastSeenAt])") },
  fields: {
    company: posCompanyField(),
    key: text({ validation: { isRequired: true } }),
    name: text(),
    /** "Chrome en Windows", from the user agent. */
    label: text(),
    userAgent: text(),
    lastIp: text(),
    lastUser: relationship({ ref: "User", many: false }),
    lastStaff: relationship({ ref: "PosStaff", many: false }),
    lastStaffName: text(),
    lastBranch: relationship({ ref: "PosBranch", many: false }),
    lastSeenAt: timestamp({ defaultValue: { kind: "now" } }),
    /**
     * The owner signed this device out (`posSignOutDevice`): every POS request carrying its key is
     * refused until someone signs in on it again with a password, which clears it.
     */
    revokedAt: timestamp({ db: { isNullable: true } }),
    revokedByName: text(),
    createdAt: createdAtField(),
  },
});
