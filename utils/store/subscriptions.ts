import type { KeystoneContext } from "@keystone-6/core/types";
import { NOTIFICATION_TYPE, type NotificationType } from "../../models/Notification/constants";
import {
  STORE_MIN_ORDER_TOTAL_CENTS,
  STORE_ORDER_CHANNEL,
  STORE_ORDER_EVENT,
  STORE_ORDER_STATUS,
  STORE_PAYMENT_ATTEMPT_STATUS,
  STORE_PAYMENT_METHOD,
  STORE_PAYMENT_STATUS,
  STORE_STATEMENT_DESCRIPTOR_SUFFIX,
  STORE_SUBSCRIPTION_FREQUENCY_UNIT,
  STORE_SUBSCRIPTION_MAX_ATTEMPTS,
  STORE_SUBSCRIPTION_ORDER_EXPIRY_MS,
  STORE_SUBSCRIPTION_PRICE_STATUS,
  STORE_SUBSCRIPTION_RETRY_MS,
  STORE_SUBSCRIPTION_STATUS,
} from "../../models/Pet/Store/constants";
import Stripe from "../intregrations/stripe";
import { notify } from "../notifications/notify";
import type { StoreAddressData } from "./address";
import { storePrisma } from "./catalog";
import { formatStoreMoney, sendStoreSubscriptionEmail, storeSubscriptionUrl } from "./emails";
import {
  addStoreOrderEvent,
  cancelUnpaidStoreOrder,
  createStoreOrderRow,
  markStoreOrderPaid,
  releaseStoreStock,
  reserveStoreStock,
  type StoreBuyer,
} from "./orders";
import { quoteCart, type CartQuote } from "./pricing";
import { getStoreSettings } from "./settings";

/**
 * Recurring orders («Pedidos recurrentes»): the only code that runs a cycle, charges it and
 * handles its failures. See models/Pet/Store/README.md («Pedidos recurrentes»).
 *
 * A cycle: on `nextRunDate` (Mexico City day) the daily cron claims the recurring order by moving
 * `nextRunDate` forward (one conditional statement: two runs can never create two orders), quotes
 * it at today's prices with the recurring discount, reserves stock, creates a regular `StoreOrder`
 * (checkout key `sub-<id>-<day>`, unique) and charges it off-session to the saved card. Paid → the
 * usual `markStoreOrderPaid` (which also closes the cycle). Failed → retried every two days up to
 * `STORE_SUBSCRIPTION_MAX_ATTEMPTS`, then the order is cancelled and the recurring order paused.
 */

type AnyObject = Record<string, any>;

function unwrap<T>(value: T | Error): T {
  if (value instanceof Error) throw value;
  return value;
}

// ─── Days ───────────────────────────────────────────────────────────────────────────────────

/** A `calendarDay` column as `YYYY-MM-DD`. */
export function dayOf(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10);
}

/** `YYYY-MM-DD` to the value Prisma stores in a `calendarDay` (date) column. */
export function dayValue(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

function addDays(ymd: string, days: number): string {
  const date = dayValue(ymd);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function addMonths(ymd: string, months: number, anchorDay: number): string {
  const [year, month] = ymd.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(Math.max(1, anchorDay), lastDay));
  return target.toISOString().slice(0, 10);
}

export type Frequency = { unit: string; interval: number; anchorDay: number };

/** The cycle after `ymd`. */
export function addFrequency(ymd: string, frequency: Frequency): string {
  const interval = Math.max(1, Math.floor(frequency.interval) || 1);
  return frequency.unit === STORE_SUBSCRIPTION_FREQUENCY_UNIT.WEEK
    ? addDays(ymd, 7 * interval)
    : addMonths(ymd, interval, frequency.anchorDay);
}

/** The first cycle after `ymd` that is later than `today` (skips cycles missed while the cron was down). */
export function nextCycleAfter(ymd: string, frequency: Frequency, today: string): string {
  let next = addFrequency(ymd, frequency);
  for (let guard = 0; next <= today && guard < 600; guard += 1) next = addFrequency(next, frequency);
  return next;
}

export function anchorDayOf(ymd: string): number {
  return Number(ymd.slice(8, 10)) || 1;
}

/** «Cada mes», «Cada 2 semanas»… */
export function frequencyLabel(unit: string, interval: number): string {
  const week = unit === STORE_SUBSCRIPTION_FREQUENCY_UNIT.WEEK;
  if (interval <= 1) return week ? "Cada semana" : "Cada mes";
  return `Cada ${interval} ${week ? "semanas" : "meses"}`;
}

// ─── Loading ────────────────────────────────────────────────────────────────────────────────

export const SUBSCRIPTION_SELECT = {
  id: true,
  userId: true,
  name: true,
  status: true,
  frequencyUnit: true,
  frequencyInterval: true,
  anchorDay: true,
  nextRunDate: true,
  reminderSentFor: true,
  stripePaymentMethodId: true,
  cardBrand: true,
  cardLast4: true,
  cardExpMonth: true,
  cardExpYear: true,
  currentOrderId: true,
  failedAttempts: true,
  nextRetryAt: true,
  lastFailureReason: true,
  pausedReason: true,
  shipRecipientName: true,
  shipPhone: true,
  shipStreet: true,
  shipExteriorNumber: true,
  shipInteriorNumber: true,
  shipNeighborhood: true,
  shipCity: true,
  shipStateCode: true,
  shipPostalCode: true,
  shipReferences: true,
  createdAt: true,
  pet: { select: { id: true, name: true } },
  items: {
    select: { id: true, variantId: true, quantity: true, acceptedUnitPriceCents: true, priceStatus: true },
    orderBy: { createdAt: "asc" },
  },
} as const;

export type SubscriptionItemRow = {
  id: string;
  variantId: string | null;
  quantity: number;
  acceptedUnitPriceCents: number;
  priceStatus: string;
};

export type SubscriptionRow = {
  id: string;
  userId: string | null;
  name: string | null;
  status: string;
  frequencyUnit: string;
  frequencyInterval: number;
  anchorDay: number | null;
  nextRunDate: Date | null;
  reminderSentFor: Date | null;
  stripePaymentMethodId: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
  cardExpMonth: number | null;
  cardExpYear: number | null;
  currentOrderId: string | null;
  failedAttempts: number;
  nextRetryAt: Date | null;
  lastFailureReason: string | null;
  pausedReason: string | null;
  shipRecipientName: string | null;
  shipPhone: string | null;
  shipStreet: string | null;
  shipExteriorNumber: string | null;
  shipInteriorNumber: string | null;
  shipNeighborhood: string | null;
  shipCity: string | null;
  shipStateCode: string | null;
  shipPostalCode: string | null;
  shipReferences: string | null;
  createdAt: Date | null;
  pet: { id: string; name: string | null } | null;
  items: SubscriptionItemRow[];
};

export async function loadSubscription(context: KeystoneContext, id: string): Promise<SubscriptionRow | null> {
  const row = await storePrisma(context).storeSubscription.findUnique({ where: { id }, select: SUBSCRIPTION_SELECT });
  return (unwrap(row) as SubscriptionRow | null) ?? null;
}

export function frequencyOf(sub: Pick<SubscriptionRow, "frequencyUnit" | "frequencyInterval" | "anchorDay" | "nextRunDate">): Frequency {
  return {
    unit: sub.frequencyUnit,
    interval: sub.frequencyInterval,
    anchorDay: sub.anchorDay || anchorDayOf(dayOf(sub.nextRunDate) ?? "2000-01-01"),
  };
}

export function subscriptionAddress(sub: SubscriptionRow): StoreAddressData {
  return {
    label: "",
    recipientName: sub.shipRecipientName ?? "",
    phone: sub.shipPhone ?? "",
    street: sub.shipStreet ?? "",
    exteriorNumber: sub.shipExteriorNumber ?? "",
    interiorNumber: sub.shipInteriorNumber ?? "",
    neighborhood: sub.shipNeighborhood ?? "",
    city: sub.shipCity ?? "",
    stateCode: sub.shipStateCode ?? "",
    postalCode: sub.shipPostalCode ?? "",
    references: sub.shipReferences ?? "",
  };
}

/** Address fields of a recurring order from a checked address. */
export function subscriptionAddressData(address: StoreAddressData) {
  return {
    shipRecipientName: address.recipientName,
    shipPhone: address.phone,
    shipStreet: address.street,
    shipExteriorNumber: address.exteriorNumber,
    shipInteriorNumber: address.interiorNumber,
    shipNeighborhood: address.neighborhood,
    shipCity: address.city,
    shipStateCode: address.stateCode,
    shipPostalCode: address.postalCode,
    shipReferences: address.references,
  };
}

/** How messages name it: its name, or the pet's. */
export function subscriptionLabel(sub: Pick<SubscriptionRow, "name" | "pet">): string {
  if (sub.name?.trim()) return `«${sub.name.trim()}»`;
  if (sub.pet?.name?.trim()) return `el pedido recurrente de ${sub.pet.name.trim()}`;
  return "tu pedido recurrente";
}

export async function loadStoreBuyer(context: KeystoneContext, userId: string): Promise<StoreBuyer | null> {
  const user = unwrap(
    await storePrisma(context).user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, lastName: true, phone: true, stripeCustomerId: true },
    }),
  ) as AnyObject | null;
  if (!user) return null;
  return {
    id: user.id,
    email: String(user.email ?? "").trim().toLowerCase(),
    name: [user.name, user.lastName].filter(Boolean).join(" ").trim(),
    phone: String(user.phone ?? ""),
    stripeCustomerId: user.stripeCustomerId || null,
  };
}

function firstName(buyer: StoreBuyer): string {
  return buyer.name.split(/\s+/)[0] || "";
}

// ─── Stripe: customer and saved card ────────────────────────────────────────────────────────

/** The Stripe customer of a person, created now if signup could not create it. */
export async function ensureStripeCustomer(context: KeystoneContext, buyer: StoreBuyer): Promise<string> {
  if (buyer.stripeCustomerId) return buyer.stripeCustomerId;
  const customer = await Stripe.customers.create(
    { email: buyer.email || undefined, name: buyer.name || undefined, metadata: { userId: buyer.id } },
    { idempotencyKey: `pet-customer-${buyer.id}` },
  );
  unwrap(await storePrisma(context).user.update({ where: { id: buyer.id }, data: { stripeCustomerId: customer.id } }));
  return customer.id as string;
}

export type SavedCard = { paymentMethodId: string; brand: string; last4: string; expMonth: number | null; expYear: number | null };

/**
 * The card a SetupIntent saved, after checking it belongs to this customer and went through.
 * `null` when it does not (not finished, someone else's, not a card).
 */
export async function readSetupCard(setupIntentId: string, customerId: string): Promise<SavedCard | null> {
  const id = (setupIntentId ?? "").trim();
  if (!/^seti_[A-Za-z0-9]+$/.test(id)) return null;
  const intent = await Stripe.setupIntents.retrieve(id, { expand: ["payment_method"] });
  const owner = typeof intent.customer === "string" ? intent.customer : intent.customer?.id;
  if (intent.status !== "succeeded" || owner !== customerId) return null;
  const method = intent.payment_method as AnyObject | null;
  if (!method?.id || !method.card) return null;
  return {
    paymentMethodId: method.id,
    brand: String(method.card.brand ?? ""),
    last4: String(method.card.last4 ?? ""),
    expMonth: Number(method.card.exp_month) || null,
    expYear: Number(method.card.exp_year) || null,
  };
}

// ─── Prices of a cycle ──────────────────────────────────────────────────────────────────────

export type PriceRaise = { itemId: string; name: string; fromCents: number; toCents: number; needsConfirmation: boolean };

export type CyclePlan = {
  /** Quote of what this cycle buys (lines that can be bought, at an accepted price). `null` = nothing. */
  quote: CartQuote | null;
  raises: PriceRaise[];
  /** Products that are sold out or no longer for sale. */
  unavailable: string[];
  /** Quote of every line as asked (also the ones left out), for showing each line's price and issue. */
  full: CartQuote | null;
};

/**
 * What a cycle buys today. Each line is compared with the price the person accepted:
 * - lower or equal → bought at today's price (and that becomes the accepted price);
 * - up to `subscriptionMaxAutoIncreasePercent` more → bought, and the raise is told;
 * - more than that → left out with `needs_confirmation` until the person accepts it.
 * With `apply` the accepted prices and statuses are written (a real cycle); without it nothing is
 * (the reminder and the detail page).
 */
export async function planCycle(
  context: KeystoneContext,
  sub: Pick<SubscriptionRow, "items" | "userId">,
  options: { apply: boolean },
): Promise<CyclePlan> {
  const settings = await getStoreSettings(context);
  const items = sub.items.filter((item) => item.variantId);
  if (items.length === 0) return { quote: null, raises: [], unavailable: [], full: null };
  const full = await quoteCart(
    context,
    items.map((item) => ({ variantId: item.variantId as string, quantity: item.quantity })),
    { subscription: true, userId: sub.userId },
  );
  const lineByVariant = new Map(full.lines.map((line) => [line.variantId, line]));
  const cap = settings.subscriptionMaxAutoIncreasePercent;

  const buy: Array<{ variantId: string; quantity: number }> = [];
  const raises: PriceRaise[] = [];
  const unavailable: string[] = [];
  const updates: Array<{ id: string; acceptedUnitPriceCents?: number; priceStatus: string }> = [];

  for (const item of items) {
    const line = lineByVariant.get(item.variantId as string);
    if (!line || line.quantity < 1 || line.unitPriceCents <= 0) {
      unavailable.push(line?.name ?? "Un producto");
      continue;
    }
    const price = line.unitPriceCents;
    const accepted = item.acceptedUnitPriceCents > 0 ? item.acceptedUnitPriceCents : price;
    const limit = Math.floor((accepted * (100 + cap)) / 100);
    if (price > limit) {
      raises.push({ itemId: item.id, name: line.name, fromCents: accepted, toCents: price, needsConfirmation: true });
      if (item.priceStatus !== STORE_SUBSCRIPTION_PRICE_STATUS.NEEDS_CONFIRMATION) {
        updates.push({ id: item.id, priceStatus: STORE_SUBSCRIPTION_PRICE_STATUS.NEEDS_CONFIRMATION });
      }
      continue;
    }
    if (price > accepted) {
      raises.push({ itemId: item.id, name: line.name, fromCents: accepted, toCents: price, needsConfirmation: false });
    }
    if (price !== item.acceptedUnitPriceCents || item.priceStatus !== STORE_SUBSCRIPTION_PRICE_STATUS.OK) {
      updates.push({ id: item.id, acceptedUnitPriceCents: price, priceStatus: STORE_SUBSCRIPTION_PRICE_STATUS.OK });
    }
    buy.push({ variantId: item.variantId as string, quantity: line.quantity });
  }

  if (options.apply) {
    const prisma = storePrisma(context);
    for (const update of updates) {
      const { id, ...data } = update;
      const saved = await prisma.storeSubscriptionItem.update({ where: { id }, data });
      if (saved instanceof Error) console.error("[store] could not update a recurring line:", id, saved);
    }
  }

  // Every line was the same as in `full`: reuse it instead of quoting again.
  const sameAsFull =
    buy.length === full.lines.length && full.lines.every((line, index) => line.quantity === buy[index]?.quantity && !line.issue);
  const quote = buy.length === 0 ? null : sameAsFull ? full : await quoteCart(context, buy, { subscription: true, userId: sub.userId });
  return { quote: quote && quote.subtotalCents > 0 ? quote : null, raises, unavailable, full };
}

// ─── Notifications ──────────────────────────────────────────────────────────────────────────

function notifyOwner(
  context: KeystoneContext,
  sub: Pick<SubscriptionRow, "id" | "userId">,
  type: NotificationType,
  title: string,
  body: string,
  url?: string,
): void {
  if (!sub.userId) return;
  void notify(context, {
    audience: [sub.userId],
    product: "pet",
    type,
    title,
    body,
    entityType: "StoreSubscription",
    entityId: sub.id,
    url: url ?? storeSubscriptionUrl(sub.id),
  });
}

function emailLines(quote: CartQuote | null) {
  return (quote?.lines ?? []).map((line) => ({ name: line.name, quantity: line.quantity, totalCents: line.lineTotalCents }));
}

/** Tells the owner about raises that need their confirmation (only the ones that do). */
function tellPriceRaises(context: KeystoneContext, sub: SubscriptionRow, buyer: StoreBuyer, raises: PriceRaise[]): void {
  const pending = raises.filter((raise) => raise.needsConfirmation);
  if (pending.length === 0) return;
  const names = pending.map((raise) => raise.name).join(", ");
  notifyOwner(
    context,
    sub,
    NOTIFICATION_TYPE.STORE_SUBSCRIPTION_PRICE_CHANGED,
    "Subió el precio de tu pedido recurrente",
    `${names}: acepta el precio nuevo para seguir recibiéndolo.`,
  );
  void sendStoreSubscriptionEmail("price_changed", {
    to: buyer.email,
    firstName: firstName(buyer),
    subscriptionId: sub.id,
    label: subscriptionLabel(sub),
    raises: pending,
  });
}

// ─── Running a cycle ────────────────────────────────────────────────────────────────────────

export type CycleResult =
  | { status: "skipped"; reason: string }
  | { status: "nothing_to_buy"; message: string }
  | { status: "created"; orderId: string; orderNumber: string; charge: ChargeResult };

/**
 * Runs the cycle of `nextRunDate` when it is due (or right away with `now`, for a recurring order
 * that starts today). Safe to call twice: only the call that moves `nextRunDate` goes on.
 */
export async function runSubscriptionCycle(
  context: KeystoneContext,
  subscriptionId: string,
  today: string,
): Promise<CycleResult> {
  const prisma = storePrisma(context);
  const sub = await loadSubscription(context, subscriptionId);
  if (!sub || sub.status !== STORE_SUBSCRIPTION_STATUS.ACTIVE) return { status: "skipped", reason: "not_active" };
  if (sub.currentOrderId) return { status: "skipped", reason: "cycle_in_progress" };
  if (!sub.stripePaymentMethodId || !sub.userId) return { status: "skipped", reason: "no_card" };
  const runDate = dayOf(sub.nextRunDate);
  if (!runDate || runDate > today) return { status: "skipped", reason: "not_due" };

  const next = nextCycleAfter(runDate, frequencyOf(sub), today);
  const claimed = unwrap(
    await prisma.storeSubscription.updateMany({
      where: {
        id: sub.id,
        status: STORE_SUBSCRIPTION_STATUS.ACTIVE,
        nextRunDate: dayValue(runDate),
        currentOrderId: null,
      },
      data: { nextRunDate: dayValue(next), reminderSentFor: null },
    }),
  ) as { count: number };
  if (claimed.count !== 1) return { status: "skipped", reason: "claimed_elsewhere" };

  const buyer = await loadStoreBuyer(context, sub.userId);
  if (!buyer) return { status: "skipped", reason: "no_owner" };

  const plan = await planCycle(context, sub, { apply: true });
  tellPriceRaises(context, sub, buyer, plan.raises);

  const nothing = (message: string): CycleResult => {
    notifyOwner(context, sub, NOTIFICATION_TYPE.STORE_SUBSCRIPTION_ITEM_UNAVAILABLE, "Esta vez no creamos tu pedido recurrente", message);
    return { status: "nothing_to_buy", message };
  };
  if (!plan.quote) {
    if (plan.unavailable.length > 0) {
      return nothing(`${plan.unavailable.join(", ")} no ${plan.unavailable.length === 1 ? "está disponible" : "están disponibles"}. Lo intentamos de nuevo en la siguiente fecha.`);
    }
    // Only price raises waiting for confirmation: that notice already went out.
    return { status: "nothing_to_buy", message: "Hay precios por confirmar." };
  }
  if (plan.quote.totalCents < STORE_MIN_ORDER_TOTAL_CENTS) {
    return nothing(`El total quedó por debajo de ${formatStoreMoney(STORE_MIN_ORDER_TOTAL_CENTS)}, el mínimo para cobrar con tarjeta.`);
  }

  const reserved = await reserveStoreStock(context, plan.quote.lines);
  if (!reserved) return nothing("Un producto se agotó justo antes de crear tu pedido. Lo intentamos de nuevo en la siguiente fecha.");

  let order: { id: string; number: string };
  try {
    const placed = await createStoreOrderRow(context, {
      buyer,
      quote: plan.quote,
      address: subscriptionAddress(sub),
      paymentMethod: STORE_PAYMENT_METHOD.CARD,
      customerNote: "",
      channel: STORE_ORDER_CHANNEL.WEB,
      guestCheckout: false,
      expiresAt: new Date(Date.now() + STORE_SUBSCRIPTION_ORDER_EXPIRY_MS),
      checkoutKey: `sub-${sub.id}-${runDate}`,
      subscriptionId: sub.id,
    });
    if (placed === "duplicate") {
      await releaseStoreStock(context, reserved);
      return { status: "skipped", reason: "duplicate" };
    }
    order = placed;
  } catch (error) {
    await releaseStoreStock(context, reserved);
    // Give the day back so the next run tries again.
    await prisma.storeSubscription.updateMany({
      where: { id: sub.id, nextRunDate: dayValue(next) },
      data: { nextRunDate: dayValue(runDate) },
    });
    throw error;
  }

  await addStoreOrderEvent(context, {
    orderId: order.id,
    type: STORE_ORDER_EVENT.SUBSCRIPTION_CREATED,
    message: "Se creó con tu pedido recurrente.",
    isPublic: true,
    metadata: { subscriptionId: sub.id, cycle: runDate },
  });
  unwrap(
    await prisma.storeSubscription.update({
      where: { id: sub.id },
      data: { currentOrder: { connect: { id: order.id } }, failedAttempts: 0, nextRetryAt: null, lastFailureReason: "" },
    }),
  );

  const charge = await chargeSubscriptionOrder(context, sub.id);
  return { status: "created", orderId: order.id, orderNumber: order.number, charge };
}

// ─── Charging ───────────────────────────────────────────────────────────────────────────────

export type ChargeResult = "paid" | "processing" | "failed" | "paused" | "skipped";

/**
 * What the bank answered, said so the person knows what to do. Always in Spanish: Stripe's own
 * message is English, so it is only logged, never shown.
 */
export function failureReason(code: string | null | undefined): string {
  switch (code) {
    case "authentication_required":
      return "Tu banco pide que confirmes el pago. Ábrelo y págalo desde tu cuenta.";
    case "insufficient_funds":
      return "La tarjeta no tiene fondos suficientes.";
    case "expired_card":
      return "La tarjeta está vencida.";
    case "lost_card":
    case "stolen_card":
      return "El banco reportó la tarjeta como extraviada.";
    case "incorrect_cvc":
    case "invalid_cvc":
      return "El banco rechazó el código de seguridad.";
    case "processing_error":
      return "Hubo un problema al procesar el pago. Intenta de nuevo en unos minutos.";
    default:
      return "El banco rechazó el cobro. Prueba con otra tarjeta o llama a tu banco.";
  }
}

/**
 * Charges the open order of a recurring order's cycle to the saved card, off-session. A fresh
 * PaymentIntent per attempt (the previous one is cancelled). The intent and its `StorePayment`
 * are written before confirming, so a webhook that beats the answer finds them.
 */
export async function chargeSubscriptionOrder(context: KeystoneContext, subscriptionId: string): Promise<ChargeResult> {
  const prisma = storePrisma(context);
  const sub = await loadSubscription(context, subscriptionId);
  if (!sub?.currentOrderId || !sub.userId || !sub.stripePaymentMethodId) return "skipped";
  const order = unwrap(
    await prisma.storeOrder.findUnique({
      where: { id: sub.currentOrderId },
      select: { id: true, number: true, status: true, paymentStatus: true, totalCents: true, stripePaymentIntentId: true, email: true },
    }),
  ) as AnyObject | null;
  if (!order) return "skipped";
  if (order.paymentStatus === STORE_PAYMENT_STATUS.PAID) return "paid";
  if (order.status !== STORE_ORDER_STATUS.OPEN) {
    await pauseAfterFailures(context, sub, order, "El pedido de este ciclo se canceló sin pagarse.");
    return "paused";
  }

  if (order.stripePaymentIntentId) {
    try {
      const previous = await Stripe.paymentIntents.retrieve(order.stripePaymentIntentId);
      if (previous.status === "succeeded") {
        await markStoreOrderPaid(context, order.id, {
          provider: STORE_PAYMENT_METHOD.CARD,
          stripePaymentIntentId: previous.id,
          stripeChargeId: typeof previous.latest_charge === "string" ? previous.latest_charge : previous.latest_charge?.id ?? null,
        });
        return "paid";
      }
      if (previous.status === "processing") return "processing";
      if (previous.status !== "canceled") await Stripe.paymentIntents.cancel(previous.id);
    } catch (error) {
      console.warn("[store] could not close the previous intent:", order.stripePaymentIntentId, (error as Error)?.message);
    }
  }

  const buyer = await loadStoreBuyer(context, sub.userId);
  if (!buyer?.stripeCustomerId) return "skipped";
  const attempt = sub.failedAttempts + 1;
  // The key follows the order's payment rows, not `failedAttempts`: changing the card resets the
  // attempts, and reusing a key with another card makes Stripe refuse the request.
  const previousPayments = unwrap(await prisma.storePayment.count({ where: { orderId: order.id } })) as number;
  const intent = await Stripe.paymentIntents.create(
    {
      amount: order.totalCents,
      currency: "mxn",
      customer: buyer.stripeCustomerId,
      payment_method: sub.stripePaymentMethodId,
      payment_method_types: ["card"],
      receipt_email: buyer.email || undefined,
      description: `Pedido recurrente ${order.number} en la tienda de Kadesh Pet`,
      statement_descriptor_suffix: STORE_STATEMENT_DESCRIPTOR_SUFFIX,
      metadata: {
        kind: "store_order",
        orderId: order.id,
        orderNumber: order.number,
        subscriptionId: sub.id,
        attempt: String(attempt),
      },
    },
    { idempotencyKey: `store-sub-${order.id}-pay-${previousPayments + 1}` },
  );
  unwrap(await prisma.storeOrder.update({ where: { id: order.id }, data: { stripePaymentIntentId: intent.id } }));
  unwrap(
    await prisma.storePayment.create({
      data: {
        order: { connect: { id: order.id } },
        provider: STORE_PAYMENT_METHOD.CARD,
        amountCents: order.totalCents,
        status: STORE_PAYMENT_ATTEMPT_STATUS.PENDING,
        stripePaymentIntentId: intent.id,
      },
    }),
  );

  let confirmed: AnyObject | null = null;
  let code: string | null = null;
  try {
    confirmed = await Stripe.paymentIntents.confirm(intent.id, { payment_method: sub.stripePaymentMethodId, off_session: true });
  } catch (error) {
    const raw = error as AnyObject;
    confirmed = raw?.raw?.payment_intent ?? raw?.payment_intent ?? null;
    code = raw?.decline_code ?? raw?.code ?? raw?.raw?.decline_code ?? raw?.raw?.code ?? null;
    console.warn("[store] recurring charge declined:", intent.id, code, raw?.message);
  }

  if (confirmed?.status === "succeeded") {
    await markStoreOrderPaid(context, order.id, {
      provider: STORE_PAYMENT_METHOD.CARD,
      stripePaymentIntentId: intent.id,
      stripeChargeId: typeof confirmed.latest_charge === "string" ? confirmed.latest_charge : confirmed.latest_charge?.id ?? null,
    });
    return "paid";
  }
  if (confirmed?.status === "processing") return "processing";

  const lastError = confirmed?.last_payment_error as AnyObject | undefined;
  return recordSubscriptionChargeFailure(context, {
    orderId: order.id,
    stripePaymentIntentId: intent.id,
    reason: failureReason(code ?? lastError?.decline_code ?? lastError?.code),
  });
}

/**
 * A charge of a recurring order failed (the answer of `chargeSubscriptionOrder` or the webhook,
 * whichever comes first: the `StorePayment` of the attempt is claimed so it counts once).
 */
export async function recordSubscriptionChargeFailure(
  context: KeystoneContext,
  input: { orderId: string; stripePaymentIntentId: string; reason: string },
): Promise<ChargeResult> {
  const prisma = storePrisma(context);
  const claimed = unwrap(
    await prisma.storePayment.updateMany({
      where: {
        orderId: input.orderId,
        stripePaymentIntentId: input.stripePaymentIntentId,
        status: STORE_PAYMENT_ATTEMPT_STATUS.PENDING,
      },
      data: { status: STORE_PAYMENT_ATTEMPT_STATUS.FAILED, errorMessage: input.reason },
    }),
  ) as { count: number };
  if (claimed.count !== 1) return "failed";

  unwrap(
    await prisma.storeOrder.updateMany({
      where: { id: input.orderId, status: STORE_ORDER_STATUS.OPEN, paymentStatus: STORE_PAYMENT_STATUS.PENDING },
      data: { paymentStatus: STORE_PAYMENT_STATUS.FAILED },
    }),
  );
  await addStoreOrderEvent(context, {
    orderId: input.orderId,
    type: STORE_ORDER_EVENT.PAYMENT_FAILED,
    message: `No pudimos cobrar tu tarjeta guardada: ${input.reason}`,
    isPublic: true,
    metadata: { reason: input.reason },
  });

  const found = unwrap(
    await prisma.storeSubscription.findFirst({ where: { currentOrderId: input.orderId }, select: { id: true } }),
  ) as { id: string } | null;
  const sub = found ? await loadSubscription(context, found.id) : null;
  if (!sub) return "failed";
  const order = unwrap(
    await prisma.storeOrder.findUnique({ where: { id: input.orderId }, select: { id: true, number: true, totalCents: true } }),
  ) as AnyObject | null;

  const attempts = sub.failedAttempts + 1;
  if (attempts >= STORE_SUBSCRIPTION_MAX_ATTEMPTS) {
    await pauseAfterFailures(context, { ...sub, failedAttempts: attempts }, order, input.reason);
    return "paused";
  }

  const moved = unwrap(
    await prisma.storeSubscription.updateMany({
      where: { id: sub.id, failedAttempts: sub.failedAttempts },
      data: {
        failedAttempts: attempts,
        nextRetryAt: new Date(Date.now() + STORE_SUBSCRIPTION_RETRY_MS),
        lastFailureReason: input.reason,
      },
    }),
  ) as { count: number };
  if (moved.count !== 1) return "failed";

  const buyer = sub.userId ? await loadStoreBuyer(context, sub.userId) : null;
  const left = STORE_SUBSCRIPTION_MAX_ATTEMPTS - attempts;
  notifyOwner(
    context,
    sub,
    NOTIFICATION_TYPE.STORE_SUBSCRIPTION_PAYMENT_FAILED,
    "No pudimos procesar el pago de tu pedido recurrente",
    `${order?.number ?? "Tu pedido"} está pendiente de pago. ${input.reason} Lo intentamos de nuevo en dos días, o cambia tu tarjeta.`,
  );
  if (buyer) {
    void sendStoreSubscriptionEmail("payment_failed", {
      to: buyer.email,
      firstName: firstName(buyer),
      subscriptionId: sub.id,
      label: subscriptionLabel(sub),
      orderNumber: order?.number ?? null,
      reason: input.reason,
      retriesLeft: left,
    });
  }
  return "failed";
}

/** Last failure of a cycle: the order is cancelled (stock back, nothing charged) and the recurring order paused. */
async function pauseAfterFailures(
  context: KeystoneContext,
  sub: SubscriptionRow,
  order: AnyObject | null,
  reason: string,
): Promise<void> {
  const prisma = storePrisma(context);
  const paused = unwrap(
    await prisma.storeSubscription.updateMany({
      where: { id: sub.id, status: { in: [STORE_SUBSCRIPTION_STATUS.ACTIVE, STORE_SUBSCRIPTION_STATUS.PAUSED] } },
      data: {
        status: STORE_SUBSCRIPTION_STATUS.PAYMENT_FAILED,
        currentOrderId: null,
        failedAttempts: sub.failedAttempts,
        nextRetryAt: null,
        lastFailureReason: reason,
        pausedReason: "No pudimos cobrar tu tarjeta después de varios intentos.",
      },
    }),
  ) as { count: number };
  if (order?.id) {
    await cancelUnpaidStoreOrder(context, order.id, {
      reason: `No pudimos cobrar tu pedido recurrente después de ${STORE_SUBSCRIPTION_MAX_ATTEMPTS} intentos.`,
    });
  }
  if (paused.count !== 1) return;

  notifyOwner(
    context,
    sub,
    NOTIFICATION_TYPE.STORE_SUBSCRIPTION_PAUSED,
    "Pausamos tu pedido recurrente",
    "No pudimos cobrar tu tarjeta después de varios intentos. Cámbiala para reanudarlo.",
  );
  void notify(context, {
    audience: "platform_admins",
    product: "pet",
    type: NOTIFICATION_TYPE.STORE_ADMIN_SUBSCRIPTION_PAUSED,
    title: "Pedido recurrente pausado por pagos fallidos",
    body: `${order?.number ?? "Un pedido"}: ${reason}`,
    entityType: "StoreSubscription",
    entityId: sub.id,
  });
  const buyer = sub.userId ? await loadStoreBuyer(context, sub.userId) : null;
  if (buyer) {
    void sendStoreSubscriptionEmail("paused", {
      to: buyer.email,
      firstName: firstName(buyer),
      subscriptionId: sub.id,
      label: subscriptionLabel(sub),
      orderNumber: order?.number ?? null,
    });
  }
}

/** Gives up on the open order of a cycle (the owner cancelled the recurring order). */
export async function cancelCurrentCycleOrder(context: KeystoneContext, orderId: string | null, actorId: string | null): Promise<void> {
  if (!orderId) return;
  await cancelUnpaidStoreOrder(context, orderId, { reason: "Cancelaste tu pedido recurrente antes de pagar este pedido.", actorId });
}

// ─── Reminder ───────────────────────────────────────────────────────────────────────────────

/** The upcoming-order reminder, once per cycle (claimed with `reminderSentFor`). */
export async function sendSubscriptionReminder(context: KeystoneContext, subscriptionId: string): Promise<boolean> {
  const prisma = storePrisma(context);
  const sub = await loadSubscription(context, subscriptionId);
  const runDate = dayOf(sub?.nextRunDate);
  if (!sub || !runDate || !sub.userId || sub.status !== STORE_SUBSCRIPTION_STATUS.ACTIVE) return false;
  const claimed = unwrap(
    await prisma.storeSubscription.updateMany({
      where: {
        id: sub.id,
        nextRunDate: dayValue(runDate),
        OR: [{ reminderSentFor: null }, { reminderSentFor: { not: dayValue(runDate) } }],
      },
      data: { reminderSentFor: dayValue(runDate) },
    }),
  ) as { count: number };
  if (claimed.count !== 1) return false;

  const buyer = await loadStoreBuyer(context, sub.userId);
  if (!buyer) return false;
  const plan = await planCycle(context, sub, { apply: false });
  const day = new Date(`${runDate}T12:00:00.000Z`).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "short",
    timeZone: "America/Mexico_City",
  });
  const pending = plan.raises.filter((raise) => raise.needsConfirmation).length;
  notifyOwner(
    context,
    sub,
    NOTIFICATION_TYPE.STORE_SUBSCRIPTION_UPCOMING,
    `Tu pedido recurrente se crea el ${day}`,
    plan.quote
      ? `Total estimado: ${formatStoreMoney(plan.quote.totalCents)}.${pending ? ` ${pending === 1 ? "Un precio subió y necesita" : `${pending} precios subieron y necesitan`} tu confirmación.` : ""} Puedes editarlo o saltarlo.`
      : "Revisa tu pedido: ahora mismo no hay productos disponibles para enviarte.",
  );
  void sendStoreSubscriptionEmail("upcoming", {
    to: buyer.email,
    firstName: firstName(buyer),
    subscriptionId: sub.id,
    label: subscriptionLabel(sub),
    lines: emailLines(plan.quote),
    totalCents: plan.quote?.totalCents,
    runDate,
    raises: plan.raises,
  });
  return true;
}
