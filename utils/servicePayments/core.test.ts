import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { POS_SERVICE_INTERRUPTED_AFTER_MS, POS_SERVICE_REPEAT_WINDOW_MS, POS_SERVICE_REVIEW_AFTER_MS, POS_SERVICE_STATUS } from "../../models/Pos/constants";
import {
  checkServicePayment,
  commissionOf,
  reconcileServicePayments,
  refreshServicePayment,
  resolveServicePayment,
  sellService,
  ServicePaymentError,
  type NewServicePayment,
  type ServiceAccount,
  type ServiceDeps,
  type ServicePaymentRepo,
  type ServicePaymentRow,
} from "./core";
import { MockProvider } from "./mockProvider";
import type { ProviderStore, SellInput } from "./types";
import { servicePaymentsWhere } from "./where";

/**
 * Services and top-ups with the mock provider and an in-memory repository that behaves like the
 * table: unique (company, clientUuid), conditional transitions, scoped by company.
 *
 *   pnpm test:service-payments
 */

class MemoryRepo implements ServicePaymentRepo {
  rows = new Map<string, ServicePaymentRow>();

  private clone(row: ServicePaymentRow): ServicePaymentRow {
    return { ...row, providerLog: [...row.providerLog] };
  }

  async findByClientUuid(companyId: string, clientUuid: string) {
    for (const row of this.rows.values()) if (row.companyId === companyId && row.clientUuid === clientUuid) return this.clone(row);
    return null;
  }

  async insert(input: NewServicePayment) {
    // Same check as the unique index, with no await in between (like the database does it).
    for (const row of this.rows.values()) {
      if (row.companyId === input.companyId && row.clientUuid === input.clientUuid) return { row: this.clone(row), created: false };
    }
    const row: ServicePaymentRow = { ...input, id: randomUUID(), createdAt: new Date() };
    this.rows.set(row.id, row);
    return { row: this.clone(row), created: true };
  }

  async transition(id: string, from: { status: ServicePaymentRow["status"]; checkAttempts?: number }, patch: Partial<ServicePaymentRow>) {
    const row = this.rows.get(id);
    if (!row || row.status !== from.status) return null;
    if (from.checkAttempts !== undefined && row.checkAttempts !== from.checkAttempts) return null;
    Object.assign(row, patch);
    return this.clone(row);
  }

  async findById(companyId: string, id: string) {
    const row = this.rows.get(id);
    return row && row.companyId === companyId ? this.clone(row) : null;
  }

  async findRecent(companyId: string, reference: string, since: Date) {
    const found = [...this.rows.values()].find(
      (r) => r.companyId === companyId && r.reference === reference && r.createdAt > since && r.status !== POS_SERVICE_STATUS.REJECTED,
    );
    return found ? { id: found.id, createdAt: found.createdAt } : null;
  }

  async findDue(companyId: string, now: Date, take: number, options: { shiftId?: string; force?: boolean } = {}) {
    return [...this.rows.values()]
      .filter((r) => r.companyId === companyId && (!options.shiftId || r.shiftId === options.shiftId))
      .filter(
        (r) =>
          (r.status === POS_SERVICE_STATUS.UNCONFIRMED && !r.needsManualReview && (options.force || (r.nextCheckAt && r.nextCheckAt <= now))) ||
          (r.status === POS_SERVICE_STATUS.PENDING && r.createdAt.getTime() < now.getTime() - POS_SERVICE_INTERRUPTED_AFTER_MS),
      )
      .slice(0, take)
      .map((r) => this.clone(r));
  }
}

const account = (companyId = "company-a", storeReference = "STORE-A"): ServiceAccount => ({
  id: `account-${companyId}`,
  companyId,
  storeReference,
  credentials: { user: `user-${companyId}`, password: `pass-${companyId}`, apiKey: `key-${companyId}` },
  requestEmail: "tienda@example.com",
  isActive: true,
  rechargeCommissionBps: 500,
  billFeeCents: 1200,
  lowRechargesCents: 50_000,
  lowServicesCents: 100_000,
});

/** The mock, writing down which API key came with each call. */
class KeyRecordingProvider extends MockProvider {
  keys: Array<{ call: string; apiKey: string | null }> = [];
  async getCatalog(store?: ProviderStore) {
    if (store) this.keys.push({ call: "catalog", apiKey: store.credentials?.apiKey ?? null });
    return super.getCatalog();
  }
  async getBalance(store: ProviderStore) {
    this.keys.push({ call: "balance", apiKey: store.credentials?.apiKey ?? null });
    return super.getBalance(store);
  }
  async sell(store: ProviderStore, input: SellInput, options: { timeoutMs: number }) {
    this.keys.push({ call: "sell", apiKey: store.credentials?.apiKey ?? null });
    return super.sell(store, input, options);
  }
  async getStatus(store: ProviderStore, externalId: string, options: { timeoutMs: number }) {
    this.keys.push({ call: "status", apiKey: store.credentials?.apiKey ?? null });
    return super.getStatus(store, externalId, options);
  }
}

/** Like RNP: nobody can ask it how a sale ended. */
class NoStatusProvider extends KeyRecordingProvider {
  override readonly supportsStatusQuery = false;
}

function setup(options: { lateMs?: number; noStatus?: boolean; waitMs?: number; sellMs?: number } = {}) {
  const provider = new (options.noStatus ? NoStatusProvider : KeyRecordingProvider)({ latencyMs: 5, lateMs: options.lateMs ?? 150 });
  const repo = new MemoryRepo();
  const reviews: string[] = [];
  let clock = Date.now();
  const deps: ServiceDeps = { repo, provider, credentials: account().credentials, now: () => new Date(clock), timeouts: { waitMs: options.waitMs, sellMs: options.sellMs ?? 60, statusMs: 60 }, onReview: (row) => reviews.push(row.id) };
  const advance = (ms: number) => {
    clock += ms;
  };
  const sell = (overrides: Partial<{ reference: string; productId: string; amountCents: number; clientUuid: string; email: string; account: ServiceAccount }> = {}) =>
    sellService(deps, {
      account: overrides.account ?? account(),
      clientUuid: overrides.clientUuid ?? randomUUID(),
      productId: overrides.productId ?? "recharge-telcel",
      reference: overrides.reference ?? "5512345678",
      amountCents: overrides.amountCents ?? 5000,
      email: overrides.email,
      shiftId: "shift-1",
      registerId: "register-1",
      branchId: "branch-1",
      staffId: "staff-1",
    });
  return { provider, repo, deps, sell, advance, reviews };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("service payments", () => {
  it("approves a top-up, keeps the provider's request and answer, and the store's commission", async () => {
    const { sell, provider } = setup();
    const row = await sell();
    assert.equal(row.status, POS_SERVICE_STATUS.APPROVED);
    assert.match(row.folio ?? "", /^MOCK-/);
    // 5 % credited on the deposit: $50 of top-up cost $47.62.
    assert.equal(row.commissionCents, 238);
    assert.equal(row.feeCents, 0);
    assert.equal(row.providerLog.length, 1);
    assert.ok(row.providerRequest);
    assert.equal(provider.sellCalls, 1);
  });

  it("takes the commission as credited on the deposit, not on the top-up", () => {
    assert.equal(commissionOf("recharge", 10_000, 550), 521);
    assert.equal(commissionOf("package", 10_000, 0), 0);
    assert.equal(commissionOf("bill", 10_000, 550), 0);
  });

  it("charges the bill fee and the provider's $7 on a bill", async () => {
    const { sell } = setup();
    const row = await sell({ productId: "bill-cfe", reference: "123456789012", amountCents: 45_000 });
    assert.equal(row.status, POS_SERVICE_STATUS.APPROVED);
    assert.equal(row.feeCents, 1200);
    assert.equal(row.providerCostCents, 700);
    assert.equal(row.commissionCents, 0);
  });

  it("records a rejection and says nothing was charged", async () => {
    const { sell } = setup();
    const row = await sell({ reference: "5512341111" });
    assert.equal(row.status, POS_SERVICE_STATUS.REJECTED);
    assert.equal(row.retryable, false);
    assert.match(row.message ?? "", /rechazó/);
  });

  it("refuses before sending when the balance does not cover it (a bill needs its $7 too)", async () => {
    const { sell, provider, repo } = setup();
    provider.setBalance({ reference: "STORE-A", credentials: null }, { rechargesCents: 1000, servicesCents: 45_600 });
    await assert.rejects(sell(), (e: unknown) => e instanceof ServicePaymentError && e.reason === "insufficient_balance");
    await assert.rejects(
      sell({ productId: "bill-cfe", reference: "123456789012", amountCents: 45_000 }),
      (e: unknown) => e instanceof ServicePaymentError && e.reason === "insufficient_balance",
    );
    assert.equal(repo.rows.size, 0);
    assert.equal(provider.sellCalls, 0);
  });

  it("a timeout that ends approved: never resent, confirmed on the schedule", async () => {
    const { sell, provider, deps, advance } = setup();
    const row = await sell({ reference: "5512342222" });
    assert.equal(row.status, POS_SERVICE_STATUS.UNCONFIRMED);
    assert.equal(row.checkAttempts, 0);
    assert.equal(provider.statusCalls, 1, "one check inside the same request");
    const statusCalls = provider.statusCalls;

    // Asking before the schedule says so does not reach the provider.
    const early = await refreshServicePayment(deps, row.companyId, row.id);
    assert.equal(early?.status, POS_SERVICE_STATUS.UNCONFIRMED);
    assert.equal(provider.statusCalls, statusCalls);

    await wait(200);
    advance(31_000);
    const done = await refreshServicePayment(deps, row.companyId, row.id);
    assert.equal(done?.status, POS_SERVICE_STATUS.APPROVED);
    assert.match(done?.folio ?? "", /^MOCK-/);
    assert.equal(provider.sellCalls, 1, "the sale went out once");
  });

  it("a timeout that ends rejected tells the cashier to give the money back", async () => {
    const { sell, deps, advance } = setup();
    const row = await sell({ reference: "5512343333" });
    assert.equal(row.status, POS_SERVICE_STATUS.UNCONFIRMED);
    await wait(200);
    advance(31_000);
    const done = await refreshServicePayment(deps, row.companyId, row.id);
    assert.equal(done?.status, POS_SERVICE_STATUS.REJECTED);
    assert.equal(done?.retryable, false);
    assert.match(done?.message ?? "", /rechazó/);
  });

  it("only allows a new attempt when the provider never got it", async () => {
    const { sell, provider } = setup();
    const row = await sell({ reference: "5512344444" });
    assert.equal(row.status, POS_SERVICE_STATUS.REJECTED);
    assert.equal(row.retryable, true);
    assert.equal(provider.sellCalls, 0);
  });

  it("a double click on Cobrar does not charge twice", async () => {
    const { sell, provider, repo } = setup();
    const clientUuid = randomUUID();
    const [a, b] = await Promise.all([sell({ clientUuid }), sell({ clientUuid })]);
    assert.equal(a.id, b.id);
    assert.equal(repo.rows.size, 1);
    assert.equal(provider.sellCalls, 1);
    const again = await sell({ clientUuid });
    assert.equal(again.id, a.id);
    assert.equal(provider.sellCalls, 1);
  });

  it("two registers at once cannot spend the same balance", async () => {
    const { sell, provider, repo } = setup();
    provider.setBalance({ reference: "STORE-A", credentials: null }, { rechargesCents: 8000, servicesCents: 0 });
    const results = await Promise.allSettled([sell({ amountCents: 5000 }), sell({ amountCents: 5000 })]);
    const approved = results.filter((r) => r.status === "fulfilled" && r.value.status === POS_SERVICE_STATUS.APPROVED);
    assert.equal(approved.length, 1, "only one of them goes through");
    // The other is refused before sending (it saw the balance already spent) or by the provider.
    const other = results.find((r) => !(r.status === "fulfilled" && r.value.status === POS_SERVICE_STATUS.APPROVED))!;
    if (other.status === "rejected") {
      assert.ok(other.reason instanceof ServicePaymentError && other.reason.reason === "insufficient_balance");
    } else {
      assert.equal(other.value.status, POS_SERVICE_STATUS.REJECTED);
      assert.match(other.value.message ?? "", /saldo no alcanza/);
    }
    assert.ok(repo.rows.size <= 2);
    assert.equal((await provider.getBalance({ reference: "STORE-A", credentials: null })).rechargesCents, 3000);
  });

  it("goes to manual review after 30 minutes without an answer", async () => {
    const { sell, deps, advance } = setup({ lateMs: 10 * 60_000 });
    const row = await sell({ reference: "5512342222" });
    advance(POS_SERVICE_REVIEW_AFTER_MS + 1000);
    const after = await checkServicePayment(deps, (await deps.repo.findById(row.companyId, row.id))!);
    assert.equal(after.status, POS_SERVICE_STATUS.UNCONFIRMED);
    assert.equal(after.needsManualReview, true);
    assert.equal(after.nextCheckAt, null);
  });

  it("a read checks only what is due, and two readers never both write a check", async () => {
    const { sell, deps, advance, repo } = setup();
    const row = await sell({ reference: "5512342222" });
    assert.equal((await reconcileServicePayments(deps, row.companyId, deps.now!(), 10)).checked, 0, "not due yet");
    assert.equal((await reconcileServicePayments(deps, "company-b", deps.now!(), 10, { force: true })).checked, 0, "another business's operations are never touched");
    await wait(200);
    advance(31_000);
    const stale = (await repo.findById(row.companyId, row.id))!;
    const [job] = await Promise.all([reconcileServicePayments(deps, row.companyId, deps.now!(), 10), checkServicePayment(deps, stale)]);
    const final = (await repo.findById(row.companyId, row.id))!;
    assert.equal(final.status, POS_SERVICE_STATUS.APPROVED);
    assert.equal(final.checkAttempts, 1, "only one of them recorded the check");
    assert.equal(job.checked, 1);
  });

  it("closing the shift asks about every waiting operation of that shift, without the schedule", async () => {
    const { sell, deps, repo } = setup();
    const row = await sell({ reference: "5512342222" });
    assert.equal((await reconcileServicePayments(deps, row.companyId, deps.now!(), 10, { shiftId: "another-shift", force: true })).checked, 0);
    const forced = await reconcileServicePayments(deps, row.companyId, deps.now!(), 10, { shiftId: row.shiftId!, force: true });
    assert.equal(forced.checked, 1, "asked before its scheduled time");
    assert.equal((await repo.findById(row.companyId, row.id))!.checkAttempts, 1);
  });

  it("a business never sees another's operations", async () => {
    const { sell, deps } = setup();
    const mine = await sell({ account: account("company-a", "STORE-A") });
    assert.equal(await deps.repo.findById("company-b", mine.id), null);
    assert.equal(await refreshServicePayment(deps, "company-b", mine.id), null);
    // The same clientUuid in another business is another operation.
    const other = await sell({ account: account("company-b", "STORE-B"), clientUuid: mine.clientUuid });
    assert.notEqual(other.id, mine.id);

    const where = servicePaymentsWhere({ companyId: "company-b", staffId: "s", branchIds: null, canSeeAll: true }, { staffId: "x", status: "approved" }, null);
    assert.equal(where.companyId, "company-b");
    const cashier = servicePaymentsWhere({ companyId: "company-b", staffId: "s", branchIds: ["b1"], canSeeAll: false }, { staffId: "x" }, null);
    assert.equal(cashier.companyId, "company-b");
    assert.equal(cashier.staffId, "s", "a cashier only sees what they charged");
  });

  it("every call goes with the store's own API key, and the key is never kept in the logs", async () => {
    const { sell, provider, repo, deps, advance } = setup({ lateMs: 10 * 60_000 });
    const row = await sell({ reference: "5512342222" });
    assert.equal(row.status, POS_SERVICE_STATUS.UNCONFIRMED);
    advance(31_000);
    await checkServicePayment(deps, (await repo.findById(row.companyId, row.id))!);
    const calls = new Set(provider.keys.map((k) => k.call));
    for (const call of ["balance", "sell", "status"]) assert.ok(calls.has(call), `${call} was called`);
    assert.ok(provider.keys.every((k) => k.apiKey === "key-company-a"), "always the store's key");
    const stored = JSON.stringify(await repo.findById(row.companyId, row.id));
    for (const secret of ["key-company-a", "pass-company-a", "user-company-a"]) assert.ok(!stored.includes(secret), "no credential in the stored row or its log");
  });

  it("the register leaves after its wait and the same call still writes how it ended", async () => {
    const { sell, provider, repo } = setup({ waitMs: 20, sellMs: 2000, lateMs: 120 });
    const row = await sell({ reference: "5512342222" });
    assert.equal(row.status, POS_SERVICE_STATUS.PENDING);
    await wait(200);
    const done = (await repo.findById(row.companyId, row.id))!;
    assert.equal(done.status, POS_SERVICE_STATUS.APPROVED);
    assert.match(done.folio ?? "", /^MOCK-/);
    assert.equal(provider.sellCalls, 1);
    assert.equal(provider.statusCalls, 0);
  });

  it("without a status query, no answer goes to the owner at once with both balances, and never offers to retry", async () => {
    const { sell, provider, deps, repo, reviews, advance } = setup({ noStatus: true, lateMs: 10 * 60_000 });
    const row = await sell({ reference: "5512342222" });
    assert.equal(row.status, POS_SERVICE_STATUS.UNCONFIRMED);
    assert.equal(row.needsManualReview, true);
    assert.equal(row.retryable, false);
    assert.equal(row.nextCheckAt, null);
    assert.equal(row.balanceBeforeCents, 150_000);
    assert.equal(row.balanceAfterCents, 145_000);
    assert.equal(provider.statusCalls, 0);
    advance(60 * 60_000);
    await reconcileServicePayments(deps, row.companyId, deps.now!(), 10, { force: true });
    assert.equal((await repo.findById(row.companyId, row.id))!.status, POS_SERVICE_STATUS.UNCONFIRMED);
    assert.deepEqual(reviews, [row.id], "told once");
  });

  it("an interrupted sale is left for review only after no call can still be alive", async () => {
    const { sell, deps, repo, advance } = setup({ noStatus: true });
    const row = await sell();
    Object.assign(repo.rows.get(row.id)!, { status: POS_SERVICE_STATUS.PENDING, resolvedAt: null });
    advance(100_000);
    assert.equal((await reconcileServicePayments(deps, row.companyId, deps.now!(), 10, { force: true })).checked, 0);
    advance(30_000);
    const twice = await Promise.all([1, 2].map(() => reconcileServicePayments(deps, row.companyId, deps.now!(), 10, { force: true })));
    assert.ok(twice.some((r) => r.review === 1));
    assert.equal((await repo.findById(row.companyId, row.id))!.needsManualReview, true);
  });

  it("two people settle the same operation: only the first one counts", async () => {
    const { sell, repo } = setup({ noStatus: true, lateMs: 10 * 60_000 });
    const row = await sell({ reference: "5512342222" });
    const settle = (outcome: "approved" | "rejected") =>
      resolveServicePayment(repo, row, { outcome, folio: "A1", note: null, by: "owner", afterClose: false }, new Date());
    const [first, second] = await Promise.all([settle("approved"), settle("rejected")]);
    assert.equal(first?.status, POS_SERVICE_STATUS.APPROVED);
    assert.equal(first?.folio, "A1");
    assert.equal(first?.needsManualReview, false);
    assert.equal(second, null);
    assert.equal(await resolveServicePayment(repo, first!, { outcome: "rejected", folio: null, note: null, by: "owner", afterClose: false }, new Date()), null);
  });

  it("the same number waits five minutes, also with another amount, unless it was rejected", async () => {
    const { sell, provider, advance } = setup();
    await sell({ reference: "5512345678" });
    const repeated = (e: unknown) => e instanceof ServicePaymentError && e.reason === "repeated_reference";
    await assert.rejects(sell({ reference: "55 1234-5678", amountCents: 10_000 }), repeated);
    assert.equal(provider.sellCalls, 1);
    await sell({ reference: "5512345678", account: account("company-b", "STORE-B") });
    advance(POS_SERVICE_REPEAT_WINDOW_MS + 1000);
    assert.equal((await sell({ reference: "5512345678" })).status, POS_SERVICE_STATUS.APPROVED);

    await sell({ reference: "5512341111" });
    assert.equal((await sell({ reference: "5512341111" })).status, POS_SERVICE_STATUS.REJECTED, "a rejected one can be tried again");
  });

  it("bills go with the customer's email, or the store's; top-ups with none", async () => {
    const { sell, repo } = setup();
    const emailOf = (id: string) => (repo.rows.get(id)!.providerRequest as SellInput).email;
    const bill = { productId: "bill-cfe", amountCents: 45_000 };
    assert.equal(emailOf((await sell({ ...bill, reference: "123456789012" })).id), "tienda@example.com");
    assert.equal(emailOf((await sell({ ...bill, reference: "123456789013", email: " ana@example.com " })).id), "ana@example.com");
    assert.equal(emailOf((await sell()).id), null);
    await assert.rejects(sell({ ...bill, reference: "123456789014", email: "ana@" }), (e: unknown) => e instanceof ServicePaymentError && e.reason === "bad_email");
  });

  it("a gift card is paid from the services balance and keeps its code", async () => {
    const { sell, provider } = setup();
    provider.setBalance({ reference: "STORE-A", credentials: null }, { rechargesCents: 0, servicesCents: 20_000 });
    const row = await sell({ productId: "gift-spotify", amountCents: 10_000 });
    assert.equal(row.status, POS_SERVICE_STATUS.APPROVED);
    assert.match(row.redeemCode ?? "", /^MOCK-/);
  });

  it("another business cannot find an operation to settle it, and one settled after the close is marked", async () => {
    const { sell, repo } = setup({ noStatus: true, lateMs: 10 * 60_000 });
    const row = await sell({ reference: "5512342222" });
    assert.equal(await repo.findById("company-b", row.id), null);
    const late = await resolveServicePayment(repo, row, { outcome: "approved", folio: null, note: null, by: "owner", afterClose: true }, new Date());
    assert.equal(late?.status, POS_SERVICE_STATUS.APPROVED);
    assert.equal(late?.resolvedAfterClose, true);
  });
});
