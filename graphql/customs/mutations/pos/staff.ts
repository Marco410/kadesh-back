import type { KeystoneContext } from "@keystone-6/core/types";
import { logPosActivity } from "../../../../utils/pos/activity";
import { isRequestDeviceRevoked, touchPosDevice } from "../../../../utils/pos/device";
import { POS_ACTIVITY } from "../../../../models/Pos/constants";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import { ALL_POS_PERMISSIONS, POS_PERMISSION, POS_SYSTEM_ROLE, sanitizePermissions } from "../../../../models/Pos/permissions";
import { checkAccountPassword, registerDeviceClaim } from "../../../../utils/pos/registerDevice";
import { reserveAttempts } from "../../../../utils/security/rateLimit";
import { getSessionCompanyId, getSessionUserId } from "../../../../utils/access/tenant";
import { logActivity } from "../../../../utils/activity/logActivity";
import { isUniqueViolation } from "../../../../utils/store/orders";
import {
  pinAttemptsPerCompany,
  pinAttemptsPerCompanyDay,
  pinAttemptsPerRegister,
  requirePosActor,
  requirePosPermission,
} from "../../../../utils/pos/actor";
import { assertPosReadable, assertPosWritable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { isValidPin, pinLookupFor, signPosStaffToken } from "../../../../utils/pos/pin";

/**
 * Cashier PINs.
 *
 * - posStaffUnlock: a cashier types their PIN in a register. The device is already signed in
 *   as someone of the company; the answer is a 12 h token for the `x-pos-staff` header.
 *   Wrong PINs: 5 per register and 20 per company every 5 min.
 *   Wrong PINs: also 100 per company a day, so nobody can try every 4-digit PIN.
 * - posStaffUnlockWithPassword: the person signed in on the device (usually the owner) opens the
 *   register with their account password instead of a PIN. A register device never acts as the
 *   signed-in account without one of the two: anyone at the counter could otherwise. Wrong
 *   passwords: 5 per account every 5 min and 30 a day (utils/pos/registerDevice.ts).
 * - posBindRegisterDevice: the device picks its register and gets a register-device session in
 *   place of the account's full one (utils/pos/registerDevice.ts).
 * - posLeaveRegisterMode: with the account password, the device gets the full session back (to
 *   pick another register, or to stop being a register).
 * - posSetStaffPin: an owner or manager (settings.manage) sets or changes someone's PIN.
 *
 * On a register device both unlocks only open the register the device is bound to.
 *
 * Queries: unlock 2 (register, staff by PIN); unlock with password 3 (register, user, staff);
 * bind 1 (register) plus the actor's; leave 1 (user); set PIN 2.
 */

const typeDefs = `
  type PosStaffSession {
    token: String!
    expiresInSeconds: Int!
    staffId: ID!
    displayName: String!
    roleKey: String
    permissions: [String!]!
    maxDiscountPercent: Int!
    registerId: ID!
    branchId: ID!
  }

  type PosRegisterDeviceSession {
    "The new session token for the device (replaces the one it had)."
    token: String!
    registerId: ID
  }

  type PosSetStaffPinResult {
    success: Boolean!
    message: String!
  }
`;

const definition = `
  posStaffUnlock(registerId: ID!, pin: String!): PosStaffSession!
  posStaffUnlockWithPassword(registerId: ID!, password: String!): PosStaffSession!
  posBindRegisterDevice(registerId: ID!): PosRegisterDeviceSession!
  posLeaveRegisterMode(password: String!): PosRegisterDeviceSession!
  posSetStaffPin(staffId: ID!, pin: String!): PosSetStaffPinResult!
`;

const TOKEN_SECONDS = 12 * 3600;

/** On a register device, only the register it is bound to can be opened. */
function assertBoundRegister(context: KeystoneContext, registerId: string) {
  const claim = registerDeviceClaim(context.session);
  if (claim && claim.rid !== registerId) throw posRuleError("Este equipo está asignado a otra caja.", "other_register");
}

function waitText(seconds: number): string {
  return seconds >= 120 ? `${Math.ceil(seconds / 60)} min` : `${seconds} s`;
}

/** A new session token for this user, with or without the register-device claim. */
async function startDeviceSession(context: KeystoneContext, userId: string, claim: { cid: string; rid: string } | null): Promise<string> {
  if (!context.sessionStrategy) throw posRuleError("No se pudo iniciar la sesión.", "session");
  const token = await context.sessionStrategy.start({
    data: { listKey: "User", itemId: userId, ...(claim ? { posRegister: claim } : {}) },
    // The token goes back in the answer (Bearer); no cookie is set.
    context: { ...context, res: { setHeader() {} } } as any,
  });
  if (typeof token !== "string" || !token) throw posRuleError("No se pudo iniciar la sesión.", "session");
  return token;
}

const STAFF_SESSION_SELECT = {
  id: true,
  displayName: true,
  maxDiscountPercent: true,
  role: { select: { key: true, permissions: true } },
  branches: { select: { id: true } },
} as const;

/** The token and what the register needs to know about the person, after a PIN or a password. */
function openStaffSession(
  context: KeystoneContext,
  args: { companyId: string; userId: string; register: { id: string; branchId: string | null; name: string }; staff: any; summary: string },
) {
  const { companyId, userId, register, staff } = args;
  const who = { companyId, userId, staffId: staff.id as string, staffName: staff.displayName as string };
  void touchPosDevice(context, { companyId, userId, staffId: staff.id, staffName: staff.displayName, branchId: register.branchId, force: true }).then((deviceId) =>
    logPosActivity(context, who, { action: POS_ACTIVITY.PIN_UNLOCK, summary: args.summary, branchId: register.branchId, registerId: register.id, deviceId }),
  );
  const isOwner = staff.role?.key === POS_SYSTEM_ROLE.OWNER;
  return {
    token: signPosStaffToken({ sid: staff.id, cid: companyId, rid: register.id }),
    expiresInSeconds: TOKEN_SECONDS,
    staffId: staff.id,
    displayName: staff.displayName,
    roleKey: staff.role?.key ?? null,
    // The owner always has every key (the server does the same in actor.ts).
    permissions: isOwner ? ALL_POS_PERMISSIONS : sanitizePermissions(staff.role?.permissions),
    maxDiscountPercent: staff.maxDiscountPercent ?? 0,
    registerId: register.id,
    branchId: register.branchId,
  };
}

const resolver = {
  posStaffUnlock: async (
    _root: unknown,
    { registerId, pin }: { registerId: string; pin: string },
    context: KeystoneContext,
  ) => {
    const userId = getSessionUserId(context.session);
    const companyId = getSessionCompanyId(context.session);
    if (!userId || !companyId) throw posRuleError("Inicia sesión en este dispositivo con la cuenta del negocio.", "no_session");
    if (!isValidPin(pin)) throw posRuleError("El PIN debe tener de 4 a 6 números.", "pin_format");
    await assertPosReadable(context, companyId);
    if (await isRequestDeviceRevoked(context, companyId)) {
      throw posRuleError("Cerraron la sesión de este dispositivo. Vuelve a iniciar sesión.", "device_revoked");
    }

    assertBoundRegister(context, registerId);

    const registerKey = `reg:${registerId}`;
    const companyKey = `co:${companyId}`;
    // Counted before looking the PIN up, so PINs sent all at once cannot get past the limits;
    // the slots are given back when the PIN turns out right.
    const slot = reserveAttempts([
      [pinAttemptsPerRegister, registerKey],
      [pinAttemptsPerCompany, companyKey],
      [pinAttemptsPerCompanyDay, companyKey],
    ]);
    if (!slot.ok) throw posRuleError(`Demasiados PIN incorrectos. Espera ${waitText(slot.retryAfterSec)}.`, "rate_limited");

    const prisma = posPrisma(context);
    const register = unwrap(
      await prisma.posRegister.findFirst({
        where: { id: registerId, companyId, isActive: true },
        select: { id: true, branchId: true, name: true },
      }),
    ) as { id: string; branchId: string | null; name: string } | null;
    if (!register?.branchId) {
      slot.release();
      throw posRuleError("Esta caja no existe o está desactivada.", "no_register");
    }

    const staff = unwrap(
      await prisma.posStaff.findFirst({
        where: { companyId, pinLookup: pinLookupFor(companyId, pin), isActive: true },
        select: STAFF_SESSION_SELECT,
      }),
    ) as any;
    if (!staff) {
      // The reserved slots stay counted. Bounded by the limiter above: at most 5 per register every 5 minutes.
      logPosActivity(
        context,
        // Nobody is known yet: the PIN matched no one.
        { companyId, userId, staffId: null, staffName: "Alguien" },
        { action: POS_ACTIVITY.PIN_FAILED, summary: `Escribió un PIN incorrecto en ${register.name}`, branchId: register.branchId, registerId: register.id },
      );
      throw posRuleError("PIN incorrecto.", "bad_pin");
    }
    slot.release();
    pinAttemptsPerRegister.reset(registerKey);
    const branchIds: string[] = staff.branches.map((b: { id: string }) => b.id);
    if (branchIds.length && !branchIds.includes(register.branchId)) {
      throw posRuleError("No trabajas en la sucursal de esta caja.", "branch");
    }
    return openStaffSession(context, { companyId, userId, register, staff, summary: `Entró con su PIN a ${register.name}` });
  },

  posStaffUnlockWithPassword: async (
    _root: unknown,
    { registerId, password }: { registerId: string; password: string },
    context: KeystoneContext,
  ) => {
    const userId = getSessionUserId(context.session);
    const companyId = getSessionCompanyId(context.session);
    if (!userId || !companyId) throw posRuleError("Inicia sesión en este dispositivo con la cuenta del negocio.", "no_session");
    await assertPosReadable(context, companyId);
    if (await isRequestDeviceRevoked(context, companyId)) {
      throw posRuleError("Cerraron la sesión de este dispositivo. Vuelve a iniciar sesión.", "device_revoked");
    }
    assertBoundRegister(context, registerId);

    const prisma = posPrisma(context);
    const [registerRow, passwordOk, staffRow] = await Promise.all([
      prisma.posRegister.findFirst({ where: { id: registerId, companyId, isActive: true }, select: { id: true, branchId: true, name: true } }),
      checkAccountPassword(context, userId, password),
      prisma.posStaff.findFirst({ where: { companyId, userId, isActive: true }, select: STAFF_SESSION_SELECT }),
    ]);
    const register = unwrap(registerRow) as { id: string; branchId: string | null; name: string } | null;
    if (!register?.branchId) throw posRuleError("Esta caja no existe o está desactivada.", "no_register");
    if (!passwordOk) {
      logPosActivity(
        context,
        { companyId, userId, staffId: null, staffName: "Alguien" },
        { action: POS_ACTIVITY.PIN_FAILED, summary: `Escribió mal la contraseña de la cuenta en ${register.name}`, branchId: register.branchId, registerId: register.id },
      );
      throw posRuleError("La contraseña no es correcta.", "bad_password");
    }
    const staff = unwrap(staffRow) as any;
    if (!staff) throw posRuleError("Tu cuenta no tiene perfil en la caja. Agrégate en Configuración → Personal y roles o entra con un PIN.", "no_staff");
    const branchIds: string[] = staff.branches.map((b: { id: string }) => b.id);
    if (branchIds.length && !branchIds.includes(register.branchId)) {
      throw posRuleError("No trabajas en la sucursal de esta caja.", "branch");
    }
    return openStaffSession(context, { companyId, userId, register, staff, summary: `Entró con su contraseña a ${register.name}` });
  },

  posBindRegisterDevice: async (_root: unknown, { registerId }: { registerId: string }, context: KeystoneContext) => {
    if (registerDeviceClaim(context.session)) throw posRuleError("Este equipo ya es una caja.", "already_register");
    const actor = await requirePosActor(context);
    const userId = getSessionUserId(context.session);
    if (!userId || actor.viaToken) throw posRuleError("Entra con la cuenta del negocio para elegir la caja.", "no_session");
    const register = unwrap(
      await posPrisma(context).posRegister.findFirst({
        where: { id: registerId, companyId: actor.companyId, isActive: true },
        select: { id: true, branchId: true, name: true },
      }),
    ) as { id: string; branchId: string | null; name: string } | null;
    if (!register?.branchId) throw posRuleError("Esta caja no existe o está desactivada.", "no_register");
    if (actor.branchIds && !actor.branchIds.includes(register.branchId)) {
      throw posRuleError("No trabajas en la sucursal de esta caja.", "branch");
    }
    const token = await startDeviceSession(context, userId, { cid: actor.companyId, rid: register.id });
    return { token, registerId: register.id };
  },

  posLeaveRegisterMode: async (_root: unknown, { password }: { password: string }, context: KeystoneContext) => {
    const claim = registerDeviceClaim(context.session);
    const userId = getSessionUserId(context.session);
    if (!claim || !userId) throw posRuleError("Este equipo no es una caja.", "not_register");
    if (!(await checkAccountPassword(context, userId, password))) {
      logPosActivity(
        context,
        { companyId: claim.cid, userId, staffId: null, staffName: "Alguien" },
        { action: POS_ACTIVITY.PIN_FAILED, summary: "Escribió mal la contraseña de la cuenta al cambiar de caja", registerId: claim.rid },
      );
      throw posRuleError("La contraseña no es correcta.", "bad_password");
    }
    const token = await startDeviceSession(context, userId, null);
    return { token, registerId: null };
  },

  posSetStaffPin: async (
    _root: unknown,
    { staffId, pin }: { staffId: string; pin: string },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SETTINGS_MANAGE, "Solo el dueño puede cambiar PINs.");
    await assertPosWritable(context, actor.companyId);
    if (!isValidPin(pin)) return { success: false, message: "El PIN debe tener de 4 a 6 números." };

    const prisma = posPrisma(context);
    const updated = await prisma.posStaff.updateMany({
      where: { id: staffId, companyId: actor.companyId },
      data: { pinLookup: pinLookupFor(actor.companyId, pin), pinSetAt: new Date() },
    });
    if (updated instanceof Error) {
      if (isUniqueViolation(updated)) return { success: false, message: "Otra persona ya usa ese PIN. Elige otro." };
      throw updated;
    }
    if (!updated.count) return { success: false, message: "No encontramos a esa persona." };

    void logActivity(context, {
      type: ACTIVITY_EVENT.POS_PIN_SET,
      summary: "Cambió el PIN de una persona del POS",
      entityType: "PosStaff",
      entityId: staffId,
    });
    void prisma.posStaff
      .findFirst({ where: { id: staffId, companyId: actor.companyId }, select: { displayName: true } })
      .then((row: any) =>
        logPosActivity(context, actor, {
          action: POS_ACTIVITY.PIN_SET,
          summary: `Cambió el PIN de ${row && !(row instanceof Error) ? row.displayName : "una persona"}`,
          entityType: "PosStaff",
          entityId: staffId,
        }),
      );
    return { success: true, message: "PIN guardado." };
  },
};

export default { typeDefs, definition, resolver };
