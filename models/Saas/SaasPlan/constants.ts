/** Billing frequency for SaaS plans and one-time credit packages */
export const PLAN_FREQUENCY = {
  WEEKLY: "weekly",
  MONTHLY: "monthly",
  ANNUAL: "annual",
  ONCE: "once",
} as const;

export type PlanFrequencyValue = (typeof PLAN_FREQUENCY)[keyof typeof PLAN_FREQUENCY];

/** Which Kadesh product a plan is sold for. Negocios lists only its own plans. */
export const PLAN_APP = {
  NEGOCIOS: "negocios",
  POS: "pos",
} as const;

export type PlanAppValue = (typeof PLAN_APP)[keyof typeof PLAN_APP];

export const PLAN_APP_OPTIONS = [
  { label: "Kadesh Negocios", value: PLAN_APP.NEGOCIOS },
  { label: "Kadesh POS", value: PLAN_APP.POS },
] as const;

export const PLAN_FREQUENCY_OPTIONS = [
  { label: "Weekly", value: PLAN_FREQUENCY.WEEKLY },
  { label: "Monthly", value: PLAN_FREQUENCY.MONTHLY },
  { label: "Annual", value: PLAN_FREQUENCY.ANNUAL },
  { label: "One-time", value: PLAN_FREQUENCY.ONCE },
] as const;
