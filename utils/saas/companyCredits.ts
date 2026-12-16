/**
 * Créditos de leads por SaasCompany.
 *
 * Modelo: un SaasCompanyCreditPeriod por mes (planAllowance + posAllowance + bonusAllowance - used).
 * Cada movimiento queda registrado en SaasCompanyCreditLedger.
 * Al cambiar de mes se crea un periodo nuevo con used=0: el cupo del plan de Negocios y el de
 * Kadesh POS vencen con el mes; de los comprados pasa al mes siguiente lo que sobró (se gasta
 * primero el cupo del mes y después lo comprado). Una compra se suma una sola vez.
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
import { COMPANY_APP, COMPANY_APP_STATUS } from "../../models/Saas/SaasCompanyApp/constants";
import { POS_TIER_LIMITS } from "../../models/Pos/constants";
import { getPosAppState } from "../pos/app";

const PERIOD_FIELDS = "id periodKey year month planAllowance posAllowance bonusAllowance used subscription { id }";

/** Kadesh POS statuses that include the monthly AI credits. */
const POS_CREDIT_STATUSES = [COMPANY_APP_STATUS.TRIAL, COMPANY_APP_STATUS.ACTIVE, COMPANY_APP_STATUS.GRACE];

/** Snapshot de un periodo mensual de créditos de una empresa. */
export type SaasCompanyCreditPeriodRecord = {
  id: string;
  periodKey: string;
  year: number;
  month: number;
  planAllowance: number | null;
  posAllowance?: number | null;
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

/** Monthly AI credits Kadesh POS includes for this company right now (0 without the POS). */
async function getPosMonthlyAllowance(context: KeystoneContext, companyId: string): Promise<number> {
  const [app] = await context.sudo().query.SaasCompanyApp.findMany({
    where: { company: { id: { equals: companyId } }, app: { equals: COMPANY_APP.POS }, status: { in: POS_CREDIT_STATUSES } },
    take: 1,
    query: "id",
  });
  if (!app) return 0;
  // The plan's size decides how many (Básico 20, Pro 50, Negocio 150; a trial gets Negocio's).
  const { tier } = await getPosAppState(context, companyId);
  return POS_TIER_LIMITS[tier].aiCredits;
}

/**
 * Purchased credits that pass to a new month: what was left of the last period's purchased ones.
 * The month's own allowance (plan + POS) is spent first. Without any earlier period, the lifetime
 * total stands in (companies that bought before periods existed).
 */
async function getCarriedOverPurchased(
  context: KeystoneContext,
  companyId: string,
  periodKey: string,
  subscription: ActiveSubscription | null,
): Promise<number> {
  const [last] = (await context.sudo().query.SaasCompanyCreditPeriod.findMany({
    where: { company: { id: { equals: companyId } }, periodKey: { not: { equals: periodKey } } },
    orderBy: [{ year: "desc" }, { month: "desc" }],
    take: 1,
    query: PERIOD_FIELDS,
  })) as SaasCompanyCreditPeriodRecord[];
  if (!last) return getCompanyPurchasedBonus(context, companyId, subscription);
  const bonus = last.bonusAllowance ?? 0;
  return Math.max(0, Math.min(bonus, getPeriodRemaining(last)));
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
  if (existing) return existing;

  const subscription = await getActiveSubscription(context, companyId);
  const [purchasedBonus, posAllowance] = await Promise.all([
    getCarriedOverPurchased(context, companyId, periodKey, subscription),
    getPosMonthlyAllowance(context, companyId),
  ]);
  const planAllowance = subscription?.planLeadLimit ?? 0;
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
        posAllowance,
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

  const remaining = getPeriodRemaining(period);
  if (planAllowance > 0) {
    await writeLedgerEntry(context, {
      companyId,
      periodId: period.id,
      type: COMPANY_CREDIT_LEDGER_TYPE.GRANT_PLAN,
      amount: planAllowance,
      balanceAfter: remaining,
      referenceType: COMPANY_CREDIT_LEDGER_REFERENCE_TYPE.SUBSCRIPTION,
      referenceId: subscription?.id ?? null,
      notes: "Monthly plan allowance",
    });
  }

  if (posAllowance > 0) {
    await writeLedgerEntry(context, {
      companyId,
      periodId: period.id,
      type: COMPANY_CREDIT_LEDGER_TYPE.GRANT_PLAN,
      amount: posAllowance,
      balanceAfter: remaining,
      referenceType: COMPANY_CREDIT_LEDGER_REFERENCE_TYPE.POS,
      referenceId: companyId,
      notes: "Monthly Kadesh POS AI credits",
    });
  }

  if (purchasedBonus > 0) {
    await writeLedgerEntry(context, {
      companyId,
      periodId: period.id,
      type: COMPANY_CREDIT_LEDGER_TYPE.GRANT_PURCHASE,
      amount: purchasedBonus,
      balanceAfter: remaining,
      referenceType: COMPANY_CREDIT_LEDGER_REFERENCE_TYPE.COMPANY,
      referenceId: companyId,
      notes: "Purchased credits carried over from the last period",
    });
  }

  if (legacyUsed > 0) {
    await writeLedgerEntry(context, {
      companyId,
      periodId: period.id,
      type: COMPANY_CREDIT_LEDGER_TYPE.CONSUME_SYNC,
      amount: -legacyUsed,
      balanceAfter: remaining,
      notes: "Migrated usage from SaasCompanyMonthlyLeadSync",
      metadata: { migrated: true },
    });
  }

  return period;
}

/**
 * Gives this month's Kadesh POS AI credits when the POS turns on mid-month (activation): the
 * period may already exist without them. Does nothing if they are already there.
 */
export async function grantPosAiAllowance(context: KeystoneContext, companyId: string): Promise<void> {
  const period = await ensureSaasCompanyCreditPeriod(context, companyId);
  const allowance = await getPosMonthlyAllowance(context, companyId);
  // Raises the month's allowance to the plan's (moving up mid-month); never takes credits back.
  if (!allowance || (period.posAllowance ?? 0) >= allowance) return;
  const prisma = (context as KeystoneContext & { prisma?: any }).prisma;
  // Conditional so two calls at once grant it once.
  const updated = await prisma.saasCompanyCreditPeriod.updateMany({
    where: { id: period.id, posAllowance: { lt: allowance } },
    data: { posAllowance: allowance },
  });
  if (!updated.count) return;
  const refreshed = (await context.sudo().query.SaasCompanyCreditPeriod.findOne({
    where: { id: period.id },
    query: PERIOD_FIELDS,
  })) as SaasCompanyCreditPeriodRecord;
  await writeLedgerEntry(context, {
    companyId,
    periodId: period.id,
    type: COMPANY_CREDIT_LEDGER_TYPE.GRANT_PLAN,
    amount: allowance - (period.posAllowance ?? 0),
    balanceAfter: getPeriodRemaining(refreshed),
    referenceType: COMPANY_CREDIT_LEDGER_REFERENCE_TYPE.POS,
    referenceId: companyId,
    notes: "Monthly Kadesh POS AI credits (activation)",
  });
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
  },
): Promise<SaasCompanyCreditPeriodRecord> {
  const period = await ensureSaasCompanyCreditPeriod(context, params.companyId);
  const previousPlanAllowance = period.planAllowance ?? 0;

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
 * Suma créditos comprados al periodo actual, una sola vez, y al total histórico de la empresa.
 * Lo que no se gaste pasa a los meses siguientes (ensureSaasCompanyCreditPeriod).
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
  await prisma.saasCompany.update({
    where: { id: params.companyId },
    data: { purchasedBonusCredits: { increment: params.amount } },
  });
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
 */
export async function getCompanyRemainingCredits(
  context: KeystoneContext,
  companyId: string,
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
  if (!subscription) {
    // Kadesh POS alone: its monthly AI credits plus what the business bought.
    const period = await ensureSaasCompanyCreditPeriod(context, companyId);
    const allowance = getPeriodAllowance(period);
    if ((period.posAllowance ?? 0) < 1 && (period.bonusAllowance ?? 0) < 1) {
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

  const isFreePlan = subscription.planCost != null && subscription.planCost <= 0;
  if (isFreePlan && subscription.activatedAt) {
    const { isExpired } = getFreePlanTrialInfo(
      subscription.activatedAt,
      subscription.currentPeriodEnd,
    );
    if (isExpired) {
      return { ...empty, blockingReason: "free_plan_expired", leadLimit: 0 };
    }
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
