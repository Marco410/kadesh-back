import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_SHIFT_STATUS } from "../../../../models/Pos/constants";
import { getSessionCompanyId, getSessionUserId } from "../../../../utils/access/tenant";
import { hasRole } from "../../../../auth/permissions";
import { Role } from "../../../../models/Role/constants";
import { getPosActor } from "../../../../utils/pos/actor";
import { getPosAppState } from "../../../../utils/pos/app";
import { posPrisma, unwrap } from "../../../../utils/pos/errors";

/**
 * posContext: everything the POS front needs when it opens, in one request: the state of the
 * app, who is acting (and with which permissions), the branches with their registers, and the
 * open shifts of those registers. Each part tolerates the others failing (nullable fields).
 *
 * Queries: actor 1, app state (cached 1 min), branches + open shifts 2.
 */

const typeDefs = `
  type PosContextApp {
    status: String
    trialEndsAt: String
    graceEndsAt: String
    currentPeriodEnd: String
    cancelAtPeriodEnd: Boolean
    subscribed: Boolean
  }

  type PosContextActor {
    staffId: ID
    staffName: String!
    roleKey: String
    permissions: [String!]!
    maxDiscountPercent: Int!
    branchIds: [ID!]
    viaToken: Boolean!
  }

  type PosContextRegister {
    id: ID!
    name: String!
    openShiftId: ID
    openShiftStaffId: ID
    openShiftStaffName: String
  }

  type PosContextBranch {
    id: ID!
    name: String!
    timeZone: String!
    folioSeries: String!
    address: String
    phone: String
    ticketHeader: String
    ticketFooter: String
    registers: [PosContextRegister!]!
  }

  type PosContext {
    companyId: ID
    canActivate: Boolean!
    app: PosContextApp
    actor: PosContextActor
    actorError: String
    branches: [PosContextBranch!]!
  }
`;

const definition = `
  posContext: PosContext!
`;

const resolver = {
  posContext: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const userId = getSessionUserId(context.session);
    const companyId = getSessionCompanyId(context.session);
    if (!userId || !companyId) {
      return { companyId: null, canActivate: false, app: null, actor: null, actorError: "no_session", branches: [] };
    }
    const canActivate = hasRole(context.session, [Role.ADMIN_COMPANY]);
    const [app, actorResult] = await Promise.all([getPosAppState(context, companyId), getPosActor(context)]);
    const appOut = {
      status: app.status,
      trialEndsAt: app.trialEndsAt?.toISOString() ?? null,
      graceEndsAt: app.graceEndsAt?.toISOString() ?? null,
      currentPeriodEnd: app.currentPeriodEnd?.toISOString() ?? null,
      cancelAtPeriodEnd: app.cancelAtPeriodEnd,
      subscribed: app.subscribed,
    };
    const { actor, reason } = actorResult;
    if (!app.status || !actor) {
      return { companyId, canActivate, app: appOut, actor: null, actorError: reason, branches: [] };
    }

    const prisma = posPrisma(context);
    const branchWhere: Record<string, unknown> = { companyId, isActive: true };
    if (actor.branchIds) branchWhere.id = { in: actor.branchIds };
    const [branches, openShifts] = await Promise.all([
      prisma.posBranch.findMany({
        where: branchWhere,
        orderBy: { createdAt: "asc" },
        take: 50,
        select: {
          id: true,
          name: true,
          timeZone: true,
          folioSeries: true,
          address: true,
          phone: true,
          ticketHeader: true,
          ticketFooter: true,
          registers: { where: { isActive: true }, orderBy: { createdAt: "asc" }, take: 50, select: { id: true, name: true } },
        },
      }),
      prisma.posShift.findMany({
        where: { companyId, status: POS_SHIFT_STATUS.OPEN },
        take: 500,
        select: { id: true, registerId: true, staffId: true, staff: { select: { displayName: true } } },
      }),
    ]);
    const shiftByRegister = new Map<string, any>((unwrap(openShifts) as any[]).map((s) => [s.registerId, s]));

    return {
      companyId,
      canActivate,
      app: appOut,
      actor: {
        staffId: actor.staffId,
        staffName: actor.staffName,
        roleKey: actor.roleKey,
        permissions: [...actor.permissions],
        maxDiscountPercent: actor.maxDiscountPercent,
        branchIds: actor.branchIds,
        viaToken: actor.viaToken,
      },
      actorError: null,
      branches: (unwrap(branches) as any[]).map((b) => ({
        ...b,
        registers: b.registers.map((r: { id: string; name: string }) => {
          const shift = shiftByRegister.get(r.id);
          return {
            id: r.id,
            name: r.name,
            openShiftId: shift?.id ?? null,
            openShiftStaffId: shift?.staffId ?? null,
            openShiftStaffName: shift?.staff?.displayName ?? null,
          };
        }),
      })),
    };
  },
};

export default { typeDefs, definition, resolver };
