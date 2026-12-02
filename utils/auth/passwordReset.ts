import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import type { KeystoneContext } from "@keystone-6/core/types";
import { PRODUCT, type SingleProduct } from "../constants/product";

/**
 * «¿Olvidaste tu contraseña?»: a signed link, no table. The token is `<userId>.<expiresAtMs>.<sig>`,
 * where the signature covers the user, the expiry, the current password hash and `sessionVersion`.
 * Setting a new password changes the hash and bumps `sessionVersion`, so a used link (and any other
 * link sent before) stops working: one use, without storing anything. See `models/User/README.md`.
 */

/** The link lasts 1 hour; the password lengths are the same as the sign-up form. */
export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * Both fronts serve the same two pages: `/auth/recuperar` asks for the link and `/auth/restablecer`
 * takes the token (kadesh-landing and kadesh-business `Routes.auth`). The link and the email brand
 * follow the site where it was asked, never the other product.
 */
const FORGOT_PAGE_PATH = "/auth/recuperar";
const RESET_PAGE_PATH = "/auth/restablecer";

function siteBase(product: SingleProduct): string {
  const base =
    product === PRODUCT.SAAS
      ? process.env.SAAS_FRONTEND_URL?.trim() || "https://kadesh.com.mx"
      : process.env.PET_FRONTEND_URL?.trim() || process.env.FRONTEND_URL?.trim() || "https://pet.kadesh.com.mx";
  return base.replace(/\/$/, "");
}

/** `saas` only when asked for; anything else is Kadesh Pet (the app and older clients send nothing). */
export function resetProduct(value: unknown): SingleProduct {
  return value === PRODUCT.SAAS ? PRODUCT.SAAS : PRODUCT.PET;
}

// Same secret as the session. Outside production it may be missing: then links last until restart.
const devFallbackSecret = randomBytes(32).toString("hex");
function secret(): string {
  return process.env.SESSION_SECRET?.trim() || devFallbackSecret;
}

export type PasswordResetUser = {
  id: string;
  email: string;
  name: string | null;
  password: string | null;
  sessionVersion: number | null;
  suspendedAt: Date | null;
  anonymizedAt: Date | null;
};

const USER_SELECT = {
  id: true,
  email: true,
  name: true,
  password: true,
  sessionVersion: true,
  suspendedAt: true,
  anonymizedAt: true,
} as const;

function signature(user: PasswordResetUser, expiresAt: number): string {
  return createHmac("sha256", secret())
    .update(["password-reset", user.id, expiresAt, user.password ?? "", user.sessionVersion ?? 0].join("|"))
    .digest("base64url");
}

export function createPasswordResetToken(user: PasswordResetUser, now = Date.now()): string {
  const expiresAt = now + PASSWORD_RESET_TTL_MS;
  return `${user.id}.${expiresAt}.${signature(user, expiresAt)}`;
}

export function passwordResetUrl(token: string, product: SingleProduct): string {
  return `${siteBase(product)}${RESET_PAGE_PATH}?token=${encodeURIComponent(token)}`;
}

export function forgotPasswordUrl(product: SingleProduct): string {
  return `${siteBase(product)}${FORGOT_PAGE_PATH}`;
}

/** A suspended or anonymized account never gets a link nor can use one. */
export function canResetPassword(user: PasswordResetUser | null): user is PasswordResetUser {
  return Boolean(user && user.email && !user.suspendedAt && !user.anonymizedAt);
}

export async function findUserForPasswordReset(
  context: KeystoneContext,
  where: { id: string } | { email: string },
): Promise<PasswordResetUser | null> {
  // `context.prisma` returns errors instead of throwing them.
  const result =
    "id" in where
      ? await context.prisma.user.findUnique({ where: { id: where.id }, select: USER_SELECT })
      : await context.prisma.user.findFirst({
          // Emails are stored as typed; the login matches them exactly, here case does not matter.
          where: { email: { equals: where.email, mode: "insensitive" } },
          orderBy: { createdAt: "asc" },
          select: USER_SELECT,
        });
  if (!result || result instanceof Error) return null;
  return result as PasswordResetUser;
}

export type PasswordResetTokenCheck =
  | { status: "valid"; user: PasswordResetUser }
  | { status: "expired" | "invalid" };

export async function checkPasswordResetToken(
  context: KeystoneContext,
  token: string,
  now = Date.now(),
): Promise<PasswordResetTokenCheck> {
  const parts = token.trim().split(".");
  if (parts.length !== 3 || token.length > 300) return { status: "invalid" };
  const [userId, rawExpiresAt, sig] = parts;
  const expiresAt = Number(rawExpiresAt);
  if (!userId || !Number.isSafeInteger(expiresAt) || !sig) return { status: "invalid" };

  const user = await findUserForPasswordReset(context, { id: userId });
  if (!canResetPassword(user)) return { status: "invalid" };

  const expected = Buffer.from(signature(user, expiresAt));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { status: "invalid" };
  // Checked after the signature, so a made-up expiry never reads as "expired".
  if (expiresAt < now) return { status: "expired" };
  return { status: "valid", user };
}

/** Spanish message for the person, or null when the password is fine. Same rule as the sign-up. */
export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres.`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `La contraseña puede tener hasta ${PASSWORD_MAX_LENGTH} caracteres.`;
  }
  return null;
}
