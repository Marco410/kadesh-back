import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_ACTIVITY } from "../../../../models/Pos/constants";
import { POS_PERMISSION, POS_SYSTEM_ROLE } from "../../../../models/Pos/permissions";
import { requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { logPosActivity } from "../../../../utils/pos/activity";
import { assertPosReadable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { forgetRevokedDevices } from "../../../../utils/pos/device";

/**
 * Devices of the business (`settings.manage`):
 * - posRenameDevice: the owner's name for a device ("Caja del mostrador"). Queries: 1 update + 1 log.
 * - posSignOutDevice: signs a device out. Every POS request with its key is refused from then on
 *   (the register goes back to the login), until someone signs in on it with a password.
 *   `allSessions` also ends every session of the account last used there, on every device
 *   (User.sessionVersion + 1): for a password someone else knows. Only the owner, and only for an
 *   account of the same business. Queries: device 1, update 1, account 1–2, log 1.
 */

const definition = `
  posRenameDevice(deviceId: ID!, name: String!): Boolean!
  posSignOutDevice(deviceId: ID!, allSessions: Boolean): Boolean!
`;

const resolver = {
  posRenameDevice: async (_root: unknown, { deviceId, name }: { deviceId: string; name: string }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SETTINGS_MANAGE, "Tu rol no puede nombrar dispositivos.");
    await assertPosReadable(context, actor.companyId);
    const clean = (name ?? "").trim().slice(0, 60);
    const result = unwrap(
      await posPrisma(context).posDevice.updateMany({ where: { id: deviceId, companyId: actor.companyId }, data: { name: clean } }),
    ) as { count: number };
    if (!result.count) throw posRuleError("No encontramos ese dispositivo.", "no_device");
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.DEVICE_RENAMED,
      summary: clean ? `Nombró un dispositivo «${clean}»` : "Le quitó el nombre a un dispositivo",
      entityType: "PosDevice",
      entityId: deviceId,
      deviceId: null,
    });
    return true;
  },

  posSignOutDevice: async (_root: unknown, { deviceId, allSessions }: { deviceId: string; allSessions?: boolean | null }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SETTINGS_MANAGE, "Tu rol no puede cerrar sesiones de dispositivos.");
    await assertPosReadable(context, actor.companyId);
    const prisma = posPrisma(context);
    const device = unwrap(
      await prisma.posDevice.findFirst({
        where: { id: deviceId, companyId: actor.companyId },
        select: { id: true, name: true, label: true, lastUserId: true, lastUser: { select: { name: true, companyId: true } } },
      }),
    ) as { id: string; name: string; label: string; lastUserId: string | null; lastUser: { name: string | null; companyId: string | null } | null } | null;
    if (!device) throw posRuleError("No encontramos ese dispositivo.", "no_device");

    let accountName: string | null = null;
    if (allSessions) {
      if (actor.roleKey !== POS_SYSTEM_ROLE.OWNER) throw posRuleError("Solo el dueño puede cerrar todas las sesiones de una cuenta.", "forbidden");
      if (!device.lastUserId || device.lastUser?.companyId !== actor.companyId) {
        throw posRuleError("No sabemos con qué cuenta se usó este dispositivo. Cierra solo este dispositivo.", "no_account");
      }
      unwrap(await prisma.user.update({ where: { id: device.lastUserId }, data: { sessionVersion: { increment: 1 } }, select: { id: true } }));
      accountName = device.lastUser?.name || "la cuenta";
    }

    unwrap(
      await prisma.posDevice.update({
        where: { id: device.id },
        data: { revokedAt: new Date(), revokedByName: actor.staffName.slice(0, 120) },
        select: { id: true },
      }),
    );
    forgetRevokedDevices(actor.companyId);
    const label = device.name || device.label || "un dispositivo";
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.DEVICE_SIGNED_OUT,
      summary: accountName ? `Cerró la sesión de ${label} y todas las de ${accountName}` : `Cerró la sesión de ${label}`,
      entityType: "PosDevice",
      entityId: device.id,
      deviceId: null,
    });
    return true;
  },
};

export default { typeDefs: "", definition, resolver };
