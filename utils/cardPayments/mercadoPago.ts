import { POS_CARD_HTTP_TIMEOUT_MS } from "../../models/Pos/constants";
import {
  CardProviderError,
  type CardProvider,
  type CardTokens,
  type CreateOrderInput,
  type OrderSnapshot,
  type RefundInput,
  type RefundResult,
  type TerminalInfo,
} from "./types";

/**
 * Mercado Pago Point through the Orders API (https://www.mercadopago.com.mx/developers).
 *
 * - OAuth (authorization code, PKCE when MP_OAUTH_PKCE is not "0"): each store connects its own
 *   account; Kadesh's app (MP_CLIENT_ID / MP_CLIENT_SECRET) never holds the stores' money.
 * - Orders: `POST /v1/orders` with `type: "point"`, the terminal and one payment; `X-Idempotency-Key`
 *   on every write. Amounts go as strings with two decimals.
 * - Every call has a timeout (POS_CARD_HTTP_TIMEOUT_MS). A 4xx is definitive (nothing happened);
 *   a 5xx, a timeout or a network error leave the outcome unknown.
 */

const API = "https://api.mercadopago.com";
const AUTH = "https://auth.mercadopago.com/authorization";

type Json = Record<string, any>;

function env(name: string): string {
  return process.env[name]?.trim() ?? "";
}

export function centsToAmount(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function amountToCents(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

function firstError(body: Json | null): { code: string | null; message: string | null } {
  const err = Array.isArray(body?.errors) ? body?.errors[0] : null;
  return {
    code: (err?.code ?? body?.code ?? body?.error ?? null) as string | null,
    message: (err?.message ?? body?.message ?? body?.error_description ?? null) as string | null,
  };
}

async function call(
  method: string,
  path: string,
  options: { token?: string; body?: unknown; idempotencyKey?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: Json | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), POS_CARD_HTTP_TIMEOUT_MS);
  try {
    const res = await fetch(`${API}${path}`, {
      method,
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.idempotencyKey ? { "X-Idempotency-Key": options.idempotencyKey } : {}),
        ...options.headers,
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const text = await res.text();
    let body: Json | null = null;
    try {
      body = text ? (JSON.parse(text) as Json) : null;
    } catch {
      body = { raw: text.slice(0, 500) };
    }
    if (res.status >= 500) {
      const { code, message } = firstError(body);
      throw new CardProviderError(message || "Mercado Pago no respondió.", false, code, res.status, body);
    }
    if (res.status >= 400) {
      const { code, message } = firstError(body);
      throw new CardProviderError(message || `Mercado Pago rechazó la solicitud (${res.status}).`, true, code, res.status, body);
    }
    return { status: res.status, body };
  } catch (error) {
    if (error instanceof CardProviderError) throw error;
    throw new CardProviderError("No pudimos comunicarnos con Mercado Pago.", false, "network", null, String((error as Error)?.message ?? error));
  } finally {
    clearTimeout(timer);
  }
}

function tokensFrom(body: Json | null): CardTokens {
  if (!body?.access_token || body.user_id == null) {
    throw new CardProviderError("Mercado Pago no entregó la autorización.", true, "no_token", null, null);
  }
  return {
    accessToken: String(body.access_token),
    refreshToken: body.refresh_token ? String(body.refresh_token) : null,
    expiresIn: Number(body.expires_in) || 15_552_000,
    providerUserId: String(body.user_id),
    scope: body.scope ? String(body.scope) : null,
    liveMode: body.live_mode !== false,
  };
}

/** Reads an order of the Orders API. Unknown fields are tolerated: the raw answer is kept too. */
export function parseOrder(body: Json | null): OrderSnapshot {
  const order = body ?? {};
  const payments = Array.isArray(order.transactions?.payments) ? order.transactions.payments : [];
  const p = payments[0] ?? null;
  const refunds = (Array.isArray(order.transactions?.refunds) ? order.transactions.refunds : []).map((r: Json) => ({
    id: String(r.id ?? ""),
    status: r.status ? String(r.status) : null,
    amountCents: amountToCents(r.amount) ?? 0,
  }));
  const refundedFromOrder = amountToCents(p?.refunded_amount ?? order.refunded_amount);
  const refundedFromList = refunds
    .filter((r: { status: string | null }) => r.status === "processed" || r.status === "approved")
    .reduce((sum: number, r: { amountCents: number }) => sum + r.amountCents, 0);
  const method = p?.payment_method ?? {};
  return {
    orderId: String(order.id ?? ""),
    externalReference: order.external_reference ? String(order.external_reference) : null,
    status: String(order.status ?? "unknown"),
    statusDetail: order.status_detail ? String(order.status_detail) : null,
    amountCents: amountToCents(order.total_amount ?? p?.amount),
    payment: p
      ? {
          id: String(p.id ?? ""),
          status: p.status ? String(p.status) : null,
          statusDetail: p.status_detail ? String(p.status_detail) : null,
          last4: String(p.card?.last_digits ?? p.card?.last_four_digits ?? method.last_four_digits ?? "").slice(-4) || null,
          brand: method.id ? String(method.id) : null,
          type: method.type ? String(method.type) : null,
          installments: Number(method.installments ?? p.installments) || null,
          authorizationCode: p.authorization_code ? String(p.authorization_code) : p.reference?.authorization_code ? String(p.reference.authorization_code) : null,
        }
      : null,
    refundedCents: Math.max(refundedFromOrder ?? 0, refundedFromList),
    refunds,
    raw: body,
  };
}

export class MercadoPagoProvider implements CardProvider {
  readonly key = "mercadopago";

  private get pkce(): boolean {
    return env("MP_OAUTH_PKCE") !== "0";
  }

  authorizeUrl({ state, codeChallenge, redirectUri }: { state: string; codeChallenge: string; redirectUri: string }): string {
    const params = new URLSearchParams({
      client_id: env("MP_CLIENT_ID"),
      response_type: "code",
      platform_id: "mp",
      state,
      redirect_uri: redirectUri,
    });
    if (this.pkce) {
      params.set("code_challenge", codeChallenge);
      params.set("code_challenge_method", "S256");
    }
    return `${AUTH}?${params.toString()}`;
  }

  async exchangeCode({ code, codeVerifier, redirectUri }: { code: string; codeVerifier: string; redirectUri: string }): Promise<CardTokens> {
    const { body } = await call("POST", "/oauth/token", {
      body: {
        grant_type: "authorization_code",
        client_id: env("MP_CLIENT_ID"),
        client_secret: env("MP_CLIENT_SECRET"),
        code,
        redirect_uri: redirectUri,
        ...(this.pkce ? { code_verifier: codeVerifier } : {}),
      },
    });
    return tokensFrom(body);
  }

  async refreshTokens(refreshToken: string): Promise<CardTokens> {
    const { body } = await call("POST", "/oauth/token", {
      body: {
        grant_type: "refresh_token",
        client_id: env("MP_CLIENT_ID"),
        client_secret: env("MP_CLIENT_SECRET"),
        refresh_token: refreshToken,
      },
    });
    return tokensFrom(body);
  }

  async accountLabel(accessToken: string): Promise<string | null> {
    try {
      const { body } = await call("GET", "/users/me", { token: accessToken });
      return (body?.email || body?.nickname || null) as string | null;
    } catch {
      return null;
    }
  }

  async createOrder(accessToken: string, input: CreateOrderInput): Promise<OrderSnapshot> {
    const platformId = env("MP_PLATFORM_ID");
    const integratorId = env("MP_INTEGRATOR_ID");
    const { body } = await call("POST", "/v1/orders", {
      token: accessToken,
      idempotencyKey: input.idempotencyKey,
      body: {
        type: "point",
        external_reference: input.externalReference,
        expiration_time: input.expiration,
        description: input.description.slice(0, 150),
        transactions: { payments: [{ amount: centsToAmount(input.amountCents) }] },
        config: { point: { terminal_id: input.terminalId, print_on_terminal: env("MP_PRINT_ON_TERMINAL") || "no_ticket" } },
        ...(platformId || integratorId
          ? { integration_data: { ...(platformId ? { platform_id: platformId } : {}), ...(integratorId ? { integrator_id: integratorId } : {}) } }
          : {}),
      },
    });
    return parseOrder(body);
  }

  async getOrder(accessToken: string, orderId: string): Promise<OrderSnapshot> {
    const { body } = await call("GET", `/v1/orders/${encodeURIComponent(orderId)}`, { token: accessToken });
    return parseOrder(body);
  }

  async cancelOrder(
    accessToken: string,
    orderId: string,
    { idempotencyKey, atTerminal }: { idempotencyKey: string; atTerminal: boolean },
  ): Promise<{ accepted: boolean; snapshot: OrderSnapshot | null }> {
    try {
      const { status, body } = await call("POST", `/v1/orders/${encodeURIComponent(orderId)}/cancel`, {
        token: accessToken,
        idempotencyKey,
        headers: atTerminal ? { "x-allow-cancelable-status": "at_terminal" } : undefined,
      });
      // 200: canceled now. 202: the terminal was asked; the result comes in a notification.
      return { accepted: true, snapshot: status === 200 && body?.id ? parseOrder(body) : null };
    } catch (error) {
      if (error instanceof CardProviderError && error.code === "order_already_canceled") return { accepted: true, snapshot: null };
      if (error instanceof CardProviderError && error.definitive) return { accepted: false, snapshot: null };
      throw error;
    }
  }

  async refundOrder(accessToken: string, input: RefundInput): Promise<RefundResult> {
    const { body } = await call("POST", `/v1/orders/${encodeURIComponent(input.orderId)}/refund`, {
      token: accessToken,
      idempotencyKey: input.idempotencyKey,
      body: input.partial ? { transactions: [{ id: input.partial.paymentId, amount: centsToAmount(input.partial.amountCents) }] } : undefined,
    });
    const refunds = Array.isArray(body?.transactions?.refunds) ? body?.transactions?.refunds : [];
    const last = refunds[refunds.length - 1] ?? null;
    return { refundId: last?.id ? String(last.id) : null, status: last?.status ? String(last.status) : body?.status ? String(body.status) : null, raw: body };
  }

  async listTerminals(accessToken: string): Promise<TerminalInfo[]> {
    const out: TerminalInfo[] = [];
    // At most 5 pages of 50: a store has a handful.
    for (let page = 0; page < 5; page += 1) {
      const { body } = await call("GET", `/terminals/v1/list?limit=50&offset=${page * 50}`, { token: accessToken });
      const list = (body?.data?.terminals ?? []) as Json[];
      for (const t of list) {
        out.push({
          id: String(t.id),
          posId: t.pos_id != null ? String(t.pos_id) : null,
          storeId: t.store_id != null ? String(t.store_id) : null,
          externalPosId: t.external_pos_id ? String(t.external_pos_id) : null,
          operatingMode: t.operating_mode ? String(t.operating_mode) : null,
        });
      }
      const total = Number(body?.paging?.total ?? list.length);
      if (list.length < 50 || out.length >= total) break;
    }
    return out;
  }

  async setTerminalIntegrated(accessToken: string, terminalId: string): Promise<void> {
    await call("PATCH", "/terminals/v1/setup", {
      token: accessToken,
      body: { terminals: [{ id: terminalId, operating_mode: "PDV" }] },
    });
  }

  async simulate(accessToken: string, orderId: string, status: string): Promise<void> {
    await call("POST", `/v1/orders/${encodeURIComponent(orderId)}/events`, {
      token: accessToken,
      body: status === "processed"
        ? { status, payment_method_type: "credit_card", installments: 1, payment_method_id: "visa", status_detail: "accredited" }
        : { status },
    });
  }
}
