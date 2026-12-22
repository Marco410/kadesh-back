import type { KeystoneContext } from "@keystone-6/core/types";
import Stripe from "../../../../utils/intregrations/stripe";
import { SUBSCRIPTION_STATUS } from "../../../../models/Saas/SaasCompanySubscription/constants";
import { ACTIVITY_EVENT, ACTIVITY_SOURCE } from "../../../../models/ActivityEvent/constants";
import { logActivity } from "../../../../utils/activity/logActivity";
import {
  denyOtherCompanyMessage,
  getSessionUserId,
  isCompanyAdmin,
  isPlatformAdmin,
  resolveAuthorizedCompanyId,
} from "../../../../utils/access/tenant";
import { createRateLimiter } from "../../../../utils/security/rateLimit";
import { applySubscriptionState, unixToDay } from "../../../../utils/saas/stripeSubscriptionSync";
import { stripePeriodEnd } from "../../../../utils/saas/stripeSubscription";
import {
  BillingError,
  pendingConfirmation,
  retrieveSubscription,
  saveStripeCard,
  str,
  stripeErrorMessage,
} from "../../../../utils/saas/stripeBilling";

/**
 * What the business owner (or the platform team) does with a Kadesh Negocios plan that is already
 * paid: cancel it at the end of the period, take that back, and change the card. All of it goes to
 * Stripe first; the local subscription follows Stripe (here and in the webhook).
 *
 * - `cancelCompanySubscription`: `cancel_at_period_end` in Stripe; the plan keeps working until the
 *   period ends and Stripe sends `customer.subscription.deleted`. `immediately` (platform team only)
 *   cancels now.
 * - `resumeCompanySubscription`: takes the scheduled cancellation back.
 * - `changeCompanyPaymentMethod`: the new card becomes the subscription's default; if a charge is
 *   pending (past due), it is retried with it at once. When the bank asks for 3D Secure, the
 *   browser confirms `clientSecret` and refreshes `subscriptionStatus`, which syncs from Stripe.
 *
 * Who: the company administrator (ADMIN_COMPANY) of their own company, or a platform admin with any
 * `companyId`. Each call: 1–2 DB queries and 1–4 Stripe calls; 10 per company per hour.
 */

const typeDefs = `
  type CompanyBillingResult {
    success: Boolean!
    message: String!
    clientSecret: String
    intent: String
  }
`;

const definition = `
  cancelCompanySubscription(companyId: ID, immediately: Boolean): CompanyBillingResult!
  resumeCompanySubscription(companyId: ID): CompanyBillingResult!
  changeCompanyPaymentMethod(companyId: ID, paymentMethodId: String!): CompanyBillingResult!
`;

type AnyObject = Record<string, any>;
type Result = { success: boolean; message: string; clientSecret?: string | null; intent?: string | null };

const attempts = createRateLimiter({ limit: 10, windowMs: 60 * 60 * 1000 });

const RUNNING_STATUSES = [SUBSCRIPTION_STATUS.ACTIVE, SUBSCRIPTION_STATUS.TRIALING, SUBSCRIPTION_STATUS.PAST_DUE];

type LocalSub = {
  id: string;
  status: string | null;
  currentPeriodEnd: Date | null;
  planName: string | null;
  stripeSubscriptionId: string;
  stripeCustomerId: string | null;
};

function fail(message: string): Result {
  return { success: false, message };
}

/** The company the caller may manage, or the reason they may not. */
function authorize(context: KeystoneContext, companyId?: string | null): { companyId: string } | Result {
  const session = context.session;
  if (!getSessionUserId(session)) return fail("Inicia sesión de nuevo.");
  const resolved = resolveAuthorizedCompanyId(session, companyId);
  if (!resolved) return fail(companyId ? denyOtherCompanyMessage() : "No se encontró un negocio asignado.");
  if (!isPlatformAdmin(session) && !isCompanyAdmin(session)) {
    return fail("Solo el administrador del negocio puede cambiar el plan o la tarjeta.");
  }
  if (!process.env.STRIPE_SECRET_KEY) return fail("El cobro con tarjeta no está configurado.");
  if (!attempts.hit(resolved).ok) return fail("Demasiados intentos. Espera una hora e intenta de nuevo.");
  return { companyId: resolved };
}

/** The paid subscription Stripe charges for this company (active, in trial or past due). */
async function findPaidSubscription(context: KeystoneContext, companyId: string): Promise<LocalSub | null> {
  const prisma = context.sudo().prisma as any;
  const row = await prisma.saasCompanySubscription.findFirst({
    where: { companyId, status: { in: RUNNING_STATUSES }, stripeSubscriptionId: { not: null } },
    orderBy: { createdAt: "desc" },
    select: { id: true, status: true, currentPeriodEnd: true, planName: true, stripeSubscriptionId: true, stripeCustomerId: true },
  });
  if (row instanceof Error) throw row;
  return (row as LocalSub | null) ?? null;
}

function longDay(seconds: number | null): string {
  if (!seconds) return "el final del periodo";
  return new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Mexico_City" }).format(
    new Date(seconds * 1000),
  );
}

async function withStripe(work: () => Promise<Result>): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof BillingError) return fail(error.message);
    return fail(stripeErrorMessage(error));
  }
}

const resolver = {
  cancelCompanySubscription: async (
    _root: unknown,
    { companyId, immediately }: { companyId?: string | null; immediately?: boolean | null },
    context: KeystoneContext,
  ): Promise<Result> => {
    const auth = authorize(context, companyId);
    if ("success" in auth) return auth;
    if (immediately && !isPlatformAdmin(context.session)) return fail("Solo el equipo de Kadesh puede cancelar de inmediato.");
    const sub = await findPaidSubscription(context, auth.companyId);
    if (!sub) return fail("Este negocio no tiene un plan pagado que cancelar.");

    return withStripe(async () => {
      const actorId = getSessionUserId(context.session);
      const source = isPlatformAdmin(context.session) ? ACTIVITY_SOURCE.ADMIN : ACTIVITY_SOURCE.WEB;
      if (immediately) {
        await Stripe.subscriptions.cancel(sub.stripeSubscriptionId);
        await applySubscriptionState(
          context,
          {
            id: sub.id,
            status: sub.status,
            currentPeriodEnd: sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd).toISOString().slice(0, 10) : null,
            companyId: auth.companyId,
            planName: sub.planName,
          },
          { status: SUBSCRIPTION_STATUS.CANCELLED, currentPeriodEnd: null },
          { source, reason: "cancelled_now" },
        );
        return { success: true, message: "Plan cancelado. Stripe ya no hará más cobros." };
      }

      const updated = (await Stripe.subscriptions.update(sub.stripeSubscriptionId, { cancel_at_period_end: true })) as AnyObject;
      const end = stripePeriodEnd(updated);
      void logActivity(context, {
        type: ACTIVITY_EVENT.BILLING_STATUS_CHANGED,
        actorId,
        companyId: auth.companyId,
        entityType: "SaasCompanySubscription",
        entityId: sub.id,
        summary: `Programó la cancelación del plan${sub.planName ? ` ${sub.planName}` : ""}`,
        metadata: { cancelAt: unixToDay(end), stripeSubscriptionId: sub.stripeSubscriptionId },
        source,
      });
      return { success: true, message: `Tu plan sigue activo hasta el ${longDay(end)} y ya no se renovará.` };
    });
  },

  resumeCompanySubscription: async (
    _root: unknown,
    { companyId }: { companyId?: string | null },
    context: KeystoneContext,
  ): Promise<Result> => {
    const auth = authorize(context, companyId);
    if ("success" in auth) return auth;
    const sub = await findPaidSubscription(context, auth.companyId);
    if (!sub) return fail("Este negocio no tiene un plan pagado.");

    return withStripe(async () => {
      await Stripe.subscriptions.update(sub.stripeSubscriptionId, { cancel_at_period_end: false });
      void logActivity(context, {
        type: ACTIVITY_EVENT.BILLING_STATUS_CHANGED,
        actorId: getSessionUserId(context.session),
        companyId: auth.companyId,
        entityType: "SaasCompanySubscription",
        entityId: sub.id,
        summary: `Retomó el plan${sub.planName ? ` ${sub.planName}` : ""}: ya no se cancela`,
        metadata: { stripeSubscriptionId: sub.stripeSubscriptionId },
        source: isPlatformAdmin(context.session) ? ACTIVITY_SOURCE.ADMIN : ACTIVITY_SOURCE.WEB,
      });
      return { success: true, message: "Listo, tu plan se seguirá renovando." };
    });
  },

  changeCompanyPaymentMethod: async (
    _root: unknown,
    { companyId, paymentMethodId }: { companyId?: string | null; paymentMethodId: string },
    context: KeystoneContext,
  ): Promise<Result> => {
    const auth = authorize(context, companyId);
    if ("success" in auth) return auth;
    const sub = await findPaidSubscription(context, auth.companyId);
    if (!sub) return fail("Este negocio no tiene un plan pagado.");

    return withStripe(async () => {
      const current = await retrieveSubscription(sub.stripeSubscriptionId);
      const customerId = str(current.customer) ?? sub.stripeCustomerId;
      if (!customerId) return fail("No encontramos la cuenta de pago de este plan.");

      // The card is saved under the account that pays the plan.
      const prisma = context.sudo().prisma as any;
      const payer = await prisma.user.findFirst({ where: { stripeCustomerId: customerId }, select: { id: true } });
      if (payer instanceof Error) throw payer;
      const ownerId = payer?.id ?? getSessionUserId(context.session)!;

      await saveStripeCard(context, { userId: ownerId, customerId, stripePaymentMethodId: paymentMethodId });
      await Stripe.subscriptions.update(sub.stripeSubscriptionId, { default_payment_method: paymentMethodId });

      // A charge left pending (past due): try it now with the new card.
      const invoice = current.latest_invoice;
      if (invoice && typeof invoice === "object" && invoice.status === "open") {
        try {
          await Stripe.invoices.pay(invoice.id, { payment_method: paymentMethodId });
        } catch {
          // Declined or 3D Secure: the browser takes it from here with the confirmation below.
        }
        const fresh = await retrieveSubscription(sub.stripeSubscriptionId);
        const pending = pendingConfirmation(fresh);
        if (pending) {
          return {
            success: true,
            message: "Tarjeta guardada. Tu banco pide confirmar el cobro pendiente.",
            clientSecret: pending.clientSecret,
            intent: pending.intent,
          };
        }
        return { success: true, message: "Tarjeta guardada y cobro pendiente pagado." };
      }
      return { success: true, message: "Tarjeta guardada. Los siguientes cobros se harán con ella." };
    });
  },
};

export default { typeDefs, definition, resolver };
