import { createHmac, timingSafeEqual } from "crypto";

/**
 * Mercado Pago's webhook signature. The `x-signature` header is `ts=<seconds>,v1=<hex>`; v1 is the
 * HMAC-SHA256, with the secret of the app's webhooks (MP_WEBHOOK_SECRET), of the manifest
 * `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`. A part that is missing is left out of the
 * manifest. The `data.id` comes from the query string, in lowercase when it is alphanumeric.
 *
 * Notifications older than `maxAgeMs` (a day) are refused. The window is wide because Mercado
 * Pago retries for hours, and nothing in the body is trusted anyway: the order is read again.
 */
export function parseSignatureHeader(header: string | null | undefined): { ts: string | null; v1: string | null } {
  let ts: string | null = null;
  let v1: string | null = null;
  for (const part of (header ?? "").split(",")) {
    const [k, ...rest] = part.split("=");
    const key = k?.trim();
    const value = rest.join("=").trim();
    if (key === "ts") ts = value;
    if (key === "v1") v1 = value;
  }
  return { ts, v1 };
}

export function signatureManifest(dataId: string | null, requestId: string | null, ts: string): string {
  let manifest = "";
  if (dataId) manifest += `id:${/^[a-z0-9]+$/i.test(dataId) ? dataId.toLowerCase() : dataId};`;
  if (requestId) manifest += `request-id:${requestId};`;
  manifest += `ts:${ts};`;
  return manifest;
}

export function signManifest(secret: string, manifest: string): string {
  return createHmac("sha256", secret).update(manifest).digest("hex");
}

export function verifyWebhookSignature(input: {
  secret: string;
  signatureHeader: string | null | undefined;
  requestId: string | null | undefined;
  dataId: string | null | undefined;
  nowMs: number;
  maxAgeMs?: number;
}): boolean {
  const { ts, v1 } = parseSignatureHeader(input.signatureHeader);
  if (!input.secret || !ts || !v1 || !/^[0-9a-f]+$/i.test(v1)) return false;
  // Mercado Pago sends seconds; some examples show milliseconds.
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum)) return false;
  const tsMs = tsNum > 1e12 ? tsNum : tsNum * 1000;
  if (Math.abs(input.nowMs - tsMs) > (input.maxAgeMs ?? 24 * 3600_000)) return false;
  const expected = signManifest(input.secret, signatureManifest(input.dataId ?? null, input.requestId ?? null, ts));
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(v1.toLowerCase(), "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
