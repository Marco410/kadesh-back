import type { KeystoneContext } from "@keystone-6/core/types";
import { grantPosAiAllowance } from "../saas/companyCredits";
import Stripe from "../intregrations/stripe";
import { POS_GRACE_DAYS } from "../../models/Pos/constants";
import { COMPANY_APP, COMPANY_APP_STATUS, type CompanyAppStatus } from "../../models/Saas/SaasCompanyApp/constants";
import { PLAN_APP } from "../../models/Saas/SaasPlan/constants";
import { ACTIVITY_EVENT, type ActivitySource } from "../../models/ActivityEvent/constants";
import { logActivity } from "../activity/logActivity";
import { stripePeriodEnd } from "../saas/stripeSubscription";
import { clearPosAppStateCache } from "./app";
import { str } from "../saas/stripeBilling";
import { posPrisma, posRuleError, unwrap } from "./errors";

/**
 * Kadesh POS billing: one Stripe subscription per company, kept on its `SaasCompanyApp` row
 * (app = pos), never in `SaasCompanySubscription` (Negocios replaces every subscription there
 * when it changes plan). Charges are `SaasPayment` rows tied to a `pos` plan.
 *
 * Who writes the state:
 * - `posSubscribe` / `posSyncSubscription` / plan and card changes (graphql/customs/mutations/pos/billing.ts);
 * - the Stripe webhook (webhooks/stripePos.ts), for renewals, failures and cancellations.
 * Both go through `applyPosSubscription`, so there is one answer to "what does this Stripe state mean".
 *
 * Stripe state → POS state:
 * - active / trialing → active (selling);
 * - past_due → grace for `POS_GRACE_DAYS` (still selling), then read-only on its own
 *   (`effectiveCompanyAppStatus`);
 * - unpaid / canceled / incomplete_expired / paused → read-only (data kept, nothing new);
 * - incomplete (waiting for 3D Secure on the first charge) → unchanged.
 */

type AnyObject = Record<string, any>;

export const POS_APP_ROW_SELECT = {
  id: true,
  companyId: true,
  status: true,
  trialEndsAt: true,
  graceEndsAt: true,
  planId: true,
  planName: true,
  planCost: true,
  planFrequency: true,
  planStripePriceId: true,
  stripeCustomerId: true,
  stripeSubscriptionId: true,
  currentPeriodEnd: true,
  cancelAtPeriodEnd: true,
  creditsAnchorAt: true,
  billingUserId: true,
  paymentMethodId: true,
} as const;

export type PosAppRow = {
  id: string;
  companyId: string | null;
  status: string | null;
  trialEndsAt: Date | null;
  graceEndsAt: Date | null;
  planId: string | null;
  planName: string | null;
  planCost: number | null;
  planFrequency: string | null;
  planStripePriceId: string | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean | null;
  creditsAnchorAt: Date | null;
  billingUserId: string | null;
  paymentMethodId: string | null;
};

export type PosPlanRow = {
  id: string;
  name: string | null;
  cost: number | null;
  costOld: number | null;
  currency: string | null;
  frequency: string | null;
  planFeatures: unknown;
  bestSeller: boolean | null;
  stripePriceId: string | null;
  posTier: string | null;
};

export const POS_PLAN_SELECT = {
  id: true,
  name: true,
  cost: true,
  costOld: true,
  currency: true,
  frequency: true,
  planFeatures: true,
  bestSeller: true,
  stripePriceId: true,
  posTier: true,
} as const;

export { str } from "../saas/stripeBilling";

export function toCents(pesos: number | null | undefined): number {
  return typeof pesos === "number" && Number.isFinite(pesos) ? Math.round(pesos * 100) : 0;
}

export async function findPosAppRow(context: KeystoneContext, companyId: string): Promise<PosAppRow | null> {
  return unwrap(
    await posPrisma(context).saasCompanyApp.findFirst({
      where: { companyId, app: COMPANY_APP.POS },
      select: POS_APP_ROW_SELECT,
    }),
  ) as PosAppRow | null;
}

export async function findPosAppRowBySubscription(
  context: KeystoneContext,
  stripeSubscriptionId: string | null,
): Promise<PosAppRow | null> {
  if (!stripeSubscriptionId) return null;
  return unwrap(
    await posPrisma(context).saasCompanyApp.findFirst({
      where: { stripeSubscriptionId, app: COMPANY_APP.POS },
      select: POS_APP_ROW_SELECT,
    }),
  ) as PosAppRow | null;
}

/** A plan the POS can sell: `pos`, active and with a recurring Stripe price. */
export async function findSellablePosPlan(context: KeystoneContext, planId: string): Promise<PosPlanRow> {
  const plan = unwrap(
    await posPrisma(context).saasPlan.findFirst({
      where: { id: planId, app: PLAN_APP.POS, active: true },
      select: POS_PLAN_SELECT,
    }),
  ) as PosPlanRow | null;
  if (!plan) throw posRuleError("Ese plan ya no está disponible. Recarga la página.", "plan_not_found");
  if (!plan.stripePriceId) throw posRuleError("Ese plan aún no se puede contratar. Escríbenos a soporte.", "plan_no_price");
  return plan;
}

/** Stripe subscription status → POS app status. `null` means "leave it as it is". */
function statusFromStripe(stripeStatus: string | null): CompanyAppStatus | null {
  switch (stripeStatus) {
    case "active":
    case "trialing":
      return COMPANY_APP_STATUS.ACTIVE;
    case "past_due":
      return COMPANY_APP_STATUS.GRACE;
    case "unpaid":
    case "canceled":
    case "incomplete_expired":
    case "paused":
      return COMPANY_APP_STATUS.READ_ONLY;
    default:
      return null;
  }
}

const STATUS_LABELS: Record<string, string> = {
  [COMPANY_APP_STATUS.ACTIVE]: "activo",
  [COMPANY_APP_STATUS.GRACE]: "con pago pendiente",
  [COMPANY_APP_STATUS.READ_ONLY]: "en solo lectura",
  [COMPANY_APP_STATUS.TRIAL]: "en prueba",
  [COMPANY_APP_STATUS.CANCELLED]: "cancelado",
};

const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/**
 * Writes what a Stripe subscription says onto the POS row: state, grace, period end, cancel at
 * period end and, when the price changed (plan change), the plan snapshot. Only writes when
 * something changed. Returns the new status.
 */
export async function applyPosSubscription(
  context: KeystoneContext,
  row: PosAppRow,
  subscription: AnyObject,
  meta: { source: ActivitySource; occurredAt?: Date; reason: string; deleted?: boolean },
): Promise<string | null> {
  const stripeStatus = meta.deleted ? "canceled" : typeof subscription.status === "string" ? subscription.status : null;
  const mapped = statusFromStripe(stripeStatus);
  const status = mapped ?? row.status;
  const now = meta.occurredAt ?? new Date();

  let graceEndsAt = row.graceEndsAt;
  if (status === COMPANY_APP_STATUS.GRACE) {
    // The grace starts once, on the first failure; Stripe's retries do not extend it.
    if (row.status !== COMPANY_APP_STATUS.GRACE || !graceEndsAt) {
      graceEndsAt = new Date(now.getTime() + POS_GRACE_DAYS * 24 * 60 * 60 * 1000);
    }
  } else if (mapped) {
    graceEndsAt = null;
  }

  const periodEndUnix = stripePeriodEnd(subscription);
  const currentPeriodEnd = typeof periodEndUnix === "number" ? new Date(periodEndUnix * 1000) : row.currentPeriodEnd;
  const cancelAtPeriodEnd = meta.deleted ? false : Boolean(subscription.cancel_at_period_end || subscription.cancel_at);

  const data: Record<string, unknown> = {};
  if (status !== row.status) data.status = status;
  if (!sameTime(graceEndsAt, row.graceEndsAt)) data.graceEndsAt = graceEndsAt;
  if (!sameTime(currentPeriodEnd, row.currentPeriodEnd)) data.currentPeriodEnd = currentPeriodEnd;
  if (cancelAtPeriodEnd !== Boolean(row.cancelAtPeriodEnd)) data.cancelAtPeriodEnd = cancelAtPeriodEnd;
  // A plan taken during the trial is "active" but Stripe has not charged yet: `trialEndsAt` keeps
  // the day of the first charge, so the owner and Operaciones can tell it from a paying business.
  // Once Stripe charges ("active") it is cleared.
  const trialEndUnix = stripeStatus === "trialing" ? subscription.trial_end : null;
  const trialEndsAt =
    typeof trialEndUnix === "number" ? new Date(trialEndUnix * 1000) : status === COMPANY_APP_STATUS.ACTIVE ? null : row.trialEndsAt;
  if (!sameTime(trialEndsAt, row.trialEndsAt)) data.trialEndsAt = trialEndsAt;

  // The plan starts being paid: its month of AI credits counts from here. Not while Stripe still
  // says "trialing" (plan taken during the trial), nor on renewals, plan changes or a late payment.
  const wasRunning = row.status === COMPANY_APP_STATUS.ACTIVE || row.status === COMPANY_APP_STATUS.GRACE;
  if (stripeStatus === "active" && (!row.creditsAnchorAt || !wasRunning)) {
    const anchorUnix = subscription.billing_cycle_anchor;
    const anchor = typeof anchorUnix === "number" && anchorUnix * 1000 <= now.getTime() ? new Date(anchorUnix * 1000) : now;
    if (!sameTime(anchor, row.creditsAnchorAt)) data.creditsAnchorAt = anchor;
  }

  const priceId = str(subscription.items?.data?.[0]?.price);
  if (priceId && priceId !== row.planStripePriceId) {
    const plan = unwrap(
      await posPrisma(context).saasPlan.findFirst({ where: { stripePriceId: priceId }, select: POS_PLAN_SELECT }),
    ) as PosPlanRow | null;
    if (plan) Object.assign(data, planSnapshot(plan));
  }

  if (!Object.keys(data).length) return status;

  unwrap(await posPrisma(context).saasCompanyApp.update({ where: { id: row.id }, data, select: { id: true } }));
  clearPosAppStateCache(row.companyId);

  // The plan turning on gives its month of AI credits; a bigger plan gives the difference prorated
  // to what is left of the cycle (utils/saas/companyCredits.ts).
  if ((data.plan || data.status || data.creditsAnchorAt) && row.companyId) {
    await grantPosAiAllowance(context, row.companyId).catch((error: unknown) =>
      console.error("[pos] could not grant the plan's AI credits:", row.companyId, error),
    );
  }

  if (data.status) {
    const cancelled = status === COMPANY_APP_STATUS.READ_ONLY && stripeStatus === "canceled";
    void logActivity(context, {
      type: cancelled ? ACTIVITY_EVENT.BILLING_CANCELLED : ACTIVITY_EVENT.BILLING_STATUS_CHANGED,
      actorId: null,
      companyId: row.companyId,
      entityType: "SaasCompanyApp",
      entityId: row.id,
      summary: `Kadesh POS quedó ${STATUS_LABELS[status ?? ""] ?? status}`,
      metadata: { app: COMPANY_APP.POS, from: row.status, to: status, stripeStatus, reason: meta.reason },
      source: meta.source,
      occurredAt: meta.occurredAt,
    });
  }
  return status;
}

export function planSnapshot(plan: PosPlanRow): Record<string, unknown> {
  return {
    plan: { connect: { id: plan.id } },
    planName: plan.name ?? "",
    planCost: plan.cost ?? 0,
    planFrequency: plan.frequency ?? "",
    planCurrency: plan.currency ?? "mxn",
    planStripePriceId: plan.stripePriceId,
  };
}

/**
 * One `SaasPayment` per Stripe invoice (the invoice id is the reference, so the webhook and
 * `posSyncSubscription` never write it twice). Zero invoices (a trial start) are not payments.
 */
export async function recordPosInvoice(
  context: KeystoneContext,
  row: PosAppRow,
  invoice: AnyObject,
  outcome: { failed: boolean; source: ActivitySource; occurredAt?: Date },
): Promise<void> {
  const cents = outcome.failed ? invoice.amount_due : invoice.amount_paid;
  if (!invoice?.id || typeof cents !== "number" || cents <= 0) return;
  const attempt = typeof invoice.attempt_count === "number" ? invoice.attempt_count : 1;
  const ref = outcome.failed ? `${invoice.id}#${attempt}` : invoice.id;

  const prisma = posPrisma(context);
  const exists = unwrap(await prisma.saasPayment.findFirst({ where: { processorStripeChargeId: ref }, select: { id: true } }));
  if (exists) return;

  const planName = row.planName ? ` ${row.planName}` : "";
  const renewal = invoice.billing_reason === "subscription_cycle";
  await context.sudo().query.SaasPayment.createOne({
    data: {
      ...(row.billingUserId ? { user: { connect: { id: row.billingUserId } } } : {}),
      ...(row.paymentMethodId ? { paymentMethod: { connect: { id: row.paymentMethodId } } } : {}),
      ...(row.planId ? { plan: { connect: { id: row.planId } } } : {}),
      paymentMethodType: "card",
      amount: String(cents / 100),
      status: outcome.failed ? "failed" : "succeeded",
      processorStripeChargeId: ref,
      ...(outcome.failed ? { stripeErrorMessage: `Stripe no pudo cobrar (intento ${attempt})` } : {}),
      notes: `${row.planName || "Kadesh POS"} · ${invoiceKind(invoice, outcome.failed)} (Stripe ${invoice.id})`,
    },
    query: "id",
  });

  void logActivity(context, {
    type: outcome.failed ? ACTIVITY_EVENT.BILLING_PAYMENT_FAILED : ACTIVITY_EVENT.BILLING_RENEWED,
    actorId: row.billingUserId,
    companyId: row.companyId,
    entityType: "SaasCompanyApp",
    entityId: row.id,
    summary: outcome.failed
      ? `Falló el cobro de Kadesh POS (intento ${attempt})`
      : renewal
        ? `Se renovó Kadesh POS${planName}`
        : `Cobro de Kadesh POS${planName}`,
    ...(outcome.failed ? { success: false, errorMessage: "Stripe no pudo cobrar Kadesh POS" } : {}),
    metadata: {
      app: COMPANY_APP.POS,
      amount: cents / 100,
      currency: invoice.currency ?? null,
      billingReason: invoice.billing_reason ?? null,
      stripeInvoiceId: invoice.id,
    },
    source: outcome.source,
    occurredAt: outcome.occurredAt,
  });
}

/** What a charge was, for the owner's payment history. */
function invoiceKind(invoice: AnyObject, failed: boolean): string {
  if (failed) return "Cobro fallido";
  switch (invoice.billing_reason) {
    case "subscription_create":
      return "Primer cobro";
    case "subscription_cycle":
      return "Renovación";
    case "subscription_update":
      return "Cambio de plan";
    default:
      return "Cobro";
  }
}

// Shared with Kadesh Negocios.
export { pendingConfirmation, retrieveSubscription, stripeErrorMessage } from "../saas/stripeBilling";
