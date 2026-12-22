import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_ACTIVITY_CATEGORY, POS_ACTIVITY_MAX_TAKE, POS_ACTIVITY_RETENTION_DAYS } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { clampInt } from "../admin/shared";
import { requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosReadable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { requestDeviceKey } from "../../../../utils/pos/device";

/**
 * The owner's "Actividad" (`settings.manage`). Not `posActivity`/`posDevices`: Keystone already
 * generates those for the lists (platform admins only).
 * - posActivityLog: what each person did, newest first, 50 per page, filtered by person, kind,
 *   branch, device and days. Queries: rows + count (on the company/createdAt indexes).
 * - posDeviceList: browsers that opened the POS, most recent first (at most 100). Queries: 1.
 */

const typeDefs = `
  type PosActivityDevice {
    id: ID!
    name: String
    label: String
  }

  type PosActivityItem {
    id: ID!
    createdAt: String!
    action: String!
    category: String!
    summary: String!
    staffId: ID
    staffName: String
    branchName: String
    registerName: String
    device: PosActivityDevice
    amountCents: Int
    ip: String
  }

  type PosActivityPage {
    items: [PosActivityItem!]!
    total: Int!
  }

  type PosDeviceInfo {
    id: ID!
    name: String
    label: String!
    lastStaffName: String
    lastBranchName: String
    lastIp: String
    lastSeenAt: String
    createdAt: String
    "The account last signed in on it (for «close every session of this account»)."
    lastUserName: String
    "Signed out by the owner and not signed in again since."
    revokedAt: String
    revokedByName: String
    "The device making this request."
    isCurrent: Boolean!
  }
`;

const definition = `
  posActivityLog(staffId: ID, category: String, branchId: ID, deviceId: ID, days: Int, take: Int, skip: Int): PosActivityPage!
  posDeviceList: [PosDeviceInfo!]!
`;

const CATEGORIES = new Set<string>(Object.values(POS_ACTIVITY_CATEGORY));

async function owner(context: KeystoneContext) {
  const actor = await requirePosActor(context);
  requirePosPermission(actor, POS_PERMISSION.SETTINGS_MANAGE, "Solo el dueño o un gerente con permiso de configuración ve la actividad.");
  await assertPosReadable(context, actor.companyId);
  return actor;
}

const resolver = {
  posActivityLog: async (
    _root: unknown,
    args: { staffId?: string | null; category?: string | null; branchId?: string | null; deviceId?: string | null; days?: number | null; take?: number | null; skip?: number | null },
    context: KeystoneContext,
  ) => {
    const actor = await owner(context);
    const take = clampInt(args.take, 1, POS_ACTIVITY_MAX_TAKE, POS_ACTIVITY_MAX_TAKE);
    const skip = clampInt(args.skip, 0, 10_000, 0);
    const days = clampInt(args.days, 1, POS_ACTIVITY_RETENTION_DAYS, 7);
    if (args.category && !CATEGORIES.has(args.category)) throw posRuleError("Tipo de actividad no válido.", "bad_category");
    const where: Record<string, unknown> = { companyId: actor.companyId, createdAt: { gte: new Date(Date.now() - days * 86_400_000) } };
    if (args.staffId) where.staffId = args.staffId;
    if (args.category) where.category = args.category;
    if (args.branchId) where.branchId = args.branchId;
    if (args.deviceId) where.deviceId = args.deviceId;
    // Someone who only works in some branches sees those (and what has no branch, like sign-ins).
    if (actor.branchIds) where.OR = [{ branchId: null }, { branchId: { in: actor.branchIds } }];

    const prisma = posPrisma(context);
    const [rows, total] = await Promise.all([
      prisma.posActivity.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take,
        skip,
        select: {
          id: true,
          createdAt: true,
          action: true,
          category: true,
          summary: true,
          staffId: true,
          staffName: true,
          amountCents: true,
          ip: true,
          branch: { select: { name: true } },
          register: { select: { name: true } },
          device: { select: { id: true, name: true, label: true } },
        },
      }),
      prisma.posActivity.count({ where }),
    ]);
    return {
      items: (unwrap(rows) as any[]).map((r) => ({
        id: r.id,
        createdAt: r.createdAt.toISOString(),
        action: r.action,
        category: r.category,
        summary: r.summary,
        staffId: r.staffId,
        staffName: r.staffName || null,
        branchName: r.branch?.name ?? null,
        registerName: r.register?.name ?? null,
        device: r.device ? { id: r.device.id, name: r.device.name || null, label: r.device.label || null } : null,
        amountCents: r.amountCents,
        ip: r.ip || null,
      })),
      total: Number(unwrap(total)),
    };
  },

  posDeviceList: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const actor = await owner(context);
    const current = requestDeviceKey(context);
    const rows = unwrap(
      await posPrisma(context).posDevice.findMany({
        where: { companyId: actor.companyId },
        orderBy: { lastSeenAt: "desc" },
        take: 100,
        select: { id: true, key: true, name: true, label: true, lastStaffName: true, lastIp: true, lastSeenAt: true, createdAt: true, revokedAt: true, revokedByName: true, lastBranch: { select: { name: true } }, lastUser: { select: { name: true } } },
      }),
    ) as any[];
    return rows.map((d) => ({
      id: d.id,
      name: d.name || null,
      label: d.label || "Navegador",
      lastStaffName: d.lastStaffName || d.lastUser?.name || null,
      lastBranchName: d.lastBranch?.name ?? null,
      lastIp: d.lastIp || null,
      lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
      createdAt: d.createdAt?.toISOString() ?? null,
      lastUserName: d.lastUser?.name || null,
      revokedAt: d.revokedAt?.toISOString() ?? null,
      revokedByName: d.revokedByName || null,
      isCurrent: !!current && d.key === current,
    }));
  },
};

export default { typeDefs, definition, resolver };
