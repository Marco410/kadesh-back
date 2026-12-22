import { randomUUID } from "crypto";
import { CardProviderError, type CardProvider, type CardTokens, type CreateOrderInput, type OrderSnapshot, type RefundInput, type RefundResult, type TerminalInfo } from "./types";

/**
 * A pretend terminal for development and tests. Orders live in memory.
 *
 * - An order waits at the terminal and is approved `approveAfterMs` after it was created (5 s),
 *   unless a test moves it first (`simulate`).
 * - Amounts ending in 13 cents are rejected (insufficient funds), ending in 17 cents never
 *   answer (they stay at the terminal until they expire after `expireAfterMs`).
 * - Terminals: MOCK__0001 (integrated) and MOCK__0002 (not yet integrated).
 * - `failNext` makes the next call fail: "definitive" (a 4xx) or "unknown" (a timeout).
 */
type MockOrder = {
  snapshot: OrderSnapshot;
  createdAt: number;
  amountCents: number;
  idempotencyKey: string;
};

export class MockCardProvider implements CardProvider {
  readonly key = "mock";
  approveAfterMs = 5_000;
  expireAfterMs = 120_000;
  now: () => number = () => Date.now();
  readonly orders = new Map<string, MockOrder>();
  readonly calls: string[] = [];
  private byKey = new Map<string, string>();
  private terminals: TerminalInfo[] = [
    { id: "MOCK__0001", posId: "1", storeId: "1", externalPosId: "CAJA1", operatingMode: "PDV" },
    { id: "MOCK__0002", posId: "2", storeId: "1", externalPosId: "CAJA2", operatingMode: "STANDALONE" },
  ];
  private failure: { kind: "definitive" | "unknown"; code?: string } | null = null;
  /** Tokens handed out; a refresh token works once. */
  private refreshTokensValid = new Set<string>();

  failNext(kind: "definitive" | "unknown", code?: string): void {
    this.failure = { kind, code };
  }

  private maybeFail(): void {
    if (!this.failure) return;
    const f = this.failure;
    this.failure = null;
    if (f.kind === "unknown") throw new CardProviderError("Tiempo de espera agotado.", false, "timeout");
    throw new CardProviderError("Solicitud rechazada.", true, f.code ?? "bad_request", 400);
  }

  /** Skips Mercado Pago's page: straight back to our callback, as if the owner said yes. */
  authorizeUrl({ state, redirectUri }: { state: string; redirectUri: string }): string {
    return `${redirectUri}?code=mock-code&state=${encodeURIComponent(state)}`;
  }

  private issue(userId = "100200300"): CardTokens {
    const refresh = `mock-refresh-${randomUUID()}`;
    this.refreshTokensValid.add(refresh);
    return { accessToken: `mock-access-${randomUUID()}`, refreshToken: refresh, expiresIn: 15_552_000, providerUserId: userId, scope: "offline_access read write", liveMode: false };
  }

  async exchangeCode(): Promise<CardTokens> {
    this.calls.push("exchangeCode");
    this.maybeFail();
    return this.issue();
  }

  async refreshTokens(refreshToken: string): Promise<CardTokens> {
    this.calls.push("refreshTokens");
    this.maybeFail();
    if (!this.refreshTokensValid.delete(refreshToken)) throw new CardProviderError("invalid_grant", true, "invalid_grant", 400);
    return this.issue();
  }

  async accountLabel(): Promise<string | null> {
    return "tienda-de-prueba@kadesh.test";
  }

  private settle(order: MockOrder): void {
    const s = order.snapshot;
    if (s.status !== "created" && s.status !== "at_terminal") return;
    const age = this.now() - order.createdAt;
    const cents = order.amountCents % 100;
    if (cents === 17) {
      if (age >= this.expireAfterMs) this.move(order, "expired");
      else if (s.status === "created") s.status = "at_terminal";
      return;
    }
    if (age < this.approveAfterMs) {
      if (age > 1000) s.status = "at_terminal";
      return;
    }
    this.move(order, cents === 13 ? "failed" : "processed");
  }

  private move(order: MockOrder, status: string): void {
    const s = order.snapshot;
    s.status = status;
    if (status === "processed") {
      s.statusDetail = "accredited";
      s.payment = { id: `PAY${s.orderId.slice(3)}`, status: "processed", statusDetail: "accredited", last4: "4242", brand: "visa", type: "credit_card", installments: 1, authorizationCode: "123456" };
    } else if (status === "failed") {
      s.statusDetail = "failed";
      s.payment = { id: `PAY${s.orderId.slice(3)}`, status: "failed", statusDetail: "insufficient_amount", last4: "4242", brand: "visa", type: "debit_card", installments: 1, authorizationCode: null };
    } else if (status === "canceled") {
      s.statusDetail = "canceled_on_terminal";
    } else {
      s.statusDetail = status;
    }
  }

  async createOrder(_token: string, input: CreateOrderInput): Promise<OrderSnapshot> {
    this.calls.push("createOrder");
    this.maybeFail();
    const existing = this.byKey.get(input.idempotencyKey);
    if (existing) return structuredClone(this.orders.get(existing)!.snapshot);
    if (!this.terminals.some((t) => t.id === input.terminalId)) {
      throw new CardProviderError("Terminal no encontrada.", true, "forbidden_checking_terminal_owner", 403);
    }
    const busy = [...this.orders.values()].some(
      (o) => (o.snapshot.status === "created" || o.snapshot.status === "at_terminal") && (o.snapshot.raw as any)?.terminalId === input.terminalId,
    );
    if (busy) throw new CardProviderError("La terminal tiene otro cobro.", true, "already_queued_order_for_terminal", 409);
    const orderId = `ORD${randomUUID().replace(/-/g, "").slice(0, 20).toUpperCase()}`;
    const order: MockOrder = {
      createdAt: this.now(),
      amountCents: input.amountCents,
      idempotencyKey: input.idempotencyKey,
      snapshot: {
        orderId,
        externalReference: input.externalReference,
        status: "created",
        statusDetail: "created",
        amountCents: input.amountCents,
        payment: null,
        refundedCents: 0,
        refunds: [],
        raw: { terminalId: input.terminalId },
      },
    };
    this.orders.set(orderId, order);
    this.byKey.set(input.idempotencyKey, orderId);
    return structuredClone(order.snapshot);
  }

  async getOrder(_token: string, orderId: string): Promise<OrderSnapshot> {
    this.calls.push("getOrder");
    this.maybeFail();
    const order = this.orders.get(orderId);
    if (!order) throw new CardProviderError("Orden no encontrada.", true, "not_found", 404);
    this.settle(order);
    return structuredClone(order.snapshot);
  }

  async cancelOrder(_token: string, orderId: string, { atTerminal }: { idempotencyKey: string; atTerminal: boolean }) {
    this.calls.push("cancelOrder");
    this.maybeFail();
    const order = this.orders.get(orderId);
    if (!order) return { accepted: false, snapshot: null };
    this.settle(order);
    const s = order.snapshot;
    if (s.status === "canceled") return { accepted: true, snapshot: structuredClone(s) };
    if (s.status === "created" || (s.status === "at_terminal" && atTerminal)) {
      s.status = "canceled";
      s.statusDetail = "canceled_by_api";
      return { accepted: true, snapshot: structuredClone(s) };
    }
    return { accepted: false, snapshot: null };
  }

  async refundOrder(_token: string, input: RefundInput): Promise<RefundResult> {
    this.calls.push("refundOrder");
    this.maybeFail();
    const order = this.orders.get(input.orderId);
    if (!order || order.snapshot.status !== "processed") throw new CardProviderError("Solo se reembolsan órdenes procesadas.", true, "order_not_processed", 409);
    const s = order.snapshot;
    const left = (s.amountCents ?? 0) - s.refundedCents;
    const amount = input.partial ? input.partial.amountCents : left;
    if (amount <= 0 || amount > left) throw new CardProviderError("Monto de reembolso no válido.", true, "invalid_amount", 400);
    const refund = { id: `REF${randomUUID().slice(0, 8)}`, status: "processed", amountCents: amount };
    s.refunds.push(refund);
    s.refundedCents += amount;
    return { refundId: refund.id, status: "processing", raw: { refund } };
  }

  async listTerminals(): Promise<TerminalInfo[]> {
    this.calls.push("listTerminals");
    this.maybeFail();
    return structuredClone(this.terminals);
  }

  async setTerminalIntegrated(_token: string, terminalId: string): Promise<void> {
    this.calls.push("setTerminalIntegrated");
    this.maybeFail();
    const t = this.terminals.find((x) => x.id === terminalId);
    if (!t) throw new CardProviderError("Terminal no encontrada.", true, "not_found", 404);
    t.operatingMode = "PDV";
  }

  async simulate(_token: string, orderId: string, status: string): Promise<void> {
    const order = this.orders.get(orderId);
    if (order) this.move(order, status);
  }
}
