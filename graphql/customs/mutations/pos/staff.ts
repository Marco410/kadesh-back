import bcrypt from "bcryptjs";
import type { KeystoneContext } from "@keystone-6/core/types";
import { logPosActivity } from "../../../../utils/pos/activity";
import { isRequestDeviceRevoked, touchPosDevice } from "../../../../utils/pos/device";
import { POS_ACTIVITY } from "../../../../models/Pos/constants";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import { ALL_POS_PERMISSIONS, POS_PERMISSION, POS_SYSTEM_ROLE, sanitizePermissions } from "../../../../models/Pos/permissions";
import { createRateLimiter } from "../../../../utils/security/rateLimit";
import { getSessionCompanyId, getSessionUserId } from "../../../../utils/access/tenant";
import { logActivity } from "../../../../utils/activity/logActivity";
import { isUniqueViolation } from "../../../../utils/store/orders";
import {
  pinAttemptsPerCompany,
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
 * - posStaffUnlockWithPassword: the person signed in on the device (usually the owner) opens the
 *   register with their account password instead of a PIN. A register device never acts as the
 *   signed-in account without one of the two: anyone at the counter could otherwise. Wrong
 *   passwords: 5 per account every 5 min.
 * - posSetStaffPin: an owner or manager (settings.manage) sets or changes someone's PIN.
 *
 * Queries: unlock 2 (register, staff by PIN); unlock with password 3 (register, user, staff);
 * set PIN 2.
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

  type PosSetStaffPinResult {
    success: Boolean!
    message: String!
  }
`;

const definition = `
  posStaffUnlock(registerId: ID!, pin: String!): PosStaffSession!
  posStaffUnlockWithPassword(registerId: ID!, password: String!): PosStaffSession!
  posSetStaffPin(staffId: ID!, pin: String!): PosSetStaffPinResult!
`;

const TOKEN_SECONDS = 12 * 3600;
const wrongPasswords = createRateLimiter({ limit: 5, windowMs: 5 * 60_000 });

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

    const registerKey = `reg:${registerId}`;
    const companyKey = `co:${companyId}`;
    for (const [limiter, key] of [[pinAttemptsPerRegister, registerKey], [pinAttemptsPerCompany, companyKey]] as const) {
      const state = limiter.peek(key);
      if (!state.ok) throw posRuleError(`Demasiados PIN incorrectos. Espera ${state.retryAfterSec} s.`, "rate_limited");
    }

    const prisma = posPrisma(context);
    const register = unwrap(
      await prisma.posRegister.findFirst({
        where: { id: registerId, companyId, isActive: true },
        select: { id: true, branchId: true, name: true },
      }),
    ) as { id: string; branchId: string | null; name: string } | null;
    if (!register?.branchId) throw posRuleError("Esta caja no existe o está desactivada.", "no_register");

    const staff = unwrap(
      await prisma.posStaff.findFirst({
        where: { companyId, pinLookup: pinLookupFor(companyId, pin), isActive: true },
        select: STAFF_SESSION_SELECT,
      }),
    ) as any;
    if (!staff) {
      pinAttemptsPerRegister.hit(registerKey);
      pinAttemptsPerCompany.hit(companyKey);
      // Bounded by the limiter above: at most 5 per register every 5 minutes.
      logPosActivity(
        context,
        // Nobody is known yet: the PIN matched no one.
        { companyId, userId, staffId: null, staffName: "Alguien" },
        { action: POS_ACTIVITY.PIN_FAILED, summary: `Escribió un PIN incorrecto en ${register.name}`, branchId: register.branchId, registerId: register.id },
      );
      throw posRuleError("PIN incorrecto.", "bad_pin");
    }
    const branchIds: string[] = staff.branches.map((b: { id: string }) => b.id);
    if (branchIds.length && !branchIds.includes(register.branchId)) {
      throw posRuleError("No trabajas en la sucursal de esta caja.", "branch");
    }
    pinAttemptsPerRegister.reset(registerKey);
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
    const key = `user:${userId}`;
    const state = wrongPasswords.peek(key);
    if (!state.ok) throw posRuleError(`Demasiados intentos. Espera ${state.retryAfterSec} s.`, "rate_limited");

    const prisma = posPrisma(context);
    const [registerRow, userRow, staffRow] = await Promise.all([
      prisma.posRegister.findFirst({ where: { id: registerId, companyId, isActive: true }, select: { id: true, branchId: true, name: true } }),
      context.sudo().prisma.user.findUnique({ where: { id: userId }, select: { password: true } }),
      prisma.posStaff.findFirst({ where: { companyId, userId, isActive: true }, select: STAFF_SESSION_SELECT }),
    ]);
    const register = unwrap(registerRow) as { id: string; branchId: string | null; name: string } | null;
    if (!register?.branchId) throw posRuleError("Esta caja no existe o está desactivada.", "no_register");
    const hash = (userRow as { password?: string | null } | null)?.password ?? "";
    const ok = !!password && !!hash && (await bcrypt.compare(String(password), hash));
    if (!ok) {
      wrongPasswords.hit(key);
      logPosActivity(
        context,
        { companyId, userId, staffId: null, staffName: "Alguien" },
        { action: POS_ACTIVITY.PIN_FAILED, summary: `Escribió mal la contraseña de la cuenta en ${register.name}`, branchId: register.branchId, registerId: register.id },
      );
      throw posRuleError("La contraseña no es correcta.", "bad_password");
    }
    wrongPasswords.reset(key);
    const staff = unwrap(staffRow) as any;
    if (!staff) throw posRuleError("Tu cuenta no tiene perfil en la caja. Agrégate en Panel → Personal o entra con un PIN.", "no_staff");
    const branchIds: string[] = staff.branches.map((b: { id: string }) => b.id);
    if (branchIds.length && !branchIds.includes(register.branchId)) {
      throw posRuleError("No trabajas en la sucursal de esta caja.", "branch");
    }
    return openStaffSession(context, { companyId, userId, register, staff, summary: `Entró con su contraseña a ${register.name}` });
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
