import type { KeystoneContext } from "@keystone-6/core/types";
import {
  STORE_ORDER_STATUS,
  STORE_PAYMENT_METHOD,
  STORE_PAYMENT_STATUS,
  STORE_PRODUCT_STATUS,
  STORE_SUBSCRIPTION_MAX_ATTEMPTS,
  STORE_SUBSCRIPTION_PRICE_STATUS,
  STORE_SUBSCRIPTION_STATUS,
  STORE_SUBSCRIPTIONS_DEFAULT_TAKE,
  STORE_SUBSCRIPTIONS_MAX_TAKE,
} from "../../../../models/Pet/Store/constants";
import { getSessionUserId, isPlatformAdmin } from "../../../../utils/access/tenant";
import { toStoreAddress } from "../../../../utils/store/address";
import { loadStoreCovers, storePrisma } from "../../../../utils/store/catalog";
import { storeSubscriptionsEnabled } from "../../../../utils/store/config";
import { publicQuote, shippingFor } from "../../../../utils/store/pricing";
import { getStoreSettings } from "../../../../utils/store/settings";
import {
  dayOf,
  frequencyLabel,
  loadSubscription,
  planCycle,
  type SubscriptionRow,
} from "../../../../utils/store/subscriptions";

/**
 * The shopper's recurring orders («Pedidos recurrentes»): the list, one in detail and the terms
 * (discount, free shipping) to show before creating one. The history of a recurring order's orders
 * is `myStoreOrders(subscriptionId)`.
 */

const typeDefs = `
  type StoreSubscriptionPet {
    id: ID!
    name: String!
  }

  type StoreSubscriptionCard {
    "visa | mastercard | amex…"
    brand: String!
    last4: String!
    expMonth: Int
    expYear: Int
  }

  type StoreSubscriptionSummary {
    id: ID!
    "What the person named it (optional)."
    name: String
    "Name to show: its name, «Para <mascota>» or its first product."
    displayName: String!
    "active | paused | payment_failed | cancelled"
    status: String!
    "week | month"
    frequencyUnit: String!
    "Every N weeks or months (1 to 12)."
    frequencyInterval: Int!
    "Ready to show: «Cada mes», «Cada 2 semanas»."
    frequencyLabel: String!
    "YYYY-MM-DD (Mexico City day) of the next order."
    nextRunDate: String
    pet: StoreSubscriptionPet
    "Units across its lines."
    itemsCount: Int!
    coverUrl: String
    "What the next order costs at today's prices, with the recurring discount and shipping (MXN cents)."
    estimatedTotalCents: Int!
    card: StoreSubscriptionCard
    "A failed payment, a pause for failed payments or a price waiting for confirmation."
    needsAttention: Boolean!
    "Order of the cycle in progress that is still unpaid."
    pendingOrderNumber: String
  }

  type StoreSubscriptionsResult {
    total: Int!
    items: [StoreSubscriptionSummary!]!
  }

  type StoreSubscriptionLine {
    id: ID!
    variantId: ID
    productId: ID
    slug: String
    name: String!
    variantTitle: String
    coverUrl: String
    quantity: Int!
    "Today's price (MXN cents). 0 when it cannot be bought."
    unitPriceCents: Int!
    "The price the person agreed to."
    acceptedUnitPriceCents: Int!
    "ok | needs_confirmation (went up beyond the allowed raise: left out until accepted)"
    priceStatus: String!
    "null | unavailable | out_of_stock | quantity_reduced"
    issue: String
    maxQuantity: Int!
  }

  type StoreSubscriptionDetail {
    summary: StoreSubscriptionSummary!
    address: StoreShippingAddress!
    items: [StoreSubscriptionLine!]!
    "What the next order would cost today: only the lines that will be bought. null = nothing to buy."
    nextQuote: StoreCartQuote
    "Failed charges of the cycle in progress."
    failedAttempts: Int!
    maxAttempts: Int!
    "ISO 8601: when the failed charge is tried again."
    nextRetryAt: String
    lastFailureReason: String
    pausedReason: String
    "The pending order can be paid now with resumeStoreOrderPayment(pendingOrderNumber)."
    pendingOrderCanPay: Boolean!
    createdAt: String
  }

  type StoreSubscriptionTerms {
    "Recurring orders are open."
    enabled: Boolean!
    "Whole percent off the subtotal."
    discountPercent: Int!
    freeShipping: Boolean!
    "Days before each order when the reminder goes out."
    reminderDays: Int!
    "A price raise up to this percent is charged and told; above it the product waits for confirmation."
    maxAutoIncreasePercent: Int!
    "Charges per cycle before pausing (the first one and the retries)."
    maxAttempts: Int!
  }
`;

const definition = `
  myStoreSubscriptions(petId: ID, includeCancelled: Boolean, take: Int, skip: Int): StoreSubscriptionsResult!
  myStoreSubscription(id: ID!): StoreSubscriptionDetail
  storeSubscriptionTerms: StoreSubscriptionTerms!
`;

type AnyObject = Record<string, any>;

function unwrap<T>(value: T | Error): T {
  if (value instanceof Error) throw value;
  return value;
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function iso(value: Date | string | null | undefined): string | null {
  return value ? new Date(value).toISOString() : null;
}

const UNPAID = [STORE_PAYMENT_STATUS.PENDING, STORE_PAYMENT_STATUS.FAILED];

/** What the list needs of each recurring order, lines and prices included, in one Prisma query (relations are batched). */
const LIST_SELECT = {
  id: true,
  name: true,
  status: true,
  frequencyUnit: true,
  frequencyInterval: true,
  nextRunDate: true,
  cardBrand: true,
  cardLast4: true,
  cardExpMonth: true,
  cardExpYear: true,
  failedAttempts: true,
  pet: { select: { id: true, name: true } },
  currentOrder: { select: { number: true, status: true, paymentStatus: true } },
  items: {
    orderBy: { createdAt: "asc" },
    select: {
      quantity: true,
      priceStatus: true,
      variant: {
        select: {
          priceCents: true,
          isActive: true,
          product: { select: { id: true, name: true, status: true } },
        },
      },
    },
  },
} as const;

type ListRow = {
  id: string;
  name: string | null;
  status: string;
  frequencyUnit: string;
  frequencyInterval: number;
  nextRunDate: Date | null;
  cardBrand: string | null;
  cardLast4: string | null;
  cardExpMonth: number | null;
  cardExpYear: number | null;
  failedAttempts: number;
  pet: { id: string; name: string | null } | null;
  currentOrder: { number: string; status: string; paymentStatus: string } | null;
  items: Array<{
    quantity: number;
    priceStatus: string;
    variant: {
      priceCents: number | null;
      isActive: boolean | null;
      product: { id: string; name: string; status: string } | null;
    } | null;
  }>;
};

function displayName(row: { name: string | null; pet: { name: string | null } | null }, firstProduct: string | null): string {
  if (row.name?.trim()) return row.name.trim();
  if (row.pet?.name?.trim()) return `Para ${row.pet.name.trim()}`;
  return firstProduct || "Pedido recurrente";
}

function pendingOrder(row: { currentOrder: ListRow["currentOrder"] }): string | null {
  const order = row.currentOrder;
  return order && order.status === STORE_ORDER_STATUS.OPEN && UNPAID.includes(order.paymentStatus as any) ? order.number : null;
}

async function toSummaries(context: KeystoneContext, rows: ListRow[]) {
  const settings = await getStoreSettings(context);
  const firstProductIds = rows
    .map((row) => row.items[0]?.variant?.product?.id)
    .filter((id): id is string => Boolean(id));
  const covers = await loadStoreCovers(context, [...new Set(firstProductIds)]);

  return rows.map((row) => {
    let subtotal = 0;
    let units = 0;
    for (const item of row.items) {
      units += item.quantity;
      const variant = item.variant;
      const buyable =
        item.priceStatus === STORE_SUBSCRIPTION_PRICE_STATUS.OK &&
        variant?.isActive !== false &&
        variant?.product?.status === STORE_PRODUCT_STATUS.ACTIVE;
      if (buyable) subtotal += (Number(variant?.priceCents) || 0) * item.quantity;
    }
    const discount = Math.floor((subtotal * settings.subscriptionDiscountPercent) / 100);
    const shipping = settings.subscriptionFreeShipping ? 0 : shippingFor(subtotal, settings);
    const first = row.items[0]?.variant?.product ?? null;
    const pending = pendingOrder(row);
    return {
      id: row.id,
      name: row.name?.trim() || null,
      displayName: displayName(row, first?.name ?? null),
      status: row.status,
      frequencyUnit: row.frequencyUnit,
      frequencyInterval: row.frequencyInterval,
      frequencyLabel: frequencyLabel(row.frequencyUnit, row.frequencyInterval),
      nextRunDate: row.status === STORE_SUBSCRIPTION_STATUS.CANCELLED ? null : dayOf(row.nextRunDate),
      pet: row.pet ? { id: row.pet.id, name: row.pet.name ?? "" } : null,
      itemsCount: units,
      coverUrl: first ? covers.get(first.id)?.url ?? null : null,
      estimatedTotalCents: subtotal > 0 ? subtotal - discount + shipping : 0,
      card: row.cardLast4
        ? { brand: row.cardBrand ?? "", last4: row.cardLast4, expMonth: row.cardExpMonth, expYear: row.cardExpYear }
        : null,
      needsAttention:
        row.status === STORE_SUBSCRIPTION_STATUS.PAYMENT_FAILED ||
        (Boolean(pending) && (row.failedAttempts > 0 || row.currentOrder?.paymentStatus === STORE_PAYMENT_STATUS.FAILED)) ||
        (row.status !== STORE_SUBSCRIPTION_STATUS.CANCELLED &&
          row.items.some((item) => item.priceStatus === STORE_SUBSCRIPTION_PRICE_STATUS.NEEDS_CONFIRMATION)),
      pendingOrderNumber: pending,
    };
  });
}

/**
 * One recurring order of `userId`, as the detail page and every mutation answer it. `null` when it
 * is not theirs.
 */
export async function storeSubscriptionDetail(context: KeystoneContext, id: string, userId: string) {
  const prisma = storePrisma(context);
  const listRow = unwrap(
    await prisma.storeSubscription.findFirst({ where: { id, userId }, select: LIST_SELECT }),
  ) as ListRow | null;
  if (!listRow) return null;
  const sub = (await loadSubscription(context, id)) as SubscriptionRow;
  const [summary] = await toSummaries(context, [listRow]);

  const plan = await planCycle(context, sub, { apply: false });
  const lineByVariant = new Map((plan.full?.lines ?? []).map((line) => [line.variantId, line]));
  const pendingNumber = summary.pendingOrderNumber;
  let pendingOrderCanPay = false;
  if (pendingNumber) {
    const order = unwrap(
      await prisma.storeOrder.findFirst({
        where: { number: pendingNumber, userId },
        select: { paymentMethod: true, stripePaymentIntentId: true },
      }),
    ) as AnyObject | null;
    pendingOrderCanPay = Boolean(order?.stripePaymentIntentId && order.paymentMethod === STORE_PAYMENT_METHOD.CARD);
  }

  return {
    summary,
    address: toStoreAddress(sub as unknown as Record<string, any>, "ship"),
    items: sub.items.map((item) => {
      const line = item.variantId ? lineByVariant.get(item.variantId) : undefined;
      return {
        id: item.id,
        variantId: item.variantId,
        productId: line?.productId ?? null,
        slug: line?.slug ?? null,
        name: line?.name ?? "Producto no disponible",
        variantTitle: line?.variantTitle ?? null,
        coverUrl: line?.coverUrl ?? null,
        quantity: item.quantity,
        unitPriceCents: line?.unitPriceCents ?? 0,
        acceptedUnitPriceCents: item.acceptedUnitPriceCents,
        priceStatus: plan.raises.some((raise) => raise.itemId === item.id && raise.needsConfirmation)
          ? STORE_SUBSCRIPTION_PRICE_STATUS.NEEDS_CONFIRMATION
          : item.priceStatus,
        issue: line ? line.issue : "unavailable",
        maxQuantity: line?.maxQuantity ?? 0,
      };
    }),
    nextQuote: plan.quote ? publicQuote(plan.quote) : null,
    failedAttempts: sub.failedAttempts,
    maxAttempts: STORE_SUBSCRIPTION_MAX_ATTEMPTS,
    nextRetryAt: pendingNumber ? iso(sub.nextRetryAt) : null,
    lastFailureReason: sub.lastFailureReason || null,
    pausedReason: sub.status === STORE_SUBSCRIPTION_STATUS.ACTIVE ? null : sub.pausedReason || null,
    pendingOrderCanPay,
    createdAt: iso(sub.createdAt),
  };
}

const resolver = {
  /** The person's recurring orders (by status, then the next to run). Three queries whatever the page size. */
  myStoreSubscriptions: async (
    _root: unknown,
    args: { petId?: string | null; includeCancelled?: boolean | null; take?: number | null; skip?: number | null },
    context: KeystoneContext,
  ) => {
    const userId = getSessionUserId(context.session);
    if (!userId) return { total: 0, items: [] };
    const prisma = storePrisma(context);
    const take = clamp(args.take, 1, STORE_SUBSCRIPTIONS_MAX_TAKE, STORE_SUBSCRIPTIONS_DEFAULT_TAKE);
    const skip = clamp(args.skip, 0, 10_000, 0);
    const where: AnyObject = { userId };
    if (args.petId) where.petId = args.petId;
    if (!args.includeCancelled) where.status = { not: STORE_SUBSCRIPTION_STATUS.CANCELLED };

    const [rows, total] = await Promise.all([
      prisma.storeSubscription.findMany({
        where,
        orderBy: [{ status: "asc" }, { nextRunDate: "asc" }, { createdAt: "desc" }],
        take,
        skip,
        select: LIST_SELECT,
      }),
      prisma.storeSubscription.count({ where }),
    ]);
    const items = await toSummaries(context, unwrap(rows) as ListRow[]);
    return { total: Number(unwrap(total)) || 0, items };
  },

  myStoreSubscription: async (_root: unknown, { id }: { id: string }, context: KeystoneContext) => {
    const userId = getSessionUserId(context.session);
    if (!userId || !id) return null;
    return storeSubscriptionDetail(context, id, userId);
  },

  /** Public: what a recurring order gets, to show it before the person creates one. */
  storeSubscriptionTerms: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const settings = await getStoreSettings(context);
    return {
      enabled: storeSubscriptionsEnabled() || isPlatformAdmin(context.session),
      discountPercent: settings.subscriptionDiscountPercent,
      freeShipping: settings.subscriptionFreeShipping,
      reminderDays: settings.subscriptionReminderDays,
      maxAutoIncreasePercent: settings.subscriptionMaxAutoIncreasePercent,
      maxAttempts: STORE_SUBSCRIPTION_MAX_ATTEMPTS,
    };
  },
};

export default { typeDefs, definition, resolver };
