import type { GraphQLFieldResolver, GraphQLSchema } from "graphql";
import type { KeystoneContext } from "@keystone-6/core/types";
import { writeUserAuthLog } from "../../../../utils/auth/userAuthLogWrite";
import {
  USER_AUTH_LOG_SOURCE,
  USER_AUTH_LOG_STEP,
} from "../../../../models/User/UserAuthLog/constants";
import { SUSPENDED_MESSAGE, loginBlockedReason } from "../../../../auth/sessionGuards";
import { requestIp } from "../../../../utils/activity/requestMeta";
import { recordPosLogin } from "../../../../utils/pos/accessLog";
import { LOGIN_FAILED_RULES, rateLimitedMessage } from "../../../../utils/security/constants";
import { createRateLimiter } from "../../../../utils/security/rateLimit";
import { maskedEmail, onRateLimitExceeded } from "../../../../utils/security/securityAlerts";

/**
 * Fuerza bruta (fase 6.5): solo cuentan los intentos fallidos, por IP y por correo. Al llegar al
 * límite, los siguientes intentos responden sin probar la contraseña hasta que pase la ventana,
 * y se avisa a los admins.
 */
const failedPerIp = createRateLimiter(LOGIN_FAILED_RULES.perIp);
const failedPerEmail = createRateLimiter(LOGIN_FAILED_RULES.perEmail);

function loginKeys(context: KeystoneContext, email: string) {
  return { ip: `ip:${requestIp(context.req) ?? "?"}`, email: `email:${email.toLowerCase()}` };
}

async function recordFailedLogin(context: KeystoneContext, email: string) {
  const keys = loginKeys(context, email);
  const checks = [
    { rule: LOGIN_FAILED_RULES.perIp, result: failedPerIp.hit(keys.ip) },
    ...(email ? [{ rule: LOGIN_FAILED_RULES.perEmail, result: failedPerEmail.hit(keys.email) }] : []),
  ];
  for (const { rule, result } of checks) {
    if (result.count < rule.limit) continue;
    await onRateLimitExceeded(context, {
      rule: rule.key,
      limit: rule.limit,
      windowMs: rule.windowMs,
      count: result.count,
      firstExceeded: result.count === rule.limit,
      alertAlways: true,
      subjectLabel: rule === LOGIN_FAILED_RULES.perEmail ? maskedEmail(email) : null,
    });
  }
}

/** Segundos que faltan si la IP o el correo ya llegaron al límite; `null` si puede intentar. */
function loginLockedFor(context: KeystoneContext, email: string): number | null {
  const keys = loginKeys(context, email);
  const byIp = failedPerIp.peek(keys.ip);
  const byEmail = email ? failedPerEmail.peek(keys.email) : null;
  const locked = [byIp, byEmail].filter((result) => result && !result.ok);
  if (locked.length === 0) return null;
  return Math.max(...locked.map((result) => result!.retryAfterSec));
}

const FIELD = "authenticateUserWithPassword";

type PasswordAuthArgs = { email?: string; password?: string };

function resultUserId(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const item = (result as { item?: { id?: unknown } }).item;
  return typeof item?.id === "string" ? item.id : null;
}

function isSuccess(result: unknown): boolean {
  return Boolean(
    result &&
      typeof result === "object" &&
      typeof (result as { sessionToken?: unknown }).sessionToken === "string",
  );
}

/** Liga el intento fallido a la cuenta si existe: es el historial de accesos de esa persona. */
async function findUserIdByEmail(
  context: KeystoneContext,
  email: string,
): Promise<string | null> {
  if (!email) return null;
  try {
    const user = (await context.sudo().query.User.findOne({
      where: { email },
      query: "id",
    })) as { id: string } | null;
    return user?.id ?? null;
  } catch {
    return null;
  }
}

async function touchLastLogin(context: KeystoneContext, userId: string) {
  try {
    await context.sudo().query.User.updateOne({
      where: { id: userId },
      data: { lastLoginAt: new Date().toISOString() },
      query: "id",
    });
  } catch {
    // El login no falla por no poder marcar el último acceso.
  }
}

/**
 * Envuelve `authenticateUserWithPassword` (generado por @keystone-6/auth) para registrar
 * el acceso en el servidor: `UserAuthLog` (éxito o fallo) y `User.lastLoginAt`.
 * Antes lo escribía el front con un `createUserAuthLog` abierto, y cualquiera podía falsificarlo.
 * Nunca guarda la contraseña ni el token de sesión.
 */
export function passwordLoginAuditResolvers(
  baseSchema: GraphQLSchema,
): Record<string, GraphQLFieldResolver<unknown, KeystoneContext, PasswordAuthArgs>> {
  const original = baseSchema.getMutationType()?.getFields()[FIELD]?.resolve as
    | GraphQLFieldResolver<unknown, KeystoneContext, PasswordAuthArgs>
    | undefined;
  if (!original) return {};

  const wrapped: GraphQLFieldResolver<
    unknown,
    KeystoneContext,
    PasswordAuthArgs
  > = async (root, args, context, info) => {
    const startedAt = Date.now();
    const email = typeof args?.email === "string" ? args.email.trim() : "";

    const lockedFor = loginLockedFor(context, email);
    if (lockedFor != null) {
      await writeUserAuthLog(context, {
        startedAt,
        source: USER_AUTH_LOG_SOURCE.CUSTOM_AUTH,
        step: USER_AUTH_LOG_STEP.CUSTOM_AUTH_FAIL,
        success: false,
        message: "Bloqueado por demasiados intentos fallidos.",
        email,
        userId: await findUserIdByEmail(context, email),
        responseSnapshot: { method: "password", reason: "rate_limited" },
      });
      return { code: "FAILURE", message: rateLimitedMessage(lockedFor) };
    }

    let result: unknown;
    try {
      result = await original(root, args, context, info);
    } catch (error) {
      await writeUserAuthLog(context, {
        startedAt,
        source: USER_AUTH_LOG_SOURCE.CUSTOM_AUTH,
        step: USER_AUTH_LOG_STEP.CUSTOM_AUTH_FAIL,
        success: false,
        message: "Error del servidor al iniciar sesión con contraseña.",
        email,
        userId: await findUserIdByEmail(context, email),
        responseSnapshot: { method: "password", reason: "server_error" },
      });
      throw error;
    }

    const success = isSuccess(result);
    const userId = success
      ? resultUserId(result)
      : await findUserIdByEmail(context, email);
    if (!success) await recordFailedLogin(context, email);

    // Contraseña correcta pero cuenta suspendida o anonimizada: no se entrega el token.
    // El mensaje solo lo ve quien sabe la contraseña (no revela si el correo existe).
    const blocked = success && userId ? await loginBlockedReason(context, userId) : null;
    if (blocked) {
      await writeUserAuthLog(context, {
        startedAt,
        source: USER_AUTH_LOG_SOURCE.CUSTOM_AUTH,
        step: USER_AUTH_LOG_STEP.CUSTOM_AUTH_FAIL,
        success: false,
        message:
          blocked === "suspended"
            ? "Intento de acceso con la cuenta suspendida."
            : "Intento de acceso a una cuenta anonimizada.",
        email,
        userId,
        responseSnapshot: { method: "password", reason: blocked },
      });
      return { code: "FAILURE", message: SUSPENDED_MESSAGE };
    }

    if (success && userId) {
      await touchLastLogin(context, userId);
    }
    // Kadesh POS: the owner sees who signed in and on which device (no-op for other apps). Awaited:
    // a sign-in lets a signed-out device back in, and the app asks for its context right after.
    await recordPosLogin(context, userId, success);

    await writeUserAuthLog(context, {
      startedAt,
      source: USER_AUTH_LOG_SOURCE.CUSTOM_AUTH,
      step: success
        ? USER_AUTH_LOG_STEP.CUSTOM_AUTH_LOGIN
        : USER_AUTH_LOG_STEP.CUSTOM_AUTH_FAIL,
      success,
      message: success
        ? "Inicio de sesión con contraseña correcto."
        : "Correo o contraseña incorrectos.",
      email,
      userId,
      responseSnapshot: success
        ? { method: "password", userId }
        : { method: "password", reason: "auth_failure" },
    });

    return result;
  };

  return { [FIELD]: wrapped };
}
