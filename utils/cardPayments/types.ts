/**
 * What the POS needs from a card terminal provider. Mercado Pago Point (mercadoPago.ts) and a mock
 * for development and tests (mockProvider.ts) implement it. Amounts are cents everywhere in the
 * POS; only the provider adapters turn them into the provider's format.
 */

/** OAuth tokens of a store's account. */
export type CardTokens = {
  accessToken: string;
  refreshToken: string | null;
  /** Seconds the access token lasts. */
  expiresIn: number;
  providerUserId: string;
  scope: string | null;
  liveMode: boolean;
};

export type CreateOrderInput = {
  /** One per press of "Cobrar": the provider answers a retry with the same order. */
  idempotencyKey: string;
  /** Our charge id: the order carries it, so a lost answer is found again from the webhook. */
  externalReference: string;
  terminalId: string;
  amountCents: number;
  description: string;
  /** ISO 8601 duration. */
  expiration: string;
};

/** The order as the provider says it is now. */
export type OrderSnapshot = {
  orderId: string;
  externalReference: string | null;
  /** Provider's status of the order: created, at_terminal, processed, failed, canceled, expired, refunded, action_required. */
  status: string;
  statusDetail: string | null;
  amountCents: number | null;
  payment: {
    id: string;
    status: string | null;
    statusDetail: string | null;
    last4: string | null;
    brand: string | null;
    type: string | null;
    installments: number | null;
    authorizationCode: string | null;
  } | null;
  refundedCents: number;
  refunds: Array<{ id: string; status: string | null; amountCents: number }>;
  raw: unknown;
};

export type TerminalInfo = {
  id: string;
  posId: string | null;
  storeId: string | null;
  externalPosId: string | null;
  /** PDV (integrated), STANDALONE, SELF_SERVICE or UNDEFINED. */
  operatingMode: string | null;
};

export type RefundInput = {
  idempotencyKey: string;
  orderId: string;
  /** Null: the whole order. */
  partial: { paymentId: string; amountCents: number } | null;
};

export type RefundResult = { refundId: string | null; status: string | null; raw: unknown };

/**
 * A call that failed. `definitive`: the provider answered and nothing happened (an order that was
 * not created, a refund that was refused). Otherwise (timeout, 5xx, network) the outcome is
 * unknown and must be asked again, never assumed.
 */
export class CardProviderError extends Error {
  constructor(
    message: string,
    readonly definitive: boolean,
    readonly code: string | null = null,
    readonly httpStatus: number | null = null,
    readonly raw: unknown = null,
  ) {
    super(message);
    this.name = "CardProviderError";
  }
}

export interface CardProvider {
  readonly key: string;
  /** The link where the owner allows Kadesh to charge on their account. */
  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string;
  exchangeCode(input: { code: string; codeVerifier: string; redirectUri: string }): Promise<CardTokens>;
  refreshTokens(refreshToken: string): Promise<CardTokens>;
  /** The account's e-mail or nickname, for the panel. Never fails the connection. */
  accountLabel(accessToken: string): Promise<string | null>;

  createOrder(accessToken: string, input: CreateOrderInput): Promise<OrderSnapshot>;
  getOrder(accessToken: string, orderId: string): Promise<OrderSnapshot>;
  /** `accepted`: canceled now (created) or the terminal was asked to cancel (at_terminal). */
  cancelOrder(accessToken: string, orderId: string, input: { idempotencyKey: string; atTerminal: boolean }): Promise<{ accepted: boolean; snapshot: OrderSnapshot | null }>;
  refundOrder(accessToken: string, input: RefundInput): Promise<RefundResult>;

  listTerminals(accessToken: string): Promise<TerminalInfo[]>;
  setTerminalIntegrated(accessToken: string, terminalId: string): Promise<void>;

  /** Sandbox only: move a test order as if the terminal did it. */
  simulate?(accessToken: string, orderId: string, status: string): Promise<void>;
}
