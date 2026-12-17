import type { KeystoneContext } from "@keystone-6/core/types";
import { countPosUsage } from "../../../../utils/pos/plan";
import { getPosAppState } from "../../../../utils/pos/app";
import { hasRole } from "../../../../auth/permissions";
import { Role } from "../../../../models/Role/constants";
import { PLAN_APP } from "../../../../models/Saas/SaasPlan/constants";
import { effectiveCompanyAppStatus } from "../../../../models/Saas/SaasCompanyApp/constants";
import { getSessionCompanyId, getSessionUserId } from "../../../../utils/access/tenant";
import { POS_PLAN_SELECT, findPosAppRow, toCents, type PosPlanRow } from "../../../../utils/pos/billing";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { getPosActor } from "../../../../utils/pos/actor";
import { registerDeviceClaim } from "../../../../utils/pos/registerDevice";
import { POS_SYSTEM_ROLE } from "../../../../models/Pos/permissions";

/**
 * posBilling: the "Plan y pago" screen. The POS plans on sale, the company's plan and card, and
 * its last 12 charges. Only the account administrator (who can pay) sees it.
 *
 * Queries: app row 1, then plans, payments, card and usage (3 counts) in parallel. Fired when the screen opens.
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
`;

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
        where: { plan: { app: PLAN_APP.POS }, user: { companyId } },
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
};

export default { typeDefs, definition, resolver };
