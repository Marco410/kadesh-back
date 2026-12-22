import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_TIER_LIMITS, type PosTier } from "../../models/Pos/constants";
import { getSessionCompanyId } from "../access/tenant";
import { isSudoContext } from "../activity/listActivityHooks";
import { getPosAppState } from "./app";
import { posPrisma, posRuleError, unwrap } from "./errors";

/**
 * Plan limits of Kadesh POS: how many branches, registers and staff a business may have active.
 * Checked when one is created or turned back on (list hooks), and before changing to a smaller
 * plan. Never deletes or turns off anything: over the limit, the business just cannot add more.
 */

export type PosLimitKind = "branches" | "registers" | "staff";

const NOUNS: Record<PosLimitKind, [string, string]> = {
  branches: ["sucursal", "sucursales"],
  registers: ["caja", "cajas"],
  staff: ["usuario", "usuarios"],
};

function amount(n: number, kind: PosLimitKind): string {
  return `${n} ${n === 1 ? NOUNS[kind][0] : NOUNS[kind][1]}`;
}

/** Active rows of each kind for the business. 3 counts in parallel. */
export async function countPosUsage(context: KeystoneContext, companyId: string): Promise<Record<PosLimitKind, number>> {
  const prisma = posPrisma(context);
  const [branches, registers, staff] = await Promise.all([
    prisma.posBranch.count({ where: { companyId, isActive: true } }),
    prisma.posRegister.count({ where: { companyId, isActive: true } }),
    prisma.posStaff.count({ where: { companyId, isActive: true } }),
  ]);
  return { branches: unwrap(branches) as number, registers: unwrap(registers) as number, staff: unwrap(staff) as number };
}

/** The message when one more `kind` does not fit the current plan, or null when it fits. Queries: 1–2. */
export async function overPlanMessage(context: KeystoneContext, companyId: string, kind: PosLimitKind): Promise<string | null> {
  const { tier } = await getPosAppState(context, companyId);
  const limit = POS_TIER_LIMITS[tier][kind];
  if (limit == null) return null;
  const prisma = posPrisma(context);
  const model = kind === "branches" ? prisma.posBranch : kind === "registers" ? prisma.posRegister : prisma.posStaff;
  const used = unwrap(await model.count({ where: { companyId, isActive: true } })) as number;
  if (used < limit) return null;
  return `Tu plan ${POS_TIER_LIMITS[tier].label} incluye ${amount(limit, kind)}. Para agregar más, cambia de plan en Plan y pago.`;
}

/** Throws unless what the business has active fits `tier` (before moving to a smaller plan). */
export async function assertFitsTier(context: KeystoneContext, companyId: string, tier: PosTier): Promise<void> {
  const limits = POS_TIER_LIMITS[tier];
  const usage = await countPosUsage(context, companyId);
  const over = (Object.keys(NOUNS) as PosLimitKind[]).filter((k) => limits[k] != null && usage[k] > (limits[k] as number));
  if (!over.length) return;
  const detail = over.map((k) => `tienes ${amount(usage[k], k)} y permite ${amount(limits[k] as number, k)}`).join("; ");
  throw posRuleError(
    `El plan ${limits.label} no te alcanza: ${detail}. Desactiva lo que no uses en Sucursales y cajas o en Personal, o elige un plan más grande.`,
    "plan_too_small",
  );
}

/**
 * `validateInput` piece for PosBranch, PosRegister and PosStaff: a new active row, or one turned
 * back on, must fit the plan. Sudo writes (activation, scripts) are not checked.
 */
export function planLimitHook(kind: PosLimitKind) {
  return async ({ operation, item, resolvedData, context, addValidationError }: any): Promise<void> => {
    if (operation === "delete" || isSudoContext(context)) return;
    const turningOn = operation === "create" ? resolvedData.isActive !== false : resolvedData.isActive === true && item?.isActive === false;
    if (!turningOn) return;
    const companyId = resolvedData.company?.connect?.id ?? item?.companyId ?? getSessionCompanyId(context.session);
    if (!companyId) return;
    const message = await overPlanMessage(context, companyId, kind);
    if (message) addValidationError(message);
  };
}
