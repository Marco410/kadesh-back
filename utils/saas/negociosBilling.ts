import type { KeystoneContext } from "@keystone-6/core/types";
import Stripe from "../intregrations/stripe";
import { SUBSCRIPTION_STATUS } from "../../models/Saas/SaasCompanySubscription/constants";
import { PLAN_APP, PLAN_FREQUENCY } from "../../models/Saas/SaasPlan/constants";
import { ACTIVITY_EVENT, type ActivitySource } from "../../models/ActivityEvent/constants";
import { logActivity } from "../activity/logActivity";
import { grantPlanCreditsOnSubscription } from "./companyCredits";
import { stripePeriodEnd } from "./stripeSubscription";
import { unixToDay } from "./stripeSubscriptionSync";
import { invoicePaymentRef, str } from "./stripeBilling";

/**
 * Kadesh Negocios billing, after Stripe says yes.
 *
 * A plan is written locally (`SaasCompanySubscription`, the charge, the credits, the referral
 * commissions and `company.plan`) only once its Stripe subscription is active with the plan's
 * price. Until then nothing local changes: a declined card or an unfinished 3D Secure leaves the
 * company on the plan it had.
 *
 * Three callers reach `activateNegociosSubscription`, and it is idempotent for them:
 * - `createCompanySubscription`, when the charge goes through at once;
 * - `confirmCompanySubscription`, after the browser completes 3D Secure;
 * - the Stripe webhook (`invoice.paid`), when the person closed the tab after confirming.
 *
 * Everything is derived from Stripe: the plan from the subscription's price, the payer from the
 * customer, the card from the default payment method. No metadata is needed, so subscriptions
 * created before this change work too.
 */

type AnyObject = Record<string, any>;

const RUNNING_STATUSES = [SUBSCRIPTION_STATUS.ACTIVE, SUBSCRIPTION_STATUS.TRIALING, SUBSCRIPTION_STATUS.PAST_DUE];

type PlanRow = {
  id: string;
  name: string | null;
  cost: number | null;
  frequency: string | null;
  leadLimit: number | null;
  currency: string | null;
  planFeatures: unknown;
  stripePriceId: string | null;
  referralUpfrontCommissionPct: number | null;
  referralRecurringCommissionPct: number | null;
};

function prismaOf(context: KeystoneContext): any {
  return context.sudo().prisma as any;
}

function value<T>(result: T | Error): T {
  if (result instanceof Error) throw result;
  return result;
}

/** The price the subscription charges today (one item per Negocios subscription). */
export function subscriptionPriceId(subscription: AnyObject): string | null {
  return str(subscription.items?.data?.[0]?.price);
}

export function subscriptionItemId(subscription: AnyObject): string | null {
  return str(subscription.items?.data?.[0]);
}

/** Active with nothing pending: a plan change waiting for the bank is not applied yet. */
export function isSettled(subscription: AnyObject): boolean {
  return (subscription.status === "active" || subscription.status === "trialing") && !subscription.pending_update;
}

export async function findNegociosPlanByPrice(context: KeystoneContext, priceId: string | null): Promise<PlanRow | null> {
  if (!priceId) return null;
  return value(
    await prismaOf(context).saasPlan.findFirst({
      where: { stripePriceId: priceId, app: PLAN_APP.NEGOCIOS },
      select: {
        id: true,
        name: true,
        cost: true,
        frequency: true,
        leadLimit: true,
        currency: true,
        planFeatures: true,
        stripePriceId: true,
        referralUpfrontCommissionPct: true,
        referralRecurringCommissionPct: true,
      },
    }),
  );
}

/**
 * The company's paid subscription that Stripe is charging today, if any. A change of plan updates
 * this one in place instead of cancelling it and opening another.
 */
export async function findRunningStripeSubscription(
  context: KeystoneContext,
  companyId: string,
): Promise<{ local: { id: string; stripeSubscriptionId: string }; stripe: AnyObject } | null> {
  const local = value(
    await prismaOf(context).saasCompanySubscription.findFirst({
      where: {
        companyId,
        status: { in: RUNNING_STATUSES },
        stripeSubscriptionId: { not: null },
        planCost: { gt: 0 },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, stripeSubscriptionId: true },
    }),
  ) as { id: string; stripeSubscriptionId: string } | null;
  if (!local?.stripeSubscriptionId) return null;
  try {
    const stripe = (await Stripe.subscriptions.retrieve(local.stripeSubscriptionId)) as AnyObject;
    if (stripe.status !== "active" && stripe.status !== "trialing") return null;
    return { local, stripe };
  } catch {
    return null;
  }
}

function fallbackPeriodEnd(frequency: string | null): string {
  const d = new Date();
  const freq = (frequency ?? "").toLowerCase();
  if (freq === PLAN_FREQUENCY.ANNUAL) d.setFullYear(d.getFullYear() + 1);
  else if (freq === PLAN_FREQUENCY.WEEKLY) d.setDate(d.getDate() + 7);
  else d.setMonth(d.getMonth() + 1);
  return d.toISOString().slice(0, 10);
}

const inFlight = new Map<string, Promise<ActivationResult | null>>();

export type ActivationResult = { subscriptionId: string; paymentId: string | null; created: boolean; planName: string };

/**
 * Writes the plan locally once Stripe charges it. Returns null while it is not settled (or the
 * price is not a Negocios plan). Calling it again for the same subscription and price is a no-op.
 */
export async function activateNegociosSubscription(
  context: KeystoneContext,
  stripeSubscriptionId: string,
  opts: { source: ActivitySource; notes?: string | null },
): Promise<ActivationResult | null> {
  // The browser and the webhook can arrive at the same time: one write per subscription.
  const running = inFlight.get(stripeSubscriptionId);
  if (running) return running;
  const work = activate(context, stripeSubscriptionId, opts).finally(() => inFlight.delete(stripeSubscriptionId));
  inFlight.set(stripeSubscriptionId, work);
  return work;
}

async function activate(
  context: KeystoneContext,
  stripeSubscriptionId: string,
  opts: { source: ActivitySource; notes?: string | null },
): Promise<ActivationResult | null> {
  const prisma = prismaOf(context);
  const subscription = (await Stripe.subscriptions.retrieve(stripeSubscriptionId, {
    expand: ["latest_invoice", "default_payment_method"],
  })) as AnyObject;
  if (!isSettled(subscription)) return null;

  const priceId = subscriptionPriceId(subscription);
  const plan = await findNegociosPlanByPrice(context, priceId);
  if (!plan) return null;

  const customerId = str(subscription.customer);
  const user = value(
    await prisma.user.findFirst({
      where: { stripeCustomerId: customerId },
      select: { id: true, companyId: true, referredById: true },
    }),
  ) as { id: string; companyId: string | null; referredById: string | null } | null;
  if (!user?.companyId) return null;
  const companyId = user.companyId;

  // Already written for this price: nothing to do.
  const existing = value(
    await prisma.saasCompanySubscription.findFirst({
      where: { stripeSubscriptionId, planStripePriceId: priceId, status: { in: RUNNING_STATUSES } },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    }),
  ) as { id: string } | null;
  if (existing) return { subscriptionId: existing.id, paymentId: null, created: false, planName: plan.name ?? "" };

  // The same subscription with another plan, now paid: whoever changes plan is staying, so a
  // cancellation scheduled before no longer applies. Not for a plan already written (above): there
  // a scheduled cancellation is the person's latest decision. Also covers 3D Secure and the webhook.
  if (subscription.cancel_at_period_end) {
    try {
      await Stripe.subscriptions.update(stripeSubscriptionId, { cancel_at_period_end: false });
    } catch (error) {
      // The plan is paid: it is written anyway, and the person can still use "Reanudar".
      console.error("[negocios] could not clear the scheduled cancellation:", stripeSubscriptionId, error);
    }
  }

  // What the company had: replaced now that the new plan is paid.
  const previous = value(
    await prisma.saasCompanySubscription.findMany({
      where: { companyId, status: { in: RUNNING_STATUSES } },
      select: { id: true, stripeSubscriptionId: true, planCost: true, planLeadLimit: true },
    }),
  ) as Array<{ id: string; stripeSubscriptionId: string | null; planCost: number | null; planLeadLimit: number | null }>;
  const paidBefore = previous.filter((sub) => (sub.planCost ?? 0) > 0);
  const hadPaidSubscription = paidBefore.length > 0;

  for (const prev of previous) {
    // Another Stripe subscription (e.g. one left past due) stops charging; the same one was updated in place.
    if (prev.stripeSubscriptionId && prev.stripeSubscriptionId !== stripeSubscriptionId) {
      try {
        await Stripe.subscriptions.cancel(prev.stripeSubscriptionId);
      } catch {
        // Already cancelled or gone in Stripe.
      }
    }
    await context.sudo().query.SaasCompanySubscription.updateOne({
      where: { id: prev.id },
      data: { status: SUBSCRIPTION_STATUS.CANCELLED },
    });
    const pending = (await context.sudo().query.SaasReferralCommission.findMany({
      where: { subscription: { id: { equals: prev.id } }, status: { equals: "PENDING" } },
      query: "id",
    })) as Array<{ id: string }>;
    for (const commission of pending) {
      await context.sudo().query.SaasReferralCommission.updateOne({
        where: { id: commission.id },
        data: { status: "CANCELLED", notes: "Comisión cancelada por cambio de plan: la suscripción fue cancelada." },
      });
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  let periodEnd = unixToDay(stripePeriodEnd(subscription));
  if (!periodEnd || periodEnd <= today) periodEnd = fallbackPeriodEnd(plan.frequency);
  const planCost = plan.cost ?? 0;

  const created = (await context.sudo().query.SaasCompanySubscription.createOne({
    data: {
      company: { connect: { id: companyId } },
      plan: { connect: { id: plan.id } },
      planName: plan.name ?? "",
      planCost,
      planFrequency: plan.frequency ?? "",
      planLeadLimit: plan.leadLimit ?? 0,
      planCurrency: plan.currency ?? "",
      planStripePriceId: priceId,
      planFeatures: plan.planFeatures ?? undefined,
      status: subscription.status === "trialing" ? SUBSCRIPTION_STATUS.TRIALING : SUBSCRIPTION_STATUS.ACTIVE,
      activatedAt: today,
      currentPeriodEnd: periodEnd,
      stripeCustomerId: customerId,
      stripeSubscriptionId,
    },
    query: "id",
  })) as { id: string };
  const subscriptionId = created.id;

  // The charge that paid for it (none when it starts in trial). Same reference as the webhook.
  let paymentId: string | null = null;
  const invoice = subscription.latest_invoice;
  if (invoice && typeof invoice === "object" && invoice.status === "paid" && (invoice.amount_paid ?? 0) > 0) {
    const ref = invoicePaymentRef(invoice);
    const already = value(await prisma.saasPayment.findFirst({ where: { processorStripeChargeId: ref }, select: { id: true } }));
    if (!already) {
      const cardId = str(subscription.default_payment_method);
      const localCard = cardId
        ? (value(await prisma.saasPaymentMethod.findFirst({ where: { stripePaymentMethodId: cardId }, select: { id: true } })) as { id: string } | null)
        : null;
      const kind = previous.some((p) => p.stripeSubscriptionId === stripeSubscriptionId) ? "Cambio de plan" : "Suscripción";
      const payment = (await context.sudo().query.SaasPayment.createOne({
        data: {
          user: { connect: { id: user.id } },
          ...(localCard ? { paymentMethod: { connect: { id: localCard.id } } } : {}),
          paymentMethodType: "card",
          amount: String((invoice.amount_paid ?? 0) / 100),
          status: "succeeded",
          processorStripeChargeId: ref,
          plan: { connect: { id: plan.id } },
          subscription: { connect: { id: subscriptionId } },
          notes: opts.notes || `${kind}: ${plan.name ?? plan.id} (Stripe ${invoice.id})`,
        },
        query: "id",
      })) as { id: string };
      paymentId = payment.id;
    }
  }

  await grantPlanCreditsOnSubscription(context, {
    companyId,
    subscriptionId,
    planLeadLimit: plan.leadLimit ?? 0,
    // A change between paid plans: moving up gives the difference prorated to the rest of the month.
    previousPaidLeadLimit: hadPaidSubscription ? Math.max(...paidBefore.map((sub) => sub.planLeadLimit ?? 0)) : null,
  });

  if (!hadPaidSubscription && user.referredById) {
    await createReferralCommissions(context, {
      referrerId: user.referredById,
      userId: user.id,
      companyId,
      subscriptionId,
      plan,
      today,
    });
  }

  await context.sudo().query.SaasCompany.updateOne({
    where: { id: companyId },
    data: { plan: { connect: { id: plan.id } } },
  });

  void logActivity(context, {
    type: ACTIVITY_EVENT.BILLING_STATUS_CHANGED,
    actorId: user.id,
    companyId,
    entityType: "SaasCompanySubscription",
    entityId: subscriptionId,
    summary: hadPaidSubscription ? `Cambió al plan ${plan.name ?? ""}` : `Contrató el plan ${plan.name ?? ""}`,
    metadata: { planId: plan.id, stripeSubscriptionId, priceId },
    source: opts.source,
  });

  return { subscriptionId, paymentId, created: true, planName: plan.name ?? "" };
}

/** Referral commissions of a first paid subscription: one upfront and 12 monthly, pending. */
async function createReferralCommissions(
  context: KeystoneContext,
  args: { referrerId: string; userId: string; companyId: string; subscriptionId: string; plan: PlanRow; today: string },
) {
  const { plan, today } = args;
  const upfrontPct = plan.referralUpfrontCommissionPct ?? 0;
  const recurringPct = plan.referralRecurringCommissionPct ?? 0;
  if (upfrontPct <= 0 && recurringPct <= 0) return;

  const baseCost = plan.cost ?? 0;
  const currency = plan.currency ?? "mxn";
  const [actYear, actMonth, actDay] = today.split("-").map(Number);
  const activationDate = new Date(actYear, actMonth - 1, actDay);
  const addMonths = (date: Date, months: number) => {
    const d = new Date(date);
    d.setMonth(d.getMonth() + months);
    return d;
  };
  const common = {
    referrer: { connect: { id: args.referrerId } },
    referredUser: { connect: { id: args.userId } },
    company: { connect: { id: args.companyId } },
    subscription: { connect: { id: args.subscriptionId } },
    plan: { connect: { id: plan.id } },
    currency,
    status: "PENDING",
  };

  if (upfrontPct > 0) {
    await context.sudo().query.SaasReferralCommission.createOne({
      data: {
        ...common,
        type: "UPFRONT",
        percentage: upfrontPct,
        amount: Math.round(baseCost * (upfrontPct / 100)),
        periodIndex: 0,
        periodStart: today,
        periodEnd: today,
      },
    });
  }

  if (recurringPct > 0) {
    const recurringAmount = Math.round(baseCost * (recurringPct / 100));
    for (let i = 1; i <= 12; i++) {
      const periodStart = addMonths(activationDate, i - 1).toISOString().slice(0, 10);
      const periodEndPlus5 = addMonths(activationDate, i);
      periodEndPlus5.setDate(periodEndPlus5.getDate() + 5);
      await context.sudo().query.SaasReferralCommission.createOne({
        data: {
          ...common,
          type: "RECURRING",
          percentage: recurringPct,
          amount: recurringAmount,
          periodIndex: i,
          periodStart,
          periodEnd: periodEndPlus5.toISOString().slice(0, 10),
        },
      });
    }
  }
}
