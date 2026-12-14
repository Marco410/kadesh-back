import { createHmac, randomBytes } from "crypto";
import jwt from "jsonwebtoken";
import { POS_PIN_PATTERN, POS_STAFF_TOKEN_TTL } from "../../models/Pos/constants";

/**
 * Cashier PINs and tokens.
 *
 * - A PIN is stored as `HMAC-SHA256(secret, companyId:pin)` (`PosStaff.pinLookup`), unique per
 *   company. That lets a cashier unlock with the PIN alone (no name to pick) in one indexed read,
 *   and makes two people of one company unable to share a PIN. Without the secret the table is
 *   useless for guessing; online guesses are rate-limited (posStaffUnlock).
 * - The secret is `POS_PIN_SECRET`, or `SESSION_SECRET` when it is not set. Changing it voids
 *   every PIN (each person sets a new one).
 * - After a PIN unlock the register gets a short JWT (`POS_STAFF_TOKEN_TTL`) that travels in the
 *   `x-pos-staff` header.
 */

const PURPOSE = "pos-staff";
let devFallbackSecret: string | null = null;

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new Error("SESSION_SECRET es requerido para los tokens de cajero");
  }
  devFallbackSecret ??= randomBytes(32).toString("hex");
  return devFallbackSecret;
}

function pinSecret(): string {
  return process.env.POS_PIN_SECRET || sessionSecret();
}

export function isValidPin(pin: unknown): pin is string {
  return typeof pin === "string" && POS_PIN_PATTERN.test(pin);
}

export function pinLookupFor(companyId: string, pin: string): string {
  return createHmac("sha256", pinSecret()).update(`${companyId}:${pin}`).digest("hex");
}

export type PosStaffTokenPayload = {
  /** PosStaff id */
  sid: string;
  /** company id */
  cid: string;
  /** register id the PIN was typed in */
  rid: string;
};

export function signPosStaffToken(payload: PosStaffTokenPayload): string {
  return jwt.sign({ ...payload, purpose: PURPOSE }, sessionSecret(), { expiresIn: POS_STAFF_TOKEN_TTL });
}

export function verifyPosStaffToken(token: string): PosStaffTokenPayload | null {
  try {
    const decoded = jwt.verify(token, sessionSecret()) as Record<string, unknown>;
    if (decoded.purpose !== PURPOSE) return null;
    const { sid, cid, rid } = decoded;
    if (typeof sid !== "string" || typeof cid !== "string" || typeof rid !== "string") return null;
    return { sid, cid, rid };
  } catch {
    return null;
  }
}
