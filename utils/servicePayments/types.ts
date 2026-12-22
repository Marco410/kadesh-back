/**
 * Service payments and top-ups: the contract every provider adapter meets (Red Nacional de Pagos
 * in production, the mock in development and tests). Amounts are always integer cents.
 *
 * Managed network: each store has its own reference with the provider and deposits its balance
 * there directly; Kadesh never holds the stores' money. Every call goes out from kadesh-back
 * (the provider authorizes a fixed public IP), never from the front.
 */

export type ServiceProductType = "recharge" | "package" | "bill" | "gift_card";

/** Which of the store's two balances pays a product. */
export type ServiceBalanceKind = "recharges" | "services";

export function balanceKindOf(type: ServiceProductType): ServiceBalanceKind {
  return type === "bill" ? "services" : "recharges";
}

/**
 * The store as the provider knows it. RNP gives each store its own API key when it registers it
 * (Kadesh sends the store's data and commission; RNP answers with the reference and the key), and
 * every call goes with the key of the store it is for. `apiKey` is decrypted only in memory, for
 * the call: it is never stored in a request log, never sent to the front and never printed. The
 * mock needs none (null).
 */
export type ProviderStore = { reference: string; apiKey: string | null };

export type ServiceProduct = {
  id: string;
  type: ServiceProductType;
  /** Carrier or biller: Telcel, CFE, Google Play… */
  company: string;
  name: string;
  /** Fixed amounts the product sells in; null when any amount between min and max is allowed. */
  amountsCents: number[] | null;
  minCents: number | null;
  maxCents: number | null;
  supportsDebtQuery: boolean;
  /** What the cashier types or scans: «Número a 10 dígitos», «Número de servicio»… */
  referenceLabel: string;
  /** Regular expression the reference must match (checked in the back too). */
  referencePattern: string | null;
};

export type ProviderBalance = { rechargesCents: number; servicesCents: number };

export type DebtResult =
  | { available: false }
  | { available: true; amountCents: number; dueDate: string | null; holderName: string | null; request: unknown; response: unknown };

/** What the provider answered to a sale. `unknown` never happens on purpose: timeouts are thrown. */
export type SellResult = {
  status: "approved" | "rejected";
  folio: string | null;
  message: string | null;
  /** The provider's reason, when it says why it rejected. */
  code: "insufficient_balance" | "invalid_reference" | "rejected" | null;
  request: unknown;
  response: unknown;
};

/**
 * An operation's status asked by our own id. `not_found` means the provider never received it:
 * the only case in which the store may try again.
 */
export type StatusResult = {
  status: "approved" | "rejected" | "pending" | "not_found";
  folio: string | null;
  message: string | null;
  request: unknown;
  response: unknown;
};

export type SellInput = { productId: string; reference: string; amountCents: number; externalId: string };

export interface ServicePaymentProvider {
  readonly name: "mock" | "rnp";
  getBalance(store: ProviderStore): Promise<ProviderBalance>;
  /** Asked with the credentials of the store that needs it; cached for every store (provider.ts). */
  getCatalog(store: ProviderStore): Promise<ServiceProduct[]>;
  /** Optional per product: `{ available: false }` when the biller does not support it. */
  queryDebt(store: ProviderStore, productId: string, reference: string): Promise<DebtResult>;
  /** Sends the operation. A timeout or a network error is thrown as `ProviderUnreachableError`. */
  sell(store: ProviderStore, input: SellInput, options: { timeoutMs: number }): Promise<SellResult>;
  getStatus(store: ProviderStore, externalId: string, options: { timeoutMs: number }): Promise<StatusResult>;
}

/**
 * The provider did not answer in time, or the connection failed. Whether the operation went
 * through is unknown: it is never sent again, its status is asked instead.
 */
export class ProviderUnreachableError extends Error {
  constructor(
    message: string,
    readonly request: unknown = null,
  ) {
    super(message);
    this.name = "ProviderUnreachableError";
  }
}

/** The adapter exists but cannot be used yet (RNP before its technical manual arrives). */
export class ProviderNotReadyError extends Error {
  constructor(message = "El proveedor de servicios aún no está configurado.") {
    super(message);
    this.name = "ProviderNotReadyError";
  }
}

/** Rejects with `ProviderUnreachableError` when `promise` takes longer than `timeoutMs`. */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, request: unknown = null): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProviderUnreachableError(`No answer in ${timeoutMs} ms`, request)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
