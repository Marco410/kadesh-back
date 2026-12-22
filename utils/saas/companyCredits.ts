/**
 * Créditos de leads por SaasCompany.
 *
 * Modelo: un SaasCompanyCreditPeriod por mes (planAllowance + posAllowance + bonusAllowance - used).
 * Cada movimiento queda registrado en SaasCompanyCreditLedger.
 * Al cambiar de mes se crea un periodo nuevo con used=0 y el cupo del plan de Negocios vence.
 * - Cupo de Kadesh POS: no sigue el mes calendario. Se renueva cada mes desde el día en que empezó
 *   la prueba o el plan (utils/pos/creditCycle.ts); al cambiar de mes solo pasa lo que le quedaba.
 * - Comprados en Negocios: se reaplican cada mes nuevo como bonusAllowance permanente (el total
 *   histórico, `SaasCompany.purchasedBonusCredits`), igual que antes de Kadesh POS.
 * - Paquetes de Kadesh POS: compra única. Lo que no se gastó pasa al mes siguiente (se gasta
 *   primero el cupo del mes y después lo comprado); no entran al total histórico.
 */
import { KeystoneContext } from "@keystone-6/core/types";
import { SUBSCRIPTION_STATUS } from "../../models/Saas/SaasCompanySubscription/constants";
import {
  COMPANY_CREDIT_LEDGER_REFERENCE_TYPE,
  COMPANY_CREDIT_LEDGER_TYPE,
} from "../../models/Saas/SaasCompanyCreditLedger/constants";
import { getFreePlanTrialInfo } from "./freePlanTrial";
import { ACTIVITY_EVENT } from "../../models/ActivityEvent/constants";
import { logActivity } from "../activity/logActivity";
import { isCompanyAppWritable } from "../../models/Saas/SaasCompanyApp/constants";
import { getPosAppState } from "../pos/app";
import { creditCycleAt, monthlyCreditsOf, renewPosCredits, splitUsage } from "../pos/creditCycle";

const PERIOD_FIELDS = "id periodKey year month planAllowance posAllowance posCycleStart posCycleCredits bonusAllowance used subscription { id }";

/** Snapshot de un periodo mensual de créditos de una empresa. */
export type SaasCompanyCreditPeriodRecord = {
  id: string;
  periodKey: string;
  year: number;
  month: number;
  planAllowance: number | null;
  posAllowance?: number | null;
  posCycleStart?: string | Date | null;
  posCycleCredits?: number | null;
  bonusAllowance: number | null;
  used: number | null;
  subscription?: { id: string } | null;
};

type ActiveSubscription = {
  id: string;
  planLeadLimit: number | null;
  planCost?: number | null;
  currentPeriodEnd?: string | null;
  activatedAt?: string | null;
  newCreditsAdded?: number | null;
};

/** Devuelve año y mes calendario actuales (mes 1-12). */
export function getCurrentPeriodParts(): { year: number; month: number } {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

/** Clave única del periodo: `companyId:year:month`. */
export function buildPeriodKey(
  companyId: string,
  year: number,
  month: number,
): string {
  return `${companyId}:${year}:${month}`;
}

/** Límite total del periodo: créditos del plan + los del POS + comprados. */
function getPeriodAllowance(period: SaasCompanyCreditPeriodRecord): number {
  return (period.planAllowance ?? 0) + (period.posAllowance ?? 0) + (period.bonusAllowance ?? 0);
}

type PosCycle = { start: Date; end: Date; monthly: number };

/** The POS cycle running now and what its plan gives, or null when the POS is off or paused. */
async function getPosCycle(context: KeystoneContext, companyId: string): Promise<PosCycle | null> {
  const app = await getPosAppState(context, companyId);
  const anchor = app.creditsAnchorAt ?? app.activatedAt;
  if (!isCompanyAppWritable(app.status) || !anchor) return null;
  const { start, end } = creditCycleAt(anchor);
  return { start, end, monthly: monthlyCreditsOf(app) };
}

/** Share of a window still ahead of `now`, between 0 and 1. */
function remainingShare(start: Date, end: Date, now: Date = new Date()): number {
  const total = end.getTime() - start.getTime();
  if (total <= 0) return 0;
  return Math.min(1, Math.max(0, (end.getTime() - now.getTime()) / total));
}

/**
 * Credits for moving up to a bigger plan inside a cycle that already gave credits: the difference,
 * prorated to what is left of the cycle (as Stripe prorates the charge). Moving up on the last day
 * gives almost nothing, so changing plan up and down does not buy a month of credits.
 */
function upgradeCredits(difference: number, start: Date, end: Date): number {
  return difference > 0 ? Math.round(difference * remainingShare(start, end)) : 0;
}

/** A period's numbers without nulls. */
function periodNumbers(period: SaasCompanyCreditPeriodRecord) {
  return {
    planAllowance: period.planAllowance ?? 0,
    posAllowance: period.posAllowance ?? 0,
    bonusAllowance: period.bonusAllowance ?? 0,
    used: period.used ?? 0,
  };
}

/** Same cycle, or an older one than the credits already given (never give a cycle twice). */
function cycleAlreadyGiven(period: SaasCompanyCreditPeriodRecord, cycleStart: Date): boolean {
  return !!period.posCycleStart && new Date(period.posCycleStart).getTime() >= cycleStart.getTime();
}

type NewPeriodPosCredits = { posAllowance: number; posCycleStart: Date | null; posCycleCredits: number };

/**
 * POS credits of a new calendar period. The calendar month changing is not a new POS cycle: while
 * the cycle is the same, only what was left of it moves to the new period.
 */
function newPeriodPosCredits(
  cycle: PosCycle | null,
  last: SaasCompanyCreditPeriodRecord | null,
): NewPeriodPosCredits {
  if (!cycle) return { posAllowance: 0, posCycleStart: null, posCycleCredits: 0 };
  if (!last || !cycleAlreadyGiven(last, cycle.start)) {
    return { posAllowance: cycle.monthly, posCycleStart: cycle.start, posCycleCredits: cycle.monthly };
  }
  const numbers = periodNumbers(last);
  const given = last.posCycleCredits ?? 0;
  const left = numbers.posAllowance - splitUsage(numbers).posUsed;
  return {
    posAllowance: left + upgradeCredits(cycle.monthly - given, cycle.start, cycle.end),
    posCycleStart: new Date(last.posCycleStart!),
    posCycleCredits: Math.max(given, cycle.monthly),
  };
}

/**
 * Purchased credits for a new month: the lifetime total bought in Negocios (it comes back every
 * month, as it always did) plus what was left of one-time Kadesh POS packs in the last period.
 * The POS part is the last period's purchased credits above the lifetime total, capped by what
 * was left of that period (the month's own allowance is spent first).
 */
function newPeriodPurchased(recurring: number, last: SaasCompanyCreditPeriodRecord | null): number {
  if (!last) return recurring;
  const posPacks = Math.max(0, (last.bonusAllowance ?? 0) - recurring);
  return recurring + Math.min(posPacks, getPeriodRemaining(last));
}

/** The company's latest period before the one being created. */
async function findLastPeriod(
  context: KeystoneContext,
  companyId: string,
  periodKey: string,
): Promise<SaasCompanyCreditPeriodRecord | null> {
  const [last] = (await context.sudo().query.SaasCompanyCreditPeriod.findMany({
    where: { company: { id: { equals: companyId } }, periodKey: { not: { equals: periodKey } } },
    orderBy: [{ year: "desc" }, { month: "desc" }],
    take: 1,
    query: PERIOD_FIELDS,
  })) as SaasCompanyCreditPeriodRecord[];
  return last ?? null;
}

/** Créditos disponibles en el periodo (nunca negativo). */
function getPeriodRemaining(period: SaasCompanyCreditPeriodRecord): number {
  return Math.max(0, getPeriodAllowance(period) - (period.used ?? 0));
}

/**
 * Evento cuando un consumo deja el periodo en 0: señal de upsell (y de por qué alguien dejó de extraer).
 * Solo en la transición, no en cada intento bloqueado.
 */
function logIfExhausted(
  context: KeystoneContext,
  companyId: string,
  period: SaasCompanyCreditPeriodRecord,
  consumed: number,
  ledgerType: string,
): void {
  if (getPeriodRemaining(period) > 0) return;
  const allowance = getPeriodAllowance(period);
  void logActivity(context, {
    type: ACTIVITY_EVENT.CREDITS_EXHAUSTED,
    companyId,
    entityType: "SaasCompanyCreditPeriod",
    entityId: period.id,
    summary: `Se acabaron los créditos del mes (${allowance})`,
    metadata: {
      allowance,
      used: period.used ?? 0,
      lastConsumption: consumed,
      ledgerType,
      periodKey: period.periodKey,
    },
  });
}

/** The free Negocios plan, once its trial days are over. */
function isFreePlanExpired(subscription: ActiveSubscription): boolean {
  if (subscription.planCost == null || subscription.planCost > 0 || !subscription.activatedAt) return false;
  return getFreePlanTrialInfo(subscription.activatedAt, subscription.currentPeriodEnd).isExpired;
}

/** Suscripción ACTIVE o TRIALING más reciente de la empresa. */
async function getActiveSubscription(
  context: KeystoneContext,
  companyId: string,
): Promise<ActiveSubscription | null> {
  const [subscription] = await context
    .sudo()
    .query.SaasCompanySubscription.findMany({
      where: {
        company: { id: { equals: companyId } },
        status: { in: [SUBSCRIPTION_STATUS.ACTIVE, SUBSCRIPTION_STATUS.TRIALING] },
      },
      orderBy: [{ activatedAt: "desc" }],
      take: 1,
      query: "id planLeadLimit planCost activatedAt currentPeriodEnd newCreditsAdded",
    });

  return (subscription as ActiveSubscription | undefined) ?? null;
}

/**
 * Total acumulado de créditos comprados en la empresa.
 * Migra desde subscription.newCreditsAdded si aún no existe purchasedBonusCredits.
 */
async function getCompanyPurchasedBonus(
  context: KeystoneContext,
  companyId: string,
  subscription: ActiveSubscription | null,
): Promise<number> {
  const company = (await context.sudo().query.SaasCompany.findOne({
    where: { id: companyId },
    query: "id purchasedBonusCredits",
  })) as { purchasedBonusCredits?: number | null } | null;

  let purchasedBonus = company?.purchasedBonusCredits ?? 0;

  if (purchasedBonus < 1 && subscription?.newCreditsAdded) {
    purchasedBonus = subscription.newCreditsAdded;
    await context.sudo().query.SaasCompany.updateOne({
      where: { id: companyId },
      data: { purchasedBonusCredits: purchasedBonus },
    });
  }

  return purchasedBonus;
}

/** Uso del mes en el sistema anterior (SaasCompanyMonthlyLeadSync), para backfill. */
async function getLegacyMonthlyUsed(
  context: KeystoneContext,
  companyId: string,
  year: number,
  month: number,
): Promise<number> {
  const [record] = await context
    .sudo()
    .query.SaasCompanyMonthlyLeadSync.findMany({
      where: {
        company: { id: { equals: companyId } },
        year: { equals: year },
        month: { equals: month },
      },
      take: 1,
      query: "syncedCount",
    });

  return (record as { syncedCount?: number | null } | undefined)?.syncedCount ?? 0;
}

/** Registra un movimiento en SaasCompanyCreditLedger (auditoría). */
async function writeLedgerEntry(
  context: KeystoneContext,
  params: {
    companyId: string;
    periodId: string;
    type: string;
    amount: number;
    balanceAfter: number;
    referenceType?: string | null;
    referenceId?: string | null;
    notes?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await context.sudo().query.SaasCompanyCreditLedger.createOne({
    data: {
      company: { connect: { id: params.companyId } },
      period: { connect: { id: params.periodId } },
      type: params.type,
      amount: params.amount,
      balanceAfter: params.balanceAfter,
      referenceType: params.referenceType ?? null,
      referenceId: params.referenceId ?? null,
      notes: params.notes ?? null,
      metadata: params.metadata ?? undefined,
    },
  });
}

/**
 * Obtiene o crea el periodo de créditos del mes actual.
 * En la primera visita del mes: inicializa allowances, migra uso legacy y escribe ledger.
 */
export async function ensureSaasCompanyCreditPeriod(
  context: KeystoneContext,
  companyId: string,
): Promise<SaasCompanyCreditPeriodRecord> {
  const { year, month } = getCurrentPeriodParts();
  const periodKey = buildPeriodKey(companyId, year, month);
  const findPeriod = async () => {
    const [found] = await context.sudo().query.SaasCompanyCreditPeriod.findMany({
      where: { periodKey: { equals: periodKey } },
      take: 1,
      query:
        PERIOD_FIELDS,
    });
    return (found as SaasCompanyCreditPeriodRecord | undefined) ?? null;
  };

  const existing = await findPeriod();
  // Only companies with POS credits check the cycle (its state is cached for a minute).
  if (existing) return existing.posCycleStart ? syncPosCycle(context, companyId, existing) : existing;

  const subscription = await getActiveSubscription(context, companyId);
  const [recurring, last, cycle] = await Promise.all([
    getCompanyPurchasedBonus(context, companyId, subscription),
    findLastPeriod(context, companyId, periodKey),
    getPosCycle(context, companyId),
  ]);
  const purchasedBonus = newPeriodPurchased(recurring, last);
  const posCredits = newPeriodPosCredits(cycle, last);
  const { posAllowance } = posCredits;
  // An expired free plan gives nothing in a new month (Negocios already blocks it); otherwise its
  // credits would come back every month for a business that only uses Kadesh POS.
  const planAllowance = subscription && !isFreePlanExpired(subscription) ? subscription.planLeadLimit ?? 0 : 0;
  const legacyUsed = await getLegacyMonthlyUsed(context, companyId, year, month);

  let period: SaasCompanyCreditPeriodRecord;
  try {
    period = (await context.sudo().query.SaasCompanyCreditPeriod.createOne({
      data: {
        company: { connect: { id: companyId } },
        periodKey,
        year,
        month,
        planAllowance,
        ...posCredits,
        bonusAllowance: purchasedBonus,
        used: legacyUsed,
        ...(subscription?.id && {
          subscription: { connect: { id: subscription.id } },
        }),
      },
      query:
        PERIOD_FIELDS,
    })) as SaasCompanyCreditPeriodRecord;
  } catch (error) {
    // Dos peticiones a la vez en la primera visita del mes: la otra ya lo creó (periodKey es
    // único). Se usa ese y no se repiten los movimientos iniciales del ledger.
    const created = await findPeriod();
    if (created) return created;
    throw error;
  }

  // Each movement carries the balance right after it, not the final one.
  let balance = 0;
  if (planAllowance > 0) {
    balance += planAllowance;
    await writeLedgerEntry(context, {
      companyId,
      periodId: period.id,
      type: COMPANY_CREDIT_LEDGER_TYPE.GRANT_PLAN,
      amount: planAllowance,
      balanceAfter: balance,
      referenceType: COMPANY_CREDIT_LEDGER_REFERENCE_TYPE.SUBSCRIPTION,
      referenceId: subscription?.id ?? null,
      notes: "Monthly plan allowance",
    });
  }

  if (posAllowance > 0) {
    balance += posAllowance;
    await writeLedgerEntry(context, {
      companyId,
      periodId: period.id,
      type: COMPANY_CREDIT_LEDGER_TYPE.GRANT_PLAN,
      amount: posAllowance,
      balanceAfter: balance,
      referenceType: COMPANY_CREDIT_LEDGER_REFERENCE_TYPE.POS,
      referenceId: companyId,
      notes: "Monthly Kadesh POS AI credits",
    });
  }

  if (purchasedBonus > 0) {
    balance += purchasedBonus;
    await writeLedgerEntry(context, {
      companyId,
      periodId: period.id,
      type: COMPANY_CREDIT_LEDGER_TYPE.GRANT_PURCHASE,
      amount: purchasedBonus,
      balanceAfter: balance,
      referenceType: COMPANY_CREDIT_LEDGER_REFERENCE_TYPE.COMPANY,
      referenceId: companyId,
      notes: "Purchased bonus credits (period init)",
    });
  }

  if (legacyUsed > 0) {
    balance = Math.max(0, balance - legacyUsed);
    await writeLedgerEntry(context, {
      companyId,
      periodId: period.id,
      type: COMPANY_CREDIT_LEDGER_TYPE.CONSUME_SYNC,
      amount: -legacyUsed,
      balanceAfter: balance,
      notes: "Migrated usage from SaasCompanyMonthlyLeadSync",
      metadata: { migrated: true },
    });
  }

  return period;
}

/**
 * Puts the current POS cycle's credits in a period: a new cycle replaces what was left of the old
 * one, and moving to a bigger plan adds the difference. Never takes credits back, and does nothing
 * when the cycle is already there. Conditional on what was read, so two calls at once give it once.
 */
async function syncPosCycle(
  context: KeystoneContext,
  companyId: string,
  period: SaasCompanyCreditPeriodRecord,
): Promise<SaasCompanyCreditPeriodRecord> {
  const cycle = await getPosCycle(context, companyId);
  if (!cycle) return period;
  const prisma = (context as KeystoneContext & { prisma?: any }).prisma;

  let current = period;
  for (let attempt = 0; attempt < 3; attempt++) {
    const numbers = periodNumbers(current);
    const given = current.posCycleCredits ?? 0;
    // Credits given before cycles were recorded count as this cycle's.
    const unrecorded = !current.posCycleStart && numbers.posAllowance > 0;
    let data: Record<string, unknown>;
    let granted: number;
    let upgrade = false;
    if (unrecorded || cycleAlreadyGiven(current, cycle.start)) {
      const before = unrecorded ? numbers.posAllowance : given;
      // `posCycleCredits` keeps the level reached (the full plan), so going down and up again in
      // the same cycle gives nothing more; only the credits added are prorated.
      granted = unrecorded ? Math.max(0, cycle.monthly - before) : upgradeCredits(cycle.monthly - before, cycle.start, cycle.end);
      // Nothing new to reach; a prorated 0 (moving up on the last day) still records the level.
      if (!unrecorded && cycle.monthly <= before) return current;
      upgrade = !unrecorded;
      data = {
        posAllowance: numbers.posAllowance + granted,
        posCycleCredits: Math.max(before, cycle.monthly),
        ...(unrecorded && { posCycleStart: cycle.start }),
      };
    } else {
      granted = cycle.monthly;
      const recurring = numbers.bonusAllowance > 0 ? await getCompanyPurchasedBonus(context, companyId, null) : 0;
      data = {
        ...renewPosCredits(numbers, cycle.monthly, recurring),
        posCycleStart: cycle.start,
        posCycleCredits: cycle.monthly,
      };
    }

    const updated = await prisma.saasCompanyCreditPeriod.updateMany({
      where: {
        id: current.id,
        used: current.used,
        posAllowance: current.posAllowance ?? null,
        bonusAllowance: current.bonusAllowance,
        posCycleStart: current.posCycleStart ? new Date(current.posCycleStart) : null,
      },
      data,
    });
    current = (await context.sudo().query.SaasCompanyCreditPeriod.findOne({
      where: { id: current.id },
      query: PERIOD_FIELDS,
    })) as SaasCompanyCreditPeriodRecord;
    if (!updated.count) continue;
    if (granted > 0) {
      await writeLedgerEntry(context, {
        companyId,
        periodId: current.id,
        type: COMPANY_CREDIT_LEDGER_TYPE.GRANT_PLAN,
        amount: granted,
        balanceAfter: getPeriodRemaining(current),
        referenceType: COMPANY_CREDIT_LEDGER_REFERENCE_TYPE.POS,
        referenceId: companyId,
        notes: upgrade ? "Kadesh POS plan upgrade, prorated to the rest of the cycle" : "Monthly Kadesh POS AI credits",
        metadata: { cycleStart: cycle.start.toISOString() },
      });
    }
    return current;
  }
  return current;
}

/** Gives the POS credits when the POS turns on or changes plan: the period may exist without them. */
export async function grantPosAiAllowance(context: KeystoneContext, companyId: string): Promise<SaasCompanyCreditPeriodRecord> {
  return syncPosCycle(context, companyId, await ensureSaasCompanyCreditPeriod(context, companyId));
}

/**
 * Actualiza planAllowance del periodo actual al contratar o cambiar de plan.
 * Usado desde createCompanySubscription.
 */
export async function grantPlanCreditsOnSubscription(
  context: KeystoneContext,
  params: {
    companyId: string;
    subscriptionId: string;
    planLeadLimit: number;
    /**
     * The paid plan it replaces (a change between paid plans). Moving up then gives the difference
     * prorated to what is left of the month; without it (first paid plan) the full amount.
     */
    previousPaidLeadLimit?: number | null;
  },
): Promise<SaasCompanyCreditPeriodRecord> {
  const period = await ensureSaasCompanyCreditPeriod(context, params.companyId);
  const previousPlanAllowance = period.planAllowance ?? 0;
  const fromPaid = params.previousPaidLeadLimit;
  if (typeof fromPaid === "number") {
    return changePaidPlanCredits(context, period, { ...params, previousPaidLeadLimit: fromPaid });
  }

  if (previousPlanAllowance === params.planLeadLimit) {
    if (!period.subscription?.id) {
      await context.sudo().query.SaasCompanyCreditPeriod.updateOne({
        where: { id: period.id },
        data: {
          subscription: { connect: { id: params.subscriptionId } },
        },
      });
    }
    return period;
  }

  const updated = (await context.sudo().query.SaasCompanyCreditPeriod.updateOne({
    where: { id: period.id },
    data: {
      planAllowance: params.planLeadLimit,
      subscription: { connect: { id: params.subscriptionId } },
    },
    query:
      PERIOD_FIELDS,
  })) as SaasCompanyCreditPeriodRecord;

  const delta = params.planLeadLimit - previousPlanAllowance;
  if (delta !== 0) {
    await writeLedgerEntry(context, {
      companyId: params.companyId,
      periodId: updated.id,
      type: COMPANY_CREDIT_LEDGER_TYPE.GRANT_PLAN,
      amount: delta,
      balanceAfter: getPeriodRemaining(updated),
      referenceType: COMPANY_CREDIT_LEDGER_REFERENCE_TYPE.SUBSCRIPTION,
      referenceId: params.subscriptionId,
      notes: "Plan allowance updated on subscription change",
    });
  }

  return updated;
}

/**
 * A change between paid plans. Up: the difference between the two plans, prorated to what is left
 * of the calendar month (the credits' period), added to what the month already gave. Down: the
 * month keeps at most the smaller plan's credits, as before.
 */
async function changePaidPlanCredits(
  context: KeystoneContext,
  period: SaasCompanyCreditPeriodRecord,
  params: { companyId: string; subscriptionId: string; planLeadLimit: number; previousPaidLeadLimit: number },
): Promise<SaasCompanyCreditPeriodRecord> {
  const before = period.planAllowance ?? 0;
  const monthStart = new Date(period.year, period.month - 1, 1);
  const monthEnd = new Date(period.year, period.month, 1);
  const difference = params.planLeadLimit - params.previousPaidLeadLimit;
  const granted = upgradeCredits(difference, monthStart, monthEnd);
  const next = difference > 0 ? before + granted : Math.min(before, params.planLeadLimit);

  const updated = (await context.sudo().query.SaasCompanyCreditPeriod.updateOne({
    where: { id: period.id },
    data: {
      planAllowance: next,
      subscription: { connect: { id: params.subscriptionId } },
    },
    query: PERIOD_FIELDS,
  })) as SaasCompanyCreditPeriodRecord;

  if (next !== before) {
    await writeLedgerEntry(context, {
      companyId: params.companyId,
      periodId: updated.id,
      type: COMPANY_CREDIT_LEDGER_TYPE.GRANT_PLAN,
      amount: next - before,
      balanceAfter: getPeriodRemaining(updated),
      referenceType: COMPANY_CREDIT_LEDGER_REFERENCE_TYPE.SUBSCRIPTION,
      referenceId: params.subscriptionId,
      notes: difference > 0 ? "Plan upgrade, prorated to the rest of the month" : "Plan allowance updated on subscription change",
      metadata: { fromLeadLimit: params.previousPaidLeadLimit, toLeadLimit: params.planLeadLimit },
    });
  }
  return updated;
}

/**
 * Suma créditos comprados al periodo actual y, si son de Negocios (`recurring`, el default), al
 * total histórico de la empresa, que se reaplica cada mes nuevo. Los paquetes de Kadesh POS
 * (`recurring: false`) son de una sola vez: lo que sobre pasa al mes siguiente.
 */
export async function grantPurchaseCredits(
  context: KeystoneContext,
  params: {
    companyId: string;
    /** Negocios subscription, when there is one (Kadesh POS purchases have none). */
    subscriptionId?: string | null;
    amount: number;
    paymentId?: string | null;
    notes?: string | null;
    ledgerType?: string;
    referenceType?: string | null;
    referenceId?: string | null;
    /** false: a one-time pack (Kadesh POS) that does not come back every month. */
    recurring?: boolean;
  },
): Promise<SaasCompanyCreditPeriodRecord> {
  if (params.amount < 1) {
    return ensureSaasCompanyCreditPeriod(context, params.companyId);
  }

  // The period first: a brand-new one would otherwise count this purchase twice (its fallback
  // reads the lifetime total). Both increments are atomic, so two purchases at once both count.
  const period = await ensureSaasCompanyCreditPeriod(context, params.companyId);
  const prisma = (context as KeystoneContext & { prisma: any }).prisma;
  await prisma.saasCompanyCreditPeriod.update({
    where: { id: period.id },
    data: {
      bonusAllowance: { increment: params.amount },
      ...(params.subscriptionId && { subscription: { connect: { id: params.subscriptionId } } }),
    },
  });
  if (params.recurring !== false) {
    await prisma.saasCompany.update({
      where: { id: params.companyId },
      data: { purchasedBonusCredits: { increment: params.amount } },
    });
  }
  const updated = (await context.sudo().query.SaasCompanyCreditPeriod.findOne({
    where: { id: period.id },
    query: PERIOD_FIELDS,
  })) as SaasCompanyCreditPeriodRecord;

  await writeLedgerEntry(context, {
    companyId: params.companyId,
    periodId: updated.id,
    type: params.ledgerType ?? COMPANY_CREDIT_LEDGER_TYPE.GRANT_PURCHASE,
    amount: params.amount,
    balanceAfter: getPeriodRemaining(updated),
    referenceType:
      params.referenceType ?? COMPANY_CREDIT_LEDGER_REFERENCE_TYPE.PAYMENT,
    referenceId: params.referenceId ?? params.paymentId ?? null,
    notes: params.notes ?? `Purchased +${params.amount} credits`,
  });

  return updated;
}

/**
 * Descuenta créditos (sync de leads o IA managed).
 * Usa increment atómico vía Prisma cuando está disponible; falla si no hay saldo.
 */
export async function consumeCompanyCredits(
  context: KeystoneContext,
  params: {
    companyId: string;
    amount: number;
    referenceType?: string | null;
    referenceId?: string | null;
    notes?: string | null;
    ledgerType?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<{
  success: boolean;
  consumed: number;
  period: SaasCompanyCreditPeriodRecord;
  remainingQuota: number;
  leadLimit: number;
  syncedCount: number;
}> {
  const consumeType =
    params.ledgerType ?? COMPANY_CREDIT_LEDGER_TYPE.CONSUME_SYNC;
  const defaultReferenceType =
    consumeType === COMPANY_CREDIT_LEDGER_TYPE.CONSUME_AI
      ? COMPANY_CREDIT_LEDGER_REFERENCE_TYPE.AI
      : COMPANY_CREDIT_LEDGER_REFERENCE_TYPE.SYNC;

  if (params.amount < 1) {
    const period = await ensureSaasCompanyCreditPeriod(context, params.companyId);
    const syncedCount = period.used ?? 0;
    return {
      success: true,
      consumed: 0,
      period,
      remainingQuota: getPeriodRemaining(period),
      leadLimit: getPeriodAllowance(period),
      syncedCount,
    };
  }

  const period = await ensureSaasCompanyCreditPeriod(context, params.companyId);
  const allowance = getPeriodAllowance(period);
  const currentUsed = period.used ?? 0;
  const remaining = allowance - currentUsed;

  if (remaining < params.amount) {
    return {
      success: false,
      consumed: 0,
      period,
      remainingQuota: Math.max(0, remaining),
      leadLimit: allowance,
      syncedCount: currentUsed,
    };
  }

  const prisma = (context as KeystoneContext & { prisma?: any }).prisma;
  let nextUsed = currentUsed + params.amount;

  if (prisma?.saasCompanyCreditPeriod?.updateMany) {
    const updated = await prisma.saasCompanyCreditPeriod.updateMany({
      where: {
        id: period.id,
        used: { lte: allowance - params.amount },
      },
      data: {
        used: { increment: params.amount },
      },
    });

    if (updated.count === 0) {
      const refreshed = await ensureSaasCompanyCreditPeriod(context, params.companyId);
      const refreshedRemaining =
        getPeriodAllowance(refreshed) - (refreshed.used ?? 0);
      return {
        success: false,
        consumed: 0,
        period: refreshed,
        remainingQuota: Math.max(0, refreshedRemaining),
        leadLimit: getPeriodAllowance(refreshed),
        syncedCount: refreshed.used ?? 0,
      };
    }

    const refreshed = (await context.sudo().query.SaasCompanyCreditPeriod.findOne({
      where: { id: period.id },
      query:
        PERIOD_FIELDS,
    })) as SaasCompanyCreditPeriodRecord;

    nextUsed = refreshed.used ?? nextUsed;

    await writeLedgerEntry(context, {
      companyId: params.companyId,
      periodId: refreshed.id,
      type: consumeType,
      amount: -params.amount,
      balanceAfter: getPeriodRemaining(refreshed),
      referenceType: params.referenceType ?? defaultReferenceType,
      referenceId: params.referenceId ?? null,
      notes: params.notes ?? null,
      metadata: params.metadata,
    });
    logIfExhausted(context, params.companyId, refreshed, params.amount, consumeType);

    return {
      success: true,
      consumed: params.amount,
      period: refreshed,
      remainingQuota: getPeriodRemaining(refreshed),
      leadLimit: getPeriodAllowance(refreshed),
      syncedCount: nextUsed,
    };
  }

  const updated = (await context.sudo().query.SaasCompanyCreditPeriod.updateOne({
    where: { id: period.id },
    data: { used: nextUsed },
    query:
      PERIOD_FIELDS,
  })) as SaasCompanyCreditPeriodRecord;

  await writeLedgerEntry(context, {
    companyId: params.companyId,
    periodId: updated.id,
    type: consumeType,
    amount: -params.amount,
    balanceAfter: getPeriodRemaining(updated),
    referenceType: params.referenceType ?? defaultReferenceType,
    referenceId: params.referenceId ?? null,
    notes: params.notes ?? null,
    metadata: params.metadata,
  });
  logIfExhausted(context, params.companyId, updated, params.amount, consumeType);

  return {
    success: true,
    consumed: params.amount,
    period: updated,
    remainingQuota: getPeriodRemaining(updated),
    leadLimit: getPeriodAllowance(updated),
    syncedCount: updated.used ?? nextUsed,
  };
}

/** Motivo por el que la empresa no puede consumir créditos. */
export type RemainingCreditsBlockingReason =
  | "no_subscription"
  | "free_plan_expired"
  | "no_lead_limit"
  | "lead_limit_too_low";

/** Resultado de consulta de saldo y elegibilidad de créditos. */
export type RemainingCreditsResult = {
  blockingReason: RemainingCreditsBlockingReason | null;
  remainingQuota: number;
  syncedCount: number;
  leadLimit: number | null;
  planLeadLimit: number | null;
  extraCredits: number;
  periodId: string | null;
  year: number;
  month: number;
};

/**
 * Punto de entrada para saber cuántos créditos le quedan a una empresa.
 * Valida suscripción, trial gratis y luego lee/crea el periodo del mes actual.
 *
 * `forPos`: the question comes from Kadesh POS, which has its own credits. The state of the
 * Negocios plan (every new company gets a free one that expires in days) does not block them.
 */
export async function getCompanyRemainingCredits(
  context: KeystoneContext,
  companyId: string,
  options: { forPos?: boolean } = {},
): Promise<RemainingCreditsResult> {
  const { year, month } = getCurrentPeriodParts();

  const empty: RemainingCreditsResult = {
    blockingReason: null,
    remainingQuota: 0,
    syncedCount: 0,
    leadLimit: null,
    planLeadLimit: null,
    extraCredits: 0,
    periodId: null,
    year,
    month,
  };

  const subscription = await getActiveSubscription(context, companyId);
  if (!subscription || options.forPos) {
    // Kadesh POS alone: its monthly AI credits plus what the business bought.
    const period = await ensureSaasCompanyCreditPeriod(context, companyId);
    const allowance = getPeriodAllowance(period);
    if (!period.posCycleStart && (period.posAllowance ?? 0) < 1 && (period.bonusAllowance ?? 0) < 1) {
      return { ...empty, blockingReason: "no_subscription", periodId: period.id };
    }
    return {
      blockingReason: null,
      remainingQuota: getPeriodRemaining(period),
      syncedCount: period.used ?? 0,
      leadLimit: allowance,
      planLeadLimit: period.posAllowance ?? 0,
      extraCredits: period.bonusAllowance ?? 0,
      periodId: period.id,
      year,
      month,
    };
  }

  if (isFreePlanExpired(subscription)) {
    return { ...empty, blockingReason: "free_plan_expired", leadLimit: 0 };
  }

  const planLeadLimit = subscription.planLeadLimit ?? null;
  const extraCredits = await getCompanyPurchasedBonus(
    context,
    companyId,
    subscription,
  );

  if (planLeadLimit === null) {
    return {
      ...empty,
      blockingReason: "no_lead_limit",
      planLeadLimit,
      extraCredits,
    };
  }

  if (planLeadLimit < 1 && extraCredits < 1) {
    return {
      ...empty,
      blockingReason: "lead_limit_too_low",
      planLeadLimit,
      extraCredits,
      leadLimit: planLeadLimit + extraCredits,
    };
  }

  const period = await ensureSaasCompanyCreditPeriod(context, companyId);
  const leadLimit = getPeriodAllowance(period);
  const syncedCount = period.used ?? 0;
  const remainingQuota = getPeriodRemaining(period);

  return {
    blockingReason: null,
    remainingQuota,
    syncedCount,
    leadLimit,
    planLeadLimit,
    extraCredits: period.bonusAllowance ?? extraCredits,
    periodId: period.id,
    year,
    month,
  };
}
