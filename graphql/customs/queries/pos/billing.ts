import type { KeystoneContext } from "@keystone-6/core/types";
import { countPosUsage } from "../../../../utils/pos/plan";
import { getPosAppState } from "../../../../utils/pos/app";
import { hasRole } from "../../../../auth/permissions";
import { Role } from "../../../../models/Role/constants";
import { PLAN_APP } from "../../../../models/Saas/SaasPlan/constants";
import { effectiveCompanyAppStatus } from "../../../../models/Saas/SaasCompanyApp/constants";
import { getSessionCompanyId, getSessionUserId } from "../../../../utils/access/tenant";
import { POS_PLAN_SELECT, findPosAppRow, findSellablePosPlan, stripeErrorMessage, toCents, type PosPlanRow } from "../../../../utils/pos/billing";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { getPosActor } from "../../../../utils/pos/actor";
import { registerDeviceClaim } from "../../../../utils/pos/registerDevice";
import { POS_SYSTEM_ROLE } from "../../../../models/Pos/permissions";
import Stripe from "../../../../utils/intregrations/stripe";
import { createRateLimiter } from "../../../../utils/security/rateLimit";
import { stripePeriodEnd } from "../../../../utils/saas/stripeSubscription";
import { POS_CREDITS_PAYMENT_NOTE } from "../../../../utils/pos/aiCredits";

/**
 * posBilling: the "Plan y pago" screen. The POS plans on sale, the company's plan and card, and
 * its last 12 charges. Only the account administrator (who can pay) sees it.
 *
 * Queries: app row 1, then plans, payments, card and usage (3 counts) in parallel. Fired when the screen opens.
 * The payments are the plan's charges and the AI credit packages bought from the POS.
 *
 * posPlanChangePreview: what changing plan charges today. Fired when the owner opens the change
 * dialog: 2 queries and 2 Stripe calls (the subscription and an invoice preview); 30 per hour.
 */

const typeDefs = `
  type PosBillingPlan {
    id: ID!
    name: String!
    priceCents: Int!
    previousPriceCents: Int
    currency: String!
    frequency: String!
    features: JSON
    bestSeller: Boolean!
    "basic, pro or business"
    tier: String!
  }

  type PosBillingCard {
    brand: String
    last4: String
    expMonth: String
    expYear: String
  }

  type PosBillingPayment {
    id: ID!
    amountCents: Int!
    status: String!
    createdAt: String!
    note: String
  }

  type PosBillingUsage {
    "basic, pro or business: the limits in force now (a trial without a plan: business)"
    tier: String!
    branches: Int!
    registers: Int!
    staff: Int!
  }

  type PosPlanChangePreview {
    "What is charged to the card today: the prorated difference minus the balance in favor (0 during the trial or when the new plan costs less)."
    chargeTodayCents: Int!
    "The part of today's difference paid with the customer's balance in favor (Stripe applies it before the card)."
    fromBalanceCents: Int!
    "The balance in favor the customer has before this change."
    balanceInFavorCents: Int!
    "What stays in favor of the business when the new plan costs less (Stripe discounts it from the next charges)."
    creditCents: Int!
    "Still in the trial: nothing is charged until nextChargeAt."
    trialing: Boolean!
    nextChargeAt: String
    nextChargeCents: Int!
  }

  type PosBilling {
    status: String
    trialEndsAt: String
    graceEndsAt: String
    currentPeriodEnd: String
    cancelAtPeriodEnd: Boolean!
    subscribed: Boolean!
    currentPlanId: ID
    currentPlanName: String
    currentPlanPriceCents: Int
    currentPlanFrequency: String
    card: PosBillingCard
    plans: [PosBillingPlan!]!
    payments: [PosBillingPayment!]!
    usage: PosBillingUsage!
  }
`;

const definition = `
  posBilling: PosBilling!
  posPlanChangePreview(planId: ID!): PosPlanChangePreview!
`;

const previewAttempts = createRateLimiter({ limit: 30, windowMs: 60 * 60 * 1000 });

type AnyObject = Record<string, any>;

/** A proration line, in both API shapes (before and after 2025-03 "basil"). */
function isProration(line: AnyObject): boolean {
  return Boolean(line?.proration ?? line?.parent?.subscription_item_details?.proration);
}

/**
 * Billing is for the account administrator, acting as the POS owner. A register device never
 * manages it, not even after the owner's PIN: a short PIN on a shared device does not prove who
 * owns the account. With the account password it gets a full session (`posLeaveRegisterMode`).
 */
export async function requireBillingAdmin(context: KeystoneContext): Promise<{ userId: string; companyId: string }> {
  const userId = getSessionUserId(context.session);
  const companyId = getSessionCompanyId(context.session);
  if (!userId || !companyId) throw posRuleError("Inicia sesión con la cuenta de tu negocio.", "no_session");
  const forbidden = () => posRuleError("Solo el dueño de la cuenta puede ver y cambiar el plan.", "forbidden");
  if (registerDeviceClaim(context.session)) {
    throw posRuleError("Este equipo es una caja. Para ver el plan escribe la contraseña de la cuenta en Plan y pago.", "register_device");
  }
  if (!hasRole(context.session, [Role.ADMIN_COMPANY])) throw forbidden();
  const { actor } = await getPosActor(context);
  if (actor?.roleKey !== POS_SYSTEM_ROLE.OWNER) throw forbidden();
  return { userId, companyId };
}

function planOut(plan: PosPlanRow) {
  return {
    id: plan.id,
    name: plan.name ?? "",
    priceCents: toCents(plan.cost),
    previousPriceCents: plan.costOld ? toCents(plan.costOld) : null,
    currency: (plan.currency ?? "mxn").toUpperCase(),
    frequency: plan.frequency ?? "",
    features: plan.planFeatures ?? null,
    bestSeller: Boolean(plan.bestSeller),
    tier: plan.posTier || "pro",
  };
}

const resolver = {
  posBilling: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const { companyId } = await requireBillingAdmin(context);
    const row = await findPosAppRow(context, companyId);
    if (!row) throw posRuleError("Este negocio aún no activa Kadesh POS.", "not_activated");

    const prisma = posPrisma(context);
    const [plans, payments, card, usage, app] = await Promise.all([
      prisma.saasPlan.findMany({
        where: { app: PLAN_APP.POS, active: true },
        orderBy: { cost: "asc" },
        take: 12,
        select: POS_PLAN_SELECT,
      }),
      prisma.saasPayment.findMany({
        where: {
          user: { companyId },
          OR: [{ plan: { app: PLAN_APP.POS } }, { planId: null, notes: { startsWith: POS_CREDITS_PAYMENT_NOTE } }],
        },
        orderBy: { createdAt: "desc" },
        take: 12,
        select: { id: true, amount: true, status: true, createdAt: true, notes: true },
      }),
      row.paymentMethodId
        ? prisma.saasPaymentMethod.findUnique({
            where: { id: row.paymentMethodId },
            select: { cardType: true, lastFourDigits: true, expMonth: true, expYear: true },
          })
        : null,
      countPosUsage(context, companyId),
      getPosAppState(context, companyId),
    ]).then((r) => [unwrap(r[0]), unwrap(r[1]), unwrap(r[2]), r[3], r[4]] as [PosPlanRow[], any[], any, Awaited<ReturnType<typeof countPosUsage>>, Awaited<ReturnType<typeof getPosAppState>>]);

    return {
      status: effectiveCompanyAppStatus(row),
      trialEndsAt: row.trialEndsAt?.toISOString() ?? null,
      graceEndsAt: row.graceEndsAt?.toISOString() ?? null,
      currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
      cancelAtPeriodEnd: Boolean(row.cancelAtPeriodEnd),
      subscribed: Boolean(row.stripeSubscriptionId),
      currentPlanId: row.planId,
      currentPlanName: row.planName,
      currentPlanPriceCents: row.planId ? toCents(row.planCost) : null,
      currentPlanFrequency: row.planFrequency,
      card: card
        ? { brand: card.cardType, last4: card.lastFourDigits, expMonth: card.expMonth, expYear: card.expYear }
        : null,
      plans: plans.map(planOut),
      usage: { tier: app.tier, ...usage },
      payments: payments.map((p) => ({
        id: p.id,
        amountCents: toCents(Number(p.amount)),
        status: p.status ?? "succeeded",
        createdAt: new Date(p.createdAt).toISOString(),
        note: p.notes ?? null,
      })),
    };
  },

  posPlanChangePreview: async (_root: unknown, { planId }: { planId: string }, context: KeystoneContext) => {
    const { companyId } = await requireBillingAdmin(context);
    if (!previewAttempts.hit(companyId).ok) throw posRuleError("Demasiados intentos. Espera unos minutos.", "rate_limited");
    const row = await findPosAppRow(context, companyId);
    if (!row?.stripeSubscriptionId) throw posRuleError("Aún no tienes un plan contratado.", "not_subscribed");
    const plan = await findSellablePosPlan(context, planId);
    const nextChargeCents = toCents(plan.cost);
    try {
      const subscription = (await Stripe.subscriptions.retrieve(row.stripeSubscriptionId)) as AnyObject;
      const periodEnd = stripePeriodEnd(subscription);
      if (subscription.status === "trialing") {
        const trialEnd = typeof subscription.trial_end === "number" ? subscription.trial_end : periodEnd;
        return {
          chargeTodayCents: 0,
          fromBalanceCents: 0,
          balanceInFavorCents: 0,
          creditCents: 0,
          trialing: true,
          nextChargeAt: typeof trialEnd === "number" ? new Date(trialEnd * 1000).toISOString() : null,
          nextChargeCents,
        };
      }
      const itemId = subscription.items?.data?.[0]?.id;
      if (!itemId) throw posRuleError("No encontramos tu plan en Stripe. Escríbenos a soporte.", "no_item");
      // The same change `posChangePlan` makes, priced by Stripe: only its proration lines are charged today.
      const preview = (await Stripe.invoices.createPreview({
        customer: subscription.customer,
        subscription: subscription.id,
        subscription_details: {
          items: [{ id: itemId, price: plan.stripePriceId! }],
          proration_behavior: "always_invoice",
          proration_date: Math.floor(Date.now() / 1000),
        },
      })) as AnyObject;
      const prorations = ((preview.lines?.data ?? []) as AnyObject[]).filter(isProration);
      const prorated = prorations.reduce((sum, line) => sum + (typeof line.amount === "number" ? line.amount : 0), 0);
      // The new plan's line ends when its next charge comes: the current period end for the same
      // interval, a year from today when moving from monthly to annual (Stripe restarts the period).
      const newPeriodEnd = prorations
        .filter((line) => typeof line.amount === "number" && line.amount > 0 && typeof line.period?.end === "number")
        .reduce<number | null>((latest, line) => Math.max(latest ?? 0, line.period.end), null);
      const nextCharge = newPeriodEnd ?? (typeof periodEnd === "number" ? periodEnd : null);
      // A negative customer balance is money in favor: Stripe pays the difference with it first.
      const inFavor = typeof preview.starting_balance === "number" ? Math.max(0, -preview.starting_balance) : 0;
      const difference = Math.max(0, prorated);
      const fromBalanceCents = Math.min(difference, inFavor);
      return {
        chargeTodayCents: difference - fromBalanceCents,
        fromBalanceCents,
        balanceInFavorCents: inFavor,
        creditCents: Math.max(0, -prorated),
        trialing: false,
        nextChargeAt: nextCharge ? new Date(nextCharge * 1000).toISOString() : null,
        nextChargeCents,
      };
    } catch (error) {
      if ((error as AnyObject)?.extensions) throw error;
      throw posRuleError(stripeErrorMessage(error), "stripe_error");
    }
  },
};

export default { typeDefs, definition, resolver };
