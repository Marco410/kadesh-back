import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_DEVICE_HEADER, POS_DEVICE_REVOKED_TTL_MS, POS_DEVICE_TOUCH_MS } from "../../models/Pos/constants";
import { requestIp, requestUserAgent } from "../activity/requestMeta";
import { posPrisma, unwrap } from "./errors";

/**
 * Devices of the POS (PosDevice). The browser sends its own random id in `x-pos-device`; here it
 * becomes a row per business with a readable label, the last person and the last time seen.
 * Plans have no device limit: this is for the owner's "Actividad", never to block anyone.
 */

const KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** The device id of this request, or null when the header is missing or malformed. */
export function requestDeviceKey(context: KeystoneContext): string | null {
  const raw = (context.req?.headers as Record<string, string | string[] | undefined> | undefined)?.[POS_DEVICE_HEADER];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  return value && KEY_RE.test(value) ? value : null;
}

/** "Chrome en Windows", "Safari en iPhone": enough for an owner to recognize the device. */
export function deviceLabel(userAgent: string | null): string {
  const ua = userAgent ?? "";
  const os = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? /Mobile/.test(ua)
          ? "celular Android"
          : "tableta Android"
        : /CrOS/.test(ua)
          ? "Chromebook"
          : /Windows/.test(ua)
            ? "Windows"
            : /Mac OS X|Macintosh/.test(ua)
              ? "Mac"
              : /Linux/.test(ua)
                ? "Linux"
                : null;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /SamsungBrowser/.test(ua)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS/.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS/.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : null;
  if (browser && os) return `${browser} en ${os}`;
  return browser ?? os ?? "Navegador desconocido";
}

export type DeviceTouch = {
  companyId: string;
  userId?: string | null;
  staffId?: string | null;
  staffName?: string | null;
  branchId?: string | null;
  /** Sign-in and PIN always write; opening the app only when the last touch is older than 10 min. */
  force?: boolean;
  /** A password sign-in lets a signed-out device back in. */
  clearRevoked?: boolean;
};

/**
 * Creates or updates the device of this request and returns its id (null without the header).
 * Forced: one upsert. Otherwise a conditional update that skips devices seen in the last 10 min
 * and, when nothing moved, an insert that does nothing if the device exists (2 queries at most).
 * Never throws.
 */
export async function touchPosDevice(context: KeystoneContext, touch: DeviceTouch): Promise<string | null> {
  const key = requestDeviceKey(context);
  if (!key) return null;
  const prisma = posPrisma(context);
  const userAgent = requestUserAgent(context.req);
  const now = new Date();
  const seen = {
    lastIp: requestIp(context.req) ?? "",
    userAgent: userAgent ?? "",
    label: deviceLabel(userAgent),
    lastSeenAt: now,
    ...(touch.userId ? { lastUserId: touch.userId } : {}),
    ...(touch.staffId !== undefined ? { lastStaffId: touch.staffId, lastStaffName: touch.staffName ?? "" } : {}),
    ...(touch.branchId ? { lastBranchId: touch.branchId } : {}),
    ...(touch.clearRevoked ? { revokedAt: null, revokedByName: "" } : {}),
  };
  if (touch.clearRevoked) forgetRevokedDevices(touch.companyId);
  try {
    if (!touch.force) {
      const recent = new Date(now.getTime() - POS_DEVICE_TOUCH_MS);
      const moved = unwrap(
        await prisma.posDevice.updateMany({ where: { companyId: touch.companyId, key, lastSeenAt: { lt: recent } }, data: seen }),
      ) as { count: number };
      // A device seen recently stays as it is; a new one is created. Only forced touches need the id back.
      if (!moved.count) unwrap(await prisma.posDevice.createMany({ data: [{ companyId: touch.companyId, key, ...seen }], skipDuplicates: true }));
      return null;
    }
    const row = unwrap(
      await prisma.posDevice.upsert({
        where: { companyId_key: { companyId: touch.companyId, key } },
        create: { companyId: touch.companyId, key, ...seen },
        update: seen,
        select: { id: true },
      }),
    ) as { id: string };
    return row.id;
  } catch (error) {
    console.error("[pos] could not record the device:", error);
    return null;
  }
}

/** The id of this request's device row, without writing (activity of ordinary mutations). */
const perRequest = new WeakMap<object, Promise<string | null>>();
export function requestDeviceId(context: KeystoneContext, companyId: string): Promise<string | null> {
  const key = requestDeviceKey(context);
  if (!key) return Promise.resolve(null);
  const reqKey = (context.req as object | undefined) ?? context;
  let pending = perRequest.get(reqKey);
  if (!pending) {
    pending = Promise.resolve(
      posPrisma(context)
        .posDevice.findUnique({ where: { companyId_key: { companyId, key } }, select: { id: true } })
        .then((row: any) => (row && typeof row === "object" && "id" in row ? (row.id as string) : null))
        .catch(() => null),
    );
    perRequest.set(reqKey, pending);
  }
  return pending;
}

// Signed-out device keys per company, read at most once a minute (every POS request asks).
const REVOKED_CACHE_MAX = 2000;
const revokedCache = new Map<string, { at: number; keys: Promise<Set<string>> }>();

function revokedKeys(context: KeystoneContext, companyId: string): Promise<Set<string>> {
  const hit = revokedCache.get(companyId);
  if (hit && Date.now() - hit.at < POS_DEVICE_REVOKED_TTL_MS) return hit.keys;
  const keys = Promise.resolve(
    posPrisma(context).posDevice.findMany({ where: { companyId, revokedAt: { not: null } }, select: { key: true }, take: 500 }),
  ).then((rows: any) => new Set<string>(Array.isArray(rows) ? rows.map((r: { key: string }) => r.key) : []));
  if (revokedCache.size >= REVOKED_CACHE_MAX) revokedCache.delete(revokedCache.keys().next().value as string);
  revokedCache.set(companyId, { at: Date.now(), keys });
  return keys;
}

/** After signing a device out or back in: the next request reads the list again. */
export function forgetRevokedDevices(companyId: string): void {
  revokedCache.delete(companyId);
}

/** Whether the owner signed this request's device out. False without the header or on any error. */
export async function isRequestDeviceRevoked(context: KeystoneContext, companyId: string): Promise<boolean> {
  const key = requestDeviceKey(context);
  if (!key) return false;
  try {
    return (await revokedKeys(context, companyId)).has(key);
  } catch {
    return false;
  }
}
