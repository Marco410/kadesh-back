import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_APP_STATE_CACHE_MS, POS_TIER, type PosTier } from "../../models/Pos/constants";
import {
  COMPANY_APP,
  effectiveCompanyAppStatus,
  isCompanyAppReadable,
  isCompanyAppWritable,
  type CompanyAppStatus,
} from "../../models/Saas/SaasCompanyApp/constants";
import { posPrisma, posRuleError, unwrap } from "./errors";

/**
 * Is the POS on for a company? Every POS mutation asks, so the row is kept in memory for
 * `POS_APP_STATE_CACHE_MS` per company (one value per company, swept on read). A change to
 * `SaasCompanyApp` clears the entry (hook in the list).
 */

export type PosAppState = {
  status: CompanyAppStatus | null;
  trialEndsAt: Date | null;
  graceEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  subscribed: boolean;
  /** When the trial was activated. */
  activatedAt: Date | null;
  /** When the paid plan started: its AI credits renew monthly from here (utils/pos/creditCycle.ts). */
  creditsAnchorAt: Date | null;
  /** The size whose limits apply now (see `POS_TIER_LIMITS`). */
  tier: PosTier;
};

type Row = {
  status: string | null;
  trialEndsAt: Date | null;
  graceEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean | null;
  stripeSubscriptionId: string | null;
  activatedAt: Date | null;
  creditsAnchorAt: Date | null;
  plan: { posTier: string | null } | null;
};

const cache = new Map<string, { at: number; row: Row | null }>();
const MAX_ENTRIES = 5_000;

export function clearPosAppStateCache(companyId?: string | null): void {
  if (companyId) cache.delete(companyId);
  else cache.clear();
}

function sweep(now: number) {
  if (cache.size < MAX_ENTRIES) return;
  for (const [key, entry] of cache) {
    if (now - entry.at >= POS_APP_STATE_CACHE_MS) cache.delete(key);
  }
  if (cache.size >= MAX_ENTRIES) cache.clear();
}

async function loadRow(context: KeystoneContext, companyId: string): Promise<Row | null> {
  const now = Date.now();
  const hit = cache.get(companyId);
  if (hit && now - hit.at < POS_APP_STATE_CACHE_MS) return hit.row;
  const row = unwrap(
    await posPrisma(context).saasCompanyApp.findFirst({
      where: { companyId, app: COMPANY_APP.POS },
      select: {
        status: true,
        trialEndsAt: true,
        graceEndsAt: true,
        currentPeriodEnd: true,
        cancelAtPeriodEnd: true,
        stripeSubscriptionId: true,
        activatedAt: true,
        creditsAnchorAt: true,
        plan: { select: { posTier: true } },
      },
    }),
  ) as Row | null;
  sweep(now);
  cache.set(companyId, { at: now, row });
  return row;
}

export async function getPosAppState(context: KeystoneContext, companyId: string): Promise<PosAppState> {
  const row = await loadRow(context, companyId);
  return {
    status: effectiveCompanyAppStatus(row),
    trialEndsAt: row?.trialEndsAt ?? null,
    graceEndsAt: row?.graceEndsAt ?? null,
    currentPeriodEnd: row?.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: Boolean(row?.cancelAtPeriodEnd),
    subscribed: Boolean(row?.stripeSubscriptionId),
    activatedAt: row?.activatedAt ?? null,
    creditsAnchorAt: row?.creditsAnchorAt ?? null,
    tier: tierOf(row),
  };
}

/** A trial that has not chosen a plan tries everything; a plan without a tier is the old Pro. */
function tierOf(row: Row | null): PosTier {
  if (!row?.stripeSubscriptionId || !row.plan) return POS_TIER.BUSINESS;
  const tier = row.plan.posTier;
  return tier === POS_TIER.BASIC || tier === POS_TIER.BUSINESS ? tier : POS_TIER.PRO;
}

/** Throws unless the POS can sell (trial, active or grace). */
export async function assertPosWritable(context: KeystoneContext, companyId: string): Promise<void> {
  const { status } = await getPosAppState(context, companyId);
  if (!status) throw posRuleError("Este negocio aún no activa Kadesh POS.", "not_activated");
  if (!isCompanyAppWritable(status)) {
    throw posRuleError(
      "Kadesh POS está en solo lectura: puedes consultar, pero no vender ni editar. Para reactivarlo, el dueño de la cuenta elige un plan en Plan y pago.",
      "paused",
    );
  }
}

/** Throws unless the POS data can be read (writable or read-only). */
export async function assertPosReadable(context: KeystoneContext, companyId: string): Promise<void> {
  const { status } = await getPosAppState(context, companyId);
  if (!isCompanyAppReadable(status)) throw posRuleError("Este negocio no tiene Kadesh POS activo.", "not_activated");
}

export async function isPosReadable(context: KeystoneContext, companyId: string): Promise<boolean> {
  const { status } = await getPosAppState(context, companyId);
  return isCompanyAppReadable(status);
}
