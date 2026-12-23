import { POS_SERVICE_STATUS } from "../../models/Pos/constants";

export type ServicePaymentsFilter = {
  /** YYYY-MM-DD in the business's time zone. */
  from?: string | null;
  to?: string | null;
  status?: string | null;
  staffId?: string | null;
  shiftId?: string | null;
  needsReview?: boolean | null;
  /** These operations only (at most 20): the register asks how the ones it was waiting for ended. */
  ids?: string[] | null;
};

export type ServicePaymentsViewer = {
  companyId: string;
  staffId: string | null;
  /** Branches the person works in; null = every branch. */
  branchIds: string[] | null;
  /** `reports.view`: everyone's operations in those branches. Otherwise only their own. */
  canSeeAll: boolean;
};

const STATUSES = new Set<string>(Object.values(POS_SERVICE_STATUS));

/**
 * The `where` of a list of operations. It always carries the viewer's company, so a business
 * never sees another's operations whatever the filter says; without `reports.view`, only what
 * the person charged.
 */
export function servicePaymentsWhere(
  viewer: ServicePaymentsViewer,
  filter: ServicePaymentsFilter,
  range: { gte: Date; lt: Date } | null,
): Record<string, unknown> {
  const where: Record<string, unknown> = { companyId: viewer.companyId };
  if (!viewer.canSeeAll) where.staffId = viewer.staffId ?? "__none__";
  else if (viewer.branchIds) where.branchId = { in: viewer.branchIds };
  if (filter.staffId && viewer.canSeeAll) where.staffId = filter.staffId;
  if (filter.shiftId) where.shiftId = filter.shiftId;
  if (filter.status && STATUSES.has(filter.status)) {
    // For the store both are the same: still without an answer.
    where.status = filter.status === POS_SERVICE_STATUS.UNCONFIRMED ? { in: [POS_SERVICE_STATUS.PENDING, POS_SERVICE_STATUS.UNCONFIRMED] } : filter.status;
  }
  if (filter.needsReview) where.needsManualReview = true;
  if (filter.ids?.length) where.id = { in: filter.ids.slice(0, 20) };
  // A shift's own operations are asked without dates (the register restores its pending ones).
  if (range && !filter.shiftId) where.createdAt = range;
  return where;
}
