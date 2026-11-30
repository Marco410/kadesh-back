/**
 * Kadesh Pet store: every enum and limit lives here. See README.md for the rules behind them.
 * Changing a limit needs no migration.
 */

/** Where a product comes from. Internal: the public API only exposes `seller`. */
export const STORE_PRODUCT_SOURCE = {
  /** Kadesh's own product, shipped by Kadesh. */
  OWN: "own",
  /** Dropshipping: Kadesh charges, Dropi fulfills. Shown to shoppers as sold by Kadesh. */
  DROPI: "dropi",
  /** Affiliate link: the purchase happens on Mercado Libre. */
  MERCADO_LIBRE: "mercado_libre",
} as const;

export type StoreProductSource = (typeof STORE_PRODUCT_SOURCE)[keyof typeof STORE_PRODUCT_SOURCE];

export const STORE_PRODUCT_SOURCE_OPTIONS = [
  { label: "Propio", value: STORE_PRODUCT_SOURCE.OWN },
  { label: "Dropi", value: STORE_PRODUCT_SOURCE.DROPI },
  { label: "Mercado Libre (afiliado)", value: STORE_PRODUCT_SOURCE.MERCADO_LIBRE },
];

/** What shoppers see as the seller. Own and Dropi products are both "kadesh". */
export const STORE_SELLER = {
  KADESH: "kadesh",
  MERCADO_LIBRE: "mercado_libre",
} as const;

export type StoreSeller = (typeof STORE_SELLER)[keyof typeof STORE_SELLER];

export function storeSellerFor(source: string | null | undefined): StoreSeller {
  return source === STORE_PRODUCT_SOURCE.MERCADO_LIBRE ? STORE_SELLER.MERCADO_LIBRE : STORE_SELLER.KADESH;
}

/** The sources behind a public seller filter. */
export function storeSourcesForSeller(seller: string | null | undefined): StoreProductSource[] | null {
  if (seller === STORE_SELLER.KADESH) return [STORE_PRODUCT_SOURCE.OWN, STORE_PRODUCT_SOURCE.DROPI];
  if (seller === STORE_SELLER.MERCADO_LIBRE) return [STORE_PRODUCT_SOURCE.MERCADO_LIBRE];
  return null;
}

export const STORE_PRODUCT_STATUS = {
  DRAFT: "draft",
  /** The only status shoppers can see. */
  ACTIVE: "active",
  PAUSED: "paused",
  ARCHIVED: "archived",
} as const;

export type StoreProductStatus = (typeof STORE_PRODUCT_STATUS)[keyof typeof STORE_PRODUCT_STATUS];

export const STORE_PRODUCT_STATUS_OPTIONS = [
  { label: "Borrador", value: STORE_PRODUCT_STATUS.DRAFT },
  { label: "Activo", value: STORE_PRODUCT_STATUS.ACTIVE },
  { label: "Pausado", value: STORE_PRODUCT_STATUS.PAUSED },
  { label: "Archivado", value: STORE_PRODUCT_STATUS.ARCHIVED },
];

export const STORE_INVENTORY_POLICY = {
  /** Stock is counted; at zero the product shows as sold out. */
  TRACKED: "tracked",
  /** Sold without stock (made or ordered on demand): always available. */
  UNTRACKED: "untracked",
} as const;

export const STORE_INVENTORY_POLICY_OPTIONS = [
  { label: "Con stock contado", value: STORE_INVENTORY_POLICY.TRACKED },
  { label: "Sin stock (sobre pedido)", value: STORE_INVENTORY_POLICY.UNTRACKED },
];

export const STORE_REVIEW_STATUS = {
  PUBLISHED: "published",
  /** Hidden by an admin: it stops counting toward the product's stars. */
  HIDDEN: "hidden",
} as const;

export const STORE_REVIEW_STATUS_OPTIONS = [
  { label: "Publicada", value: STORE_REVIEW_STATUS.PUBLISHED },
  { label: "Oculta", value: STORE_REVIEW_STATUS.HIDDEN },
];

export const STORE_CURRENCY = "MXN";

/**
 * Added to the account's short descriptor (Stripe → Settings → Public details) on every store card
 * charge, so the bank shows «KADESH* TIENDA» and not the account-wide descriptor. Latin letters,
 * digits and spaces only; prefix + suffix must fit in 22 characters.
 */
export const STORE_STATEMENT_DESCRIPTOR_SUFFIX = "TIENDA";

export const STORE_CATALOG_DEFAULT_TAKE = 24;
export const STORE_CATALOG_MAX_TAKE = 48;
export const STORE_RELATED_TAKE = 8;
export const STORE_REVIEWS_DEFAULT_TAKE = 10;
export const STORE_REVIEWS_MAX_TAKE = 20;
export const STORE_ADMIN_MAX_TAKE = 100;

/** Saved products per person. */
export const STORE_WISHLIST_MAX = 500;

/**
 * Product page views (`recordStoreProductView`): the same person (or the same IP + browser without a
 * session) adds one view per product in this window, however many times they reload.
 */
export const STORE_PRODUCT_VIEW_DEDUPE_MS = 30 * 60 * 1000;

/** Below this many views the product page hides the number (a new product with «2 vistas» looks empty). Admin always sees it. */
export const STORE_PRODUCT_VIEWS_PUBLIC_MIN = 10;

/** Image URLs are signed for 1 h: this cache must stay well below that. */
export const STORE_FACETS_CACHE_MS = 10 * 60 * 1000;

/** With tracked stock at or below this, shoppers see how many are left. */
export const STORE_LOW_STOCK = 5;

export const STORE_SEARCH_MIN_LENGTH = 2;
export const STORE_SEARCH_MAX_LENGTH = 80;

export const STORE_REVIEW_TITLE_MAX = 120;
export const STORE_REVIEW_BODY_MAX = 2000;

/** Static routes under `/tienda/` that a product slug must not collide with. */
export const STORE_RESERVED_SLUGS = new Set([
  "carrito",
  "pagar",
  "pedidos",
  "deseos",
  "categoria",
  "marca",
  "buscar",
  "c",
  "m",
]);

// ─── Orders (phase 2) ───────────────────────────────────────────────────────────────────────

/** Life of the order as a whole. */
export const STORE_ORDER_STATUS = {
  OPEN: "open",
  /** Paid and every shipment delivered. */
  COMPLETED: "completed",
  CANCELLED: "cancelled",
} as const;

export const STORE_ORDER_STATUS_OPTIONS = [
  { label: "Abierto", value: STORE_ORDER_STATUS.OPEN },
  { label: "Completado", value: STORE_ORDER_STATUS.COMPLETED },
  { label: "Cancelado", value: STORE_ORDER_STATUS.CANCELLED },
];

export const STORE_PAYMENT_STATUS = {
  PENDING: "pending",
  /** Bank transfer with a proof uploaded, waiting for an admin. */
  IN_REVIEW: "in_review",
  PAID: "paid",
  FAILED: "failed",
  REFUNDED: "refunded",
} as const;

export const STORE_PAYMENT_STATUS_OPTIONS = [
  { label: "Pendiente", value: STORE_PAYMENT_STATUS.PENDING },
  { label: "Comprobante en revisión", value: STORE_PAYMENT_STATUS.IN_REVIEW },
  { label: "Pagado", value: STORE_PAYMENT_STATUS.PAID },
  { label: "Falló", value: STORE_PAYMENT_STATUS.FAILED },
  { label: "Reembolsado", value: STORE_PAYMENT_STATUS.REFUNDED },
];

export const STORE_FULFILLMENT_STATUS = {
  UNFULFILLED: "unfulfilled",
  /** Some shipments are on their way or delivered, not all. */
  PARTIAL: "partial",
  SHIPPED: "shipped",
  DELIVERED: "delivered",
  RETURNED: "returned",
} as const;

export const STORE_FULFILLMENT_STATUS_OPTIONS = [
  { label: "Por surtir", value: STORE_FULFILLMENT_STATUS.UNFULFILLED },
  { label: "Parcial", value: STORE_FULFILLMENT_STATUS.PARTIAL },
  { label: "Enviado", value: STORE_FULFILLMENT_STATUS.SHIPPED },
  { label: "Entregado", value: STORE_FULFILLMENT_STATUS.DELIVERED },
  { label: "Devuelto", value: STORE_FULFILLMENT_STATUS.RETURNED },
];

export const STORE_PAYMENT_METHOD = {
  CARD: "stripe_card",
  TRANSFER: "bank_transfer",
} as const;

export type StorePaymentMethod = (typeof STORE_PAYMENT_METHOD)[keyof typeof STORE_PAYMENT_METHOD];

export const STORE_PAYMENT_METHOD_OPTIONS = [
  { label: "Tarjeta (Stripe)", value: STORE_PAYMENT_METHOD.CARD },
  { label: "Transferencia", value: STORE_PAYMENT_METHOD.TRANSFER },
];

/** One attempt to pay an order (`StorePayment.status`). */
export const STORE_PAYMENT_ATTEMPT_STATUS = {
  PENDING: "pending",
  IN_REVIEW: "in_review",
  SUCCEEDED: "succeeded",
  FAILED: "failed",
  CANCELLED: "cancelled",
  REFUNDED: "refunded",
} as const;

export const STORE_PAYMENT_ATTEMPT_STATUS_OPTIONS = [
  { label: "Pendiente", value: STORE_PAYMENT_ATTEMPT_STATUS.PENDING },
  { label: "En revisión", value: STORE_PAYMENT_ATTEMPT_STATUS.IN_REVIEW },
  { label: "Pagado", value: STORE_PAYMENT_ATTEMPT_STATUS.SUCCEEDED },
  { label: "Falló", value: STORE_PAYMENT_ATTEMPT_STATUS.FAILED },
  { label: "Cancelado", value: STORE_PAYMENT_ATTEMPT_STATUS.CANCELLED },
  { label: "Reembolsado", value: STORE_PAYMENT_ATTEMPT_STATUS.REFUNDED },
];

export const STORE_SHIPMENT_PROVIDER = {
  /** Shipped by Kadesh. */
  OWN: "own",
  /** Fulfilled by Dropi. Never shown to shoppers. */
  DROPI: "dropi",
} as const;

export const STORE_SHIPMENT_PROVIDER_OPTIONS = [
  { label: "Kadesh", value: STORE_SHIPMENT_PROVIDER.OWN },
  { label: "Dropi", value: STORE_SHIPMENT_PROVIDER.DROPI },
];

export const STORE_SHIPMENT_STATUS = {
  /** Paid, nothing done yet (own products). */
  PENDING: "pending",
  /** Paid, waiting for an admin to send the order to Dropi. */
  PENDING_APPROVAL: "pending_approval",
  /** Sent to Dropi, no label yet. */
  REQUESTED: "requested",
  LABEL_CREATED: "label_created",
  IN_TRANSIT: "in_transit",
  DELIVERED: "delivered",
  /** Something went wrong on the way (address, lost, refused). */
  EXCEPTION: "exception",
  RETURNED: "returned",
  CANCELLED: "cancelled",
} as const;

export type StoreShipmentStatus = (typeof STORE_SHIPMENT_STATUS)[keyof typeof STORE_SHIPMENT_STATUS];

export const STORE_SHIPMENT_STATUS_OPTIONS = [
  { label: "Por preparar", value: STORE_SHIPMENT_STATUS.PENDING },
  { label: "Por aprobar", value: STORE_SHIPMENT_STATUS.PENDING_APPROVAL },
  { label: "Solicitado", value: STORE_SHIPMENT_STATUS.REQUESTED },
  { label: "Guía generada", value: STORE_SHIPMENT_STATUS.LABEL_CREATED },
  { label: "En camino", value: STORE_SHIPMENT_STATUS.IN_TRANSIT },
  { label: "Entregado", value: STORE_SHIPMENT_STATUS.DELIVERED },
  { label: "Incidencia", value: STORE_SHIPMENT_STATUS.EXCEPTION },
  { label: "Devuelto", value: STORE_SHIPMENT_STATUS.RETURNED },
  { label: "Cancelado", value: STORE_SHIPMENT_STATUS.CANCELLED },
];

const SHIPMENT_FLOW: Record<StoreShipmentStatus, readonly StoreShipmentStatus[]> = {
  pending: ["label_created", "in_transit", "delivered", "exception", "cancelled"],
  // Until the Dropi integration is live an admin moves these by hand, like own shipments.
  pending_approval: ["requested", "label_created", "in_transit", "delivered", "exception", "cancelled"],
  requested: ["label_created", "in_transit", "exception", "cancelled"],
  label_created: ["in_transit", "delivered", "exception", "cancelled"],
  in_transit: ["delivered", "exception", "returned"],
  exception: ["in_transit", "delivered", "returned", "cancelled"],
  delivered: ["returned"],
  returned: [],
  cancelled: [],
};

/** Dropi-only steps: a shipment of own products never goes through them. */
const DROPI_ONLY_STATUSES: readonly string[] = ["pending_approval", "requested"];

/**
 * Statuses a shipment may move to from `status` (its own status is always allowed, to edit the
 * tracking). A package that never left cannot come back as returned, and own shipments never see
 * the Dropi steps.
 */
export function storeShipmentNextStatuses(provider: string, status: string): StoreShipmentStatus[] {
  const next = SHIPMENT_FLOW[status as StoreShipmentStatus] ?? [];
  const allowed = provider === "dropi" ? next : next.filter((value) => !DROPI_ONLY_STATUSES.includes(value));
  return [status as StoreShipmentStatus, ...allowed];
}

/** Shipment statuses that mean the package already left. */
export const STORE_SHIPMENT_ON_THE_WAY: readonly string[] = [
  STORE_SHIPMENT_STATUS.LABEL_CREATED,
  STORE_SHIPMENT_STATUS.IN_TRANSIT,
];

/** What happened to an order (`StoreOrderEvent.type`): its timeline. */
export const STORE_ORDER_EVENT = {
  PLACED: "placed",
  PAYMENT_FAILED: "payment_failed",
  TRANSFER_PROOF_UPLOADED: "transfer_proof_uploaded",
  TRANSFER_REJECTED: "transfer_rejected",
  PAID: "paid",
  PAID_AFTER_CANCEL: "paid_after_cancel",
  SHIPMENT_UPDATED: "shipment_updated",
  SHIPPED: "shipped",
  DELIVERED: "delivered",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
  EXPIRED: "expired",
  REFUNDED: "refunded",
  NOTE: "note",
  /** A recurring order created this order. */
  SUBSCRIPTION_CREATED: "subscription_created",
} as const;

export const STORE_ORDER_CHANNEL = { WEB: "web", APP: "app" } as const;

export const STORE_ORDERS_DEFAULT_TAKE = 10;
export const STORE_ORDERS_MAX_TAKE = 20;

/** Lines and units a cart may carry. */
export const STORE_CART_MAX_LINES = 50;
export const STORE_CART_MAX_QUANTITY = 20;

export const STORE_ADDRESS_MAX = 10;
export const STORE_GUEST_MIN_PASSWORD = 8;

/** Proof of a bank transfer: an image of up to this size. */
export const STORE_TRANSFER_PROOF_MAX_BYTES = 8 * 1024 * 1024;

/** After a rejected proof the person has this long to upload another before the order expires. */
export const STORE_TRANSFER_RETRY_HOURS = 24;

/** Orders checked per run of `expireStoreOrders`. */
export const STORE_EXPIRE_MAX_PER_RUN = 200;

/**
 * Returns: only a defective, damaged or wrong product, reported within these days of delivery,
 * and the buyer pays the shipping back. Kadesh sends a new one or refunds once it arrives and is
 * checked. The landing puts the same rule in each product's JSON-LD.
 */
export const STORE_RETURN_DAYS = 5;

/** Used while `StoreSettings.returnPolicy` is empty. */
export const STORE_DEFAULT_RETURN_POLICY = [
  `Solo aceptamos devoluciones si el producto llega defectuoso, dañado o no es el que pediste.`,
  `Avísanos por WhatsApp en los ${STORE_RETURN_DAYS} días siguientes a recibirlo, con fotos o video del paquete y del producto.`,
  "El producto debe regresar completo y en su empaque, y el envío de regreso lo pagas tú.",
  "Cuando lo recibimos y lo revisamos, te enviamos uno nuevo o te devolvemos tu dinero.",
].join(" ");

/** `StoreSettings` is read from memory for this long (and re-read right after an admin edits it). */
export const STORE_SETTINGS_CACHE_MS = 60 * 1000;

export const STORE_SETTINGS_DEFAULTS = {
  shippingFlatCents: 9900,
  freeShippingMinCents: 79900,
  cardEnabled: true,
  transferEnabled: true,
  transferExpiryHours: 48,
  cardExpiryMinutes: 60,
} as const;

// ─── Coupons (phase 4) ──────────────────────────────────────────────────────────────────────

export const STORE_COUPON_TYPE = {
  /** `value` is a whole percent (10 = 10 %) of the lines the coupon applies to. */
  PERCENT: "percent",
  /** `value` is MXN cents off. */
  FIXED: "fixed",
  /** Shipping is free; `value` is ignored. */
  FREE_SHIPPING: "free_shipping",
} as const;

export const STORE_COUPON_TYPE_OPTIONS = [
  { label: "Porcentaje", value: STORE_COUPON_TYPE.PERCENT },
  { label: "Monto fijo", value: STORE_COUPON_TYPE.FIXED },
  { label: "Envío gratis", value: STORE_COUPON_TYPE.FREE_SHIPPING },
];

export const STORE_COUPON_CODE_MAX = 40;

/** A coupon never takes an order below this: card processors do not charge less ($10 MXN). */
export const STORE_MIN_ORDER_TOTAL_CENTS = 1000;

/** Coupon codes one IP may try on the cart in ten minutes (against guessing codes). */
export const STORE_COUPON_ATTEMPTS = { limit: 20, windowMs: 10 * 60 * 1000 } as const;

// ─── Sales report ───────────────────────────────────────────────────────────────────────────

/** Periods `adminStoreSummary` answers for, in days. Over 92 days the series is by month. */
export const STORE_SUMMARY_DAYS = [7, 30, 90, 365] as const;
export const STORE_SUMMARY_DEFAULT_DAYS = 30;
/** The report is kept in memory this long per period. */
export const STORE_SUMMARY_CACHE_MS = 5 * 60 * 1000;
/** Rows of each top list (products, coupons, low stock). */
export const STORE_SUMMARY_TOP = 10;
/** A product with counted stock at or under this is "about to run out". */
export const STORE_SUMMARY_LOW_STOCK = 5;

// ─── Recurring orders («Pedidos recurrentes») ───────────────────────────────────────────────

/** Life of a recurring order (`StoreSubscription.status`). */
export const STORE_SUBSCRIPTION_STATUS = {
  /** The daily cron creates and charges its orders. */
  ACTIVE: "active",
  /** Paused by its owner: nothing runs until they resume it. */
  PAUSED: "paused",
  /** The card failed every retry: paused until the owner changes the card or resumes it. */
  PAYMENT_FAILED: "payment_failed",
  CANCELLED: "cancelled",
} as const;

export type StoreSubscriptionStatus = (typeof STORE_SUBSCRIPTION_STATUS)[keyof typeof STORE_SUBSCRIPTION_STATUS];

export const STORE_SUBSCRIPTION_STATUS_OPTIONS = [
  { label: "Activo", value: STORE_SUBSCRIPTION_STATUS.ACTIVE },
  { label: "Pausado", value: STORE_SUBSCRIPTION_STATUS.PAUSED },
  { label: "Pago fallido", value: STORE_SUBSCRIPTION_STATUS.PAYMENT_FAILED },
  { label: "Cancelado", value: STORE_SUBSCRIPTION_STATUS.CANCELLED },
];

export const STORE_SUBSCRIPTION_FREQUENCY_UNIT = {
  WEEK: "week",
  MONTH: "month",
} as const;

export type StoreSubscriptionFrequencyUnit =
  (typeof STORE_SUBSCRIPTION_FREQUENCY_UNIT)[keyof typeof STORE_SUBSCRIPTION_FREQUENCY_UNIT];

export const STORE_SUBSCRIPTION_FREQUENCY_UNIT_OPTIONS = [
  { label: "Semanas", value: STORE_SUBSCRIPTION_FREQUENCY_UNIT.WEEK },
  { label: "Meses", value: STORE_SUBSCRIPTION_FREQUENCY_UNIT.MONTH },
];

/** «Cada N semanas/meses»: N goes from 1 to this. */
export const STORE_SUBSCRIPTION_MAX_INTERVAL = 12;

/** A line of a recurring order (`StoreSubscriptionItem.priceStatus`). */
export const STORE_SUBSCRIPTION_PRICE_STATUS = {
  OK: "ok",
  /** The price went up more than `subscriptionMaxAutoIncreasePercent`: left out until accepted. */
  NEEDS_CONFIRMATION: "needs_confirmation",
} as const;

export const STORE_SUBSCRIPTION_PRICE_STATUS_OPTIONS = [
  { label: "Al corriente", value: STORE_SUBSCRIPTION_PRICE_STATUS.OK },
  { label: "Subió: falta que la persona lo acepte", value: STORE_SUBSCRIPTION_PRICE_STATUS.NEEDS_CONFIRMATION },
];

/** Recurring orders per person (not cancelled). */
export const STORE_SUBSCRIPTION_MAX_PER_USER = 20;
/** Lines per recurring order. */
export const STORE_SUBSCRIPTION_MAX_LINES = 20;
/** The first order can be scheduled at most this far ahead. */
export const STORE_SUBSCRIPTION_MAX_START_DAYS = 90;
export const STORE_SUBSCRIPTION_NAME_MAX = 60;

/**
 * Charges per cycle: the first one and two retries. After the last failure the order is cancelled
 * (its stock goes back) and the recurring order goes to `payment_failed`.
 */
export const STORE_SUBSCRIPTION_MAX_ATTEMPTS = 3;
/**
 * Time between retries. A bit under two days so the daily cron (same hour each day) picks it up
 * two runs later and not three.
 */
export const STORE_SUBSCRIPTION_RETRY_MS = 47 * 60 * 60 * 1000;
/** A recurring order's order stays open this long (covers every retry), then `expireStoreOrders` cancels it. */
export const STORE_SUBSCRIPTION_ORDER_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

/** Recurring orders handled per pass of `runStoreSubscriptions` (reminders, due cycles, retries). */
export const STORE_SUBSCRIPTION_MAX_PER_RUN = 100;

export const STORE_SUBSCRIPTIONS_DEFAULT_TAKE = 10;
export const STORE_SUBSCRIPTIONS_MAX_TAKE = 20;
/** Past orders shown in the detail of a recurring order. */
export const STORE_SUBSCRIPTION_RECENT_ORDERS = 5;

export const STORE_SUBSCRIPTION_SETTINGS_DEFAULTS = {
  subscriptionDiscountPercent: 0,
  subscriptionFreeShipping: true,
  subscriptionReminderDays: 3,
  subscriptionMaxAutoIncreasePercent: 10,
} as const;
