/** Codes for SaasSubscriptionLog.step — filterable in Admin */
export const SAAS_SUBSCRIPTION_LOG_STEP = {
  STRIPE_KEY_MISSING: "STRIPE_KEY_MISSING",
  /** La sesión no es la del correo que paga (ni admin de plataforma). */
  SESSION_MISMATCH: "SESSION_MISMATCH",
  USER_NOT_FOUND: "USER_NOT_FOUND",
  NO_COMPANY: "NO_COMPANY",
  NO_PLAN_RESOLVED: "NO_PLAN_RESOLVED",
  NO_STRIPE_PRICE_ID: "NO_STRIPE_PRICE_ID",
  TOTAL_MISMATCH: "TOTAL_MISMATCH",
  PAYMENT_METHOD_NOT_FOUND: "PAYMENT_METHOD_NOT_FOUND",
  SUCCESS: "SUCCESS",
  /** The bank asks to approve the charge (3D Secure): the browser completes it and calls confirmCompanySubscription. */
  REQUIRES_ACTION: "REQUIRES_ACTION",
  /** The company already pays for that same plan. */
  ALREADY_ON_PLAN: "ALREADY_ON_PLAN",
  /** After 3D Secure, Stripe has not confirmed the charge yet. */
  NOT_CONFIRMED: "NOT_CONFIRMED",
  STRIPE_OR_SERVER_ERROR: "STRIPE_OR_SERVER_ERROR",
  NO_CREDIT_PACKAGE: "NO_CREDIT_PACKAGE",
  NO_ACTIVE_SUBSCRIPTION: "NO_ACTIVE_SUBSCRIPTION",
  CREDIT_PACKAGE_INACTIVE: "CREDIT_PACKAGE_INACTIVE",
  CREDIT_SUCCESS: "CREDIT_SUCCESS",
} as const;

export type SaasSubscriptionLogStep =
  (typeof SAAS_SUBSCRIPTION_LOG_STEP)[keyof typeof SAAS_SUBSCRIPTION_LOG_STEP];
