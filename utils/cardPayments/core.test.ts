import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { POS_CARD_CHARGE_OPEN, POS_CARD_CHARGE_STATUS as S, POS_CARD_FINALIZE_MAX_ATTEMPTS, POS_CARD_TOKEN_REFRESH_BEFORE_MS } from "../../models/Pos/constants";
import { returnAmounts } from "../pos/returnAmounts";
import {
  cancelCharge,
  checkCharge,
  CardRuleError,
  handleOrderNotification,
  startCharge,
  type ChargeDeps,
  type ChargePatch,
  type ChargeRepo,
  type ChargeRow,
  type StartChargeInput,
} from "./core";
import { MockCardProvider } from "./mockProvider";
import { signManifest, signatureManifest, verifyWebhookSignature } from "./signature";
import { CardAccountError, getAccessToken, type AccountRepo, type StoredAccount } from "./tokens";

/**
 * Card charges with the mock terminal and an in-memory repository that behaves like the table
 * (unique attempt per company, conditional updates, scoped by company).
 *
 *   pnpm test:card-payments
 */

class MemoryRepo implements ChargeRepo {
  rows = new Map<string, ChargeRow>();
  inserts = 0;

  private clone(row: ChargeRow): ChargeRow {
    return { ...row };
  }
  async findById(companyId: string, id: string) {
    const row = this.rows.get(id);
    return row && row.companyId === companyId ? this.clone(row) : null;
  }
  async findByAttempt(companyId: string, attemptKey: string) {
    for (const r of this.rows.values()) if (r.companyId === companyId && r.attemptKey === attemptKey) return this.clone(r);
    return null;
  }
  async findByOrderId(orderId: string) {
    for (const r of this.rows.values()) if (r.providerOrderId === orderId) return this.clone(r);
    return null;
  }
  async findOpenForRegister(companyId: string, registerId: string) {
    return [...this.rows.values()].filter((r) => r.companyId === companyId && r.registerId === registerId && POS_CARD_CHARGE_OPEN.includes(r.status)).map((r) => this.clone(r));
  }
  async insert(row: ChargeRow & { extra: Record<string, unknown> }) {
    for (const r of this.rows.values()) if (r.companyId === row.companyId && r.attemptKey === row.attemptKey) throw new Error("unique");
    const { extra: _extra, ...base } = row;
    this.rows.set(row.id, { ...base });
    this.inserts += 1;
  }
  async update(companyId: string, id: string, patch: ChargePatch, guard?: { statusIn?: readonly string[]; checkedBefore?: Date }) {
    const row = this.rows.get(id);
    if (!row || row.companyId !== companyId) return false;
    if (guard?.statusIn && !guard.statusIn.includes(row.status)) return false;
    if (guard?.checkedBefore && row.lastCheckedAt && !(row.lastCheckedAt < guard.checkedBefore)) return false;
    const { log: _log, providerResponse: _raw, resolvedAt: _resolved, ...rest } = patch;
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) (row as any)[k] = v;
    return true;
  }
}

function setup(options: { finalizeFails?: number } = {}) {
  let nowMs = Date.UTC(2026, 11, 22, 18, 0, 0);
  const provider = new MockCardProvider();
  provider.now = () => nowMs;
  const repo = new MemoryRepo();
  const finalized: string[] = [];
  let failures = options.finalizeFails ?? 0;
  const deps: ChargeDeps = {
    repo,
    provider,
    accessToken: async (companyId) => {
      if (companyId === "company-off") throw new CardAccountError("Conecta tu cuenta.", "not_connected");
      return `token-${companyId}`;
    },
    finalize: async (charge) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("db down");
      }
      finalized.push(charge.saleId);
    },
    now: () => new Date(nowMs),
  };
  const advance = (ms: number) => {
    nowMs += ms;
  };
  let n = 0;
  const input = (over: Partial<StartChargeInput> = {}): StartChargeInput => {
    n += 1;
    return {
      companyId: "company-a",
      registerId: "register-1",
      shiftId: "shift-1",
      terminalId: "MOCK__0001",
      clientUuid: `sale-uuid-${n}`,
      attemptKey: `attempt-key-${n}`,
      saleId: `sale-id-${n}`,
      amountCents: 25_000,
      description: "Venta en Kadesh POS",
      extra: {},
      ...over,
    };
  };
  return { deps, provider, repo, finalized, advance, input };
}

describe("card charges at the terminal", () => {
  it("approved: the sale is saved once the terminal approves (no webhook: the register asks)", async () => {
    const t = setup();
    const charge = await startCharge(t.deps, t.input());
    assert.equal(charge.status, S.WAITING);
    assert.ok(charge.providerOrderId);
    assert.deepEqual(t.finalized, [], "nothing saved before the approval");

    // Asked again within 10 s: answered from the database, no provider call.
    const calls = t.provider.calls.length;
    t.advance(3_000);
    await checkCharge(t.deps, "company-a", charge.id);
    assert.equal(t.provider.calls.length, calls);

    t.advance(8_000);
    const paid = await checkCharge(t.deps, "company-a", charge.id);
    assert.equal(paid.status, S.PAID);
    assert.equal(paid.cardLast4, "4242");
    assert.equal(paid.cardBrand, "visa");
    assert.deepEqual(t.finalized, [charge.saleId]);
  });

  it("rejected: nothing is saved and the cashier sees why", async () => {
    const t = setup();
    const charge = await startCharge(t.deps, t.input({ amountCents: 10_013 }));
    t.advance(11_000);
    const done = await checkCharge(t.deps, "company-a", charge.id);
    assert.equal(done.status, S.REJECTED);
    assert.equal(done.message, "Fondos insuficientes.");
    assert.deepEqual(t.finalized, []);
  });

  it("mixed cash + card: only the card part goes to the terminal", async () => {
    const t = setup();
    const charge = await startCharge(t.deps, t.input({ amountCents: 15_000 }));
    const order = t.provider.orders.get(charge.providerOrderId!)!;
    assert.equal(order.amountCents, 15_000);
  });

  it("cancel before the terminal shows it: canceled at once", async () => {
    const t = setup();
    const charge = await startCharge(t.deps, t.input());
    const canceled = await cancelCharge(t.deps, "company-a", charge.id);
    assert.equal(canceled.status, S.CANCELED);
    t.advance(20_000);
    const later = await checkCharge(t.deps, "company-a", charge.id, { force: true });
    assert.equal(later.status, S.CANCELED, "a canceled charge never turns paid");
    assert.deepEqual(t.finalized, []);
  });

  it("cancel at the terminal: asked to the terminal, then canceled", async () => {
    const t = setup();
    const charge = await startCharge(t.deps, t.input());
    t.advance(2_000);
    await checkCharge(t.deps, "company-a", charge.id, { force: true });
    assert.equal((await t.repo.findById("company-a", charge.id))!.providerStatus, "at_terminal");
    const canceled = await cancelCharge(t.deps, "company-a", charge.id);
    assert.equal(canceled.status, S.CANCELED);
    assert.equal(canceled.cancelRequested, true);
  });

  it("cancel after the approval is refused: the money was taken", async () => {
    const t = setup({ finalizeFails: 1 });
    const charge = await startCharge(t.deps, t.input());
    t.advance(11_000);
    const approved = await checkCharge(t.deps, "company-a", charge.id);
    assert.equal(approved.status, S.APPROVED, "saving failed once: stays approved");
    await assert.rejects(cancelCharge(t.deps, "company-a", charge.id), (e: unknown) => e instanceof CardRuleError && e.reason === "already_approved");
    const paid = await checkCharge(t.deps, "company-a", charge.id);
    assert.equal(paid.status, S.PAID, "the next read saves the sale");
  });

  it("canceled on the terminal by the customer", async () => {
    const t = setup();
    const charge = await startCharge(t.deps, t.input());
    await t.provider.simulate("x", charge.providerOrderId!, "canceled");
    const done = await checkCharge(t.deps, "company-a", charge.id, { force: true });
    assert.equal(done.status, S.CANCELED);
    assert.equal(done.message, "Se canceló en la terminal.");
  });

  it("duplicate webhook: the sale is saved once", async () => {
    const t = setup();
    const charge = await startCharge(t.deps, t.input());
    t.advance(11_000);
    const a = await handleOrderNotification(t.deps, { orderId: charge.providerOrderId!, companyId: "company-a" });
    const b = await handleOrderNotification(t.deps, { orderId: charge.providerOrderId!, companyId: "company-a" });
    assert.equal(a?.status, S.PAID);
    assert.equal(b?.status, S.PAID);
    assert.deepEqual(t.finalized, [charge.saleId]);
  });

  it("a late webhook does not move a final charge back", async () => {
    const t = setup();
    const charge = await startCharge(t.deps, t.input({ amountCents: 10_013 }));
    t.advance(11_000);
    await checkCharge(t.deps, "company-a", charge.id);
    const order = t.provider.orders.get(charge.providerOrderId!)!;
    order.snapshot.status = "processed"; // A wrong or replayed notification.
    const again = await handleOrderNotification(t.deps, { orderId: charge.providerOrderId!, companyId: "company-a" });
    assert.equal(again?.status, S.REJECTED);
    assert.deepEqual(t.finalized, []);
  });

  it("double click: the same press returns the same charge and one order", async () => {
    const t = setup();
    const first = t.input();
    const [a, b] = await Promise.all([startCharge(t.deps, first), startCharge(t.deps, first).catch((e) => e)]);
    const ok = [a, b].filter((x) => !(x instanceof Error)) as ChargeRow[];
    assert.ok(ok.length >= 1);
    assert.equal(t.provider.orders.size, 1);
    const again = await startCharge(t.deps, first);
    assert.equal(again.id, ok[0].id);
    assert.equal(t.provider.orders.size, 1);
  });

  it("a second sale on the same register while one waits is refused (never a second order)", async () => {
    const t = setup();
    await startCharge(t.deps, t.input());
    await assert.rejects(startCharge(t.deps, t.input()), (e: unknown) => e instanceof CardRuleError && e.reason === "terminal_busy");
    assert.equal(t.provider.orders.size, 1);
  });

  it("the same sale reloaded resumes its charge instead of sending another", async () => {
    const t = setup();
    const first = await startCharge(t.deps, t.input({ clientUuid: "same-sale-uuid" }));
    const resumed = await startCharge(t.deps, t.input({ clientUuid: "same-sale-uuid" }));
    assert.equal(resumed.id, first.id);
    assert.equal(t.provider.orders.size, 1);
  });

  it("lost answer on create: the next check repeats the same idempotent create", async () => {
    const t = setup();
    t.provider.failNext("unknown");
    const charge = await startCharge(t.deps, t.input());
    assert.equal(charge.status, S.PENDING);
    assert.equal(charge.providerOrderId, null);
    t.advance(11_000);
    const found = await checkCharge(t.deps, "company-a", charge.id);
    assert.equal(found.status, S.WAITING);
    assert.equal(t.provider.orders.size, 1);
  });

  it("lost answer on create: the webhook finds the charge by our id", async () => {
    const t = setup();
    const inp = t.input();
    t.provider.failNext("unknown");
    const charge = await startCharge(t.deps, inp);
    assert.equal(charge.providerOrderId, null);
    // Mercado Pago did create it (the answer was what got lost): it carries our id.
    const order = await t.provider.createOrder("x", { idempotencyKey: `${inp.attemptKey}-seen-by-mp`, externalReference: charge.id, terminalId: inp.terminalId, amountCents: inp.amountCents, description: "", expiration: "PT2M" });
    t.advance(11_000);
    const viaWebhook = await handleOrderNotification(t.deps, { orderId: order.orderId, companyId: "company-a" });
    assert.equal(viaWebhook?.id, charge.id);
    assert.equal(viaWebhook?.status, S.PAID);
  });

  it("a refused create leaves an error and frees the register", async () => {
    const t = setup();
    t.provider.failNext("definitive", "already_queued_order_for_terminal");
    const charge = await startCharge(t.deps, t.input());
    assert.equal(charge.status, S.ERROR);
    assert.match(charge.message ?? "", /otro cobro pendiente/);
    const next = await startCharge(t.deps, t.input());
    assert.equal(next.status, S.WAITING);
  });

  it("expired at the terminal", async () => {
    const t = setup();
    const charge = await startCharge(t.deps, t.input({ amountCents: 10_017 }));
    t.advance(121_000);
    const done = await checkCharge(t.deps, "company-a", charge.id);
    assert.equal(done.status, S.EXPIRED);
  });

  it("saving keeps failing: review, never rejected", async () => {
    const t = setup({ finalizeFails: POS_CARD_FINALIZE_MAX_ATTEMPTS + 1 });
    const charge = await startCharge(t.deps, t.input());
    t.advance(11_000);
    let row = await checkCharge(t.deps, "company-a", charge.id);
    for (let i = 1; i < POS_CARD_FINALIZE_MAX_ATTEMPTS; i += 1) row = await checkCharge(t.deps, "company-a", charge.id);
    assert.equal(row.status, S.REVIEW);
  });

  it("isolation: another business can neither read nor be notified of the charge", async () => {
    const t = setup();
    const charge = await startCharge(t.deps, t.input());
    await assert.rejects(checkCharge(t.deps, "company-b", charge.id), (e: unknown) => e instanceof CardRuleError && e.reason === "no_charge");
    await assert.rejects(cancelCharge(t.deps, "company-b", charge.id));
    assert.equal(await handleOrderNotification(t.deps, { orderId: charge.providerOrderId!, companyId: "company-b" }), null);
    // Business B's open charges do not block business A's register with the same id.
    const other = await startCharge(t.deps, t.input({ companyId: "company-b", terminalId: "MOCK__0002" }));
    assert.equal(other.status, S.WAITING);
  });

  it("a disconnected account cannot start a charge", async () => {
    const t = setup();
    await assert.rejects(startCharge(t.deps, t.input({ companyId: "company-off" })), (e: unknown) => e instanceof CardAccountError);
    assert.equal(t.provider.orders.size, 0);
    const [row] = [...t.repo.rows.values()].filter((r) => r.companyId === "company-off");
    assert.equal(row.status, S.ERROR, "the register is free for another try");
  });
});

describe("refunds with the mock terminal", () => {
  it("total and partial refunds add up and cannot pass the charge", async () => {
    const t = setup();
    const charge = await startCharge(t.deps, t.input({ amountCents: 30_000 }));
    t.advance(11_000);
    const paid = await checkCharge(t.deps, "company-a", charge.id);
    const partial = await t.provider.refundOrder("x", { idempotencyKey: "r1", orderId: paid.providerOrderId!, partial: { paymentId: paid.providerPaymentId!, amountCents: 10_000 } });
    assert.ok(partial.refundId);
    await assert.rejects(t.provider.refundOrder("x", { idempotencyKey: "r2", orderId: paid.providerOrderId!, partial: { paymentId: paid.providerPaymentId!, amountCents: 25_000 } }));
    await t.provider.refundOrder("x", { idempotencyKey: "r3", orderId: paid.providerOrderId!, partial: null });
    t.advance(11_000);
    await handleOrderNotification(t.deps, { orderId: paid.providerOrderId!, companyId: "company-a" });
    const after = await t.repo.findById("company-a", charge.id);
    assert.equal(after?.refundedCents, 30_000);
    assert.equal(after?.status, S.PAID, "a refund never changes the paid charge's status");
  });

  it("return amounts: shares of the line, and the last pieces take what is left", () => {
    const item = { id: "i1", name: "Refresco", variantId: "v1", quantityMilli: 3000, returnedMilli: 0, lineTotalCents: 1000, unitCostCents: 200 };
    const [first] = returnAmounts([item], [{ itemId: "i1", quantityMilli: 1000, restock: true }]);
    assert.equal(first.amountCents, 333);
    const [rest] = returnAmounts([{ ...item, returnedMilli: 1000 }], [{ itemId: "i1", quantityMilli: 2000, restock: false }]);
    assert.equal(rest.amountCents, 667, "333 + 667 = the line's 1000");
    assert.throws(() => returnAmounts([{ ...item, returnedMilli: 2500 }], [{ itemId: "i1", quantityMilli: 1000, restock: true }]));
    assert.throws(() => returnAmounts([item], [{ itemId: "other", quantityMilli: 1000, restock: true }]));
  });
});

describe("account tokens", () => {
  class MemoryAccounts implements AccountRepo {
    constructor(public row: StoredAccount) {}
    disconnected: string | null = null;
    async findByCompany(companyId: string) {
      return this.row.companyId === companyId ? { ...this.row } : null;
    }
    async saveTokens(_id: string, expected: number, data: { accessTokenEnc: string; refreshTokenEnc: string | null; tokenExpiresAt: Date }) {
      if (this.row.tokenVersion !== expected) return false;
      this.row = { ...this.row, ...data, tokenVersion: expected + 1 };
      return true;
    }
    async disconnect(_id: string, reason: string) {
      this.disconnected = reason;
      this.row = { ...this.row, status: "disconnected", accessTokenEnc: null, refreshTokenEnc: null };
    }
  }
  const enc = (v: string) => `enc:${v}`;
  const dec = (v: string) => v.replace(/^enc:/, "");

  it("a token far from expiring is used as is; a close one is renewed once", async () => {
    const provider = new MockCardProvider();
    const issued = await provider.exchangeCode();
    const now = new Date();
    const repo = new MemoryAccounts({
      id: "acc",
      companyId: "company-a",
      status: "connected",
      providerUserId: issued.providerUserId,
      accessTokenEnc: enc(issued.accessToken),
      refreshTokenEnc: enc(issued.refreshToken!),
      tokenExpiresAt: new Date(now.getTime() + POS_CARD_TOKEN_REFRESH_BEFORE_MS + 86_400_000),
      tokenVersion: 1,
    });
    const deps = { repo, provider, encrypt: enc, decrypt: dec, now: () => now };
    assert.equal(await getAccessToken(deps, "company-a"), issued.accessToken);
    assert.equal(provider.calls.filter((c) => c === "refreshTokens").length, 0);

    repo.row.tokenExpiresAt = new Date(now.getTime() + 3 * 86_400_000);
    const renewed = await getAccessToken(deps, "company-a");
    assert.notEqual(renewed, issued.accessToken);
    assert.equal(repo.row.tokenVersion, 2);
    // The new token is far from expiring: no second renewal.
    assert.equal(await getAccessToken(deps, "company-a"), renewed);
    assert.equal(provider.calls.filter((c) => c === "refreshTokens").length, 1);
  });

  it("a refused refresh disconnects the account", async () => {
    const provider = new MockCardProvider();
    const now = new Date();
    const repo = new MemoryAccounts({
      id: "acc",
      companyId: "company-a",
      status: "connected",
      providerUserId: "1",
      accessTokenEnc: enc("old"),
      refreshTokenEnc: enc("not-valid"),
      tokenExpiresAt: new Date(now.getTime() - 1000),
      tokenVersion: 1,
    });
    await assert.rejects(getAccessToken({ repo, provider, encrypt: enc, decrypt: dec, now: () => now }, "company-a"), (e: unknown) => e instanceof CardAccountError && e.reason === "revoked");
    assert.ok(repo.disconnected);
    await assert.rejects(getAccessToken({ repo, provider, encrypt: enc, decrypt: dec, now: () => now }, "company-a"), (e: unknown) => e instanceof CardAccountError && e.reason === "not_connected");
  });
});

describe("webhook signature", () => {
  it("accepts Mercado Pago's manifest and refuses anything else", () => {
    const secret = "test-secret";
    const ts = String(Math.floor(Date.now() / 1000));
    const v1 = signManifest(secret, signatureManifest("ORD01ABC", "req-1", ts));
    const header = `ts=${ts},v1=${v1}`;
    assert.equal(verifyWebhookSignature({ secret, signatureHeader: header, requestId: "req-1", dataId: "ORD01ABC", nowMs: Date.now() }), true);
    assert.equal(verifyWebhookSignature({ secret, signatureHeader: header, requestId: "req-2", dataId: "ORD01ABC", nowMs: Date.now() }), false);
    assert.equal(verifyWebhookSignature({ secret: "other", signatureHeader: header, requestId: "req-1", dataId: "ORD01ABC", nowMs: Date.now() }), false);
    assert.equal(verifyWebhookSignature({ secret, signatureHeader: header, requestId: "req-1", dataId: "ORD01ABC", nowMs: Date.now() + 2 * 86_400_000 }), false);
    assert.equal(verifyWebhookSignature({ secret, signatureHeader: null, requestId: "req-1", dataId: "ORD01ABC", nowMs: Date.now() }), false);
  });
});
