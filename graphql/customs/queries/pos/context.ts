import type { KeystoneContext } from "@keystone-6/core/types";
import { touchPosDevice } from "../../../../utils/pos/device";
import { POS_SHIFT_STATUS } from "../../../../models/Pos/constants";
import { getSessionCompanyId, getSessionUserId } from "../../../../utils/access/tenant";
import { hasRole } from "../../../../auth/permissions";
import { Role } from "../../../../models/Role/constants";
import { getPosActor } from "../../../../utils/pos/actor";
import { registerDeviceClaim } from "../../../../utils/pos/registerDevice";
import { getPosAppState } from "../../../../utils/pos/app";
import { readBusinessInfo } from "../../../../utils/pos/business";
import { loadServiceAccount, servicesAvailable } from "../../../../utils/pos/servicePayments";
import { cardTerminalsAvailable, cardTestMode, loadCardAccount } from "../../../../utils/pos/cardPayments";
import { posPrisma, unwrap } from "../../../../utils/pos/errors";

/**
 * posContext: everything the POS front needs when it opens, in one request: the state of the
 * app, who is acting (and with which permissions), the branches with their registers, and the
 * open shifts of those registers. Each part tolerates the others failing (nullable fields).
 *
 * Queries: actor 1, app state (cached 1 min), branches + open shifts + business look 4, in parallel.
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
    "The card terminal this register charges on (Mercado Pago). Null: card payments are typed by hand."
    cardTerminalId: String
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
    "The register this device is bound to (register-device session). Null on a normal session."
    registerDeviceId: ID
    branches: [PosContextBranch!]!
    "Logo, color and ticket options. Null when it could not be read (the app keeps Kadesh's look)."
    business: PosBusinessInfo
    "Services and top-ups (RNP) are on for this business: the register shows its button."
    servicesActive: Boolean
    "The business connected its Mercado Pago account: registers with a terminal charge cards on it."
    cardTerminalsActive: Boolean
    "Test account (or the local mock): the register offers to act as the terminal."
    cardTestMode: Boolean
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
      // An expired session is not an account without a business: the app signs in again.
      return { companyId: null, canActivate: false, app: null, actor: null, actorError: userId ? "no_company" : "no_session", branches: [] };
    }
    // A register device is locked until a PIN or the account password: it still gets its own
    // register (name, branch, open shift) and the business look, for the lock screen.
    const device = registerDeviceClaim(context.session);
    const registerDeviceId = device?.rid ?? null;
    const canActivate = !device && hasRole(context.session, [Role.ADMIN_COMPANY]);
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
    const lockedDevice = !actor && reason === "locked" && !!device;
    if (!app.status || (!actor && !lockedDevice)) {
      return { companyId, canActivate, app: appOut, actor: null, actorError: reason, registerDeviceId, branches: [] };
    }

    // The device's "last seen" for the owner's Actividad: one conditional update, at most every 10 min.
    void touchPosDevice(context, { companyId, userId, ...(actor?.staffId ? { staffId: actor.staffId, staffName: actor.staffName } : {}) });

    const prisma = posPrisma(context);
    const branchWhere: Record<string, unknown> = { companyId, isActive: true };
    if (lockedDevice) branchWhere.registers = { some: { id: device!.rid } };
    else if (actor?.branchIds) branchWhere.id = { in: actor.branchIds };
    const registerWhere: Record<string, unknown> = lockedDevice ? { isActive: true, id: device!.rid } : { isActive: true };
    const [branches, openShifts, business, serviceAccount, cardAccount] = await Promise.all([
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
          registers: { where: registerWhere, orderBy: { createdAt: "asc" }, take: 50, select: { id: true, name: true, cardTerminalId: true } },
        },
      }),
      prisma.posShift.findMany({
        where: { companyId, status: POS_SHIFT_STATUS.OPEN, ...(lockedDevice ? { registerId: device!.rid } : {}) },
        take: 500,
        select: { id: true, registerId: true, staffId: true, staff: { select: { displayName: true } } },
      }),
      readBusinessInfo(context, prisma, companyId).catch((error: unknown) => {
        console.error("[pos] could not read the business look:", companyId, error);
        return null;
      }),
      // Cached a minute: no query on most opens.
      loadServiceAccount(context, companyId).catch(() => null),
      // Cached a minute too.
      loadCardAccount(context, companyId).catch(() => null),
    ]);
    const shiftByRegister = new Map<string, any>((unwrap(openShifts) as any[]).map((s) => [s.registerId, s]));

    return {
      companyId,
      canActivate,
      app: appOut,
      actor: actor
        ? {
            staffId: actor.staffId,
            staffName: actor.staffName,
            roleKey: actor.roleKey,
            permissions: [...actor.permissions],
            maxDiscountPercent: actor.maxDiscountPercent,
            branchIds: actor.branchIds,
            viaToken: actor.viaToken,
          }
        : null,
      actorError: actor ? null : reason,
      registerDeviceId,
      business,
      servicesActive: serviceAccount ? servicesAvailable(serviceAccount) : false,
      cardTerminalsActive: cardTerminalsAvailable(cardAccount),
      cardTestMode: cardTestMode(cardAccount),
      branches: (unwrap(branches) as any[]).map((b) => ({
        ...b,
        registers: b.registers.map((r: { id: string; name: string; cardTerminalId: string | null }) => {
          const shift = shiftByRegister.get(r.id);
          return {
            id: r.id,
            name: r.name,
            openShiftId: shift?.id ?? null,
            openShiftStaffId: shift?.staffId ?? null,
            openShiftStaffName: shift?.staff?.displayName ?? null,
            cardTerminalId: r.cardTerminalId ?? null,
          };
        }),
      })),
    };
  },
};

export default { typeDefs, definition, resolver };
