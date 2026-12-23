import { randomUUID } from "crypto";
import {
  POS_SERVICE_BILL_PROVIDER_COST_CENTS,
  POS_SERVICE_CHECK_EVERY_S,
  POS_SERVICE_CHECK_SCHEDULE_S,
  POS_SERVICE_MAX_AMOUNT_CENTS,
  POS_SERVICE_REGISTER_WAIT_MS,
  POS_SERVICE_REPEAT_WINDOW_MS,
  POS_SERVICE_REVIEW_AFTER_MS,
  POS_SERVICE_SELL_TIMEOUT_MS,
  POS_SERVICE_STATUS,
  POS_SERVICE_STATUS_TIMEOUT_MS,
  type PosServiceStatus,
} from "../../models/Pos/constants";
import { getServiceCatalog } from "./provider";
import {
  balanceKindOf,
  ProviderNotReadyError,
  ProviderNotSentError,
  ProviderUnreachableError,
  type ProviderBalance,
  type ProviderCredentials,
  type ProviderStore,
  type ServicePaymentProvider,
  type ServiceProduct,
  type SellInput,
  type SellResult,
  type ServiceProductType,
  type StatusResult,
} from "./types";

/**
 * Selling a service or top-up, and finding out how it ended. Independent of the database (a
 * repository is passed in), so the tests run it with the mock provider and an in-memory store.
 *
 * Rules:
 * - The balance that pays it (top-ups or services; a bill also pays the provider's $7) is asked
 *   before anything is sent; if it does not cover it, nothing is recorded.
 * - Our `externalId` is made and the row saved as `pending` before calling the provider.
 * - The provider may take 90 seconds. The register waits 12 and gets the row still `pending`; the
 *   same call goes on in this process and writes how it ended.
 * - A sale is never sent twice. What happens when there is no answer depends on the provider:
 *   - It can be asked (`supportsStatusQuery`): the row is `unconfirmed` and its status is asked by
 *     `externalId`, once right away, then on the schedule (30, 30, 60, 120, 180 s, then every
 *     300 s) by the register, and on reads of the cut and the report (no scheduled job). After 30
 *     minutes it goes to manual review. Only when the provider says it never got it (`not_found`)
 *     is it rejected as `retryable`.
 *   - It cannot (RNP): it goes to review at once, with the balance before and after as evidence,
 *     and the store's owner or manager says how it ended (`resolveServicePayment`).
 * - The same number is not sent again within five minutes: the provider would refuse it.
 * - Every request and answer of the provider is kept on the row.
 * - The same `clientUuid` (double click, a retry of the register) returns the same row.
 */

export type ServiceAccount = {
  /** Null until the business's settings are first saved (services are on by default). */
  id: string | null;
  companyId: string;
  storeReference: string;
  /** The store's own access to the provider, decrypted in memory for the call. Null with the mock. */
  credentials: ProviderCredentials | null;
  /** Who asked for the service: receipts go there when the customer gives no email. */
  requestEmail: string | null;
  isActive: boolean;
  rechargeCommissionBps: number;
  billFeeCents: number;
  lowRechargesCents: number;
  lowServicesCents: number;
};

/** The store as the provider sees it: its reference and its own access. */
export function storeOf(account: Pick<ServiceAccount, "storeReference" | "credentials">): ProviderStore {
  return { reference: account.storeReference, credentials: account.credentials };
}

export type ProviderLogEntry = { at: string; kind: "sell" | "status" | "resolved"; request: unknown; response: unknown };

export type ServicePaymentRow = {
  id: string;
  companyId: string;
  clientUuid: string;
  externalId: string;
  storeReference: string;
  type: ServiceProductType;
  productId: string;
  productName: string;
  carrier: string;
  reference: string;
  amountCents: number;
  feeCents: number;
  providerCostCents: number;
  commissionCents: number;
  status: PosServiceStatus;
  folio: string | null;
  message: string | null;
  retryable: boolean;
  needsManualReview: boolean;
  checkAttempts: number;
  nextCheckAt: Date | null;
  providerRequest: unknown;
  providerResponse: unknown;
  providerLog: ProviderLogEntry[];
  /** The provider's number for the sale; `folio` is the carrier's. */
  providerSaleId: string | null;
  /** What the customer redeems (gift cards). */
  redeemCode: string | null;
  providerDate: string | null;
  /** The balance that pays it, before the sale and after it. */
  balanceBeforeCents: number | null;
  balanceAfterCents: number | null;
  /** Settled by a person when its shift was already closed: that cut does not change. */
  resolvedAfterClose: boolean;
  createdAt: Date;
  resolvedAt: Date | null;
  shiftId: string | null;
  registerId: string | null;
  branchId: string | null;
  staffId: string | null;
};

export type NewServicePayment = Omit<ServicePaymentRow, "id" | "createdAt">;

export type ServicePaymentPatch = Partial<
  Pick<
    ServicePaymentRow,
    | "status"
    | "folio"
    | "message"
    | "retryable"
    | "needsManualReview"
    | "checkAttempts"
    | "nextCheckAt"
    | "providerResponse"
    | "providerLog"
    | "resolvedAt"
    | "providerSaleId"
    | "redeemCode"
    | "providerDate"
    | "balanceAfterCents"
    | "resolvedAfterClose"
  >
>;

export interface ServicePaymentRepo {
  findByClientUuid(companyId: string, clientUuid: string): Promise<ServicePaymentRow | null>;
  /** Inserts; when the `clientUuid` already exists (a double click that raced) returns that row. */
  insert(row: NewServicePayment): Promise<{ row: ServicePaymentRow; created: boolean }>;
  /**
   * Applies `patch` only while the row is still in `from.status` (and, when given, has made
   * `from.checkAttempts` checks). Null when someone else moved it first: two readers
   * can check the same operation at the same time and only one of them writes.
   */
  transition(id: string, from: { status: PosServiceStatus; checkAttempts?: number }, patch: ServicePaymentPatch): Promise<ServicePaymentRow | null>;
  findById(companyId: string, id: string): Promise<ServicePaymentRow | null>;
  /** The last operation of the business on a number since `since` that was not rejected. */
  findRecent(companyId: string, reference: string, since: Date): Promise<{ id: string; createdAt: Date } | null>;
  /**
   * A business's operations still waiting for an answer whose check is due (all of them with
   * `force`), optionally of one shift; plus `pending` ones whose call was lost (the process died).
   */
  findDue(companyId: string, now: Date, take: number, options?: { shiftId?: string; force?: boolean }): Promise<ServicePaymentRow[]>;
}

export type ServiceDeps = {
  repo: ServicePaymentRepo;
  provider: ServicePaymentProvider;
  /**
   * The business's access to the provider (decrypted, in memory only), for the checks of its
   * stored operations. Null with the mock.
   */
  credentials: ProviderCredentials | null;
  now?: () => Date;
  /** Tests shorten the waits. */
  timeouts?: { waitMs?: number; sellMs?: number; statusMs?: number };
  /** An operation was left for a person to settle: told once, by whoever wrote it. */
  onReview?: (row: ServicePaymentRow) => void;
};

/** A rule said no. `reason` lets the register react (insufficient balance shows the balances). */
export class ServicePaymentError extends Error {
  constructor(
    message: string,
    readonly reason: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ServicePaymentError";
  }
}

const LOG_MAX = 20;

function nowOf(deps: ServiceDeps): Date {
  return deps.now ? deps.now() : new Date();
}

function appendLog(row: ServicePaymentRow, entry: ProviderLogEntry): ProviderLogEntry[] {
  return [...(row.providerLog ?? []), entry].slice(-LOG_MAX);
}

/** Seconds until the next scheduled check, after `done` checks. */
export function nextCheckDelaySeconds(done: number): number {
  return POS_SERVICE_CHECK_SCHEDULE_S[done] ?? POS_SERVICE_CHECK_EVERY_S;
}

/** What the provider charges the store besides the amount: $7 per bill. */
export function providerCostOf(type: ServiceProductType): number {
  return type === "bill" ? POS_SERVICE_BILL_PROVIDER_COST_CENTS : 0;
}

/**
 * What the store earns on top-ups and packages, in cents. The provider credits the percentage on each
 * deposit and then takes the full amount of every top-up, so at 5.5 % a $100 top-up uses up $94.79
 * of deposited money: it earns $5.21, not $5.50.
 */
export function commissionOf(type: ServiceProductType, amountCents: number, bps: number): number {
  const rate = Math.max(0, bps);
  return type === "recharge" || type === "package" ? Math.floor((amountCents * rate) / (10_000 + rate)) : 0;
}

/** The fee the customer pays on top of the amount: only bills carry one. */
export function feeOf(type: ServiceProductType, account: Pick<ServiceAccount, "billFeeCents">): number {
  return type === "bill" ? Math.max(0, account.billFeeCents) : 0;
}

/** The store's profit from one approved operation: fees and commissions, never the bill itself. */
export function profitOf(row: Pick<ServicePaymentRow, "feeCents" | "commissionCents" | "providerCostCents">): number {
  return row.feeCents + row.commissionCents - row.providerCostCents;
}

export function availableFor(type: ServiceProductType, balance: ProviderBalance): number {
  return balanceKindOf(type) === "services" ? balance.servicesCents : balance.rechargesCents;
}

export async function findProduct(provider: ServicePaymentProvider, store: ProviderStore, productId: string): Promise<ServiceProduct> {
  const product = (await getServiceCatalog(provider, store)).find((p) => p.id === productId);
  if (!product) throw new ServicePaymentError("Ese producto ya no está disponible. Elige otro.", "no_product");
  return product;
}

export function validateOperation(product: ServiceProduct, reference: string, amountCents: number): void {
  if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > POS_SERVICE_MAX_AMOUNT_CENTS) {
    throw new ServicePaymentError("Revisa el monto.", "bad_amount");
  }
  if (product.amountsCents && !product.amountsCents.includes(amountCents)) {
    throw new ServicePaymentError("Ese monto no está disponible para este producto.", "bad_amount");
  }
  if (product.minCents != null && amountCents < product.minCents) throw new ServicePaymentError("El monto es menor al mínimo.", "bad_amount");
  if (product.maxCents != null && amountCents > product.maxCents) throw new ServicePaymentError("El monto es mayor al máximo.", "bad_amount");
  if (!reference || reference.length > 40) throw new ServicePaymentError("Revisa la referencia.", "bad_reference");
  if (product.referencePattern && !new RegExp(product.referencePattern).test(reference)) {
    throw new ServicePaymentError(`Revisa la referencia: ${product.referenceLabel}.`, "bad_reference");
  }
}

/** The same number written with spaces or dashes is the same number. */
export function cleanReference(value: string): string {
  return value.replace(/[\s-]+/g, "");
}

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

/** Bills and gift cards go with an email for the receipt: the customer's, or else the store's. */
export function receiptEmail(type: ServiceProductType, customer: string | null | undefined, store: string | null | undefined): string | null {
  if (type !== "bill" && type !== "gift_card") return null;
  const typed = customer?.trim() ?? "";
  if (typed && (typed.length > 120 || !EMAIL_RE.test(typed))) throw new ServicePaymentError("Revisa el correo del cliente.", "bad_email");
  const email = typed || store?.trim() || "";
  if (!EMAIL_RE.test(email)) throw new ServicePaymentError("Escribe el correo del cliente para mandarle el comprobante.", "no_email");
  return email;
}

export type SellRequest = {
  account: ServiceAccount;
  clientUuid: string;
  productId: string;
  reference: string;
  amountCents: number;
  /** The customer's email, when they give one. */
  email?: string | null;
  shiftId: string | null;
  registerId: string | null;
  branchId: string | null;
  staffId: string | null;
};

export async function sellService(deps: ServiceDeps, req: SellRequest): Promise<ServicePaymentRow> {
  const { repo, provider } = deps;
  const { account } = req;
  if (!account.isActive) throw new ServicePaymentError("Los servicios y recargas no están activos en este negocio.", "not_active");

  // 1. The register retried (or the cashier clicked twice): the operation already exists.
  const existing = await repo.findByClientUuid(account.companyId, req.clientUuid);
  if (existing) return existing;

  // 2. Product, amount and reference, checked here (never trusting the register).
  const reference = cleanReference(req.reference);
  const store = storeOf(account);
  const product = await findProduct(provider, store, req.productId);
  validateOperation(product, reference, req.amountCents);
  const email = receiptEmail(product.type, req.email, account.requestEmail);
  const recent = await repo.findRecent(account.companyId, reference, new Date(nowOf(deps).getTime() - POS_SERVICE_REPEAT_WINDOW_MS));
  if (recent) {
    const left = Math.ceil((new Date(recent.createdAt).getTime() + POS_SERVICE_REPEAT_WINDOW_MS - nowOf(deps).getTime()) / 60_000);
    throw new ServicePaymentError(
      `Ya hiciste una operación con ese número hace un momento. Espera ${left <= 1 ? "un minuto" : `${left} minutos`} para hacer otra; no se cobró nada.`,
      "repeated_reference",
    );
  }

  // 3. The balance that pays it, before anything is recorded.
  let balance: ProviderBalance;
  try {
    balance = await provider.getBalance(store);
  } catch (error) {
    if (error instanceof ProviderNotReadyError) throw new ServicePaymentError("Los servicios aún no están disponibles. Escríbenos a soporte.", "not_ready");
    throw new ServicePaymentError("No pudimos consultar tu saldo. No se cobró nada: inténtalo de nuevo.", "balance_unavailable");
  }
  const providerCostCents = providerCostOf(product.type);
  const needed = req.amountCents + providerCostCents;
  const available = availableFor(product.type, balance);
  if (available < needed) {
    throw new ServicePaymentError(
      product.type === "bill"
        ? "Tu saldo de servicios no alcanza para este pago (el recibo más $7 de la operación). Deposita a tu referencia y vuelve a intentarlo."
        : "Tu saldo de recargas no alcanza. Deposita a tu referencia y vuelve a intentarlo.",
      "insufficient_balance",
      { rechargesCents: balance.rechargesCents, servicesCents: balance.servicesCents, neededCents: needed },
    );
  }

  // 4. Our id first, the row as pending, then the call.
  const externalId = randomUUID();
  const sellInput: SellInput = {
    productId: product.id,
    type: product.type,
    sendAs: product.sendAs ?? null,
    reference,
    amountCents: req.amountCents,
    externalId,
    email,
  };
  const { row, created } = await repo.insert({
    companyId: account.companyId,
    clientUuid: req.clientUuid,
    externalId,
    storeReference: account.storeReference,
    type: product.type,
    productId: product.id,
    productName: product.name,
    carrier: product.company,
    reference,
    amountCents: req.amountCents,
    feeCents: feeOf(product.type, account),
    providerCostCents,
    commissionCents: commissionOf(product.type, req.amountCents, account.rechargeCommissionBps),
    status: POS_SERVICE_STATUS.PENDING,
    folio: null,
    message: null,
    retryable: false,
    needsManualReview: false,
    checkAttempts: 0,
    nextCheckAt: null,
    providerRequest: { store: store.reference, ...sellInput },
    providerResponse: null,
    providerLog: [],
    providerSaleId: null,
    redeemCode: null,
    providerDate: null,
    balanceBeforeCents: available,
    balanceAfterCents: null,
    resolvedAfterClose: false,
    resolvedAt: null,
    shiftId: req.shiftId,
    registerId: req.registerId,
    branchId: req.branchId,
    staffId: req.staffId,
  });
  if (!created) return row;

  // 5. One send, never repeated. If it takes longer than the register waits, it goes on alone and
  // writes the result when it arrives.
  const ending = sendOnce(deps, store, row, sellInput);
  let timer: NodeJS.Timeout | undefined;
  const wait = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deps.timeouts?.waitMs ?? POS_SERVICE_REGISTER_WAIT_MS);
  });
  try {
    return (await Promise.race([ending, wait])) ?? row;
  } finally {
    clearTimeout(timer);
    // Nobody else listens to it after the register leaves: a failure to write must not end the
    // process. The row stays `pending` and is picked up as an interrupted one.
    ending.catch((error) => console.error("[services] could not record how a sale ended", { id: row.id, name: (error as Error)?.name }));
  }
}

const REVIEW_MESSAGE = "La compañía no contestó. El dueño o un gerente lo confirma en Servicios y recargas; no lo cobres de nuevo.";

/** The call to the provider and how it ended, written on the row. */
async function sendOnce(deps: ServiceDeps, store: ProviderStore, row: ServicePaymentRow, sellInput: SellInput): Promise<ServicePaymentRow> {
  const { repo, provider } = deps;
  const latest = async () => (await repo.findById(row.companyId, row.id)) ?? row;
  let result: SellResult;
  try {
    result = await provider.sell(store, sellInput, { timeoutMs: deps.timeouts?.sellMs ?? POS_SERVICE_SELL_TIMEOUT_MS });
  } catch (error) {
    const at = nowOf(deps);
    if (error instanceof ProviderNotReadyError || error instanceof ProviderNotSentError) {
      // Nothing left the server: it is safe to say no.
      const done = await repo.transition(row.id, { status: POS_SERVICE_STATUS.PENDING }, {
        status: POS_SERVICE_STATUS.REJECTED,
        message:
          error instanceof ProviderNotSentError
            ? "No hubo conexión con la compañía y no se cobró nada: puedes intentarlo de nuevo."
            : "Los servicios aún no están disponibles. Escríbenos a soporte.",
        retryable: true,
        resolvedAt: at,
      });
      return done ?? latest();
    }
    const request = error instanceof ProviderUnreachableError ? error.request : sellInput;
    const response = { error: error instanceof Error ? error.message : String(error) };
    const providerLog = appendLog(row, { at: at.toISOString(), kind: "sell", request, response });
    if (!provider.supportsStatusQuery) return leaveForReview(deps, store, row, { providerResponse: response, providerLog });
    const unconfirmed = await repo.transition(row.id, { status: POS_SERVICE_STATUS.PENDING }, {
      status: POS_SERVICE_STATUS.UNCONFIRMED,
      message: "La compañía no contestó a tiempo. Estamos confirmando el pago.",
      providerResponse: response,
      providerLog,
      checkAttempts: 0,
      nextCheckAt: at,
    });
    if (!unconfirmed) return latest();
    // One status check right away; it does not count as a scheduled one.
    return checkServicePayment(deps, unconfirmed, { counts: false });
  }

  // Outside the try: failing to write an answer we did get must not look like having no answer.
  const at = nowOf(deps);
  const rejectedMessage =
    result.code === "insufficient_balance"
      ? "La compañía dice que tu saldo no alcanza."
      : result.code === "duplicate"
        ? "La compañía no acepta otra operación con ese número hasta que pasen 5 minutos."
        : result.message
          ? `La compañía rechazó la operación: ${result.message}.`
          : "La compañía rechazó la operación.";
  const approved = result.status === "approved";
  const done = await repo.transition(row.id, { status: POS_SERVICE_STATUS.PENDING }, {
    status: approved ? POS_SERVICE_STATUS.APPROVED : POS_SERVICE_STATUS.REJECTED,
    folio: result.folio,
    message: approved ? null : rejectedMessage,
    providerResponse: result.response,
    providerLog: appendLog(row, { at: at.toISOString(), kind: "sell", request: result.request, response: result.response }),
    providerSaleId: result.saleId ?? null,
    redeemCode: result.redeemCode ?? null,
    providerDate: result.providerDate ?? null,
    balanceAfterCents: result.balanceAfterCents ?? null,
    resolvedAt: at,
  });
  return done ?? latest();
}

/**
 * Nobody can say how it ended: it waits for the store's owner or manager. The balance is read once,
 * next to the one from before the sale: if it went down by the amount, the sale went through.
 */
async function leaveForReview(
  deps: ServiceDeps,
  store: ProviderStore,
  row: ServicePaymentRow,
  patch: Pick<ServicePaymentPatch, "providerResponse" | "providerLog"> = {},
): Promise<ServicePaymentRow> {
  const balance = await deps.provider.getBalance(store).catch(() => null);
  // `checkAttempts` moves so that two readers at once do not both leave it for review.
  const done = await deps.repo.transition(row.id, { status: row.status, checkAttempts: row.checkAttempts }, {
    ...patch,
    status: POS_SERVICE_STATUS.UNCONFIRMED,
    checkAttempts: row.checkAttempts + 1,
    needsManualReview: true,
    nextCheckAt: null,
    message: REVIEW_MESSAGE,
    balanceAfterCents: balance ? availableFor(row.type, balance) : null,
  });
  if (done) deps.onReview?.(done);
  return done ?? (await deps.repo.findById(row.companyId, row.id)) ?? row;
}

export type Resolution = { outcome: "approved" | "rejected"; folio: string | null; note: string | null; by: string; afterClose: boolean };

/**
 * A person says how an operation without an answer ended. Only one that is waiting for it, and
 * only once: null when someone else already did it.
 */
export async function resolveServicePayment(repo: ServicePaymentRepo, row: ServicePaymentRow, input: Resolution, at: Date): Promise<ServicePaymentRow | null> {
  if (row.status !== POS_SERVICE_STATUS.UNCONFIRMED || !row.needsManualReview) return null;
  const approved = input.outcome === "approved";
  return repo.transition(row.id, { status: POS_SERVICE_STATUS.UNCONFIRMED, checkAttempts: row.checkAttempts }, {
    status: approved ? POS_SERVICE_STATUS.APPROVED : POS_SERVICE_STATUS.REJECTED,
    needsManualReview: false,
    folio: approved ? input.folio : null,
    message: approved ? null : "Se confirmó que no se aplicó.",
    nextCheckAt: null,
    resolvedAt: at,
    resolvedAfterClose: input.afterClose,
    providerLog: appendLog(row, {
      at: at.toISOString(),
      kind: "resolved",
      request: { by: input.by, note: input.note },
      response: { outcome: input.outcome, folio: input.folio },
    }),
  });
}

/**
 * Asks the provider how an unconfirmed operation ended and records it. `counts: false` for the
 * check inside the sale's own request (the schedule starts after it).
 */
export async function checkServicePayment(
  deps: ServiceDeps,
  row: ServicePaymentRow,
  options: { counts?: boolean } = {},
): Promise<ServicePaymentRow> {
  if (row.status !== POS_SERVICE_STATUS.UNCONFIRMED || row.needsManualReview) return row;
  if (!deps.provider.supportsStatusQuery) return leaveForReview(deps, { reference: row.storeReference, credentials: deps.credentials }, row);
  const counts = options.counts ?? true;
  let result: StatusResult | null = null;
  let failure: unknown = null;
  try {
    result = await deps.provider.getStatus({ reference: row.storeReference, credentials: deps.credentials }, row.externalId, { timeoutMs: deps.timeouts?.statusMs ?? POS_SERVICE_STATUS_TIMEOUT_MS });
  } catch (error) {
    failure = error;
  }
  const at = nowOf(deps);
  const attempts = row.checkAttempts + (counts ? 1 : 0);
  const log = appendLog(row, {
    at: at.toISOString(),
    kind: "status",
    request: result?.request ?? (failure instanceof ProviderUnreachableError ? failure.request : { externalId: row.externalId }),
    response: result?.response ?? { error: failure instanceof Error ? failure.message : String(failure) },
  });
  const from = { status: POS_SERVICE_STATUS.UNCONFIRMED, checkAttempts: row.checkAttempts };

  let patch: ServicePaymentPatch;
  if (result?.status === "approved") {
    patch = { status: POS_SERVICE_STATUS.APPROVED, folio: result.folio, message: null, resolvedAt: at, nextCheckAt: null };
  } else if (result?.status === "rejected") {
    patch = {
      status: POS_SERVICE_STATUS.REJECTED,
      message: result.message ? `La compañía rechazó la operación: ${result.message}.` : "La compañía rechazó la operación.",
      resolvedAt: at,
      nextCheckAt: null,
    };
  } else if (result?.status === "not_found") {
    patch = {
      status: POS_SERVICE_STATUS.REJECTED,
      retryable: true,
      message: "La operación no llegó a la compañía: puedes intentarlo de nuevo.",
      resolvedAt: at,
      nextCheckAt: null,
    };
  } else if (at.getTime() - new Date(row.createdAt).getTime() >= POS_SERVICE_REVIEW_AFTER_MS) {
    patch = {
      needsManualReview: true,
      nextCheckAt: null,
      message: REVIEW_MESSAGE,
    };
  } else {
    patch = { nextCheckAt: new Date(at.getTime() + nextCheckDelaySeconds(attempts) * 1000) };
  }
  const done = await deps.repo.transition(row.id, from, { ...patch, checkAttempts: attempts, providerLog: log, ...(result ? { providerResponse: result.response } : {}) });
  if (done?.needsManualReview) deps.onReview?.(done);
  return done ?? (await deps.repo.findById(row.companyId, row.id)) ?? row;
}

/** The register asks: only checks when the schedule says it is time (it cannot speed it up). */
export async function refreshServicePayment(deps: ServiceDeps, companyId: string, id: string): Promise<ServicePaymentRow | null> {
  const row = await deps.repo.findById(companyId, id);
  if (!row) return null;
  if (row.status !== POS_SERVICE_STATUS.UNCONFIRMED || row.needsManualReview) return row;
  if (row.nextCheckAt && new Date(row.nextCheckAt).getTime() > nowOf(deps).getTime()) return row;
  return checkServicePayment(deps, row);
}

/**
 * Asks about a business's operations still waiting for an answer, a few at a time. There is no
 * scheduled job: this runs when someone reads the register, the cut or the operations report, and
 * when a shift is closed (`force`: every waiting operation of that shift, without the schedule).
 */
export async function reconcileServicePayments(
  deps: ServiceDeps,
  companyId: string,
  now: Date,
  take: number,
  options: { shiftId?: string; force?: boolean } = {},
): Promise<{ checked: number; resolved: number; review: number }> {
  const { repo } = deps;
  const due = await repo.findDue(companyId, now, take, options);
  let resolved = 0;
  let review = 0;
  const queue = [...due];
  const worker = async () => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      let current = row;
      if (current.status === POS_SERVICE_STATUS.PENDING) {
        // The process died between saving and the answer: ask, or leave it for review. Never resend.
        const moved = await repo.transition(current.id, { status: POS_SERVICE_STATUS.PENDING }, {
          status: POS_SERVICE_STATUS.UNCONFIRMED,
          checkAttempts: 0,
          nextCheckAt: now,
          message: "Estamos confirmando el pago con la compañía.",
        });
        if (!moved) continue;
        current = moved;
      }
      const after = await checkServicePayment(deps, current);
      if (after.status !== POS_SERVICE_STATUS.UNCONFIRMED) resolved += 1;
      else if (after.needsManualReview) review += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(5, queue.length) }, worker));
  return { checked: due.length, resolved, review };
}
