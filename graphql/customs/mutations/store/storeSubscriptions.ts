import type { KeystoneContext } from "@keystone-6/core/types";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import {
  STORE_CART_MAX_QUANTITY,
  STORE_SUBSCRIPTION_FREQUENCY_UNIT,
  STORE_SUBSCRIPTION_MAX_INTERVAL,
  STORE_SUBSCRIPTION_MAX_LINES,
  STORE_SUBSCRIPTION_MAX_PER_RUN,
  STORE_SUBSCRIPTION_MAX_PER_USER,
  STORE_SUBSCRIPTION_MAX_START_DAYS,
  STORE_SUBSCRIPTION_NAME_MAX,
  STORE_SUBSCRIPTION_PRICE_STATUS,
  STORE_SUBSCRIPTION_STATUS,
} from "../../../../models/Pet/Store/constants";
import { getSessionUserId, isPlatformAdmin } from "../../../../utils/access/tenant";
import { logActivity } from "../../../../utils/activity/logActivity";
import Stripe from "../../../../utils/intregrations/stripe";
import { validateStoreAddress, type StoreAddressInput } from "../../../../utils/store/address";
import { saveAddressFor } from "../../../../utils/store/savedAddress";
import { storePrisma } from "../../../../utils/store/catalog";
import { storeSubscriptionsEnabled } from "../../../../utils/store/config";
import { normalizeCartItems, quoteCart, type CartItemInput, type CartQuote } from "../../../../utils/store/pricing";
import { getStoreSettings } from "../../../../utils/store/settings";
import {
  addFrequency,
  anchorDayOf,
  cancelCurrentCycleOrder,
  chargeSubscriptionOrder,
  dayOf,
  dayValue,
  ensureStripeCustomer,
  frequencyOf,
  loadStoreBuyer,
  loadSubscription,
  readSetupCard,
  runSubscriptionCycle,
  sendSubscriptionReminder,
  subscriptionAddressData,
  type ChargeResult,
} from "../../../../utils/store/subscriptions";
import { mxToday, shiftDay } from "../../../../utils/usage/dailyUsageRollup";
import { storeSubscriptionDetail } from "../../queries/store/storeSubscriptions";

/**
 * What a person does with their recurring orders («Pedidos recurrentes»), and the daily cron that
 * runs them (`runStoreSubscriptions`, .github/workflows/run-store-subscriptions.yml).
 * The cycle itself (create, charge, retry, pause) lives in `utils/store/subscriptions.ts`.
 */

const typeDefs = `
  input StoreCreateSubscriptionInput {
    "Optional: the pet it is for. Must be one of the person's pets."
    petId: ID
    "Optional name («Croquetas del mes»)."
    name: String
    items: [StoreCartItemInput!]!
    "week | month"
    frequencyUnit: String!
    "Every N weeks or months (1 to 12)."
    frequencyInterval: Int!
    "YYYY-MM-DD (Mexico City day) of the first order: today up to 90 days ahead. Today = created and charged right away."
    startDate: String!
    address: StoreShippingAddressInput!
    "SetupIntent from startStoreSubscriptionSetup, already confirmed with Stripe Elements."
    setupIntentId: String!
  }

  input StoreUpdateSubscriptionInput {
    name: String
    "Link it to one of the person's pets."
    petId: ID
    "Unlink the pet."
    clearPet: Boolean
    "Replaces every line; each takes today's price as the accepted one."
    items: [StoreCartItemInput!]
    "week | month"
    frequencyUnit: String
    frequencyInterval: Int
    "YYYY-MM-DD: move the next order (tomorrow up to 365 days ahead)."
    nextRunDate: String
    address: StoreShippingAddressInput
  }

  type StoreSubscriptionSetupResult {
    success: Boolean!
    message: String!
    "Confirm it with Stripe Elements (stripe.confirmSetup), then send its id."
    clientSecret: String
  }

  type StoreSubscriptionResult {
    success: Boolean!
    message: String!
    "null | STORE_CLOSED | LOGIN_REQUIRED | NOT_FOUND | INVALID | LIMIT | CARD_INVALID | CART_CHANGED | ERROR"
    code: String
    subscription: StoreSubscriptionDetail
    "When an order was created right away (it starts today, or a card change retried the pending one)."
    orderNumber: String
    "paid | processing | failed | paused"
    chargeStatus: String
  }

  type RunStoreSubscriptionsResult {
    success: Boolean!
    message: String!
    reminders: Int!
    created: Int!
    paid: Int!
    failed: Int!
    retried: Int!
  }
`;

const definition = `
  startStoreSubscriptionSetup: StoreSubscriptionSetupResult!
  createMyStoreSubscription(input: StoreCreateSubscriptionInput!): StoreSubscriptionResult!
  updateMyStoreSubscription(id: ID!, input: StoreUpdateSubscriptionInput!): StoreSubscriptionResult!
  pauseMyStoreSubscription(id: ID!): StoreSubscriptionResult!
  resumeMyStoreSubscription(id: ID!): StoreSubscriptionResult!
  skipMyStoreSubscriptionCycle(id: ID!): StoreSubscriptionResult!
  cancelMyStoreSubscription(id: ID!): StoreSubscriptionResult!
  acceptMyStoreSubscriptionPrices(id: ID!, itemIds: [ID!]): StoreSubscriptionResult!
  updateMyStoreSubscriptionPaymentMethod(id: ID!, setupIntentId: String!): StoreSubscriptionResult!
  runStoreSubscriptions(secret: String!): RunStoreSubscriptionsResult!
`;

type AnyObject = Record<string, any>;

type CreateInput = {
  petId?: string | null;
  name?: string | null;
  items: CartItemInput[];
  frequencyUnit: string;
  frequencyInterval: number;
  startDate: string;
  address: StoreAddressInput;
  setupIntentId: string;
};

type UpdateInput = {
  name?: string | null;
  petId?: string | null;
  clearPet?: boolean | null;
  items?: CartItemInput[] | null;
  frequencyUnit?: string | null;
  frequencyInterval?: number | null;
  nextRunDate?: string | null;
  address?: StoreAddressInput | null;
};

const EMPTY = { code: null, subscription: null, orderNumber: null, chargeStatus: null };

function fail(code: string, message: string) {
  return { ...EMPTY, success: false, code, message };
}

function unwrap<T>(value: T | Error): T {
  if (value instanceof Error) throw value;
  return value;
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function validDay(value: string | null | undefined): string | null {
  const ymd = (value ?? "").trim();
  if (!DAY_PATTERN.test(ymd)) return null;
  const date = dayValue(ymd);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== ymd ? null : ymd;
}

function validFrequency(unit: string | null | undefined, interval: number | null | undefined) {
  const cleanUnit = (unit ?? "").trim();
  const cleanInterval = Math.floor(Number(interval));
  const units: string[] = Object.values(STORE_SUBSCRIPTION_FREQUENCY_UNIT);
  if (!units.includes(cleanUnit)) return null;
  if (!Number.isFinite(cleanInterval) || cleanInterval < 1 || cleanInterval > STORE_SUBSCRIPTION_MAX_INTERVAL) return null;
  return { unit: cleanUnit, interval: cleanInterval };
}

function cleanName(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, STORE_SUBSCRIPTION_NAME_MAX);
}

function formatDay(ymd: string): string {
  return new Date(`${ymd}T12:00:00.000Z`).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "long",
    timeZone: "America/Mexico_City",
  });
}

/** Signed in and recurring orders open (an admin can try them before launch). */
function gate(context: KeystoneContext): { userId: string } | ReturnType<typeof fail> {
  if (!storeSubscriptionsEnabled() && !isPlatformAdmin(context.session)) {
    return fail("STORE_CLOSED", "Los pedidos recurrentes aún no están disponibles.");
  }
  const userId = getSessionUserId(context.session);
  if (!userId) return fail("LOGIN_REQUIRED", "Inicia sesión para usar pedidos recurrentes.");
  return { userId };
}

async function isPetOwner(context: KeystoneContext, petId: string, userId: string): Promise<boolean> {
  const row = unwrap(await storePrisma(context).petOwner.findFirst({ where: { petId, userId }, select: { id: true } }));
  return Boolean(row);
}

/** Checks the lines of a recurring order: 1 to 20, each one for sale (a sold-out line is kept for later). */
async function checkItems(
  context: KeystoneContext,
  rawItems: CartItemInput[] | null | undefined,
  userId: string,
): Promise<{ ok: true; quote: CartQuote } | { ok: false; message: string }> {
  const items = normalizeCartItems(rawItems).map((item) => ({ ...item, quantity: Math.min(item.quantity, STORE_CART_MAX_QUANTITY) }));
  if (items.length === 0) return { ok: false, message: "Agrega al menos un producto." };
  if (items.length > STORE_SUBSCRIPTION_MAX_LINES) {
    return { ok: false, message: `Un pedido recurrente puede tener hasta ${STORE_SUBSCRIPTION_MAX_LINES} productos.` };
  }
  const quote = await quoteCart(context, items, { subscription: true, userId });
  const gone = quote.lines.find((line) => line.issue === "unavailable");
  if (gone) return { ok: false, message: `«${gone.name}» ya no está disponible.` };
  // Quantities as asked: a line short on stock today still asks for its full quantity next time.
  for (const line of quote.lines) line.quantity = line.requestedQuantity;
  return { ok: true, quote };
}

async function ownSubscription(context: KeystoneContext, id: string, userId: string) {
  const sub = await loadSubscription(context, id);
  return sub && sub.userId === userId ? sub : null;
}

async function answer(
  context: KeystoneContext,
  id: string,
  userId: string,
  message: string,
  extra: { orderNumber?: string | null; chargeStatus?: ChargeResult | null } = {},
) {
  return {
    ...EMPTY,
    success: true,
    message,
    subscription: await storeSubscriptionDetail(context, id, userId),
    orderNumber: extra.orderNumber ?? null,
    chargeStatus: extra.chargeStatus && extra.chargeStatus !== "skipped" ? extra.chargeStatus : null,
  };
}

function chargeMessage(charge: ChargeResult | null | undefined, orderNumber: string): string {
  if (charge === "paid") return `Listo: creamos y pagamos tu pedido ${orderNumber}.`;
  if (charge === "processing") return `Creamos tu pedido ${orderNumber}; el banco está confirmando el pago.`;
  return `Creamos tu pedido ${orderNumber}, pero no pudimos cobrarlo. Revisa tu tarjeta.`;
}

/** The day after `today` when `ymd` already passed (a resumed or reactivated recurring order). */
function notInThePast(ymd: string | null, today: string): string {
  return !ymd || ymd <= today ? shiftDay(today, 1) : ymd;
}

const resolver = {
  /** A SetupIntent to save the card a recurring order is charged to. */
  startStoreSubscriptionSetup: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const checked = gate(context);
    if (!("userId" in checked)) return { success: false, message: checked.message, clientSecret: null };
    try {
      const buyer = await loadStoreBuyer(context, checked.userId);
      if (!buyer) return { success: false, message: "Inicia sesión para usar pedidos recurrentes.", clientSecret: null };
      const customer = await ensureStripeCustomer(context, buyer);
      const intent = await Stripe.setupIntents.create({
        customer,
        usage: "off_session",
        payment_method_types: ["card"],
        metadata: { kind: "store_subscription", userId: buyer.id },
      });
      return { success: true, message: "Listo para guardar tu tarjeta.", clientSecret: intent.client_secret ?? null };
    } catch (error) {
      console.error("[startStoreSubscriptionSetup]", error);
      return { success: false, message: "No pudimos preparar el registro de tu tarjeta. Intenta de nuevo.", clientSecret: null };
    }
  },

  createMyStoreSubscription: async (_root: unknown, { input }: { input: CreateInput }, context: KeystoneContext) => {
    const checked = gate(context);
    if (!("userId" in checked)) return checked;
    const { userId } = checked;
    try {
      const prisma = storePrisma(context);
      const today = mxToday();
      const start = validDay(input.startDate);
      if (!start || start < today || start > shiftDay(today, STORE_SUBSCRIPTION_MAX_START_DAYS)) {
        return fail("INVALID", `Elige una fecha de hoy a ${STORE_SUBSCRIPTION_MAX_START_DAYS} días.`);
      }
      const frequency = validFrequency(input.frequencyUnit, input.frequencyInterval);
      if (!frequency) return fail("INVALID", "Elige cada cuánto quieres recibirlo.");
      const address = validateStoreAddress(input.address);
      if (!address.ok) return fail("INVALID", address.message);
      const petId = (input.petId ?? "").trim() || null;
      if (petId && !(await isPetOwner(context, petId, userId))) return fail("INVALID", "No encontramos esa mascota en tu cuenta.");

      const active = unwrap(
        await prisma.storeSubscription.count({ where: { userId, status: { not: STORE_SUBSCRIPTION_STATUS.CANCELLED } } }),
      ) as number;
      if (active >= STORE_SUBSCRIPTION_MAX_PER_USER) {
        return fail("LIMIT", `Puedes tener hasta ${STORE_SUBSCRIPTION_MAX_PER_USER} pedidos recurrentes. Cancela uno para crear otro.`);
      }

      const items = await checkItems(context, input.items, userId);
      if (!items.ok) return fail("CART_CHANGED", items.message);

      const buyer = await loadStoreBuyer(context, userId);
      if (!buyer) return fail("LOGIN_REQUIRED", "Inicia sesión para usar pedidos recurrentes.");
      const customer = await ensureStripeCustomer(context, buyer);
      const card = await readSetupCard(input.setupIntentId, customer);
      if (!card) return fail("CARD_INVALID", "No pudimos guardar tu tarjeta. Intenta de nuevo o usa otra.");

      const created = unwrap(
        await prisma.storeSubscription.create({
          data: {
            user: { connect: { id: userId } },
            ...(petId ? { pet: { connect: { id: petId } } } : {}),
            name: cleanName(input.name),
            status: STORE_SUBSCRIPTION_STATUS.ACTIVE,
            frequencyUnit: frequency.unit,
            frequencyInterval: frequency.interval,
            anchorDay: anchorDayOf(start),
            nextRunDate: dayValue(start),
            stripePaymentMethodId: card.paymentMethodId,
            cardBrand: card.brand,
            cardLast4: card.last4,
            cardExpMonth: card.expMonth,
            cardExpYear: card.expYear,
            ...subscriptionAddressData(address.data),
            items: {
              create: items.quote.lines.map((line) => ({
                variant: { connect: { id: line.variantId } },
                quantity: line.quantity,
                acceptedUnitPriceCents: line.unitPriceCents,
                priceStatus: STORE_SUBSCRIPTION_PRICE_STATUS.OK,
              })),
            },
          },
          select: { id: true },
        }),
      ) as { id: string };
      // Like the checkout: a new address goes to the address book (a saved one is found and skipped).
      await saveAddressFor(context, userId, address.data);

      void logActivity(context, {
        type: ACTIVITY_EVENT.PET_STORE_SUBSCRIPTION_CREATED,
        actorId: userId,
        summary: `Creó un pedido recurrente (${frequency.interval} ${frequency.unit})`,
        entityType: "StoreSubscription",
        entityId: created.id,
        metadata: { lines: items.quote.lines.length, pet: Boolean(petId), startsToday: start === today },
      });

      if (start === today) {
        const cycle = await runSubscriptionCycle(context, created.id, today);
        if (cycle.status === "created") {
          return answer(context, created.id, userId, chargeMessage(cycle.charge, cycle.orderNumber), {
            orderNumber: cycle.orderNumber,
            chargeStatus: cycle.charge,
          });
        }
        if (cycle.status === "nothing_to_buy") {
          return answer(context, created.id, userId, `Creamos tu pedido recurrente, pero hoy no pudimos armar el pedido: ${cycle.message}`);
        }
      }
      return answer(context, created.id, userId, `Listo. Tu primer pedido se crea el ${formatDay(start)}.`);
    } catch (error) {
      console.error("[createMyStoreSubscription]", error);
      return fail("ERROR", "No pudimos crear tu pedido recurrente. Intenta de nuevo.");
    }
  },

  updateMyStoreSubscription: async (_root: unknown, { id, input }: { id: string; input: UpdateInput }, context: KeystoneContext) => {
    const checked = gate(context);
    if (!("userId" in checked)) return checked;
    const { userId } = checked;
    try {
      const sub = await ownSubscription(context, id, userId);
      if (!sub) return fail("NOT_FOUND", "No encontramos ese pedido recurrente.");
      if (sub.status === STORE_SUBSCRIPTION_STATUS.CANCELLED) return fail("INVALID", "Este pedido recurrente ya está cancelado.");
      const prisma = storePrisma(context);
      const today = mxToday();
      const data: AnyObject = {};

      if (input.name !== undefined && input.name !== null) data.name = cleanName(input.name);
      if (input.clearPet) data.pet = { disconnect: true };
      else if (input.petId) {
        if (!(await isPetOwner(context, input.petId, userId))) return fail("INVALID", "No encontramos esa mascota en tu cuenta.");
        data.pet = { connect: { id: input.petId } };
      }
      if (input.frequencyUnit || input.frequencyInterval) {
        const frequency = validFrequency(input.frequencyUnit ?? sub.frequencyUnit, input.frequencyInterval ?? sub.frequencyInterval);
        if (!frequency) return fail("INVALID", "Elige cada cuánto quieres recibirlo.");
        data.frequencyUnit = frequency.unit;
        data.frequencyInterval = frequency.interval;
      }
      if (input.nextRunDate) {
        const next = validDay(input.nextRunDate);
        if (!next || next <= today || next > shiftDay(today, 365)) return fail("INVALID", "Elige una fecha a partir de mañana.");
        data.nextRunDate = dayValue(next);
        data.anchorDay = anchorDayOf(next);
        data.reminderSentFor = null;
      }
      if (input.address) {
        const address = validateStoreAddress(input.address);
        if (!address.ok) return fail("INVALID", address.message);
        Object.assign(data, subscriptionAddressData(address.data));
      }
      if (input.items) {
        const items = await checkItems(context, input.items, userId);
        if (!items.ok) return fail("CART_CHANGED", items.message);
        unwrap(await prisma.storeSubscriptionItem.deleteMany({ where: { subscriptionId: sub.id } }));
        data.items = {
          create: items.quote.lines.map((line) => ({
            variant: { connect: { id: line.variantId } },
            quantity: line.quantity,
            acceptedUnitPriceCents: line.unitPriceCents,
            priceStatus: STORE_SUBSCRIPTION_PRICE_STATUS.OK,
          })),
        };
      }
      if (Object.keys(data).length === 0) return answer(context, sub.id, userId, "Sin cambios.");
      unwrap(await prisma.storeSubscription.update({ where: { id: sub.id }, data }));
      void logActivity(context, {
        type: ACTIVITY_EVENT.PET_STORE_SUBSCRIPTION_UPDATED,
        actorId: userId,
        summary: "Editó un pedido recurrente",
        entityType: "StoreSubscription",
        entityId: sub.id,
        metadata: { fields: Object.keys(data).filter((key) => !key.startsWith("ship")) },
      });
      return answer(context, sub.id, userId, "Guardamos tus cambios.");
    } catch (error) {
      console.error("[updateMyStoreSubscription]", error);
      return fail("ERROR", "No pudimos guardar tus cambios. Intenta de nuevo.");
    }
  },

  pauseMyStoreSubscription: async (_root: unknown, { id }: { id: string }, context: KeystoneContext) => {
    const checked = gate(context);
    if (!("userId" in checked)) return checked;
    try {
      const moved = unwrap(
        await storePrisma(context).storeSubscription.updateMany({
          where: { id, userId: checked.userId, status: STORE_SUBSCRIPTION_STATUS.ACTIVE },
          data: { status: STORE_SUBSCRIPTION_STATUS.PAUSED, pausedReason: "Lo pausaste." },
        }),
      ) as { count: number };
      if (moved.count !== 1) return fail("INVALID", "Este pedido recurrente no está activo.");
      return answer(context, id, checked.userId, "Pausamos tu pedido recurrente. No se crearán pedidos hasta que lo reanudes.");
    } catch (error) {
      console.error("[pauseMyStoreSubscription]", error);
      return fail("ERROR", "No pudimos pausarlo. Intenta de nuevo.");
    }
  },

  resumeMyStoreSubscription: async (_root: unknown, { id }: { id: string }, context: KeystoneContext) => {
    const checked = gate(context);
    if (!("userId" in checked)) return checked;
    try {
      const sub = await ownSubscription(context, id, checked.userId);
      if (!sub) return fail("NOT_FOUND", "No encontramos ese pedido recurrente.");
      const resumable: string[] = [STORE_SUBSCRIPTION_STATUS.PAUSED, STORE_SUBSCRIPTION_STATUS.PAYMENT_FAILED];
      if (!resumable.includes(sub.status)) return fail("INVALID", "Este pedido recurrente no está en pausa.");
      const next = notInThePast(dayOf(sub.nextRunDate), mxToday());
      const moved = unwrap(
        await storePrisma(context).storeSubscription.updateMany({
          where: { id: sub.id, status: sub.status },
          data: {
            status: STORE_SUBSCRIPTION_STATUS.ACTIVE,
            pausedReason: "",
            nextRunDate: dayValue(next),
            ...(sub.status === STORE_SUBSCRIPTION_STATUS.PAYMENT_FAILED ? { failedAttempts: 0, lastFailureReason: "" } : {}),
          },
        }),
      ) as { count: number };
      if (moved.count !== 1) return fail("INVALID", "Este pedido recurrente no está en pausa.");
      return answer(context, sub.id, checked.userId, `Reanudamos tu pedido recurrente. El siguiente se crea el ${formatDay(next)}.`);
    } catch (error) {
      console.error("[resumeMyStoreSubscription]", error);
      return fail("ERROR", "No pudimos reanudarlo. Intenta de nuevo.");
    }
  },

  /** Skips the next delivery: `nextRunDate` moves one cycle ahead. */
  skipMyStoreSubscriptionCycle: async (_root: unknown, { id }: { id: string }, context: KeystoneContext) => {
    const checked = gate(context);
    if (!("userId" in checked)) return checked;
    try {
      const sub = await ownSubscription(context, id, checked.userId);
      if (!sub) return fail("NOT_FOUND", "No encontramos ese pedido recurrente.");
      if (sub.status !== STORE_SUBSCRIPTION_STATUS.ACTIVE) return fail("INVALID", "Solo se puede saltar una entrega de un pedido activo.");
      const current = dayOf(sub.nextRunDate);
      if (!current) return fail("INVALID", "Este pedido recurrente no tiene fecha.");
      const today = mxToday();
      let next = addFrequency(current, frequencyOf(sub));
      while (next <= today) next = addFrequency(next, frequencyOf(sub));
      const moved = unwrap(
        await storePrisma(context).storeSubscription.updateMany({
          where: { id: sub.id, nextRunDate: dayValue(current), status: STORE_SUBSCRIPTION_STATUS.ACTIVE },
          data: { nextRunDate: dayValue(next), reminderSentFor: null },
        }),
      ) as { count: number };
      if (moved.count !== 1) return fail("INVALID", "Tu pedido acaba de cambiar. Recarga e intenta de nuevo.");
      return answer(context, sub.id, checked.userId, `Saltamos la entrega del ${formatDay(current)}. La siguiente es el ${formatDay(next)}.`);
    } catch (error) {
      console.error("[skipMyStoreSubscriptionCycle]", error);
      return fail("ERROR", "No pudimos saltar la entrega. Intenta de nuevo.");
    }
  },

  cancelMyStoreSubscription: async (_root: unknown, { id }: { id: string }, context: KeystoneContext) => {
    const checked = gate(context);
    if (!("userId" in checked)) return checked;
    try {
      const sub = await ownSubscription(context, id, checked.userId);
      if (!sub) return fail("NOT_FOUND", "No encontramos ese pedido recurrente.");
      if (sub.status === STORE_SUBSCRIPTION_STATUS.CANCELLED) return answer(context, sub.id, checked.userId, "Ya estaba cancelado.");
      const moved = unwrap(
        await storePrisma(context).storeSubscription.updateMany({
          where: { id: sub.id, status: { not: STORE_SUBSCRIPTION_STATUS.CANCELLED } },
          data: { status: STORE_SUBSCRIPTION_STATUS.CANCELLED, cancelledAt: new Date(), currentOrderId: null, nextRetryAt: null },
        }),
      ) as { count: number };
      if (moved.count === 1) await cancelCurrentCycleOrder(context, sub.currentOrderId, checked.userId);
      void logActivity(context, {
        type: ACTIVITY_EVENT.PET_STORE_SUBSCRIPTION_CANCELLED,
        actorId: checked.userId,
        summary: "Canceló un pedido recurrente",
        entityType: "StoreSubscription",
        entityId: sub.id,
      });
      return answer(context, sub.id, checked.userId, "Cancelamos tu pedido recurrente. No se harán más cobros.");
    } catch (error) {
      console.error("[cancelMyStoreSubscription]", error);
      return fail("ERROR", "No pudimos cancelarlo. Intenta de nuevo.");
    }
  },

  /** Accepts today's price of lines that went up beyond the allowed raise. */
  acceptMyStoreSubscriptionPrices: async (
    _root: unknown,
    { id, itemIds }: { id: string; itemIds?: string[] | null },
    context: KeystoneContext,
  ) => {
    const checked = gate(context);
    if (!("userId" in checked)) return checked;
    try {
      const sub = await ownSubscription(context, id, checked.userId);
      if (!sub) return fail("NOT_FOUND", "No encontramos ese pedido recurrente.");
      const wanted = itemIds?.length ? new Set(itemIds) : null;
      const lines = sub.items.filter((item) => item.variantId && (!wanted || wanted.has(item.id)));
      if (lines.length === 0) return answer(context, sub.id, checked.userId, "No hay precios por aceptar.");
      const quote = await quoteCart(
        context,
        lines.map((item) => ({ variantId: item.variantId as string, quantity: item.quantity })),
        { subscription: true, userId: checked.userId },
      );
      const priceByVariant = new Map(quote.lines.map((line) => [line.variantId, line.unitPriceCents]));
      const prisma = storePrisma(context);
      let accepted = 0;
      for (const item of lines) {
        const price = priceByVariant.get(item.variantId as string) ?? 0;
        if (price <= 0) continue;
        unwrap(
          await prisma.storeSubscriptionItem.update({
            where: { id: item.id },
            data: { acceptedUnitPriceCents: price, priceStatus: STORE_SUBSCRIPTION_PRICE_STATUS.OK },
          }),
        );
        accepted += 1;
      }
      return answer(
        context,
        sub.id,
        checked.userId,
        accepted ? "Aceptaste los precios nuevos. Se incluyen desde el siguiente pedido." : "Esos productos no están disponibles por ahora.",
      );
    } catch (error) {
      console.error("[acceptMyStoreSubscriptionPrices]", error);
      return fail("ERROR", "No pudimos guardar los precios. Intenta de nuevo.");
    }
  },

  /**
   * Changes the card. A cycle waiting for payment is charged again right away to the new card, and
   * a recurring order paused for failed payments goes back to active.
   */
  updateMyStoreSubscriptionPaymentMethod: async (
    _root: unknown,
    { id, setupIntentId }: { id: string; setupIntentId: string },
    context: KeystoneContext,
  ) => {
    const checked = gate(context);
    if (!("userId" in checked)) return checked;
    try {
      const sub = await ownSubscription(context, id, checked.userId);
      if (!sub) return fail("NOT_FOUND", "No encontramos ese pedido recurrente.");
      if (sub.status === STORE_SUBSCRIPTION_STATUS.CANCELLED) return fail("INVALID", "Este pedido recurrente ya está cancelado.");
      const buyer = await loadStoreBuyer(context, checked.userId);
      if (!buyer) return fail("LOGIN_REQUIRED", "Inicia sesión para cambiar tu tarjeta.");
      const card = await readSetupCard(setupIntentId, await ensureStripeCustomer(context, buyer));
      if (!card) return fail("CARD_INVALID", "No pudimos guardar tu tarjeta. Intenta de nuevo o usa otra.");

      const reactivate = sub.status === STORE_SUBSCRIPTION_STATUS.PAYMENT_FAILED;
      unwrap(
        await storePrisma(context).storeSubscription.update({
          where: { id: sub.id },
          data: {
            stripePaymentMethodId: card.paymentMethodId,
            cardBrand: card.brand,
            cardLast4: card.last4,
            cardExpMonth: card.expMonth,
            cardExpYear: card.expYear,
            // A new card gets its own attempts. The reason stays while the cycle's order is unpaid,
            // so the alert does not go away before the charge below answers.
            failedAttempts: 0,
            ...(sub.currentOrderId ? {} : { lastFailureReason: "" }),
            ...(reactivate
              ? {
                  status: STORE_SUBSCRIPTION_STATUS.ACTIVE,
                  pausedReason: "",
                  nextRunDate: dayValue(notInThePast(dayOf(sub.nextRunDate), mxToday())),
                }
              : {}),
          },
        }),
      );

      if (sub.currentOrderId) {
        let charge: Awaited<ReturnType<typeof chargeSubscriptionOrder>>;
        try {
          charge = await chargeSubscriptionOrder(context, sub.id);
        } catch (error) {
          console.error("[updateMyStoreSubscriptionPaymentMethod] charge", error);
          return answer(
            context,
            sub.id,
            checked.userId,
            "Guardamos tu tarjeta, pero no pudimos cobrar tu pedido. Usa «Pagar ahora» o intenta en unos minutos.",
            { chargeStatus: "failed" },
          );
        }
        const order = unwrap(
          await storePrisma(context).storeOrder.findUnique({ where: { id: sub.currentOrderId }, select: { number: true } }),
        ) as { number: string } | null;
        const number = order?.number ?? "";
        return answer(
          context,
          sub.id,
          checked.userId,
          charge === "paid"
            ? `Guardamos tu tarjeta y pagamos tu pedido ${number}.`
            : charge === "processing"
              ? "Guardamos tu tarjeta; el banco está confirmando el pago."
              : "Guardamos tu tarjeta, pero el banco tampoco aceptó el cobro. Prueba con otra.",
          { orderNumber: number || null, chargeStatus: charge },
        );
      }
      return answer(context, sub.id, checked.userId, reactivate ? "Guardamos tu tarjeta y reanudamos tu pedido recurrente." : "Guardamos tu tarjeta.");
    } catch (error) {
      console.error("[updateMyStoreSubscriptionPaymentMethod]", error);
      return fail("ERROR", "No pudimos cambiar tu tarjeta. Intenta de nuevo.");
    }
  },

  /**
   * Cron (GitHub Actions, once a day): reminders of the next orders, the cycles due today and the
   * retries of failed charges. Up to STORE_SUBSCRIPTION_MAX_PER_RUN of each per run; the rest go in
   * the next one.
   */
  runStoreSubscriptions: async (_root: unknown, { secret }: { secret: string }, context: KeystoneContext) => {
    const counts = { reminders: 0, created: 0, paid: 0, failed: 0, retried: 0 };
    const expected = process.env.CRON_SECRET?.trim();
    if (!expected || secret !== expected) return { success: false, message: "No autorizado.", ...counts };
    if (!storeSubscriptionsEnabled()) return { success: true, message: "Pedidos recurrentes apagados.", ...counts };

    const prisma = storePrisma(context);
    const today = mxToday();
    const settings = await getStoreSettings(context);
    const errors: string[] = [];

    // 1) Reminders: next order within `subscriptionReminderDays`, not told yet for that date.
    try {
      const rows = unwrap(
        await prisma.$queryRaw`
          SELECT s."id" FROM "StoreSubscription" s
          WHERE s."status" = ${STORE_SUBSCRIPTION_STATUS.ACTIVE}
            AND s."nextRunDate" > ${today}::date
            AND s."nextRunDate" <= ${shiftDay(today, settings.subscriptionReminderDays)}::date
            AND (s."reminderSentFor" IS NULL OR s."reminderSentFor" <> s."nextRunDate")
            AND s."createdAt" < now() - interval '12 hours'
          ORDER BY s."nextRunDate" ASC
          LIMIT ${STORE_SUBSCRIPTION_MAX_PER_RUN}::int
        `,
      ) as Array<{ id: string }>;
      for (const { id } of rows) {
        try {
          if (await sendSubscriptionReminder(context, id)) counts.reminders += 1;
        } catch (error) {
          errors.push(`reminder ${id}`);
          console.error("[runStoreSubscriptions] reminder", id, error);
        }
      }
    } catch (error) {
      errors.push("reminders");
      console.error("[runStoreSubscriptions] reminders", error);
    }

    // 2) Cycles due today (or missed).
    const due = unwrap(
      await prisma.storeSubscription.findMany({
        where: { status: STORE_SUBSCRIPTION_STATUS.ACTIVE, currentOrderId: null, nextRunDate: { lte: dayValue(today) } },
        orderBy: [{ nextRunDate: "asc" }],
        take: STORE_SUBSCRIPTION_MAX_PER_RUN,
        select: { id: true },
      }),
    ) as Array<{ id: string }>;
    for (const { id } of due) {
      try {
        const cycle = await runSubscriptionCycle(context, id, today);
        if (cycle.status !== "created") continue;
        counts.created += 1;
        if (cycle.charge === "paid") counts.paid += 1;
        if (cycle.charge === "failed" || cycle.charge === "paused") counts.failed += 1;
      } catch (error) {
        errors.push(`cycle ${id}`);
        console.error("[runStoreSubscriptions] cycle", id, error);
      }
    }

    // 3) Retries of failed charges.
    const retries = unwrap(
      await prisma.storeSubscription.findMany({
        where: {
          status: STORE_SUBSCRIPTION_STATUS.ACTIVE,
          currentOrderId: { not: null },
          nextRetryAt: { lte: new Date() },
        },
        orderBy: [{ nextRetryAt: "asc" }],
        take: STORE_SUBSCRIPTION_MAX_PER_RUN,
        select: { id: true },
      }),
    ) as Array<{ id: string }>;
    for (const { id } of retries) {
      try {
        const charge = await chargeSubscriptionOrder(context, id);
        counts.retried += 1;
        if (charge === "paid") counts.paid += 1;
        if (charge === "failed" || charge === "paused") counts.failed += 1;
      } catch (error) {
        errors.push(`retry ${id}`);
        console.error("[runStoreSubscriptions] retry", id, error);
      }
    }

    const summary = `Avisos ${counts.reminders}, pedidos ${counts.created}, reintentos ${counts.retried}, pagados ${counts.paid}, fallidos ${counts.failed}.`;
    return {
      success: errors.length === 0,
      message: errors.length ? `${summary} Errores: ${errors.slice(0, 10).join(", ")}` : summary,
      ...counts,
    };
  },
};

export default { typeDefs, definition, resolver };
