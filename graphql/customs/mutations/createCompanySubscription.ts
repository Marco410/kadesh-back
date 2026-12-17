import { KeystoneContext } from "@keystone-6/core/types";
import Stripe from "../../../utils/intregrations/stripe";
import { PLAN_APP } from "../../../models/Saas/SaasPlan/constants";
import { ACTIVITY_SOURCE } from "../../../models/ActivityEvent/constants";
import { SAAS_SUBSCRIPTION_LOG_STEP } from "../../../models/Saas/SaasSubscriptionLog/constants";
import { writeSaasSubscriptionLog } from "../../../utils/saas/saasSubscriptionLogWrite";
import { createRateLimiter } from "../../../utils/security/rateLimit";
import { canActForEmail, getSessionUserId, isPlatformAdmin } from "../../../utils/access/tenant";
import {
  activateNegociosSubscription,
  findRunningStripeSubscription,
  isSettled,
  subscriptionItemId,
  subscriptionPriceId,
} from "../../../utils/saas/negociosBilling";
import {
  assertStripePriceMatchesPlan,
  chargeFirstInvoice,
  pendingConfirmation,
  retrieveSubscription,
  str,
  stripeErrorMessage,
  unsettledReason,
} from "../../../utils/saas/stripeBilling";

type AnyObject = Record<string, any>;

/** Confirmations after 3D Secure: a person does a few; more is a script. */
/** The log asks for the checkout input; a confirmation only carries the Stripe subscription id. */
const CONFIRM_LOG_INPUT = { planId: "", email: "", total: "", paymentMethodId: "", paymentType: "confirm_3ds" };

const confirmAttempts = createRateLimiter({ limit: 20, windowMs: 60 * 60 * 1000 });

/**
 * A plan change the bank declined: the current plan keeps running (`pending_if_incomplete`), so only
 * the leftovers go: the open invoice for the new price (so Stripe does not retry it) and the declined
 * card as the default, which goes back to the card that was paying.
 */
async function undoDeclinedPlanChange(
  subscription: AnyObject,
  customerId: string,
  previousPaymentMethodId: string | null,
): Promise<void> {
  const invoiceId = str(subscription.latest_invoice);
  if (invoiceId) await Stripe.invoices.voidInvoice(invoiceId).catch(() => null);
  if (previousPaymentMethodId) {
    await Stripe.subscriptions
      .update(subscription.id, { default_payment_method: previousPaymentMethodId })
      .catch(() => null);
    await Stripe.customers
      .update(customerId, { invoice_settings: { default_payment_method: previousPaymentMethodId } })
      .catch(() => null);
  }
}

/** Card declines come written for people; our own errors too; the rest is a generic line. */
function stripeAwareMessage(e: unknown): string {
  const err = e as AnyObject;
  if (err?.type && String(err.type).startsWith("Stripe")) return stripeErrorMessage(e);
  return e instanceof Error ? e.message : "Error de comunicación con el servidor. Intenta de nuevo.";
}

const typeDefs = `
  input CreateCompanySubscriptionInput {
    planId: ID!
    notes: String
    nameCard: String!
    email: String!
    paymentMethodId: String!
    total: String!
    paymentType: String!
    noDuplicatePaymentMethod: Boolean
  }

  """
  requiresAction: the bank asks to confirm the charge (3D Secure). The browser confirms
  clientSecret with Stripe.js (intent "payment": confirmCardPayment, "setup": confirmCardSetup) and
  then calls confirmCompanySubscription(stripeSubscriptionId). Nothing changes until then.
  """
  type CreateCompanySubscriptionResult {
    success: Boolean!
    message: String!
    subscriptionId: String
    paymentId: String
    requiresAction: Boolean
    clientSecret: String
    intent: String
    stripeSubscriptionId: String
  }

  type Mutation {
    createCompanySubscription(input: CreateCompanySubscriptionInput!): CreateCompanySubscriptionResult!
    confirmCompanySubscription(stripeSubscriptionId: String!): CreateCompanySubscriptionResult!
  }
`;

const definition = `
  createCompanySubscription(input: CreateCompanySubscriptionInput!): CreateCompanySubscriptionResult!
  confirmCompanySubscription(stripeSubscriptionId: String!): CreateCompanySubscriptionResult!
`;

type PlanRecord = {
  id: string;
  name?: string | null;
  cost?: number | null;
  frequency?: string | null;
  leadLimit?: number | null;
  currency?: string | null;
  planFeatures?: unknown;
  stripePriceId?: string | null;
  stripeProductId?: string | null;
  app?: string | null;
};

const resolver = {
  createCompanySubscription: async (
    _root: unknown,
    {
      input,
    }: {
      input: {
        planId: string;
        notes?: string | null;
        nameCard: string;
        email: string;
        paymentMethodId: string;
        total: string;
        paymentType: string;
        noDuplicatePaymentMethod?: boolean;
      };
    },
    context: KeystoneContext
  ) => {
    let stripeSubscriptionId: string | undefined;
    let createdStripeSubscription = false;

    const startedAt = Date.now();
    const logInput = {
      planId: input.planId,
      email: input.email,
      total: input.total,
      paymentMethodId: input.paymentMethodId,
      paymentType: input.paymentType,
      notes: input.notes ?? null,
    };
    let logUserId: string | undefined;
    let logCompanyId: string | undefined;
    let logPlanId: string | undefined;

    const finish = async (
      step: string,
      result: {
        success: boolean;
        message: string;
        subscriptionId: string | null;
        paymentId: string | null;
        requiresAction?: boolean;
        clientSecret?: string | null;
        intent?: string | null;
        stripeSubscriptionId?: string | null;
      },
      opts?: {
        createdSubscriptionId?: string | null;
        stripeCustomerId?: string | null;
        stripeSubscriptionId?: string | null;
        extra?: Record<string, unknown>;
      },
    ) => {
      await writeSaasSubscriptionLog(context, {
        startedAt,
        input: logInput,
        step,
        success: result.success,
        message: result.message,
        subscriptionId: result.subscriptionId,
        paymentId: result.paymentId,
        userId: logUserId ?? null,
        companyId: logCompanyId ?? null,
        planId: logPlanId ?? null,
        createdSubscriptionId: opts?.createdSubscriptionId ?? null,
        stripeCustomerId: opts?.stripeCustomerId ?? null,
        stripeSubscriptionId: opts?.stripeSubscriptionId ?? null,
        extra: opts?.extra,
      });
      return result;
    };

    try {
      if (!canActForEmail(context.session, input.email)) {
        return await finish(SAAS_SUBSCRIPTION_LOG_STEP.SESSION_MISMATCH, {
          success: false,
          message: "Inicia sesión con la cuenta que va a contratar el plan.",
          subscriptionId: null,
          paymentId: null,
        });
      }

      if (!process.env.STRIPE_SECRET_KEY) {
        return await finish(SAAS_SUBSCRIPTION_LOG_STEP.STRIPE_KEY_MISSING, {
          success: false,
          message: "STRIPE_SECRET_KEY no configurada",
          subscriptionId: null,
          paymentId: null,
        });
      }

      // 1. Find user by email (with stripeCustomerId and company)
      const user = (await context.sudo().query.User.findOne({
        where: { email: input.email.trim() },
        query:
          "id name email stripeCustomerId referredBy { id } company { id plan { id name cost frequency leadLimit currency planFeatures stripePriceId stripeProductId app referralUpfrontCommissionPct referralRecurringCommissionPct } }",
      })) as {
        id: string;
        name?: string | null;
        email?: string | null;
        stripeCustomerId?: string | null;
        referredBy?: { id: string } | null;
        company?: {
          id: string;
          plan?: (PlanRecord & {
            referralUpfrontCommissionPct?: number | null;
            referralRecurringCommissionPct?: number | null;
          }) | null;
        } | null;
      } | null;

      if (!user) {
        return await finish(SAAS_SUBSCRIPTION_LOG_STEP.USER_NOT_FOUND, {
          success: false,
          message: "Usuario no encontrado con ese email",
          subscriptionId: null,
          paymentId: null,
        });
      }

      logUserId = user.id;

      // 2. Ensure user has Stripe customer ID
      if (!user.stripeCustomerId) {
        const stripeCustomer = await Stripe.customers.create({
          email: user.email ?? input.email,
          name: user.name ?? input.nameCard,
          metadata: { userId: user.id },
        });
        await context.sudo().query.User.updateOne({
          where: { id: user.id },
          data: { stripeCustomerId: stripeCustomer.id },
        });
        user.stripeCustomerId = stripeCustomer.id;
      }

      const company = user.company;
      if (!company?.id) {
        return await finish(SAAS_SUBSCRIPTION_LOG_STEP.NO_COMPANY, {
          success: false,
          message: "Tu usuario no tiene una empresa asignada",
          subscriptionId: null,
          paymentId: null,
        });
      }

      logCompanyId = company.id;

      // 3. Resolve plan (input.planId or company.plan) — must have stripePriceId (recurring in Stripe)
      let plan: (PlanRecord & {
        referralUpfrontCommissionPct?: number | null;
        referralRecurringCommissionPct?: number | null;
      }) | null = company.plan ?? null;
      if (input.planId) {
        const planRecord = await context.sudo().query.SaasPlan.findOne({
          where: { id: input.planId },
          query:
            "id name cost frequency leadLimit currency planFeatures stripePriceId stripeProductId app referralUpfrontCommissionPct referralRecurringCommissionPct",
        });
        plan = planRecord as typeof plan;
      }
      if (!plan?.id) {
        return await finish(SAAS_SUBSCRIPTION_LOG_STEP.NO_PLAN_RESOLVED, {
          success: false,
          message: "Indica un plan (planId) o asigna un plan a la empresa",
          subscriptionId: null,
          paymentId: null,
        });
      }

      logPlanId = plan.id;

      // Kadesh POS plans are billed by `posSubscribe`; here they would cancel the Negocios plan.
      if (plan.app && plan.app !== PLAN_APP.NEGOCIOS) {
        return await finish(SAAS_SUBSCRIPTION_LOG_STEP.NO_PLAN_RESOLVED, {
          success: false,
          message: "Ese plan no es de Kadesh Negocios.",
          subscriptionId: null,
          paymentId: null,
        });
      }

      const stripePriceId = plan.stripePriceId ?? null;
      if (!stripePriceId || typeof stripePriceId !== "string") {
        return await finish(SAAS_SUBSCRIPTION_LOG_STEP.NO_STRIPE_PRICE_ID, {
          success: false,
          message:
            "El plan no tiene un Stripe Price ID configurado. Crea un Price recurrente en Stripe y asigna stripePriceId al plan.",
          subscriptionId: null,
          paymentId: null,
        });
      }

      const planCost = plan.cost ?? 0;
      const roundedTotalBack = parseFloat(Number(planCost).toFixed(2));
      const roundedTotalFront = parseFloat(Number(input.total).toFixed(2));
      const difference = Math.abs(roundedTotalFront - roundedTotalBack);
      if (difference > 0.01) {
        return await finish(
          SAAS_SUBSCRIPTION_LOG_STEP.TOTAL_MISMATCH,
          {
            success: false,
            message: `El total no coincide con el plan. Esperado: ${roundedTotalBack}, recibido: ${roundedTotalFront}. Recarga la página e intenta de nuevo.`,
            subscriptionId: null,
            paymentId: null,
          },
          {
            extra: {
              expectedTotal: roundedTotalBack,
              receivedTotal: roundedTotalFront,
            },
          },
        );
      }

      // Stripe must charge what the plan shows; a mismatched price stops here, before any charge.
      await assertStripePriceMatchesPlan(plan);

      // 4. Get SaasPaymentMethod
      const paymentMethod = (await context.sudo().query.SaasPaymentMethod.findOne({
        where: { id: input.paymentMethodId },
        query: "id stripePaymentMethodId",
      })) as { id: string; stripePaymentMethodId: string | null } | null;

      if (!paymentMethod?.stripePaymentMethodId) {
        return await finish(SAAS_SUBSCRIPTION_LOG_STEP.PAYMENT_METHOD_NOT_FOUND, {
          success: false,
          message: "Método de pago no encontrado",
          subscriptionId: null,
          paymentId: null,
        });
      }

      // 5. Attach payment method to customer and set as default (required for subscription first charge)
      try {
        await Stripe.paymentMethods.attach(paymentMethod.stripePaymentMethodId, {
          customer: user.stripeCustomerId!,
        });
      } catch (attachErr: unknown) {
        // already attached is ok
        const msg = attachErr instanceof Error ? attachErr.message : String(attachErr);
        if (!msg.toLowerCase().includes("already been attached")) throw attachErr;
      }
      await Stripe.customers.update(user.stripeCustomerId!, {
        invoice_settings: {
          default_payment_method: paymentMethod.stripePaymentMethodId,
        },
      });

      // 6. Charge first, replace after. A paid plan Stripe is charging today changes price in place
      // (`pending_if_incomplete`): if the bank declines or asks for 3D Secure, the change waits and the
      // current plan keeps running. Without one, a new subscription waits for the first charge
      // (`default_incomplete`). Nothing local changes until Stripe confirms the charge.
      const running = await findRunningStripeSubscription(context, company.id);
      let stripeSubscription: AnyObject;
      let previousPaymentMethodId: string | null = null;
      if (running) {
        if (subscriptionPriceId(running.stripe) === stripePriceId) {
          return await finish(SAAS_SUBSCRIPTION_LOG_STEP.ALREADY_ON_PLAN, {
            success: false,
            message: "Tu negocio ya tiene este plan.",
            subscriptionId: null,
            paymentId: null,
          });
        }
        const itemId = subscriptionItemId(running.stripe);
        if (!itemId) throw new Error("La suscripción actual no tiene un concepto que cambiar.");
        previousPaymentMethodId = str(running.stripe.default_payment_method);
        await Stripe.subscriptions.update(running.local.stripeSubscriptionId, {
          default_payment_method: paymentMethod.stripePaymentMethodId,
        });
        stripeSubscription = await Stripe.subscriptions.update(running.local.stripeSubscriptionId, {
          items: [{ id: itemId, price: stripePriceId }],
          proration_behavior: "always_invoice",
          payment_behavior: "pending_if_incomplete",
          expand: ["latest_invoice.confirmation_secret"],
        });
        stripeSubscriptionId = running.local.stripeSubscriptionId;
      } else {
        stripeSubscription = await Stripe.subscriptions.create({
          customer: user.stripeCustomerId!,
          items: [{ price: stripePriceId }],
          default_payment_method: paymentMethod.stripePaymentMethodId,
          payment_behavior: "default_incomplete",
          payment_settings: { save_default_payment_method: "on_subscription" },
          metadata: { companyId: company.id, planId: plan.id, userId: user.id, app: PLAN_APP.NEGOCIOS },
          expand: ["latest_invoice.confirmation_secret", "pending_setup_intent"],
        });
        stripeSubscriptionId = stripeSubscription.id;
        createdStripeSubscription = true;
        // Stripe waits with `default_incomplete`; the charge is tried here so most cards finish in
        // this call and only 3D Secure goes back to the browser.
        stripeSubscription = await chargeFirstInvoice(stripeSubscription, paymentMethod.stripePaymentMethodId);
      }

      if (!isSettled(stripeSubscription)) {
        const { reason, message: declineMessage } = await unsettledReason(stripeSubscription);
        if (reason === "declined") {
          const message = declineMessage ?? "El banco rechazó la tarjeta. Intenta con otra.";
          // A new subscription is withdrawn by the catch below.
          if (!running) throw new Error(message);
          await undoDeclinedPlanChange(stripeSubscription, user.stripeCustomerId!, previousPaymentMethodId);
          return await finish(
            SAAS_SUBSCRIPTION_LOG_STEP.STRIPE_OR_SERVER_ERROR,
            { success: false, message, subscriptionId: null, paymentId: null },
            { stripeCustomerId: user.stripeCustomerId ?? null, stripeSubscriptionId: stripeSubscriptionId ?? null },
          );
        }
        const pending = pendingConfirmation(stripeSubscription);
        if (!pending) throw new Error("El banco no aceptó el cobro. Intenta con otra tarjeta.");
        return await finish(
          SAAS_SUBSCRIPTION_LOG_STEP.REQUIRES_ACTION,
          {
            success: false,
            message: "Tu banco pide confirmar el pago.",
            subscriptionId: null,
            paymentId: null,
            requiresAction: true,
            clientSecret: pending.clientSecret,
            intent: pending.intent,
            stripeSubscriptionId: stripeSubscriptionId ?? null,
          },
          { stripeCustomerId: user.stripeCustomerId ?? null, stripeSubscriptionId: stripeSubscriptionId ?? null },
        );
      }

      // 7. Paid: write the plan (subscription, charge, credits, commissions, company.plan).
      const activated = await activateNegociosSubscription(context, stripeSubscriptionId!, {
        source: ACTIVITY_SOURCE.WEB,
        notes: input.notes ?? null,
      });
      if (!activated) throw new Error("Stripe cobró, pero no pudimos activar el plan. Escríbenos y lo revisamos.");

      return await finish(
        SAAS_SUBSCRIPTION_LOG_STEP.SUCCESS,
        {
          success: true,
          message: "Suscripción creada correctamente. El cobro recurrente usará el método de pago guardado.",
          subscriptionId: activated.subscriptionId,
          paymentId: activated.paymentId,
        },
        {
          createdSubscriptionId: activated.subscriptionId,
          stripeCustomerId: user.stripeCustomerId ?? null,
          stripeSubscriptionId: stripeSubscriptionId ?? null,
        },
      );
    } catch (e: unknown) {
      // Only a subscription this call opened is withdrawn; an existing plan is never touched.
      if (createdStripeSubscription && stripeSubscriptionId) {
        try {
          await Stripe.subscriptions.cancel(stripeSubscriptionId);
        } catch (_) {}
      }
      const message = stripeAwareMessage(e);
      await writeSaasSubscriptionLog(context, {
        startedAt,
        input: logInput,
        step: SAAS_SUBSCRIPTION_LOG_STEP.STRIPE_OR_SERVER_ERROR,
        success: false,
        message,
        subscriptionId: null,
        paymentId: null,
        userId: logUserId ?? null,
        companyId: logCompanyId ?? null,
        planId: logPlanId ?? null,
        stripeSubscriptionId: stripeSubscriptionId ?? null,
        extra: {
          errorName: e instanceof Error ? e.name : "unknown",
        },
      });
      return {
        success: false,
        message,
        subscriptionId: null,
        paymentId: null,
      };
    }
  },

  /**
   * After the browser confirms 3D Secure: asks Stripe and, once the charge went through, writes
   * the plan. Safe to call twice (and the webhook does the same if the tab was closed).
   */
  confirmCompanySubscription: async (
    _root: unknown,
    { stripeSubscriptionId }: { stripeSubscriptionId: string },
    context: KeystoneContext,
  ) => {
    const empty = { subscriptionId: null, paymentId: null };
    const userId = getSessionUserId(context.session);
    if (!userId) return { success: false, message: "Inicia sesión de nuevo.", ...empty };
    if (!/^sub_[A-Za-z0-9]+$/.test(stripeSubscriptionId ?? "")) {
      return { success: false, message: "Suscripción no válida.", ...empty };
    }
    if (!confirmAttempts.hit(userId).ok) {
      return { success: false, message: "Demasiados intentos. Espera unos minutos.", ...empty };
    }
    try {
      const subscription = await retrieveSubscription(stripeSubscriptionId);

      // Only the paying account (or the platform team) can settle its subscription.
      if (!isPlatformAdmin(context.session)) {
        const payer = (await context.sudo().query.User.findOne({
          where: { id: userId },
          query: "stripeCustomerId",
        })) as { stripeCustomerId: string | null } | null;
        if (!payer?.stripeCustomerId || payer.stripeCustomerId !== str(subscription.customer)) {
          return { success: false, message: "Esa suscripción no es de tu cuenta.", ...empty };
        }
      }

      if (!isSettled(subscription)) {
        const pending = pendingConfirmation(subscription);
        await writeSaasSubscriptionLog(context, {
          startedAt: Date.now(),
          input: CONFIRM_LOG_INPUT,
          step: SAAS_SUBSCRIPTION_LOG_STEP.NOT_CONFIRMED,
          success: false,
          message: "El banco aún no confirma el cobro",
          subscriptionId: null,
          paymentId: null,
          userId,
          companyId: null,
          planId: null,
          stripeSubscriptionId,
        });
        return {
          success: false,
          message: "El banco no confirmó el pago. Tu plan no cambió; intenta de nuevo o usa otra tarjeta.",
          ...empty,
          requiresAction: Boolean(pending),
          clientSecret: pending?.clientSecret ?? null,
          intent: pending?.intent ?? null,
          stripeSubscriptionId,
        };
      }

      const activated = await activateNegociosSubscription(context, stripeSubscriptionId, { source: ACTIVITY_SOURCE.WEB });
      if (!activated) {
        return { success: false, message: "Stripe cobró, pero no pudimos activar el plan. Escríbenos y lo revisamos.", ...empty };
      }
      await writeSaasSubscriptionLog(context, {
        startedAt: Date.now(),
        input: CONFIRM_LOG_INPUT,
        step: SAAS_SUBSCRIPTION_LOG_STEP.SUCCESS,
        success: true,
        message: "Plan activado después de confirmar con el banco",
        subscriptionId: activated.subscriptionId,
        paymentId: activated.paymentId,
        userId,
        companyId: null,
        planId: null,
        createdSubscriptionId: activated.created ? activated.subscriptionId : null,
        stripeSubscriptionId,
      });
      return {
        success: true,
        message: `Listo, tu plan ${activated.planName} está activo.`,
        subscriptionId: activated.subscriptionId,
        paymentId: activated.paymentId,
      };
    } catch (e) {
      return { success: false, message: stripeAwareMessage(e), ...empty };
    }
  },
};

export default { typeDefs, definition, resolver };
