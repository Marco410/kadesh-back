import bcrypt from "bcryptjs";
import { GraphQLError, Kind, type OperationDefinitionNode } from "graphql";
import type { KeystoneContext } from "@keystone-6/core/types";
import { createRateLimiter, reserveAttempts } from "../security/rateLimit";
import { posRuleError } from "./errors";

/**
 * Register devices (Kadesh POS).
 *
 * A device tied to a register is shared by everyone at the counter, so it must not keep the
 * account's full session: anyone could take it from the browser and use the whole Kadesh account.
 * When the device picks its register (`posBindRegisterDevice`), its session is swapped for one
 * that carries `posRegister: { cid, rid }`. That session:
 *
 * - runs only POS operations (`posRegisterDevicePlugin`): no account, company, store or auth API;
 * - has no actor of its own (utils/pos/actor.ts): every POS action needs a PIN or the account
 *   password first (`x-pos-staff`), and that token must be for this same register;
 * - goes back to a full session only with the account password (`posLeaveRegisterMode`).
 */

export type PosRegisterClaim = { cid: string; rid: string };

export function registerDeviceClaim(session: unknown): PosRegisterClaim | null {
  const claim = (session as { posRegister?: Partial<PosRegisterClaim> } | null | undefined)?.posRegister;
  return claim && typeof claim.cid === "string" && typeof claim.rid === "string" ? { cid: claim.cid, rid: claim.rid } : null;
}

/** Wrong account passwords on the register: per account, 5 every 5 min and 30 a day. */
const wrongPasswords = createRateLimiter({ limit: 5, windowMs: 5 * 60_000 });
const wrongPasswordsDay = createRateLimiter({ limit: 30, windowMs: 24 * 3600_000 });

/**
 * Checks the password of the signed-in account. Throws `rate_limited` when there were too many
 * wrong ones; returns false for a wrong password (and counts it).
 */
export async function checkAccountPassword(context: KeystoneContext, userId: string, password: string): Promise<boolean> {
  const key = `user:${userId}`;
  // Counted before comparing (passwords sent all at once cannot get past the limits); given back
  // when it is right.
  const slot = reserveAttempts([
    [wrongPasswords, key],
    [wrongPasswordsDay, key],
  ]);
  if (!slot.ok) throw posRuleError(`Demasiados intentos. Espera ${formatWait(slot.retryAfterSec)}.`, "rate_limited");
  const user = (await context.sudo().prisma.user.findUnique({ where: { id: userId }, select: { password: true } })) as {
    password?: string | null;
  } | null;
  const hash = user?.password ?? "";
  const ok = !!password && !!hash && (await bcrypt.compare(String(password), hash));
  if (ok) {
    slot.release();
    wrongPasswords.reset(key);
    return true;
  }
  return false;
}

function formatWait(seconds: number): string {
  return seconds >= 120 ? `${Math.ceil(seconds / 60)} min` : `${seconds} s`;
}

/** What a register device may run. Everything the POS front asks is `pos…` or a `Pos` list. */
const POS_ROOT = /^(pos[A-Z]\w*|(create|update)Pos[A-Z]\w*|posContext)$/;
// Signing in needs the email and password anyway; letting it through keeps the login page working
// on a register device without signing the register out when someone types it wrong.
const ALWAYS_ALLOWED: ReadonlySet<string> = new Set(["__typename", "endSession", "trackEvents", "authenticateUserWithPassword"]);
/** POS operations that act on the account itself, not the register. */
const NEVER_ON_DEVICE: ReadonlySet<string> = new Set(["posActivate", "posBindRegisterDevice"]);

export const REGISTER_DEVICE_FORBIDDEN_MESSAGE = "Este equipo es una caja: esa acción no está disponible aquí.";

function rootFields(operation: OperationDefinitionNode): Array<string | null> {
  return operation.selectionSet.selections.map((selection) => (selection.kind === Kind.FIELD ? selection.name.value : null));
}

export function isAllowedOnRegisterDevice(field: string | null): boolean {
  if (!field) return false;
  if (ALWAYS_ALLOWED.has(field)) return true;
  return POS_ROOT.test(field) && !NEVER_ON_DEVICE.has(field);
}

/**
 * Apollo plugin: a register-device session only runs POS operations. Checked in one place, like
 * the impersonation plugin, so no list or resolver has to remember it.
 */
export const posRegisterDevicePlugin = {
  async requestDidStart() {
    return {
      async didResolveOperation(requestContext: {
        contextValue?: { session?: unknown };
        operation?: OperationDefinitionNode | null;
        operationName?: string | null;
      }) {
        if (!registerDeviceClaim(requestContext.contextValue?.session)) return;
        const operation = requestContext.operation;
        if (!operation) return;
        const fields = rootFields(operation);
        if (fields.every(isAllowedOnRegisterDevice)) return;
        console.info(`[pos] register device: blocked ${requestContext.operationName ?? "unnamed"} → ${fields.join(", ")}`);
        throw new GraphQLError(REGISTER_DEVICE_FORBIDDEN_MESSAGE, {
          extensions: { code: "POS_REGISTER_DEVICE", http: { status: 200 } },
        });
      },
    };
  },
};
