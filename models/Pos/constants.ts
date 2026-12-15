/**
 * Kadesh POS: every enum and limit lives here. See README.md for the rules behind them.
 * Changing a limit needs no migration.
 */

export const POS_PRODUCT_TYPE = {
  PIECE: "piece",
  BULK: "bulk",
  SERVICE: "service",
} as const;

export const POS_PRODUCT_TYPE_OPTIONS = [
  { label: "Pieza", value: POS_PRODUCT_TYPE.PIECE },
  { label: "Granel (kg, litro, metro)", value: POS_PRODUCT_TYPE.BULK },
  { label: "Servicio (sin existencia)", value: POS_PRODUCT_TYPE.SERVICE },
];

export const POS_UNIT_OPTIONS = [
  { label: "Pieza", value: "pz" },
  { label: "Kilogramo", value: "kg" },
  { label: "Gramo", value: "g" },
  { label: "Litro", value: "l" },
  { label: "Metro", value: "m" },
  { label: "Caja", value: "caja" },
  { label: "Paquete", value: "paq" },
  { label: "Servicio", value: "serv" },
];

export const POS_STOCK_MOVEMENT_TYPE = {
  SALE: "sale",
  CANCELLATION: "cancellation",
  ADJUSTMENT: "adjustment",
  INITIAL: "initial",
  /** Stock that came in from a supplier (a purchase receipt). */
  PURCHASE: "purchase",
} as const;

export const POS_STOCK_MOVEMENT_TYPE_OPTIONS = [
  { label: "Venta", value: POS_STOCK_MOVEMENT_TYPE.SALE },
  { label: "Cancelación de venta", value: POS_STOCK_MOVEMENT_TYPE.CANCELLATION },
  { label: "Ajuste", value: POS_STOCK_MOVEMENT_TYPE.ADJUSTMENT },
  { label: "Existencia inicial", value: POS_STOCK_MOVEMENT_TYPE.INITIAL },
  { label: "Compra", value: POS_STOCK_MOVEMENT_TYPE.PURCHASE },
];

/** Why stock was adjusted by hand. */
export const POS_ADJUSTMENT_REASONS = ["count", "waste", "theft", "damage", "found", "other"] as const;

export const POS_SHIFT_STATUS = { OPEN: "open", CLOSED: "closed" } as const;

export const POS_SHIFT_STATUS_OPTIONS = [
  { label: "Abierto", value: POS_SHIFT_STATUS.OPEN },
  { label: "Cerrado", value: POS_SHIFT_STATUS.CLOSED },
];

export const POS_CASH_MOVEMENT_TYPE = { IN: "in", OUT: "out" } as const;

export const POS_CASH_MOVEMENT_TYPE_OPTIONS = [
  { label: "Entrada", value: POS_CASH_MOVEMENT_TYPE.IN },
  { label: "Salida", value: POS_CASH_MOVEMENT_TYPE.OUT },
];

export const POS_SALE_STATUS = { PAID: "paid", CANCELLED: "cancelled" } as const;

export const POS_SALE_STATUS_OPTIONS = [
  { label: "Pagada", value: POS_SALE_STATUS.PAID },
  { label: "Cancelada", value: POS_SALE_STATUS.CANCELLED },
];

export const POS_PAYMENT_METHOD = {
  CASH: "cash",
  CARD: "card",
  TRANSFER: "transfer",
  /** On the customer's account (fiado): needs a customer; adds to what they owe. */
  CREDIT: "credit",
} as const;

export type PosPaymentMethod = (typeof POS_PAYMENT_METHOD)[keyof typeof POS_PAYMENT_METHOD];

export const POS_PAYMENT_METHOD_OPTIONS = [
  { label: "Efectivo", value: POS_PAYMENT_METHOD.CASH },
  { label: "Tarjeta", value: POS_PAYMENT_METHOD.CARD },
  { label: "Transferencia", value: POS_PAYMENT_METHOD.TRANSFER },
  { label: "Fiado", value: POS_PAYMENT_METHOD.CREDIT },
];

/** How a customer pays back what they owe (an abono): never on credit. */
export const POS_CUSTOMER_PAYMENT_METHODS = [POS_PAYMENT_METHOD.CASH, POS_PAYMENT_METHOD.CARD, POS_PAYMENT_METHOD.TRANSFER] as const;

/** Rows of a customer's account. `amountCents` is signed: positive adds to what they owe. */
export const POS_CUSTOMER_MOVEMENT_TYPE = {
  /** A sale (or part of it) on credit. */
  SALE: "sale",
  /** An abono: the customer paid part of what they owe. */
  PAYMENT: "payment",
  /** A credit sale was cancelled: its charge goes back. */
  CANCELLATION: "cancellation",
  /** Set by hand in the panel, with a note: the balance carried over from a notebook, a fix. */
  ADJUSTMENT: "adjustment",
} as const;

export const POS_CUSTOMER_MOVEMENT_TYPE_OPTIONS = [
  { label: "Venta a crédito", value: POS_CUSTOMER_MOVEMENT_TYPE.SALE },
  { label: "Abono", value: POS_CUSTOMER_MOVEMENT_TYPE.PAYMENT },
  { label: "Cancelación", value: POS_CUSTOMER_MOVEMENT_TYPE.CANCELLATION },
  { label: "Ajuste", value: POS_CUSTOMER_MOVEMENT_TYPE.ADJUSTMENT },
];

/** Highest credit limit and single abono or adjustment: $1,000,000. */
export const POS_CUSTOMER_MAX_CENTS = 100_000_000;

/** Quantities are stored as integer thousandths: 1 piece = 1000, 0.250 kg = 250. */
export const POS_QTY_SCALE = 1000;

/** Default VAT rate, in basis points (1600 = 16 %). Prices always include taxes. */
export const POS_DEFAULT_TAX_BPS = 1600;

export const POS_DEFAULT_TIME_ZONE = "America/Mexico_City";

/** Rows per page in the generated API and in the custom queries. */
export const POS_MAX_TAKE = 100;
export const POS_ITEMS_MAX_TAKE = 200;
export const POS_SEARCH_MAX_TAKE = 20;

/** One sale: at most this many lines and payments. */
export const POS_CART_MAX_LINES = 100;
export const POS_MAX_PAYMENTS = 5;

/** One stock adjustment call / one import call. */
export const POS_ADJUST_MAX_LINES = 100;
export const POS_IMPORT_MAX_ROWS = 500;

/** Cashier token after a PIN unlock. */
export const POS_STAFF_TOKEN_TTL = "12h";
export const POS_STAFF_TOKEN_HEADER = "x-pos-staff";

/** PIN: 4 to 6 digits; wrong PINs are capped per register and per company. */
export const POS_PIN_PATTERN = /^\d{4,6}$/;
export const POS_PIN_ATTEMPTS_PER_REGISTER = { limit: 5, windowMs: 5 * 60_000 };
export const POS_PIN_ATTEMPTS_PER_COMPANY = { limit: 20, windowMs: 5 * 60_000 };

/** The POS app state of a company is kept in memory this long. */
export const POS_APP_STATE_CACHE_MS = 60_000;

export const POS_TRIAL_DAYS = 14;

/** Days the POS keeps selling after a renewal charge fails; then it turns read-only. */
export const POS_GRACE_DAYS = 7;

/** GraphQL error code for business-rule rejections (not logged as app errors). */
export const POS_RULE_ERROR_CODE = "POS_RULE";

/* ---------- Loyalty stamp cards ---------- */

/** What the customer gets when a card is full. */
export const POS_LOYALTY_REWARD_TYPE = {
  /** One piece of `PosLoyaltyProgram.rewardVariant`, free. */
  PRODUCT: "product",
  /** A percent off the whole sale. */
  PERCENT: "percent",
  /** A fixed amount off the sale. */
  AMOUNT: "amount",
} as const;

export const POS_LOYALTY_REWARD_TYPE_OPTIONS = [
  { label: "Producto gratis", value: POS_LOYALTY_REWARD_TYPE.PRODUCT },
  { label: "Descuento en %", value: POS_LOYALTY_REWARD_TYPE.PERCENT },
  { label: "Descuento en pesos", value: POS_LOYALTY_REWARD_TYPE.AMOUNT },
];

/** Rows of a card's kárdex. */
export const POS_LOYALTY_EVENT_TYPE = {
  /** A visit: one stamp. `rewardsDelta` 1 when it completed the card. */
  STAMP: "stamp",
  /** A reward used in a sale. */
  REDEEMED: "redeemed",
  /** A cancelled sale took back its stamp or gave back its reward. */
  VOID: "void",
  /** Set by hand in the panel, with a note. */
  ADJUSTMENT: "adjustment",
} as const;

export const POS_LOYALTY_EVENT_TYPE_OPTIONS = [
  { label: "Sello", value: POS_LOYALTY_EVENT_TYPE.STAMP },
  { label: "Premio canjeado", value: POS_LOYALTY_EVENT_TYPE.REDEEMED },
  { label: "Venta cancelada", value: POS_LOYALTY_EVENT_TYPE.VOID },
  { label: "Ajuste", value: POS_LOYALTY_EVENT_TYPE.ADJUSTMENT },
];

export const POS_LOYALTY_STAMPS_MIN = 3;
export const POS_LOYALTY_STAMPS_MAX = 30;
export const POS_LOYALTY_STAMPS_DEFAULT = 10;
/** Card serials start with this, so the register tells a card from a product barcode. */
export const POS_LOYALTY_SERIAL_PREFIX = "KL";
/** Self sign-up from the counter QR: per IP and per business. */
export const POS_LOYALTY_JOIN_PER_IP = { limit: 5, windowMs: 10 * 60 * 1000 };
export const POS_LOYALTY_JOIN_PER_COMPANY = { limit: 200, windowMs: 24 * 60 * 60 * 1000 };

/* ---------- Kadesh AI in the POS: credits and photo scans ---------- */

/** AI credits Kadesh POS includes every month (trial or paid); they expire with the month. */
export const POS_AI_MONTHLY_CREDITS = 50;
/** Flat price of reading one photo. Not charged when the AI fails or reads nothing. */
export const POS_AI_SCAN_CREDITS = 5;
/** Photos a business can read per day, on top of the platform's AI limits. */
export const POS_AI_SCANS_PER_DAY = 40;
/** Largest photo the back accepts (the front shrinks it to 1600 px first). */
export const POS_AI_SCAN_MAX_BYTES = 4 * 1024 * 1024;
/** Most lines one photo can propose and one apply can write. */
export const POS_AI_SCAN_MAX_LINES = 100;
/** Seconds the AI has to read a photo. */
export const POS_AI_SCAN_TIMEOUT_MS = 90_000;

export const POS_AI_SCAN_KIND = {
  /** A shelf: products to register and how many there are. */
  SHELF: "shelf",
  /** A supplier receipt: stock that came in, with its cost. */
  RECEIPT: "receipt",
} as const;

export const POS_AI_SCAN_KIND_OPTIONS = [
  { label: "Foto de estante", value: POS_AI_SCAN_KIND.SHELF },
  { label: "Ticket de compra", value: POS_AI_SCAN_KIND.RECEIPT },
];

export const POS_AI_SCAN_STATUS = {
  REVIEW: "review",
  APPLIED: "applied",
  DISCARDED: "discarded",
} as const;

export const POS_AI_SCAN_STATUS_OPTIONS = [
  { label: "Por revisar", value: POS_AI_SCAN_STATUS.REVIEW },
  { label: "Aplicado", value: POS_AI_SCAN_STATUS.APPLIED },
  { label: "Descartado", value: POS_AI_SCAN_STATUS.DISCARDED },
];
