import type { KeystoneContext } from "@keystone-6/core/types";
import Stripe from "../intregrations/stripe";

/**
 * Stripe pieces shared by the two subscriptions of the platform: Kadesh Negocios
 * (`createCompanySubscription`, `utils/saas/negociosBilling.ts`) and Kadesh POS (`utils/pos/billing.ts`).
 * Reads both API shapes (before and after 2025-03 "basil").
 */

type AnyObject = Record<string, any>;

export function str(value: unknown): string | null {
  if (typeof value === "string" && value) return value;
  if (value && typeof value === "object" && typeof (value as AnyObject).id === "string") return (value as AnyObject).id;
  return null;
}

/** A Stripe error that a person can read: card declines come written for people. */
export class BillingError extends Error {
  constructor(message: string, readonly reason: string) {
    super(message);
    this.name = "BillingError";
  }
}

const STRIPE_INTERVAL: Record<string, string> = { monthly: "month", annual: "year", weekly: "week" };

/**
 * Refuses to sell a plan whose Stripe price charges something else than the plan says (amount,
 * currency or period): a price id copied from another plan would charge the wrong amount, and
 * the person sees one price and pays another. One Stripe call, only when someone contracts or
 * changes plan.
 */
export async function assertStripePriceMatchesPlan(plan: {
  name?: string | null;
  cost?: number | null;
  currency?: string | null;
  frequency?: string | null;
  stripePriceId?: string | null;
}): Promise<void> {
  if (!plan.stripePriceId) throw new BillingError("Ese plan aún no se puede contratar. Escríbenos a soporte.", "plan_no_price");
  const price = (await Stripe.prices.retrieve(plan.stripePriceId)) as AnyObject;
  const interval = STRIPE_INTERVAL[(plan.frequency ?? "").toLowerCase()];
  const matches =
    price.active !== false &&
    price.unit_amount === Math.round((plan.cost ?? 0) * 100) &&
    String(price.currency ?? "").toLowerCase() === String(plan.currency || "mxn").toLowerCase() &&
    (!interval || (price.recurring?.interval === interval && (price.recurring?.interval_count ?? 1) === 1));
  if (!matches) {
    console.error("[billing] plan price differs from Stripe:", {
      plan: plan.name,
      priceId: plan.stripePriceId,
      planCents: Math.round((plan.cost ?? 0) * 100),
      stripeCents: price.unit_amount,
      stripeInterval: price.recurring?.interval ?? null,
      active: price.active,
    });
    throw new BillingError(
      "Este plan tiene un precio distinto en el sistema de cobro, así que no se cobró nada. Escríbenos a soporte y lo corregimos.",
      "price_mismatch",
    );
  }
}

/** Asks Stripe for the subscription and its last invoice (used after the browser confirms a card). */
export async function retrieveSubscription(stripeSubscriptionId: string): Promise<AnyObject> {
  return Stripe.subscriptions.retrieve(stripeSubscriptionId, {
    expand: ["latest_invoice.confirmation_secret", "pending_setup_intent"],
  });
}

/**
 * What the browser has to confirm, if anything: an open charge (3D Secure, or a decline the bank
 * explains to the person) or, when the subscription starts in trial, saving the card for later.
 */
export function pendingConfirmation(subscription: AnyObject): { clientSecret: string; intent: "payment" | "setup" } | null {
  const invoice = subscription.latest_invoice;
  if (invoice && typeof invoice === "object" && invoice.status === "open" && invoice.confirmation_secret?.client_secret) {
    return { clientSecret: invoice.confirmation_secret.client_secret, intent: "payment" };
  }
  const setup = subscription.pending_setup_intent;
  if (setup && typeof setup === "object" && setup.client_secret && setup.status !== "succeeded") {
    return { clientSecret: setup.client_secret, intent: "setup" };
  }
  return null;
}

/**
 * Charges the open first invoice of a subscription created with `default_incomplete` (Stripe does
 * not try that charge on its own). A card that goes through leaves the subscription active in this
 * same call; a bank that asks for 3D Secure leaves it pending for the browser; a decline throws the
 * Stripe card error. Returns the subscription as it stands afterwards.
 */
export async function chargeFirstInvoice(subscription: AnyObject, paymentMethodId: string): Promise<AnyObject> {
  const invoice = subscription.latest_invoice;
  const invoiceId = str(invoice);
  const isOpen = invoice && typeof invoice === "object" ? invoice.status === "open" : Boolean(invoiceId);
  if (!invoiceId || !isOpen) return subscription;
  try {
    await Stripe.invoices.pay(invoiceId, { payment_method: paymentMethodId });
  } catch (error) {
    if ((error as AnyObject)?.code !== "invoice_payment_intent_requires_action") throw error;
  }
  return retrieveSubscription(subscription.id);
}

/**
 * Why a subscription is not settled yet: the bank wants 3D Secure ("action", the browser finishes it)
 * or it declined the card ("declined", with Stripe's message for people). Reads the open invoice's
 * PaymentIntent; anything else (a card to save for a trial, a charge in process) counts as "action".
 */
export async function unsettledReason(
  subscription: AnyObject,
): Promise<{ reason: "action" | "declined"; message: string | null }> {
  const secret: unknown = subscription.latest_invoice?.confirmation_secret?.client_secret;
  const paymentIntentId = typeof secret === "string" ? secret.split("_secret_")[0] : null;
  if (!paymentIntentId?.startsWith("pi_")) return { reason: "action", message: null };
  const paymentIntent = (await Stripe.paymentIntents.retrieve(paymentIntentId)) as AnyObject;
  if (paymentIntent.status === "requires_payment_method" && paymentIntent.last_payment_error) {
    return { reason: "declined", message: cardErrorMessage(paymentIntent.last_payment_error) };
  }
  return { reason: "action", message: null };
}

/** Spanish lines for the card errors the server gets (Stripe writes those in English). */
const CARD_ERROR_MESSAGES: Record<string, string> = {
  insufficient_funds: "La tarjeta no tiene fondos suficientes. Intenta con otra.",
  expired_card: "La tarjeta está vencida. Intenta con otra.",
  incorrect_cvc: "El código de seguridad de la tarjeta no es correcto.",
  invalid_cvc: "El código de seguridad de la tarjeta no es correcto.",
  incorrect_number: "El número de la tarjeta no es correcto.",
  processing_error: "El banco tuvo un error al procesar la tarjeta. Intenta de nuevo en unos minutos.",
  lost_card: "El banco rechazó la tarjeta. Intenta con otra.",
  stolen_card: "El banco rechazó la tarjeta. Intenta con otra.",
  card_not_supported: "Esta tarjeta no acepta este tipo de cobro. Intenta con otra.",
  authentication_required: "Tu banco pide confirmar el pago. Intenta de nuevo y acepta la verificación.",
};
const CARD_DECLINED = "El banco rechazó la tarjeta. Intenta con otra o llama a tu banco.";

/** A card error from Stripe (`code`, `decline_code`) as a line for the person, in Spanish. */
export function cardErrorMessage(error: { code?: string | null; decline_code?: string | null } | null | undefined): string {
  return (
    CARD_ERROR_MESSAGES[error?.decline_code ?? ""] ?? CARD_ERROR_MESSAGES[error?.code ?? ""] ?? CARD_DECLINED
  );
}

/** Card errors become a line for the person; anything else gets a generic line. */
export function stripeErrorMessage(error: unknown): string {
  const e = error as AnyObject;
  if (e instanceof BillingError) return e.message;
  if (e?.type === "StripeCardError") return cardErrorMessage(e);
  return "No pudimos comunicarnos con el banco. Intenta de nuevo en unos minutos.";
}

/** Reference of a paid invoice, the same one the webhook uses, so a charge is never recorded twice. */
export function invoicePaymentRef(invoice: AnyObject): string {
  return (
    str(invoice.charge) ??
    str(invoice.payment_intent) ??
    str(invoice.payments?.data?.[0]?.payment?.payment_intent) ??
    str(invoice.payments?.data?.[0]?.payment?.charge) ??
    invoice.id
  );
}

/**
 * Attaches a card (`pm_…`, created by Stripe.js in the browser) to the customer, makes it the
 * default and saves it as a `SaasPaymentMethod` of the paying user. Returns the local id.
 * Refuses a card that belongs to another customer.
 */
export async function saveStripeCard(
  context: KeystoneContext,
  { userId, customerId, stripePaymentMethodId }: { userId: string; customerId: string; stripePaymentMethodId: string },
): Promise<string> {
  if (!/^pm_[A-Za-z0-9]+$/.test(stripePaymentMethodId)) throw new BillingError("Tarjeta no válida.", "bad_card");
  const pm = (await Stripe.paymentMethods.retrieve(stripePaymentMethodId)) as AnyObject;
  if (pm.type !== "card" || !pm.card) throw new BillingError("Solo se aceptan tarjetas.", "bad_card");
  const owner = str(pm.customer);
  if (owner && owner !== customerId) throw new BillingError("Tarjeta no válida.", "bad_card");
  if (!owner) await Stripe.paymentMethods.attach(stripePaymentMethodId, { customer: customerId });
  await Stripe.customers.update(customerId, { invoice_settings: { default_payment_method: stripePaymentMethodId } });

  const card = {
    cardType: pm.card.brand ?? "card",
    lastFourDigits: pm.card.last4 ?? "",
    expMonth: String(pm.card.exp_month ?? ""),
    expYear: String(pm.card.exp_year ?? ""),
    country: pm.card.country ?? null,
    ownerName: pm.billing_details?.name ?? "",
    postalCode: pm.billing_details?.address?.postal_code ?? null,
    stripeProcessorId: "stripe",
  };
  const prisma = context.sudo().prisma as any;
  const saved = await prisma.saasPaymentMethod.upsert({
    where: { stripePaymentMethodId },
    create: { ...card, stripePaymentMethodId, user: { connect: { id: userId } } },
    update: card,
    select: { id: true },
  });
  if (saved instanceof Error) throw saved; // Keystone's prisma returns errors as values
  if (!saved?.id) throw new BillingError("No pudimos guardar la tarjeta. Intenta de nuevo.", "card_not_saved");
  return saved.id as string;
}
