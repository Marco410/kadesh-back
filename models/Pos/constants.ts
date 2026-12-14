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
} as const;

export const POS_STOCK_MOVEMENT_TYPE_OPTIONS = [
  { label: "Venta", value: POS_STOCK_MOVEMENT_TYPE.SALE },
  { label: "Cancelación de venta", value: POS_STOCK_MOVEMENT_TYPE.CANCELLATION },
  { label: "Ajuste", value: POS_STOCK_MOVEMENT_TYPE.ADJUSTMENT },
  { label: "Existencia inicial", value: POS_STOCK_MOVEMENT_TYPE.INITIAL },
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
} as const;

export type PosPaymentMethod = (typeof POS_PAYMENT_METHOD)[keyof typeof POS_PAYMENT_METHOD];

export const POS_PAYMENT_METHOD_OPTIONS = [
  { label: "Efectivo", value: POS_PAYMENT_METHOD.CASH },
  { label: "Tarjeta", value: POS_PAYMENT_METHOD.CARD },
  { label: "Transferencia", value: POS_PAYMENT_METHOD.TRANSFER },
];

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
