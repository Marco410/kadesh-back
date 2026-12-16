import type { KeystoneContext } from "@keystone-6/core/types";
import { ACTIVITY_EVENT, ACTIVITY_SOURCE, type ActivitySource } from "../../models/ActivityEvent/constants";
import { POS_TIER_LIMITS } from "../../models/Pos/constants";
import { getPosAppState } from "./app";
import { PLAN_APP } from "../../models/Saas/SaasPlan/constants";
import { logActivity } from "../activity/logActivity";
import { getRemainingCredits } from "../helpers/tech/remaining_credits";
import { ensureSaasCompanyCreditPeriod, grantPosAiAllowance, grantPurchaseCredits } from "../saas/companyCredits";
import { posPrisma, unwrap } from "./errors";

/**
 * Kadesh AI credits seen from the POS. The pool is the company's (shared with Negocios); the POS
 * adds 50 a month while it is on trial or paid, and sells its own packages (`SaasCredit.app = pos`).
 *
 * A package purchase is a Stripe PaymentIntent with `metadata.kind = pos_ai_credits`. A pending
 * `SaasPayment` is written before charging; whoever turns it from pending to succeeded first (the
 * mutation, the confirmation after 3D Secure or the webhook) grants the credits, so they are
 * granted once.
 */

export const POS_AI_CREDITS_KIND = "pos_ai_credits";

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
    "Credits the POS includes every month."
    monthlyIncluded: Int!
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
 * The company's balance. The first read of a month after the POS turned on also gives the month's
 * POS credits when the period was created before (businesses that already had the POS).
 */
export async function posCreditBalance(context: KeystoneContext, companyId: string) {
  const [period, app] = await Promise.all([ensureSaasCompanyCreditPeriod(context, companyId), getPosAppState(context, companyId)]);
  const monthly = POS_TIER_LIMITS[app.tier].aiCredits;
  if ((period.posAllowance ?? 0) < monthly) await grantPosAiAllowance(context, companyId);
  const credits = await getRemainingCredits(context, companyId);
  return {
    remaining: credits.blockingReason ? 0 : credits.remainingQuota,
    purchased: credits.extraCredits ?? 0,
    used: credits.syncedCount ?? 0,
    monthlyIncluded: Math.max(monthly, period.posAllowance ?? 0),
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
  await grantPurchaseCredits(context, {
    companyId,
    amount: credits,
    paymentId: payment?.id ?? null,
    notes: `Kadesh POS: ${meta.packName ?? "paquete"} (+${credits})`,
  });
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
  return true;
}
