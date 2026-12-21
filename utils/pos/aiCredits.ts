import type { KeystoneContext } from "@keystone-6/core/types";
import { ACTIVITY_EVENT, ACTIVITY_SOURCE, type ActivitySource } from "../../models/ActivityEvent/constants";
import { getPosAppState } from "./app";
import { monthlyCreditsOf, nextCreditsAt, splitUsage } from "./creditCycle";
import { PLAN_APP } from "../../models/Saas/SaasPlan/constants";
import { logActivity } from "../activity/logActivity";
import { getRemainingCredits } from "../helpers/tech/remaining_credits";
import { grantPosAiAllowance, grantPurchaseCredits } from "../saas/companyCredits";
import { posPrisma, unwrap } from "./errors";
import { logPosActivity, logPosActivityForSession } from "./activity";
import { POS_ACTIVITY } from "../../models/Pos/constants";

/**
 * Kadesh AI credits seen from the POS. The pool is the company's (shared with Negocios); the POS
 * adds its plan's credits every month, counted from the day the trial or the plan started
 * (utils/pos/creditCycle.ts), and sells its own packages (`SaasCredit.app = pos`).
 *
 * A package purchase is a Stripe PaymentIntent with `metadata.kind = pos_ai_credits`. A pending
 * `SaasPayment` is written before charging; whoever turns it from pending to succeeded first (the
 * mutation, the confirmation after 3D Secure or the webhook) grants the credits, so they are
 * granted once.
 */

export const POS_AI_CREDITS_KIND = "pos_ai_credits";

/** Start of the note of a package bought from the POS: "Plan y pago" lists those charges by it. */
export const POS_CREDITS_PAYMENT_NOTE = "Kadesh POS · ";

export type PosCreditPack = {
  id: string;
  name: string;
  credits: number;
  priceCents: number;
  previousPriceCents: number | null;
  currency: string;
  bestSeller: boolean;
};

export const POS_AI_CREDITS_TYPEDEFS = `
  type PosAiCreditPack {
    id: ID!
    name: String!
    credits: Int!
    priceCents: Int!
    previousPriceCents: Int
    currency: String!
    bestSeller: Boolean!
  }

  type PosAiCredits {
    "What is left this month: the month's own (plan and POS) plus purchased."
    remaining: Int!
    "Purchased credits still available (they carry over month to month)."
    purchased: Int!
    "Used this month."
    used: Int!
    "Credits the POS plan gives every cycle."
    monthlyIncluded: Int!
    "The POS's own credits still left in this cycle (prorated upgrades and a downgrade keep what was given)."
    includedLeft: Int!
    "When the next monthly credits arrive. Null during a trial or when the plan will not renew."
    renewsAt: String
    "Price of reading one photo."
    scanCredits: Int!
    packs: [PosAiCreditPack!]!
  }
`;

const toCents = (value: number | null | undefined) => Math.round((value ?? 0) * 100);

/** The POS packages on sale, cheapest first. */
export async function listPosCreditPacks(context: KeystoneContext): Promise<PosCreditPack[]> {
  const rows = unwrap(
    await posPrisma(context).saasCredit.findMany({
      where: { app: PLAN_APP.POS, active: true },
      orderBy: { cost: "asc" },
      take: 10,
      select: { id: true, name: true, creditsToAdd: true, cost: true, costOld: true, currency: true, bestSeller: true },
    }),
  ) as Array<{ id: string; name: string; creditsToAdd: number; cost: number | null; costOld: number | null; currency: string | null; bestSeller: boolean | null }>;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    credits: r.creditsToAdd,
    priceCents: toCents(r.cost),
    previousPriceCents: r.costOld ? toCents(r.costOld) : null,
    currency: (r.currency ?? "mxn").toUpperCase(),
    bestSeller: Boolean(r.bestSeller),
  }));
}

/**
 * The company's balance. Reading it also gives the POS credits of a cycle that just started, or
 * the ones missing when the period was created before the POS turned on.
 */
export async function posCreditBalance(context: KeystoneContext, companyId: string) {
  const app = await getPosAppState(context, companyId);
  const period = await grantPosAiAllowance(context, companyId);
  const credits = await getRemainingCredits(context, companyId, { forPos: true });
  const posAllowance = period.posAllowance ?? 0;
  const numbers = {
    planAllowance: period.planAllowance ?? 0,
    posAllowance,
    bonusAllowance: period.bonusAllowance ?? 0,
    used: period.used ?? 0,
  };
  return {
    remaining: credits.blockingReason ? 0 : credits.remainingQuota,
    purchased: credits.extraCredits ?? 0,
    used: credits.syncedCount ?? 0,
    // The trial's credits stay until the paid plan starts, even when the chosen plan has fewer.
    monthlyIncluded: monthlyCreditsOf(app),
    includedLeft: Math.max(0, posAllowance - splitUsage(numbers).posUsed),
    renewsAt: nextCreditsAt(app)?.toISOString() ?? null,
  };
}

type AnyObject = Record<string, any>;

/**
 * Grants a paid package once. `paymentIntent` must already be retrieved from Stripe (or come from
 * a verified webhook). Returns whether this call granted it.
 */
export async function settlePosCreditPurchase(
  context: KeystoneContext,
  paymentIntent: AnyObject,
  source: ActivitySource = ACTIVITY_SOURCE.SYSTEM,
): Promise<boolean> {
  const meta = paymentIntent?.metadata ?? {};
  if (meta.kind !== POS_AI_CREDITS_KIND) return false;
  const companyId = String(meta.companyId ?? "");
  const credits = Number(meta.credits ?? 0);
  if (!companyId || !(credits > 0)) return false;
  const prisma = posPrisma(context);

  if (paymentIntent.status !== "succeeded") {
    if (paymentIntent.status === "canceled" || paymentIntent.status === "requires_payment_method") {
      unwrap(
        await prisma.saasPayment.updateMany({
          where: { processorStripeChargeId: paymentIntent.id, status: "pending" },
          data: { status: "failed", stripeErrorMessage: `PaymentIntent ${paymentIntent.status}` },
        }),
      );
    }
    return false;
  }

  // Only one caller turns pending into succeeded.
  const claimed = unwrap(
    await prisma.saasPayment.updateMany({
      where: { processorStripeChargeId: paymentIntent.id, status: { in: ["pending", "failed"] } },
      data: { status: "succeeded", stripeErrorMessage: "" },
    }),
  ) as { count: number };
  if (!claimed.count) return false;

  const payment = unwrap(
    await prisma.saasPayment.findFirst({ where: { processorStripeChargeId: paymentIntent.id }, select: { id: true, userId: true } }),
  ) as { id: string; userId: string | null } | null;
  try {
    await grantPurchaseCredits(context, {
      companyId,
      amount: credits,
      paymentId: payment?.id ?? null,
      notes: `Kadesh POS: ${meta.packName ?? "paquete"} (+${credits})`,
      // A pack is bought once: it does not come back every month like Negocios purchases.
      recurring: false,
    });
  } catch (error) {
    // Give the claim back so Stripe's retry (or the next confirm) grants the credits.
    await prisma.saasPayment.updateMany({
      where: { processorStripeChargeId: paymentIntent.id, status: "succeeded" },
      data: { status: "pending" },
    });
    throw error;
  }
  void logActivity(context, {
    type: ACTIVITY_EVENT.CREDITS_PURCHASED,
    actorId: payment?.userId ?? null,
    companyId,
    entityType: "SaasPayment",
    entityId: payment?.id ?? null,
    summary: `Compró ${credits} créditos de Kadesh IA`,
    metadata: { credits, paymentIntentId: paymentIntent.id, amount: paymentIntent.amount, app: PLAN_APP.POS },
    source,
  });
  // The owner's log and Operaciones read PosActivity. From the webhook there is no session: the payer.
  const activity = {
    action: POS_ACTIVITY.CREDITS_PURCHASED,
    summary: `Compró ${credits} créditos de Kadesh IA`,
    entityType: "SaasPayment",
    entityId: payment?.id ?? null,
    amountCents: typeof paymentIntent.amount === "number" ? paymentIntent.amount : null,
  };
  if (context.session) logPosActivityForSession(context, companyId, activity);
  else logPosActivity(context, { companyId, userId: payment?.userId ?? null, staffId: null, staffName: "" }, activity);
  return true;
}
