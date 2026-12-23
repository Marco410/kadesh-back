/**
 * Service payments and top-ups: the contract every provider adapter meets (Red Nacional de Pagos
 * in production, the mock in development and tests). Amounts are always integer cents.
 *
 * Managed network: each store has its own reference with the provider and deposits its balance
 * there directly; Kadesh never holds the stores' money. Every call goes out from kadesh-back,
 * never from the front.
 */

export type ServiceProductType = "recharge" | "package" | "bill" | "gift_card";

/** Which of the store's two balances pays a product. */
export type ServiceBalanceKind = "recharges" | "services";

/** Bills and gift cards spend the services balance; top-ups and packages the other one. */
export function balanceKindOf(type: ServiceProductType): ServiceBalanceKind {
  return type === "bill" || type === "gift_card" ? "services" : "recharges";
}

/**
 * How a store signs in with the provider: each store is a user of its own, with its password (the
 * same of the provider's portal) and an API key made from that user's session. Decrypted only in
 * memory, for the call: never stored in a request log, never sent to the front, never printed.
 */
export type ProviderCredentials = { user: string; password: string; apiKey: string };

/**
 * The store as the provider knows it. `reference` is only the concept of its deposits: it is not
 * part of any call. The mock needs no credentials (null).
 */
export type ProviderStore = { reference: string; credentials: ProviderCredentials | null };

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
  /**
   * How the provider names it, when that is not the id and the price: some packages go with a
   * code instead of their amount. Never leaves the back.
   */
  sendAs?: ProviderProductCode;
};

/** `amount` null: the price itself is what the provider expects. */
export type ProviderProductCode = { carrier: string; amount: string | null };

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
  code: "insufficient_balance" | "invalid_reference" | "duplicate" | "rejected" | null;
  /** The provider's own number for the sale, besides the carrier's folio. */
  saleId?: string | null;
  /** What the customer redeems, on products that are a code (gift cards). */
  redeemCode?: string | null;
  /** The provider's date for the sale, as it wrote it. */
  providerDate?: string | null;
  /** The balance that paid it, after the sale. */
  balanceAfterCents?: number | null;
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

export type SellInput = {
  productId: string;
  type: ServiceProductType;
  sendAs: ProviderProductCode | null;
  reference: string;
  amountCents: number;
  externalId: string;
  /** Where the provider sends the receipt of bills and gift cards. */
  email: string | null;
};

export interface ServicePaymentProvider {
  readonly name: "mock" | "rnp";
  /**
   * Whether an operation can be asked about afterwards. Without it, one that got no answer is
   * settled by the store's owner or manager: nobody can tell for sure, so it is never sent again.
   */
  readonly supportsStatusQuery: boolean;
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

/** The operation never left for the provider (no connection): trying again is safe. */
export class ProviderNotSentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderNotSentError";
  }
}

/** The store cannot use the provider: credentials missing or refused. Nothing was sold. */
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
