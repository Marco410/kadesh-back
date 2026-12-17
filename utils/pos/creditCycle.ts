import { POS_AI_TRIAL_CREDITS, POS_TIER_LIMITS } from "../../models/Pos/constants";
import { COMPANY_APP_STATUS } from "../../models/Saas/SaasCompanyApp/constants";
import type { PosAppState } from "./app";

/**
 * The month of Kadesh POS AI credits. It does not follow the calendar: it starts the day the trial
 * or the paid plan starts and renews every month on that day, so activating a few days before the
 * end of a month never gives two months of credits.
 *
 * - Trial: counts from its activation. A trial (14 days) is one cycle.
 * - Paid plan: counts from the first day it is charged (`SaasCompanyApp.creditsAnchorAt`). A plan
 *   taken during the trial starts when the trial ends, and until then the trial's cycle goes on.
 *   Changing plans does not move it.
 */

/** Adds months in UTC, keeping the day; a shorter month uses its last day (Jan 31 → Feb 28). */
export function addMonthsUtc(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

/** The cycle `now` falls in. Always measured from the anchor, so short months do not shift the day. */
export function creditCycleAt(anchor: Date, now: Date = new Date()): { start: Date; end: Date } {
  if (now < anchor) return { start: anchor, end: addMonthsUtc(anchor, 1) };
  let months = (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + (now.getUTCMonth() - anchor.getUTCMonth());
  if (addMonthsUtc(anchor, months) > now) months -= 1;
  return { start: addMonthsUtc(anchor, months), end: addMonthsUtc(anchor, months + 1) };
}

/**
 * Credits of the running cycle. The trial has its own amount, also when a plan was already taken:
 * the plan's credits come once it starts being paid (`creditsAnchorAt`).
 */
export function monthlyCreditsOf(app: PosAppState): number {
  const onTrial = app.status === COMPANY_APP_STATUS.TRIAL || (app.subscribed && !app.creditsAnchorAt);
  return onTrial ? POS_AI_TRIAL_CREDITS : POS_TIER_LIMITS[app.tier].aiCredits;
}

/** When the next credits arrive, or null when none will (trial without a plan, cancelled plan). */
export function nextCreditsAt(app: PosAppState, now: Date = new Date()): Date | null {
  if (!app.subscribed || (app.status !== COMPANY_APP_STATUS.ACTIVE && app.status !== COMPANY_APP_STATUS.GRACE)) return null;
  // Plan taken during the trial: it starts when the trial ends (Stripe's current period end).
  const next = app.creditsAnchorAt ? creditCycleAt(app.creditsAnchorAt, now).end : app.currentPeriodEnd;
  if (next && app.cancelAtPeriodEnd && app.currentPeriodEnd && next >= app.currentPeriodEnd) return null;
  return next;
}

type PosCredits = { planAllowance: number; posAllowance: number; bonusAllowance: number; used: number };

/**
 * How much of a period's use came out of each part. The order is always the same: Negocios plan,
 * then the POS's monthly credits, then purchased ones (which do not expire).
 */
export function splitUsage(p: PosCredits): { posUsed: number; bonusUsed: number } {
  const afterPlan = Math.max(0, p.used - p.planAllowance);
  const posUsed = Math.min(p.posAllowance, afterPlan);
  return { posUsed, bonusUsed: Math.min(p.bonusAllowance, afterPlan - posUsed) };
}

/**
 * A new cycle inside the same calendar period: what was left of the old one expires and the new
 * credits come in. What was spent stays covered, so the balance is exactly the new credits plus
 * what was left of the purchased ones. Spent POS packs leave `bonusAllowance`: otherwise they
 * would look unspent and carry over again (`recurring`: the Negocios purchases, which do come back).
 */
export function renewPosCredits(p: PosCredits, monthly: number, recurring: number): { posAllowance: number; bonusAllowance: number } {
  const { posUsed, bonusUsed } = splitUsage(p);
  const packsUsed = Math.min(Math.max(0, bonusUsed - recurring), Math.max(0, p.bonusAllowance - recurring));
  return { posAllowance: posUsed + packsUsed + monthly, bonusAllowance: p.bonusAllowance - packsUsed };
}
