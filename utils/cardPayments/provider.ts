import { MercadoPagoProvider } from "./mercadoPago";
import { MockCardProvider } from "./mockProvider";
import type { CardProvider } from "./types";

/**
 * The active card provider, chosen by CARD_PAYMENTS_PROVIDER (mercadopago | mock). Unset: the mock
 * outside production; in production Mercado Pago when MP_CLIENT_ID is set, else nothing (the
 * panel says card terminals are not available and card payments are typed by hand).
 */
let cached: { key: string; provider: CardProvider | null } | null = null;

function configuredKey(): string {
  const configured = process.env.CARD_PAYMENTS_PROVIDER?.trim().toLowerCase() || "";
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") return process.env.MP_CLIENT_ID?.trim() ? "mercadopago" : "";
  return "mock";
}

export function getCardProvider(): CardProvider | null {
  const key = configuredKey();
  if (cached?.key === key) return cached.provider;
  const provider = key === "mercadopago" ? new MercadoPagoProvider() : key === "mock" ? new MockCardProvider() : null;
  cached = { key, provider };
  return provider;
}

/** Tests put their own provider in place. */
export function setCardProviderForTests(provider: CardProvider | null): void {
  cached = { key: configuredKey(), provider };
}

/** Where Mercado Pago sends the owner back after "Conectar". */
export function oauthRedirectUri(): string {
  const configured = process.env.MP_REDIRECT_URI?.trim();
  if (configured) return configured;
  const base = `http://localhost:${process.env.LOCAL_PORT || 3001}`;
  return `${base}/integrations/mercadopago/callback`;
}

/** The POS panel page the owner lands on after connecting. */
export function posCardSettingsUrl(result: "connected" | "error", reason?: string): string {
  let base = "http://localhost:3005";
  try {
    base = new URL(process.env.POS_FRONTEND_URL?.trim() || base).origin;
  } catch {
    // keep the local default
  }
  const params = new URLSearchParams({ mp: result, ...(reason ? { reason } : {}) });
  return `${base}/panel/configuracion/tarjeta?${params.toString()}`;
}
