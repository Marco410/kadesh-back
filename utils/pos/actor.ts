import type { KeystoneContext } from "@keystone-6/core/types";
import {
  POS_ACTIVITY,
  POS_PIN_ATTEMPTS_PER_COMPANY,
  POS_PIN_ATTEMPTS_PER_COMPANY_DAY,
  POS_PIN_ATTEMPTS_PER_REGISTER,
  POS_STAFF_TOKEN_HEADER,
} from "../../models/Pos/constants";
import {
  ALL_POS_PERMISSIONS,
  POS_PERMISSION_LABELS,
  POS_SYSTEM_ROLE,
  POS_SYSTEM_ROLES,
  sanitizePermissions,
  type PosPermission,
} from "../../models/Pos/permissions";
import { Role } from "../../models/Role/constants";
import { hasRole } from "../../auth/permissions";
import { getSessionCompanyId, getSessionUserId } from "../access/tenant";
import { createRateLimiter, reserveAttempts } from "../security/rateLimit";
import { logPosActivity } from "./activity";
import { posPrisma, posRuleError, unwrap } from "./errors";
import { isValidPin, pinLookupFor, verifyPosStaffToken } from "./pin";
import { isRequestDeviceRevoked } from "./device";
import { registerDeviceClaim } from "./registerDevice";

/**
 * Who is acting in the POS. A device is always signed in as a person of the company (Bearer
 * session). On top of that:
 *
 * 1. `x-pos-staff` header: a cashier unlocked the register with their PIN (utils/pos/pin.ts).
 * 2. Otherwise, the `PosStaff` linked to the signed-in user (a cashier with their own account).
 * 3. Otherwise, a company admin acts as owner and Gerencia as manager (the panel, before or
 *    without a staff row).
 *
 * A register device (session with `posRegister`, utils/pos/registerDevice.ts) skips 2 and 3: with
 * no token it is locked, and a token only counts for the register the device is bound to.
 *
 * The actor is worked out once per request (WeakMap on the request), so list access rules and
 * resolvers can ask for it freely.
 */

export type PosActor = {
  companyId: string;
  userId: string | null;
  staffId: string | null;
  staffName: string;
  roleKey: string | null;
  permissions: Set<PosPermission>;
  maxDiscountPercent: number;
  /** Branches the person works in; `null` = every branch. */
  branchIds: string[] | null;
  /** Register where the PIN was typed (token only). */
  registerId: string | null;
  viaToken: boolean;
};

export type PosActorResult = {
  actor: PosActor | null;
  reason: "no_session" | "no_company" | "token_invalid" | "no_staff" | "device_revoked" | "locked" | null;
};

const perRequest = new WeakMap<object, Promise<PosActorResult>>();

export const pinAttemptsPerRegister = createRateLimiter(POS_PIN_ATTEMPTS_PER_REGISTER);
export const pinAttemptsPerCompany = createRateLimiter(POS_PIN_ATTEMPTS_PER_COMPANY);
export const pinAttemptsPerCompanyDay = createRateLimiter(POS_PIN_ATTEMPTS_PER_COMPANY_DAY);

const STAFF_SELECT = {
  id: true,
  displayName: true,
  maxDiscountPercent: true,
  userId: true,
  role: { select: { key: true, permissions: true } },
  branches: { select: { id: true } },
} as const;

type StaffRow = {
  id: string;
  displayName: string;
  maxDiscountPercent: number | null;
  userId: string | null;
  role: { key: string | null; permissions: unknown } | null;
  branches: Array<{ id: string }>;
};

function actorFromStaff(row: StaffRow, companyId: string, userId: string | null, registerId: string | null): PosActor {
  return {
    companyId,
    userId: row.userId ?? userId,
    staffId: row.id,
    staffName: row.displayName,
    roleKey: row.role?.key ?? null,
    // The owner always has every key, also the ones added after the company activated the POS.
    permissions: new Set(
      row.role?.key === POS_SYSTEM_ROLE.OWNER ? ALL_POS_PERMISSIONS : sanitizePermissions(row.role?.permissions),
    ),
    maxDiscountPercent: Math.max(0, Math.min(100, row.maxDiscountPercent ?? 0)),
    branchIds: row.branches.length ? row.branches.map((b) => b.id) : null,
    registerId,
    viaToken: !!registerId,
  };
}

function implicitActor(companyId: string, userId: string, session: any): PosActor | null {
  const roleKey = hasRole(session, [Role.ADMIN_COMPANY])
    ? POS_SYSTEM_ROLE.OWNER
    : hasRole(session, [Role.GERENCIA])
      ? POS_SYSTEM_ROLE.MANAGER
      : null;
  if (!roleKey) return null;
  const role = POS_SYSTEM_ROLES.find((r) => r.key === roleKey)!;
  return {
    companyId,
    userId,
    staffId: null,
    staffName: session?.data?.name ?? "",
    roleKey,
    permissions: new Set(roleKey === POS_SYSTEM_ROLE.OWNER ? ALL_POS_PERMISSIONS : role.permissions),
    maxDiscountPercent: role.maxDiscountPercent,
    branchIds: null,
    registerId: null,
    viaToken: false,
  };
}

function headerToken(context: KeystoneContext): string | null {
  const raw = (context.req?.headers as Record<string, string | string[] | undefined> | undefined)?.[POS_STAFF_TOKEN_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && value.trim() ? value.trim() : null;
}

async function resolveActor(context: KeystoneContext): Promise<PosActorResult> {
  const session = context.session as any;
  const userId = getSessionUserId(session);
  if (!userId) return { actor: null, reason: "no_session" };
  const companyId = getSessionCompanyId(session);
  if (!companyId) return { actor: null, reason: "no_company" };
  // The owner signed this device out (Actividad → Dispositivos).
  if (await isRequestDeviceRevoked(context, companyId)) return { actor: null, reason: "device_revoked" };
  const prisma = posPrisma(context);

  const device = registerDeviceClaim(session);
  if (device && device.cid !== companyId) return { actor: null, reason: "token_invalid" };
  const token = headerToken(context);
  if (token) {
    const payload = verifyPosStaffToken(token);
    if (!payload || payload.cid !== companyId) return { actor: null, reason: "token_invalid" };
    if (device && payload.rid !== device.rid) return { actor: null, reason: "token_invalid" };
    const row = unwrap(
      await prisma.posStaff.findFirst({ where: { id: payload.sid, companyId, isActive: true }, select: STAFF_SELECT }),
    ) as StaffRow | null;
    if (!row) return { actor: null, reason: "token_invalid" };
    return { actor: actorFromStaff(row, companyId, null, payload.rid), reason: null };
  }

  if (device) return { actor: null, reason: "locked" };

  const linked = unwrap(
    await prisma.posStaff.findFirst({ where: { userId, companyId, isActive: true }, select: STAFF_SELECT }),
  ) as StaffRow | null;
  if (linked) return { actor: actorFromStaff(linked, companyId, userId, null), reason: null };

  const implicit = implicitActor(companyId, userId, session);
  return implicit ? { actor: implicit, reason: null } : { actor: null, reason: "no_staff" };
}

export function getPosActor(context: KeystoneContext): Promise<PosActorResult> {
  const key = (context.req as object | undefined) ?? context;
  let pending = perRequest.get(key);
  if (!pending) {
    pending = resolveActor(context);
    perRequest.set(key, pending);
  }
  return pending;
}

/** The actor, or a message the register can show. */
export async function requirePosActor(context: KeystoneContext): Promise<PosActor> {
  const { actor, reason } = await getPosActor(context);
  if (actor) return actor;
  if (reason === "no_session") throw posRuleError("Inicia sesión para usar la caja.", reason);
  if (reason === "no_company") throw posRuleError("Tu cuenta no pertenece a ningún negocio.", reason);
  if (reason === "token_invalid") throw posRuleError("Tu turno de cajero venció. Vuelve a escribir tu PIN.", reason);
  if (reason === "locked") throw posRuleError("La caja está bloqueada. Escribe tu PIN para seguir.", reason);
  if (reason === "device_revoked") throw posRuleError("Cerraron la sesión de este dispositivo. Vuelve a iniciar sesión.", reason);
  throw posRuleError("No tienes acceso a Kadesh POS en este negocio.", reason ?? "no_staff");
}

export function hasPosPermission(actor: PosActor | null, permission: PosPermission): boolean {
  return !!actor?.permissions.has(permission);
}

export function requirePosPermission(actor: PosActor, permission: PosPermission, message?: string): void {
  if (!actor.permissions.has(permission)) {
    throw posRuleError(message ?? "Tu rol no tiene permiso para esta acción.", "forbidden");
  }
}

export function canUseBranch(actor: PosActor, branchId: string): boolean {
  return actor.branchIds === null || actor.branchIds.includes(branchId);
}

export function requireBranch(actor: PosActor, branchId: string): void {
  if (!canUseBranch(actor, branchId)) throw posRuleError("No trabajas en esta sucursal.", "branch");
}

/**
 * Lets an action through when the actor has `permission`, or when a supervisor of the same
 * company whose role has it types their PIN. Returns the supervisor's staff id (or null when the
 * actor needed no one) so the row records who authorized it.
 */
export async function authorizeAction(
  context: KeystoneContext,
  actor: PosActor,
  permission: PosPermission,
  supervisorPin: string | null | undefined,
  deniedMessage: string,
  options: { actorAllowed?: boolean; minDiscountPercent?: number } = {},
): Promise<string | null> {
  const actorAllowed = options.actorAllowed ?? actor.permissions.has(permission);
  if (actorAllowed) return null;
  if (!supervisorPin) throw posRuleError(deniedMessage, "needs_supervisor");
  if (!isValidPin(supervisorPin)) throw posRuleError("El PIN debe tener de 4 a 6 números.", "pin_format");

  const companyKey = `auth:${actor.companyId}`;
  // Counted before looking the PIN up (PINs sent all at once cannot get past the limits); given
  // back when it authorizes.
  const slot = reserveAttempts([
    [pinAttemptsPerCompany, companyKey],
    [pinAttemptsPerCompanyDay, companyKey],
  ]);
  if (!slot.ok) throw posRuleError(`Demasiados PIN incorrectos. Espera ${slot.retryAfterSec} s.`, "rate_limited");
  const supervisor = unwrap(
    await posPrisma(context).posStaff.findFirst({
      where: { companyId: actor.companyId, pinLookup: pinLookupFor(actor.companyId, supervisorPin), isActive: true },
      select: { id: true, displayName: true, maxDiscountPercent: true, role: { select: { permissions: true } } },
    }),
  ) as { id: string; displayName: string; maxDiscountPercent: number | null; role: { permissions: unknown } | null } | null;
  const hasKey = !!supervisor && sanitizePermissions(supervisor.role?.permissions).includes(permission);
  const cap = supervisor?.maxDiscountPercent ?? 0;
  const overCap = options.minDiscountPercent !== undefined && cap < options.minDiscountPercent;
  if (!supervisor || !hasKey || overCap) {
    // Bounded by the limiters above, like the wrong PINs of the lock screen.
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.SUPERVISOR_DENIED,
      summary: `${supervisor ? `Probó el PIN de ${supervisor.displayName}, que no alcanza` : "Escribió un PIN incorrecto"} para autorizar: ${POS_PERMISSION_LABELS[permission]}`,
      metadata: { permission, supervisorId: supervisor?.id ?? null, minDiscountPercent: options.minDiscountPercent ?? null },
    });
    throw posRuleError(
      hasKey && overCap
        ? `Ese PIN autoriza descuentos de hasta ${cap} %. El tope se cambia en Configuración → Personal y roles.`
        : "Ese PIN no puede autorizar esta acción.",
      "bad_supervisor_pin",
    );
  }
  slot.release();
  return supervisor.id;
}
