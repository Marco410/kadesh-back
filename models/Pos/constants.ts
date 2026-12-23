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
  /** Stock that came back with a return (devolución) the cashier put back on the shelf. */
  RETURN: "return",
} as const;

export const POS_STOCK_MOVEMENT_TYPE_OPTIONS = [
  { label: "Venta", value: POS_STOCK_MOVEMENT_TYPE.SALE },
  { label: "Cancelación de venta", value: POS_STOCK_MOVEMENT_TYPE.CANCELLATION },
  { label: "Ajuste", value: POS_STOCK_MOVEMENT_TYPE.ADJUSTMENT },
  { label: "Existencia inicial", value: POS_STOCK_MOVEMENT_TYPE.INITIAL },
  { label: "Compra", value: POS_STOCK_MOVEMENT_TYPE.PURCHASE },
  { label: "Devolución", value: POS_STOCK_MOVEMENT_TYPE.RETURN },
];

/** Why stock was adjusted by hand. */
export const POS_ADJUSTMENT_REASONS = ["count", "waste", "theft", "damage", "found", "purchase", "initial", "other"] as const;
export type PosAdjustmentReason = (typeof POS_ADJUSTMENT_REASONS)[number];

/** As the owner reads them in Actividad. The front has the same words in `ADJUST_REASONS`. */
export const POS_ADJUSTMENT_REASON_LABELS: Record<PosAdjustmentReason, string> = {
  count: "conteo",
  waste: "merma",
  theft: "robo",
  damage: "daño",
  found: "encontrado",
  purchase: "compra",
  initial: "inventario inicial",
  other: "otro motivo",
};

/** These only put stock in. */
export const POS_INCOMING_REASONS: readonly string[] = ["found", "purchase", "initial"];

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
  /** Products of a credit sale came back: what they cost leaves the balance. */
  RETURN: "return",
} as const;

export const POS_CUSTOMER_MOVEMENT_TYPE_OPTIONS = [
  { label: "Venta a crédito", value: POS_CUSTOMER_MOVEMENT_TYPE.SALE },
  { label: "Abono", value: POS_CUSTOMER_MOVEMENT_TYPE.PAYMENT },
  { label: "Cancelación", value: POS_CUSTOMER_MOVEMENT_TYPE.CANCELLATION },
  { label: "Ajuste", value: POS_CUSTOMER_MOVEMENT_TYPE.ADJUSTMENT },
  { label: "Devolución", value: POS_CUSTOMER_MOVEMENT_TYPE.RETURN },
];

/** Highest credit limit and single abono or adjustment: $1,000,000. */
export const POS_CUSTOMER_MAX_CENTS = 100_000_000;

/** Quantities are stored as integer thousandths: 1 piece = 1000, 0.250 kg = 250. */
export const POS_QTY_SCALE = 1000;

/** Default VAT rate, in basis points (1600 = 16 %). Prices always include taxes. */
export const POS_DEFAULT_TAX_BPS = 1600;

/**
 * How a business handles VAT (Configuración → Impuestos). Prices always include taxes.
 * - itemized: charges VAT and the ticket shows it (IVA and IEPS apart);
 * - included: charges VAT but the ticket does not break it down (common in RESICO);
 * - none: does not charge VAT: every line is sold at 0 % and the ticket shows no taxes.
 */
export const POS_VAT_MODE = { ITEMIZED: "itemized", INCLUDED: "included", NONE: "none" } as const;
export type PosVatMode = (typeof POS_VAT_MODE)[keyof typeof POS_VAT_MODE];
export const POS_VAT_MODE_OPTIONS = [
  { label: "Cobra IVA y lo desglosa", value: POS_VAT_MODE.ITEMIZED },
  { label: "Cobra IVA sin desglosarlo", value: POS_VAT_MODE.INCLUDED },
  { label: "No cobra IVA", value: POS_VAT_MODE.NONE },
];
/** Rates a business can pick for its new products: 16 % general, 8 % border region. */
export const POS_VAT_DEFAULT_RATES = [1600, 800] as const;
/** Rates a product can carry (plus «exento», a flag apart from 0 %). */
export const POS_VAT_RATES = [1600, 800, 0] as const;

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
/** A day cap on top: with 4-digit PINs, 20 every 5 min would let someone try them all in ~2 days. */
export const POS_PIN_ATTEMPTS_PER_COMPANY_DAY = { limit: 100, windowMs: 24 * 3600_000 };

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

/* ---------- The business's look: logo, color and ticket ---------- */

/** Largest logo the back accepts (the panel shrinks it to 512 px first). */
export const POS_BUSINESS_LOGO_MAX_BYTES = 1024 * 1024;

/* ---------- Kadesh AI in the POS: credits and photo scans ---------- */

/** AI credits Kadesh POS includes every month with the Pro plan; each tier has its own (below). */
export const POS_AI_MONTHLY_CREDITS = 100;
/** AI credits of the whole free trial, whatever plan is chosen during it. */
export const POS_AI_TRIAL_CREDITS = 100;
/** Flat price of reading one photo. Not charged when the AI fails or reads nothing. */
export const POS_AI_SCAN_CREDITS = 10;
/** Photos a business can read per day, on top of the platform's AI limits. */
export const POS_AI_SCANS_PER_DAY = 40;
/** Photo reading runs on this model (Kadesh's key); every other AI feature keeps the platform default. */
export const POS_AI_SCAN_MODEL = "claude-opus-5-5";
/**
 * Attempts, counted before calling the AI (failed and empty readings cost tokens too): one at a
 * time per business, 5 a minute and 60 a day.
 */
export const POS_AI_SCAN_ATTEMPTS_PER_MINUTE = { limit: 5, windowMs: 60_000 };
export const POS_AI_SCAN_ATTEMPTS_PER_DAY = { limit: 60, windowMs: 24 * 3600_000 };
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

/* ---------- Plans: one system, three sizes ---------- */

/**
 * Every plan has every feature; they differ in size. `null` = no limit. A trial without a chosen
 * plan gets `business` (the owner tries everything); a plan row without a tier counts as `pro`
 * (the only plan before tiers existed). Limits count active rows of the whole business.
 */
export const POS_TIER = { BASIC: "basic", PRO: "pro", BUSINESS: "business" } as const;
export type PosTier = (typeof POS_TIER)[keyof typeof POS_TIER];

export const POS_TIER_OPTIONS = [
  { label: "Básico", value: POS_TIER.BASIC },
  { label: "Pro", value: POS_TIER.PRO },
  { label: "Negocio", value: POS_TIER.BUSINESS },
];

export const POS_TIER_LIMITS: Record<PosTier, { label: string; branches: number | null; registers: number | null; staff: number | null; aiCredits: number }> = {
  basic: { label: "Básico", branches: 1, registers: 1, staff: 3, aiCredits: 40 },
  pro: { label: "Pro", branches: 1, registers: null, staff: null, aiCredits: POS_AI_MONTHLY_CREDITS },
  business: { label: "Negocio", branches: null, registers: null, staff: null, aiCredits: 300 },
};

/** Register quick keys: products pinned per branch, and how many tiles the register shows in all. */
export const POS_QUICK_KEYS_MAX = 24;
/** Best sellers that fill the quick keys: sales of the last N days, kept this long in memory. */
export const POS_QUICK_KEYS_TOP_DAYS = 30;
export const POS_QUICK_KEYS_TOP_TTL_MS = 10 * 60 * 1000;

/** Header with the random id each browser makes up for itself (PosDevice.key). */
export const POS_DEVICE_HEADER = "x-pos-device";
/** A device's "last seen" moves at most this often when the app opens. */
export const POS_DEVICE_TOUCH_MS = 10 * 60 * 1000;
/** Signed-out device keys are kept in memory this long per company (one query per minute at most). */
export const POS_DEVICE_REVOKED_TTL_MS = 60 * 1000;
/** Activity the owner sees, kept this many days (`pnpm pos:prune-activity`). */
export const POS_ACTIVITY_RETENTION_DAYS = 180;
export const POS_ACTIVITY_MAX_TAKE = 50;

/** Filters of "Actividad" in the panel. */
export const POS_ACTIVITY_CATEGORY = {
  ACCESS: "access",
  CASH: "cash",
  SALES: "sales",
  CATALOG: "catalog",
  CUSTOMERS: "customers",
  SETTINGS: "settings",
} as const;
export type PosActivityCategory = (typeof POS_ACTIVITY_CATEGORY)[keyof typeof POS_ACTIVITY_CATEGORY];

/** Every action the activity log records, with its category. New ones need no migration. */
export const POS_ACTIVITY = {
  // Access
  LOGIN: { key: "auth.login", category: POS_ACTIVITY_CATEGORY.ACCESS },
  LOGIN_FAILED: { key: "auth.login_failed", category: POS_ACTIVITY_CATEGORY.ACCESS },
  PIN_UNLOCK: { key: "auth.pin_unlock", category: POS_ACTIVITY_CATEGORY.ACCESS },
  PIN_FAILED: { key: "auth.pin_failed", category: POS_ACTIVITY_CATEGORY.ACCESS },
  SUPERVISOR_DENIED: { key: "auth.supervisor_denied", category: POS_ACTIVITY_CATEGORY.ACCESS },
  DEVICE_RENAMED: { key: "device.renamed", category: POS_ACTIVITY_CATEGORY.ACCESS },
  DEVICE_SIGNED_OUT: { key: "device.signed_out", category: POS_ACTIVITY_CATEGORY.ACCESS },
  // Shifts and cash
  SHIFT_OPENED: { key: "shift.opened", category: POS_ACTIVITY_CATEGORY.CASH },
  SHIFT_CLOSED: { key: "shift.closed", category: POS_ACTIVITY_CATEGORY.CASH },
  CASH_MOVED: { key: "cash.moved", category: POS_ACTIVITY_CATEGORY.CASH },
  // Sales
  SALE_CANCELLED: { key: "sale.cancelled", category: POS_ACTIVITY_CATEGORY.SALES },
  SALE_RETURNED: { key: "sale.returned", category: POS_ACTIVITY_CATEGORY.SALES },
  CARD_CHARGE_REVIEW: { key: "card.charge_review", category: POS_ACTIVITY_CATEGORY.SALES },
  DISCOUNT_AUTHORIZED: { key: "sale.discount_authorized", category: POS_ACTIVITY_CATEGORY.SALES },
  CREDIT_AUTHORIZED: { key: "sale.credit_authorized", category: POS_ACTIVITY_CATEGORY.SALES },
  // Catalog and stock
  PRODUCT_CREATED: { key: "product.created", category: POS_ACTIVITY_CATEGORY.CATALOG },
  PRODUCT_UPDATED: { key: "product.updated", category: POS_ACTIVITY_CATEGORY.CATALOG },
  PRICE_CHANGED: { key: "product.price_changed", category: POS_ACTIVITY_CATEGORY.CATALOG },
  PRODUCTS_IMPORTED: { key: "product.imported", category: POS_ACTIVITY_CATEGORY.CATALOG },
  STOCK_ADJUSTED: { key: "stock.adjusted", category: POS_ACTIVITY_CATEGORY.CATALOG },
  AI_SCAN_APPLIED: { key: "stock.ai_scan_applied", category: POS_ACTIVITY_CATEGORY.CATALOG },
  // Customers
  CUSTOMER_SAVED: { key: "customer.saved", category: POS_ACTIVITY_CATEGORY.CUSTOMERS },
  CUSTOMER_PAYMENT: { key: "customer.payment", category: POS_ACTIVITY_CATEGORY.CUSTOMERS },
  CUSTOMER_BALANCE_ADJUSTED: { key: "customer.balance_adjusted", category: POS_ACTIVITY_CATEGORY.CUSTOMERS },
  LOYALTY_ADJUSTED: { key: "loyalty.adjusted", category: POS_ACTIVITY_CATEGORY.CUSTOMERS },
  // Services and top-ups (RNP)
  SERVICE_PAYMENT_REVIEW: { key: "services.payment_review", category: POS_ACTIVITY_CATEGORY.CASH },
  SERVICE_PAYMENT_RESOLVED: { key: "services.payment_resolved", category: POS_ACTIVITY_CATEGORY.CASH },
  SERVICES_REQUESTED: { key: "services.requested", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  SERVICE_SETTINGS_CHANGED: { key: "services.settings_changed", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  // Card terminal (Mercado Pago)
  CARD_ACCOUNT_CONNECTED: { key: "card.account_connected", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  CARD_ACCOUNT_DISCONNECTED: { key: "card.account_disconnected", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  CARD_TERMINAL_CHANGED: { key: "card.terminal_changed", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  // Staff and settings
  STAFF_CHANGED: { key: "staff.changed", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  PIN_SET: { key: "staff.pin_set", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  ROLE_CHANGED: { key: "role.changed", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  BRANCH_CHANGED: { key: "branch.changed", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  REGISTER_CHANGED: { key: "register.changed", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  BUSINESS_CHANGED: { key: "business.changed", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  PAYMENT_METHODS_CHANGED: { key: "payment_methods.changed", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  TAXES_CHANGED: { key: "taxes.changed", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  LOYALTY_PROGRAM_CHANGED: { key: "loyalty.program_changed", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  PLAN_CHANGED: { key: "billing.plan_changed", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  CREDITS_PURCHASED: { key: "billing.credits_purchased", category: POS_ACTIVITY_CATEGORY.SETTINGS },
  /** Kadesh's team changed the access by hand in Operaciones (extend trial, pause, activate, cancel). */
  ACCESS_CHANGED: { key: "billing.access_changed", category: POS_ACTIVITY_CATEGORY.SETTINGS },
} as const;
export type PosActivityAction = (typeof POS_ACTIVITY)[keyof typeof POS_ACTIVITY];

/* ---------- Services and top-ups (Red Nacional de Pagos, managed network) ---------- */

/**
 * What a store sells through the provider. Top-ups and packages are paid from the store's top-up
 * balance; bills and gift cards from its services balance.
 */
export const POS_SERVICE_TYPE = {
  RECHARGE: "recharge",
  PACKAGE: "package",
  BILL: "bill",
  GIFT_CARD: "gift_card",
} as const;
export type PosServiceType = (typeof POS_SERVICE_TYPE)[keyof typeof POS_SERVICE_TYPE];

export const POS_SERVICE_TYPE_OPTIONS = [
  { label: "Recarga", value: POS_SERVICE_TYPE.RECHARGE },
  { label: "Paquete", value: POS_SERVICE_TYPE.PACKAGE },
  { label: "Pago de servicio", value: POS_SERVICE_TYPE.BILL },
  { label: "Tarjeta de regalo", value: POS_SERVICE_TYPE.GIFT_CARD },
];

export const POS_SERVICE_STATUS = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
  /** Timeout or network error: never retried; its status is asked to the provider. */
  UNCONFIRMED: "unconfirmed",
} as const;
export type PosServiceStatus = (typeof POS_SERVICE_STATUS)[keyof typeof POS_SERVICE_STATUS];

export const POS_SERVICE_STATUS_OPTIONS = [
  { label: "Pendiente", value: POS_SERVICE_STATUS.PENDING },
  { label: "Aprobado", value: POS_SERVICE_STATUS.APPROVED },
  { label: "Rechazado", value: POS_SERVICE_STATUS.REJECTED },
  { label: "Por confirmar", value: POS_SERVICE_STATUS.UNCONFIRMED },
];

/** What the provider charges the store for each bill payment (it comes out of the services balance). */
export const POS_SERVICE_BILL_PROVIDER_COST_CENTS = 700;
/** The store's commission on top-ups: a percentage below 7 %, in basis points. */
export const POS_SERVICE_MAX_COMMISSION_BPS = 699;
/** The fee a store may charge for a bill payment, at most. */
export const POS_SERVICE_MAX_FEE_CENTS = 10_000;
/** Largest single operation. */
export const POS_SERVICE_MAX_AMOUNT_CENTS = 2_000_000;
/** The register waits this long for the provider in one request; then it shows "pago en proceso". */
export const POS_SERVICE_REGISTER_WAIT_MS = 12_000;
/** The back keeps waiting for that same call this long: RNP may take up to 90 s to say how it ended. */
export const POS_SERVICE_SELL_TIMEOUT_MS = 90_000;
/** A `pending` older than this lost its call (the process restarted). Longer than any call can last. */
export const POS_SERVICE_INTERRUPTED_AFTER_MS = 120_000;
/** RNP refuses the same number again within this time, whatever the amount or the product. */
export const POS_SERVICE_REPEAT_WINDOW_MS = 5 * 60_000;
export const POS_SERVICE_STATUS_TIMEOUT_MS = 3_000;
/** When an unconfirmed operation is asked again, counted from the previous check (seconds). */
export const POS_SERVICE_CHECK_SCHEDULE_S = [30, 30, 60, 120, 180];
export const POS_SERVICE_CHECK_EVERY_S = 300;
/** With a provider that can be asked about an operation: after this long without an answer, manual review. */
export const POS_SERVICE_REVIEW_AFTER_MS = 30 * 60_000;
/** Operations asked about per read of the register, the cut or the report (each is one provider call). */
export const POS_SERVICE_RECONCILE_TAKE = 10;
/** The provider's catalog is the same for every store: kept this long in memory. */
export const POS_SERVICE_CATALOG_TTL_MS = 60 * 60_000;
/** Rows of the operations report per page, and of one Excel export. */
export const POS_SERVICE_PAGE_TAKE = 50;
export const POS_SERVICE_EXPORT_MAX_ROWS = 5000;
/** Debt lookups and sales per register (a script cannot drain a balance or hammer the provider). */
/** Requests to turn services on, per business (the first one and its corrections). */
export const POS_SERVICE_REQUEST_ATTEMPTS = { limit: 5, windowMs: 10 * 60_000 };
export const POS_SERVICE_ATTEMPTS_PER_MINUTE = { limit: 20, windowMs: 60_000 };

/* ---------- Card payments through a connected terminal (Mercado Pago Point) ---------- */

/** Who processed a card payment. Empty on a payment typed by hand (another terminal). */
export const POS_CARD_PROVIDER = { MERCADOPAGO: "mercadopago" } as const;
export type PosCardProvider = (typeof POS_CARD_PROVIDER)[keyof typeof POS_CARD_PROVIDER];

export const POS_CARD_PROVIDER_OPTIONS = [{ label: "Mercado Pago", value: POS_CARD_PROVIDER.MERCADOPAGO }];

export const POS_CARD_ACCOUNT_STATUS = {
  CONNECTED: "connected",
  /** The owner disconnected it, or Mercado Pago stopped accepting its token: connect again. */
  DISCONNECTED: "disconnected",
} as const;

export const POS_CARD_ACCOUNT_STATUS_OPTIONS = [
  { label: "Conectada", value: POS_CARD_ACCOUNT_STATUS.CONNECTED },
  { label: "Desconectada", value: POS_CARD_ACCOUNT_STATUS.DISCONNECTED },
];

/**
 * A charge sent to a terminal. Only `paid` has a sale. `approved` is a moment: the terminal
 * charged and the sale is being saved (if saving fails, every read tries again: the money is
 * never left without its sale).
 */
export const POS_CARD_CHARGE_STATUS = {
  /** Saved before calling the provider; the order may or may not exist yet. */
  PENDING: "pending",
  /** The order is at the terminal (created or at_terminal). */
  WAITING: "waiting",
  APPROVED: "approved",
  PAID: "paid",
  REJECTED: "rejected",
  CANCELED: "canceled",
  EXPIRED: "expired",
  /** The provider refused to create the order (nothing was charged). */
  ERROR: "error",
  /** Something that needs a person: an order that was refunded before its sale existed, a sale that could not be saved. */
  REVIEW: "review",
} as const;
export type PosCardChargeStatus = (typeof POS_CARD_CHARGE_STATUS)[keyof typeof POS_CARD_CHARGE_STATUS];

export const POS_CARD_CHARGE_STATUS_OPTIONS = [
  { label: "Enviando", value: POS_CARD_CHARGE_STATUS.PENDING },
  { label: "En la terminal", value: POS_CARD_CHARGE_STATUS.WAITING },
  { label: "Aprobado", value: POS_CARD_CHARGE_STATUS.APPROVED },
  { label: "Pagado", value: POS_CARD_CHARGE_STATUS.PAID },
  { label: "Rechazado", value: POS_CARD_CHARGE_STATUS.REJECTED },
  { label: "Cancelado", value: POS_CARD_CHARGE_STATUS.CANCELED },
  { label: "Expirado", value: POS_CARD_CHARGE_STATUS.EXPIRED },
  { label: "No se envió", value: POS_CARD_CHARGE_STATUS.ERROR },
  { label: "Por revisar", value: POS_CARD_CHARGE_STATUS.REVIEW },
];

/** Still open: a register has at most one, and the shift cannot close with one. */
export const POS_CARD_CHARGE_OPEN: readonly string[] = [
  POS_CARD_CHARGE_STATUS.PENDING,
  POS_CARD_CHARGE_STATUS.WAITING,
  POS_CARD_CHARGE_STATUS.APPROVED,
];

/** How long the terminal shows the charge before it expires (ISO 8601, PT30S to PT3H). */
export const POS_CARD_ORDER_EXPIRATION = "PT2M";
export const POS_CARD_ORDER_EXPIRATION_MS = 2 * 60_000;
/**
 * The register asks every few seconds while "Cobra en la terminal" is open; the back answers from
 * the database and only asks the provider when the webhook has been quiet this long.
 */
export const POS_CARD_CHECK_STALE_MS = 10_000;
/** Each call to the provider waits at most this long. */
export const POS_CARD_HTTP_TIMEOUT_MS = 10_000;
/** Access tokens last 180 days; they are renewed when fewer than this many remain. */
export const POS_CARD_TOKEN_REFRESH_BEFORE_MS = 15 * 24 * 3600_000;
/** The "Conectar" link is good for this long. */
export const POS_CARD_OAUTH_STATE_TTL_MS = 15 * 60_000;
/** Saving the sale of an approved charge is tried this many times before going to review. */
export const POS_CARD_FINALIZE_MAX_ATTEMPTS = 5;
/** Card charges report: rows per page and per Excel export. */
export const POS_CARD_PAGE_TAKE = 50;
export const POS_CARD_EXPORT_MAX_ROWS = 5000;
/** Largest single card charge (Mercado Pago Point allows more; a store at the counter does not need it). */
export const POS_CARD_MAX_AMOUNT_CENTS = 10_000_000;
/** Charge starts per register (a script cannot flood the terminal or the provider). */
export const POS_CARD_ATTEMPTS_PER_MINUTE = { limit: 10, windowMs: 60_000 };

/* ---------- Returns (devoluciones) ---------- */

/** Where the money of a return goes. */
export const POS_RETURN_REFUND_METHOD = {
  /** Out of this register's drawer: lowers the expected cash of the shift. */
  CASH: "cash",
  /** Back to the card through the provider (only for a sale charged on a connected terminal). */
  CARD: "card",
  /** Card or transfer returned outside the POS (another terminal, the bank app). */
  OTHER: "other",
  /** Lowers what the customer owes (only for a sale with fiado). */
  CREDIT: "credit",
} as const;
export type PosReturnRefundMethod = (typeof POS_RETURN_REFUND_METHOD)[keyof typeof POS_RETURN_REFUND_METHOD];

export const POS_RETURN_REFUND_METHOD_OPTIONS = [
  { label: "Efectivo", value: POS_RETURN_REFUND_METHOD.CASH },
  { label: "Tarjeta (terminal conectada)", value: POS_RETURN_REFUND_METHOD.CARD },
  { label: "Otra forma (fuera del POS)", value: POS_RETURN_REFUND_METHOD.OTHER },
  { label: "Saldo del cliente", value: POS_RETURN_REFUND_METHOD.CREDIT },
];

export const POS_RETURN_STATUS = {
  DONE: "done",
  /** Card refund sent; Mercado Pago confirms it in a moment. */
  REFUND_PENDING: "refund_pending",
  /** Mercado Pago refused the refund: the return was undone (stock and quantities back). */
  FAILED: "failed",
} as const;

export const POS_RETURN_STATUS_OPTIONS = [
  { label: "Hecha", value: POS_RETURN_STATUS.DONE },
  { label: "Reembolso en proceso", value: POS_RETURN_STATUS.REFUND_PENDING },
  { label: "Reembolso rechazado", value: POS_RETURN_STATUS.FAILED },
];

/** Card refunds: Mercado Pago accepts them up to 90 days after the charge. */
export const POS_CARD_REFUND_MAX_DAYS = 90;
