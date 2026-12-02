import bcrypt from "bcryptjs";
import type { KeystoneContext } from "@keystone-6/core/types";
import {
  USER_AUTH_LOG_SOURCE,
  USER_AUTH_LOG_STEP,
} from "../../../../models/User/UserAuthLog/constants";
import { getSessionUserId } from "../../../../utils/access/tenant";
import { writeUserAuthLog } from "../../../../utils/auth/userAuthLogWrite";
import {
  PASSWORD_RESET_TTL_MS,
  canResetPassword,
  checkPasswordResetToken,
  createPasswordResetToken,
  findUserForPasswordReset,
  forgotPasswordUrl,
  passwordProblem,
  passwordResetUrl,
  resetProduct,
  type PasswordResetUser,
} from "../../../../utils/auth/passwordReset";
import type { SingleProduct } from "../../../../utils/constants/product";
import { sendPasswordChangedEmail, sendPasswordResetEmail } from "../../../../utils/helpers/sendgrid";
import { rateLimitedMessage } from "../../../../utils/security/constants";
import { createRateLimiter } from "../../../../utils/security/rateLimit";

/**
 * Passwords set by the person (the link is explained in `utils/auth/passwordReset.ts`).
 * - `requestPasswordReset` always answers `true`: it never tells whether the email has an account.
 *   The email goes out in the background so the answer takes the same time either way.
 * - `resetPassword` sets the new password from the emailed link and answers the account email so
 *   the front can sign in with it.
 * - `changeMyPassword` (Perfil) asks for the current one and answers a fresh session token: the
 *   change closes every other session, this one included, so the front swaps its token.
 * `product` (`pet` | `saas`) is the site asking: links and emails carry its brand and domain.
 * The per-IP limits are in `utils/security/constants.ts` (`password_reset_*`, `password_change_*`).
 */

const typeDefs = `
  type PasswordResetResult {
    email: String!
  }

  type ChangeMyPasswordResult {
    sessionToken: String!
  }
`;

const definition = `
  requestPasswordReset(email: String!, product: String): Boolean!
  resetPassword(token: String!, password: String!, product: String): PasswordResetResult!
  changeMyPassword(currentPassword: String!, newPassword: String!, product: String): ChangeMyPasswordResult!
`;

const HOUR = 60 * 60 * 1000;

/** Emails per account per hour; the rest are dropped without telling (same answer). */
const perEmail = createRateLimiter({ limit: 3, windowMs: HOUR });
/** Wrong current passwords per account in Perfil; then it waits, like the login. */
const wrongCurrent = createRateLimiter({ limit: 5, windowMs: 15 * 60 * 1000 });

/** First name, or the part of the email before the @ for accounts without one. */
function greetingName(user: { name: string | null; email: string }): string {
  return user.name?.trim().split(/\s+/)[0] || user.email.split("@")[0];
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Keystone hashes the password. The new `sessionVersion` signs out every device and, with the new
 * hash, voids any reset link sent before. Then tells the owner by email.
 */
async function savePassword(
  context: KeystoneContext,
  user: PasswordResetUser,
  password: string,
  product: SingleProduct,
): Promise<void> {
  await context.sudo().db.User.updateOne({
    where: { id: user.id },
    data: { password, sessionVersion: (user.sessionVersion ?? 0) + 1 },
  });
  void sendPasswordChangedEmail({
    to: user.email,
    displayName: greetingName(user),
    helpUrl: forgotPasswordUrl(product),
    brand: product,
  }).catch((error) => console.error("[password] changed email failed", error));
}

const resolver = {
  requestPasswordReset: async (
    _root: unknown,
    { email, product }: { email: string; product?: string | null },
    context: KeystoneContext,
  ): Promise<boolean> => {
    const startedAt = Date.now();
    const site = resetProduct(product);
    const address = String(email ?? "").trim().slice(0, 200);
    if (!EMAIL_PATTERN.test(address)) {
      throw new Error("Escribe un correo válido.");
    }

    const user = await findUserForPasswordReset(context, { email: address });
    const skip = async (reason: string) => {
      await writeUserAuthLog(context, {
        startedAt,
        source: USER_AUTH_LOG_SOURCE.PASSWORD_RESET,
        step: USER_AUTH_LOG_STEP.PASSWORD_RESET_SKIPPED,
        success: false,
        message: "No se mandó el enlace para cambiar la contraseña.",
        email: address,
        userId: user?.id ?? null,
        responseSnapshot: { reason, product: site },
      });
      return true;
    };

    if (!user) return skip("no_account");
    if (!canResetPassword(user)) return skip("account_blocked");
    if (!perEmail.hit(`email:${user.id}`).ok) return skip("rate_limited");

    void sendPasswordResetEmail({
      to: user.email,
      displayName: greetingName(user),
      url: passwordResetUrl(createPasswordResetToken(user), site),
      minutes: Math.round(PASSWORD_RESET_TTL_MS / 60000),
      brand: site,
    }).catch((error) => console.error("[password] reset email failed", error));

    await writeUserAuthLog(context, {
      startedAt,
      source: USER_AUTH_LOG_SOURCE.PASSWORD_RESET,
      step: USER_AUTH_LOG_STEP.PASSWORD_RESET_REQUESTED,
      success: true,
      message: "Se mandó el enlace para cambiar la contraseña.",
      email: user.email,
      userId: user.id,
      responseSnapshot: { hadPassword: Boolean(user.password), product: site },
    });
    return true;
  },

  resetPassword: async (
    _root: unknown,
    { token, password, product }: { token: string; password: string; product?: string | null },
    context: KeystoneContext,
  ): Promise<{ email: string }> => {
    const startedAt = Date.now();
    const site = resetProduct(product);
    const problem = passwordProblem(String(password ?? ""));
    if (problem) throw new Error(problem);

    const check = await checkPasswordResetToken(context, String(token ?? ""));
    if (check.status !== "valid") {
      await writeUserAuthLog(context, {
        startedAt,
        source: USER_AUTH_LOG_SOURCE.PASSWORD_RESET,
        step: USER_AUTH_LOG_STEP.PASSWORD_RESET_FAIL,
        success: false,
        message: "Enlace para cambiar la contraseña vencido o no válido.",
        email: "",
        responseSnapshot: { reason: check.status, product: site },
      });
      throw new Error(
        check.status === "expired"
          ? "El enlace ya venció. Pide otro desde «¿Olvidaste tu contraseña?»."
          : "Este enlace ya no sirve. Pide otro desde «¿Olvidaste tu contraseña?».",
      );
    }

    const { user } = check;
    await savePassword(context, user, password, site);
    await writeUserAuthLog(context, {
      startedAt,
      source: USER_AUTH_LOG_SOURCE.PASSWORD_RESET,
      step: USER_AUTH_LOG_STEP.PASSWORD_RESET_DONE,
      success: true,
      message: "Contraseña cambiada con el enlace del correo.",
      email: user.email,
      userId: user.id,
      responseSnapshot: { hadPassword: Boolean(user.password), product: site },
    });
    return { email: user.email };
  },

  changeMyPassword: async (
    _root: unknown,
    {
      currentPassword,
      newPassword,
      product,
    }: { currentPassword: string; newPassword: string; product?: string | null },
    context: KeystoneContext,
  ): Promise<{ sessionToken: string }> => {
    const startedAt = Date.now();
    const site = resetProduct(product);
    const userId = getSessionUserId(context.session as any);
    if (!userId) throw new Error("Inicia sesión para cambiar tu contraseña.");

    const user = await findUserForPasswordReset(context, { id: userId });
    if (!canResetPassword(user)) throw new Error("No pudimos cambiar tu contraseña.");
    // Accounts made by a vet or with Google: the profile offers the emailed link instead.
    if (!user.password) {
      throw new Error("Tu cuenta todavía no tiene contraseña. Pide un enlace para crear una.");
    }

    const fail = async (reason: string, message: string): Promise<never> => {
      await writeUserAuthLog(context, {
        startedAt,
        source: USER_AUTH_LOG_SOURCE.PASSWORD_RESET,
        step: USER_AUTH_LOG_STEP.PASSWORD_CHANGE_FAIL,
        success: false,
        message: "No se cambió la contraseña desde el perfil.",
        email: user.email,
        userId: user.id,
        responseSnapshot: { reason, product: site },
      });
      throw new Error(message);
    };

    const lock = wrongCurrent.peek(`user:${user.id}`);
    if (!lock.ok) return fail("rate_limited", rateLimitedMessage(lock.retryAfterSec));

    const current = String(currentPassword ?? "");
    const matches = current.length > 0 && (await bcrypt.compare(current, user.password));
    if (!matches) {
      wrongCurrent.hit(`user:${user.id}`);
      return fail("wrong_current", "La contraseña actual no es correcta.");
    }

    const next = String(newPassword ?? "");
    const problem = passwordProblem(next);
    if (problem) return fail("invalid_new", problem);
    if (next === current) {
      return fail("same_password", "La contraseña nueva debe ser distinta de la actual.");
    }

    await savePassword(context, user, next, site);

    // The new sessionVersion ended this session too: hand back a fresh token for this device.
    const sessionToken = context.sessionStrategy
      ? await context.sessionStrategy.start({ data: { listKey: "User", itemId: user.id }, context })
      : null;
    if (typeof sessionToken !== "string" || !sessionToken) {
      throw new Error("Guardamos tu contraseña, pero tienes que volver a iniciar sesión.");
    }

    await writeUserAuthLog(context, {
      startedAt,
      source: USER_AUTH_LOG_SOURCE.PASSWORD_RESET,
      step: USER_AUTH_LOG_STEP.PASSWORD_CHANGED,
      success: true,
      message: "Contraseña cambiada desde el perfil.",
      email: user.email,
      userId: user.id,
      responseSnapshot: { product: site },
    });
    return { sessionToken };
  },
};

export default { typeDefs, definition, resolver };
