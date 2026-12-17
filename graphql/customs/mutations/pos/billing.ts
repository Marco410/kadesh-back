import type { KeystoneContext } from "@keystone-6/core/types";
import { logPosActivityForSession } from "../../../../utils/pos/activity";
import { POS_ACTIVITY } from "../../../../models/Pos/constants";
import { assertFitsTier } from "../../../../utils/pos/plan";
import { POS_TIER, type PosTier } from "../../../../models/Pos/constants";
import Stripe from "../../../../utils/intregrations/stripe";
import { ACTIVITY_EVENT, ACTIVITY_SOURCE } from "../../../../models/ActivityEvent/constants";
import { COMPANY_APP_STATUS, effectiveCompanyAppStatus } from "../../../../models/Saas/SaasCompanyApp/constants";
import { logActivity } from "../../../../utils/activity/logActivity";
import { BillingError, assertStripePriceMatchesPlan, saveStripeCard } from "../../../../utils/saas/stripeBilling";
import { createRateLimiter } from "../../../../utils/security/rateLimit";
import { clearPosAppStateCache } from "../../../../utils/pos/app";
import {
  applyPosSubscription,
  findPosAppRow,
  findSellablePosPlan,
  pendingConfirmation,
  planSnapshot,
  recordPosInvoice,
  retrieveSubscription,
  str,
  stripeErrorMessage,
  type PosAppRow,
} from "../../../../utils/pos/billing";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { POS_AI_CREDITS_KIND, POS_CREDITS_PAYMENT_NOTE, settlePosCreditPurchase } from "../../../../utils/pos/aiCredits";
import { PLAN_APP } from "../../../../models/Saas/SaasPlan/constants";
import { requireBillingAdmin } from "../../queries/pos/billing";

/**
 * Kadesh POS billing, write side (see utils/pos/billing.ts). The card is created in the browser
 * with Stripe Elements (`pm_…`); the server checks it with Stripe, saves it and charges.
 * When the bank asks for 3D Secure, the result carries `clientSecret` and the browser confirms
 * it, then calls `posSyncSubscription`. The webhook reaches the same state on its own.
 *
 * Every mutation: the account administrator only; at most 10 billing attempts per company and
 * hour (card testing). Stripe calls: 2–5 per mutation; database: 2–4.
 */

const typeDefs = `
  type PosBillingResult {
    status: String
    clientSecret: String
    intent: String
    message: String
  }
`;

const definition = `
  posSubscribe(planId: ID!, paymentMethodId: String!): PosBillingResult!
  posSyncSubscription: PosBillingResult!
  posChangePaymentMethod(paymentMethodId: String!): PosBillingResult!
  posChangePlan(planId: ID!): PosBillingResult!
  posCancelSubscription: PosBillingResult!
  posResumeSubscription: PosBillingResult!
  "Buys a Kadesh AI credit package. Without paymentMethodId it charges the card the plan uses."
  posBuyAiCredits(packId: ID!, paymentMethodId: String): PosBillingResult!
  "After the browser confirmed 3D Secure for a package: grants it if the charge went through."
  posConfirmAiCredits(paymentIntentId: String!): PosBillingResult!
`;

const billingAttempts = createRateLimiter({ limit: 10, windowMs: 60 * 60 * 1000 });

type AnyObject = Record<string, any>;

async function guard(context: KeystoneContext) {
  const ids = await requireBillingAdmin(context);
  if (!process.env.STRIPE_SECRET_KEY) throw posRuleError("El cobro con tarjeta no está configurado.", "stripe_missing");
  if (!billingAttempts.hit(ids.companyId).ok) {
    throw posRuleError("Demasiados intentos. Espera una hora e intenta de nuevo.", "rate_limited");
  }
  return ids;
}

async function requireRow(context: KeystoneContext, companyId: string): Promise<PosAppRow> {
  const row = await findPosAppRow(context, companyId);
  if (!row) throw posRuleError("Este negocio aún no activa Kadesh POS.", "not_activated");
  return row;
}

function requireSubscription(row: PosAppRow): string {
  if (!row.stripeSubscriptionId) throw posRuleError("Aún no tienes un plan contratado.", "not_subscribed");
  return row.stripeSubscriptionId;
}

/** The Stripe customer of the paying account, created the first time. */
async function ensureCustomer(context: KeystoneContext, userId: string): Promise<string> {
  const prisma = posPrisma(context);
  const user = unwrap(
    await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, lastName: true, stripeCustomerId: true },
    }),
  ) as { id: string; email: string | null; name: string | null; lastName: string | null; stripeCustomerId: string | null } | null;
  if (!user) throw posRuleError("Inicia sesión de nuevo.", "no_session");
  if (user.stripeCustomerId) return user.stripeCustomerId;
  const customer = await Stripe.customers.create({
    email: user.email ?? undefined,
    name: [user.name, user.lastName].filter(Boolean).join(" ") || undefined,
    metadata: { userId: user.id },
  });
  unwrap(await prisma.user.update({ where: { id: user.id }, data: { stripeCustomerId: customer.id }, select: { id: true } }));
  return customer.id;
}

/**
 * Checks a card from the browser with Stripe (it must be a card, and not someone else's), makes
 * it the customer's default and keeps it as a `SaasPaymentMethod`. Returns the local id.
 */
async function saveCard(context: KeystoneContext, userId: string, customerId: string, stripePaymentMethodId: string) {
  try {
    return await saveStripeCard(context, { userId, customerId, stripePaymentMethodId });
  } catch (error) {
    if (error instanceof BillingError) throw posRuleError(error.message, error.reason);
    throw error;
  }
}

/** Stripe must charge what the plan shows: a mismatched price stops before any charge. */
async function checkPlanPrice(plan: Parameters<typeof assertStripePriceMatchesPlan>[0]) {
  try {
    await assertStripePriceMatchesPlan(plan);
  } catch (error) {
    if (error instanceof BillingError) throw posRuleError(error.message, error.reason);
    throw error;
  }
}

/** Re-reads the subscription from Stripe and writes what it says (state, first charge). */
async function syncFromStripe(context: KeystoneContext, row: PosAppRow, reason: string) {
  const subscription = await retrieveSubscription(requireSubscription(row));
  const status = await applyPosSubscription(context, row, subscription, { source: ACTIVITY_SOURCE.SYSTEM, reason });
  const invoice = subscription.latest_invoice;
  if (invoice && typeof invoice === "object" && invoice.status === "paid") {
    // After a plan change the charge belongs to the new plan, which `applyPosSubscription` just wrote.
    const fresh = (row.companyId ? await findPosAppRow(context, row.companyId) : null) ?? row;
    await recordPosInvoice(context, fresh, invoice, { failed: false, source: ACTIVITY_SOURCE.SYSTEM });
  }
  const pending = pendingConfirmation(subscription);
  return { status, clientSecret: pending?.clientSecret ?? null, intent: pending?.intent ?? null, message: null };
}

async function withStripe<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if ((error as AnyObject)?.extensions) throw error; // already a posRuleError
    throw posRuleError(stripeErrorMessage(error), "stripe_error");
  }
}

/** The card to charge a package to: a new one from the browser, or the one the plan uses. */
async function cardForPurchase(
  context: KeystoneContext,
  row: PosAppRow,
  userId: string,
  customerId: string,
  paymentMethodId: string | null | undefined,
): Promise<{ localId: string; stripeId: string }> {
  if (paymentMethodId) {
    const localId = await saveCard(context, userId, customerId, paymentMethodId);
    return { localId, stripeId: paymentMethodId };
  }
  if (!row.paymentMethodId) throw posRuleError("Agrega una tarjeta para comprar créditos.", "no_card");
  const card = unwrap(
    await posPrisma(context).saasPaymentMethod.findUnique({ where: { id: row.paymentMethodId }, select: { id: true, stripePaymentMethodId: true } }),
  ) as { id: string; stripePaymentMethodId: string } | null;
  if (!card?.stripePaymentMethodId) throw posRuleError("Agrega una tarjeta para comprar créditos.", "no_card");
  return { localId: card.id, stripeId: card.stripePaymentMethodId };
}

/** The tier a plan sells; a POS plan without one is the old Pro. */
function tierOfPlan(plan: { posTier?: string | null }): PosTier {
  return plan.posTier === POS_TIER.BASIC || plan.posTier === POS_TIER.BUSINESS ? plan.posTier : POS_TIER.PRO;
}

const resolver = {
  posSubscribe: async (
    _root: unknown,
    { planId, paymentMethodId }: { planId: string; paymentMethodId: string },
    context: KeystoneContext,
  ) => {
    const { userId, companyId } = await guard(context);
    const row = await requireRow(context, companyId);
    const plan = await findSellablePosPlan(context, planId);
    await assertFitsTier(context, companyId, tierOfPlan(plan));

    return withStripe(async () => {
      await checkPlanPrice(plan);
      if (row.stripeSubscriptionId) {
        const existing = (await Stripe.subscriptions.retrieve(row.stripeSubscriptionId)) as AnyObject;
        if (["active", "trialing", "past_due"].includes(existing.status)) {
          throw posRuleError("Ya tienes un plan. Cámbialo desde esta misma pantalla.", "already_subscribed");
        }
        // A first charge left waiting for 3D Secure: start over with the new card.
        if (existing.status === "incomplete") await Stripe.subscriptions.cancel(existing.id);
      }

      const customerId = await ensureCustomer(context, userId);
      const localCardId = await saveCard(context, userId, customerId, paymentMethodId);

      // The days of trial left are kept: the first charge comes when the trial ends.
      const now = Date.now();
      const trialEnd =
        effectiveCompanyAppStatus(row) === COMPANY_APP_STATUS.TRIAL && row.trialEndsAt && row.trialEndsAt.getTime() > now + 60 * 60 * 1000
          ? Math.floor(row.trialEndsAt.getTime() / 1000)
          : undefined;

      const subscription = (await Stripe.subscriptions.create({
        customer: customerId,
        items: [{ price: plan.stripePriceId }],
        default_payment_method: paymentMethodId,
        payment_behavior: "default_incomplete",
        payment_settings: { save_default_payment_method: "on_subscription", payment_method_types: ["card"] },
        ...(trialEnd ? { trial_end: trialEnd } : {}),
        metadata: { app: "pos", companyId, planId: plan.id },
        expand: ["latest_invoice.confirmation_secret", "pending_setup_intent"],
      })) as AnyObject;

      unwrap(
        await posPrisma(context).saasCompanyApp.update({
          where: { id: row.id },
          data: {
            ...planSnapshot(plan),
            billingUser: { connect: { id: userId } },
            paymentMethod: { connect: { id: localCardId } },
            stripeCustomerId: customerId,
            stripeSubscriptionId: subscription.id,
            cancelAtPeriodEnd: false,
          },
          select: { id: true },
        }),
      );
      clearPosAppStateCache(companyId);

      const fresh = { ...row, planId: plan.id, planName: plan.name, planCost: plan.cost, planFrequency: plan.frequency,
        planStripePriceId: plan.stripePriceId, billingUserId: userId, paymentMethodId: localCardId,
        stripeCustomerId: customerId, stripeSubscriptionId: subscription.id, cancelAtPeriodEnd: false };
      const status = await applyPosSubscription(context, fresh, subscription, { source: ACTIVITY_SOURCE.SYSTEM, reason: "subscribe" });
      const invoice = subscription.latest_invoice;
      if (invoice && typeof invoice === "object" && invoice.status === "paid") {
        await recordPosInvoice(context, fresh, invoice, { failed: false, source: ACTIVITY_SOURCE.SYSTEM });
      }

      void logActivity(context, {
        type: ACTIVITY_EVENT.BILLING_STATUS_CHANGED,
        companyId,
        entityType: "SaasCompanyApp",
        entityId: row.id,
        summary: `Contrató Kadesh POS ${plan.name ?? ""}`.trim(),
        metadata: { app: "pos", planId: plan.id, stripeSubscriptionId: subscription.id, trialEnd: trialEnd ?? null },
      });
      logPosActivityForSession(context, companyId, { action: POS_ACTIVITY.PLAN_CHANGED, summary: `Contrató ${plan.name ?? "Kadesh POS"}` });

      const pending = pendingConfirmation(subscription);
      return { status, clientSecret: pending?.clientSecret ?? null, intent: pending?.intent ?? null, message: null };
    });
  },

  /** After the browser confirmed 3D Secure (or saved the card for the trial). */
  posSyncSubscription: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const { companyId } = await requireBillingAdmin(context);
    const row = await requireRow(context, companyId);
    return withStripe(() => syncFromStripe(context, row, "sync"));
  },

  posChangePaymentMethod: async (
    _root: unknown,
    { paymentMethodId }: { paymentMethodId: string },
    context: KeystoneContext,
  ) => {
    const { userId, companyId } = await guard(context);
    const row = await requireRow(context, companyId);
    const subscriptionId = requireSubscription(row);
    return withStripe(async () => {
      const customerId = row.stripeCustomerId ?? (await ensureCustomer(context, userId));
      const localCardId = await saveCard(context, userId, customerId, paymentMethodId);
      await Stripe.subscriptions.update(subscriptionId, { default_payment_method: paymentMethodId });
      unwrap(
        await posPrisma(context).saasCompanyApp.update({
          where: { id: row.id },
          data: { paymentMethod: { connect: { id: localCardId } } },
          select: { id: true },
        }),
      );
      const fresh = { ...row, paymentMethodId: localCardId };

      // A charge pending (grace): try it now with the new card.
      const subscription = await retrieveSubscription(subscriptionId);
      const invoice = subscription.latest_invoice;
      if (subscription.status === "past_due" && invoice && typeof invoice === "object" && invoice.status === "open") {
        try {
          await Stripe.invoices.pay(invoice.id, { payment_method: paymentMethodId });
        } catch (error) {
          if ((error as AnyObject)?.code !== "invoice_payment_intent_requires_action") {
            return { status: effectiveCompanyAppStatus(fresh), clientSecret: null, intent: null, message: stripeErrorMessage(error) };
          }
        }
      }
      return syncFromStripe(context, fresh, "card_changed");
    });
  },

  posChangePlan: async (_root: unknown, { planId }: { planId: string }, context: KeystoneContext) => {
    const { companyId } = await guard(context);
    const row = await requireRow(context, companyId);
    const subscriptionId = requireSubscription(row);
    const plan = await findSellablePosPlan(context, planId);
    if (plan.id === row.planId) throw posRuleError("Ya estás en ese plan.", "same_plan");
    await assertFitsTier(context, companyId, tierOfPlan(plan));
    return withStripe(async () => {
      await checkPlanPrice(plan);
      const current = (await Stripe.subscriptions.retrieve(subscriptionId)) as AnyObject;
      const itemId = current.items?.data?.[0]?.id;
      if (!itemId) throw posRuleError("No encontramos tu plan en Stripe. Escríbenos a soporte.", "no_item");
      // The difference is charged now (prorated); the plan changes once that charge goes through.
      // A pending update (`pending_if_incomplete`) only takes items and proration settings, so a
      // scheduled cancellation is cleared in a second call, once the change went through.
      const updated = (await Stripe.subscriptions.update(subscriptionId, {
        items: [{ id: itemId, price: plan.stripePriceId }],
        proration_behavior: current.status === "trialing" ? "none" : "always_invoice",
        payment_behavior: "pending_if_incomplete",
      })) as AnyObject;
      if (!updated.pending_update && updated.cancel_at_period_end) {
        await Stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: false });
      }
      logPosActivityForSession(context, companyId, { action: POS_ACTIVITY.PLAN_CHANGED, summary: `Cambió al plan ${plan.name ?? ""}`.trim() });
      return syncFromStripe(context, row, "plan_changed");
    });
  },

  posCancelSubscription: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const { companyId } = await guard(context);
    const row = await requireRow(context, companyId);
    const subscriptionId = requireSubscription(row);
    return withStripe(async () => {
      await Stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: true });
      logPosActivityForSession(context, companyId, { action: POS_ACTIVITY.PLAN_CHANGED, summary: "Canceló el plan (sigue activo hasta el fin del periodo)" });
      return syncFromStripe(context, row, "cancel_requested");
    });
  },

  posResumeSubscription: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const { companyId } = await guard(context);
    const row = await requireRow(context, companyId);
    const subscriptionId = requireSubscription(row);
    return withStripe(async () => {
      await Stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: false });
      logPosActivityForSession(context, companyId, { action: POS_ACTIVITY.PLAN_CHANGED, summary: "Retiró la cancelación del plan" });
      return syncFromStripe(context, row, "cancel_withdrawn");
    });
  },

  posBuyAiCredits: async (
    _root: unknown,
    { packId, paymentMethodId }: { packId: string; paymentMethodId?: string | null },
    context: KeystoneContext,
  ) => {
    const { userId, companyId } = await guard(context);
    const row = await requireRow(context, companyId);
    const prisma = posPrisma(context);
    const pack = unwrap(
      await prisma.saasCredit.findFirst({
        where: { id: packId, app: PLAN_APP.POS, active: true },
        select: { id: true, name: true, cost: true, currency: true, creditsToAdd: true },
      }),
    ) as { id: string; name: string; cost: number | null; currency: string | null; creditsToAdd: number } | null;
    if (!pack || !(pack.cost && pack.cost > 0) || !(pack.creditsToAdd > 0)) {
      throw posRuleError("Ese paquete ya no está disponible.", "no_pack");
    }

    return withStripe(async () => {
      const customerId = row.stripeCustomerId ?? (await ensureCustomer(context, userId));
      const card = await cardForPurchase(context, row, userId, customerId, paymentMethodId);
      const amount = Math.round(pack.cost! * 100);
      // The intent first and the pending payment next, so a webhook or a retry finds it.
      const intent = (await Stripe.paymentIntents.create({
        amount,
        currency: (pack.currency ?? "mxn").toLowerCase(),
        customer: customerId,
        payment_method: card.stripeId,
        payment_method_types: ["card"],
        description: `${POS_CREDITS_PAYMENT_NOTE}${pack.name}`,
        metadata: { kind: POS_AI_CREDITS_KIND, app: PLAN_APP.POS, companyId, userId, packId: pack.id, packName: pack.name, credits: String(pack.creditsToAdd) },
      })) as AnyObject;
      await context.sudo().query.SaasPayment.createOne({
        data: {
          user: { connect: { id: userId } },
          paymentMethod: { connect: { id: card.localId } },
          paymentMethodType: "card",
          amount: String(amount / 100),
          status: "pending",
          processorStripeChargeId: intent.id,
          notes: `${POS_CREDITS_PAYMENT_NOTE}${pack.name}`,
        },
        query: "id",
      });
      const confirmed = (await Stripe.paymentIntents.confirm(intent.id, { payment_method: card.stripeId })) as AnyObject;
      if (confirmed.status === "succeeded") {
        await settlePosCreditPurchase(context, confirmed, ACTIVITY_SOURCE.WEB);
        return { status: "succeeded", clientSecret: null, intent: confirmed.id, message: `Se agregaron ${pack.creditsToAdd} créditos.` };
      }
      if (confirmed.status === "requires_action") {
        return { status: "requires_action", clientSecret: confirmed.client_secret, intent: confirmed.id, message: null };
      }
      await settlePosCreditPurchase(context, confirmed, ACTIVITY_SOURCE.WEB);
      throw posRuleError("El banco rechazó el cobro. Prueba con otra tarjeta.", "card_declined");
    });
  },

  posConfirmAiCredits: async (_root: unknown, { paymentIntentId }: { paymentIntentId: string }, context: KeystoneContext) => {
    const { companyId } = await requireBillingAdmin(context);
    if (!/^pi_[A-Za-z0-9]+$/.test(paymentIntentId ?? "")) throw posRuleError("Cobro no válido.", "bad_intent");
    return withStripe(async () => {
      const intent = (await Stripe.paymentIntents.retrieve(paymentIntentId)) as AnyObject;
      if (intent.metadata?.kind !== POS_AI_CREDITS_KIND || intent.metadata?.companyId !== companyId) {
        throw posRuleError("Cobro no válido.", "bad_intent");
      }
      await settlePosCreditPurchase(context, intent, ACTIVITY_SOURCE.WEB);
      if (intent.status === "succeeded") {
        return { status: "succeeded", clientSecret: null, intent: intent.id, message: `Se agregaron ${intent.metadata.credits} créditos.` };
      }
      return { status: intent.status, clientSecret: null, intent: intent.id, message: "El cobro no se completó." };
    });
  },
};

export default { typeDefs, definition, resolver };
