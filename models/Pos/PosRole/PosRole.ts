import { list } from "@keystone-6/core";
import { posChangeLogHook } from "../../../utils/pos/activityHooks";
import { checkbox, json, text } from "@keystone-6/core/fields";
import { forcePosCompany, posSettingsAccess } from "../../../utils/pos/access";
import { isSudoContext } from "../../../utils/activity/listActivityHooks";
import { POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField, prismaBlock } from "../fields";
import { ALL_POS_PERMISSIONS, POS_SYSTEM_ROLE, sanitizePermissions } from "../permissions";

/**
 * A set of POS permissions (models/Pos/permissions.ts). `posActivate` creates the four system
 * roles (`key`: owner, manager, cashier, stocker); the owner can add more. The owner role always
 * keeps every permission, so nobody can lock the business out of its own settings.
 */
export default list({
  access: posSettingsAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Roles", listView: { initialColumns: ["company", "name", "key", "isSystem"] } },
  db: { extendPrismaSchema: prismaBlock("@@unique([companyId, key])") },
  hooks: {
    afterOperation: posChangeLogHook("role"),
    resolveInput: async (args: any) => {
      const data = forcePosCompany(args);
      const { operation, item, context } = args;
      if (!isSudoContext(context)) {
        // `key` and `isSystem` are set only by the server.
        delete data.key;
        delete data.isSystem;
      }
      const key = data.key ?? (operation === "update" ? item?.key : null);
      if (key === POS_SYSTEM_ROLE.OWNER) data.permissions = ALL_POS_PERMISSIONS;
      else if (data.permissions !== undefined) data.permissions = sanitizePermissions(data.permissions);
      return data;
    },
  },
  fields: {
    company: posCompanyField(),
    name: text({ validation: { isRequired: true } }),
    key: text({ db: { isNullable: true }, ui: { description: "Rol de fábrica: owner, manager, cashier o stocker. Vacío si lo creó el dueño." } }),
    permissions: json({ defaultValue: [] }),
    isSystem: checkbox({ defaultValue: false }),
    createdAt: createdAtField(),
  },
});
