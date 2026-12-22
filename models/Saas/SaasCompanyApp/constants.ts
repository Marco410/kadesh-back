/** Which Kadesh products a company has turned on, and in what state. One row per company and app. */

export const COMPANY_APP = {
  POS: "pos",
  NEGOCIOS: "negocios",
  PET: "pet",
  FOOD: "food",
} as const;

export type CompanyAppKey = (typeof COMPANY_APP)[keyof typeof COMPANY_APP];

export const COMPANY_APP_OPTIONS = [
  { label: "Kadesh POS", value: COMPANY_APP.POS },
  { label: "Kadesh Negocios", value: COMPANY_APP.NEGOCIOS },
  { label: "Kadesh Pet", value: COMPANY_APP.PET },
  { label: "Kadesh Food", value: COMPANY_APP.FOOD },
];

export const COMPANY_APP_STATUS = {
  /** Free trial until `trialEndsAt`. */
  TRIAL: "trial",
  ACTIVE: "active",
  /** Payment failed: keeps working until `graceEndsAt`. */
  GRACE: "grace",
  /** Data is kept and can be read and exported; nothing new can be written. */
  READ_ONLY: "read_only",
  CANCELLED: "cancelled",
} as const;

export type CompanyAppStatus = (typeof COMPANY_APP_STATUS)[keyof typeof COMPANY_APP_STATUS];

export const COMPANY_APP_STATUS_OPTIONS = [
  { label: "Prueba", value: COMPANY_APP_STATUS.TRIAL },
  { label: "Activa", value: COMPANY_APP_STATUS.ACTIVE },
  { label: "Vencida (en gracia)", value: COMPANY_APP_STATUS.GRACE },
  { label: "Solo lectura", value: COMPANY_APP_STATUS.READ_ONLY },
  { label: "Cancelada", value: COMPANY_APP_STATUS.CANCELLED },
];

/**
 * The state that counts right now: a trial or a grace period whose date passed is read-only,
 * even before anything rewrites the row.
 */
export function effectiveCompanyAppStatus(
  row: { status?: string | null; trialEndsAt?: Date | string | null; graceEndsAt?: Date | string | null } | null,
  now: Date = new Date(),
): CompanyAppStatus | null {
  if (!row?.status) return null;
  const status = row.status as CompanyAppStatus;
  const passed = (value: Date | string | null | undefined) => !!value && new Date(value).getTime() < now.getTime();
  if (status === COMPANY_APP_STATUS.TRIAL && passed(row.trialEndsAt)) return COMPANY_APP_STATUS.READ_ONLY;
  if (status === COMPANY_APP_STATUS.GRACE && passed(row.graceEndsAt)) return COMPANY_APP_STATUS.READ_ONLY;
  return status;
}

export function isCompanyAppWritable(status: CompanyAppStatus | null): boolean {
  return (
    status === COMPANY_APP_STATUS.TRIAL ||
    status === COMPANY_APP_STATUS.ACTIVE ||
    status === COMPANY_APP_STATUS.GRACE
  );
}

export function isCompanyAppReadable(status: CompanyAppStatus | null): boolean {
  return isCompanyAppWritable(status) || status === COMPANY_APP_STATUS.READ_ONLY;
}
