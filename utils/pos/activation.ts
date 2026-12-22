import { randomUUID } from "crypto";
import { POS_DEFAULT_TIME_ZONE, POS_TRIAL_DAYS } from "../../models/Pos/constants";
import { POS_SYSTEM_ROLE, POS_SYSTEM_ROLES } from "../../models/Pos/permissions";
import { COMPANY_APP, COMPANY_APP_STATUS } from "../../models/Saas/SaasCompanyApp/constants";
import { isUniqueViolation } from "../store/orders";
import { clearPosAppStateCache } from "./app";
import { unwrap } from "./errors";

/**
 * Turns the POS on for a company: `SaasCompanyApp` (trial), the four system roles, a branch with
 * one register, and the owner's `PosStaff` linked to their account. Used by `posActivate` and by
 * the demo seed. Returns `created: false` when the company already had it.
 */

export type ActivatePosInput = {
  companyId: string;
  ownerUserId: string;
  ownerName: string;
  branchName?: string | null;
  timeZone?: string | null;
};

export type ActivatePosResult = {
  created: boolean;
  status: string;
  trialEndsAt: Date | null;
  appId: string | null;
  branchId: string | null;
  registerId: string | null;
  ownerStaffId: string | null;
  roleIds: Record<string, string>;
};

export async function activatePos(prisma: any, input: ActivatePosInput): Promise<ActivatePosResult> {
  const { companyId } = input;
  const current = unwrap(
    await prisma.saasCompanyApp.findFirst({
      where: { companyId, app: COMPANY_APP.POS },
      select: { id: true, status: true, trialEndsAt: true },
    }),
  ) as { id: string; status: string; trialEndsAt: Date | null } | null;
  if (current) {
    return {
      created: false,
      status: current.status,
      trialEndsAt: current.trialEndsAt,
      appId: current.id,
      branchId: null,
      registerId: null,
      ownerStaffId: null,
      roleIds: {},
    };
  }

  const trialEndsAt = new Date(Date.now() + POS_TRIAL_DAYS * 86_400_000);
  const app = await prisma.saasCompanyApp.create({
    data: {
      company: { connect: { id: companyId } },
      app: COMPANY_APP.POS,
      status: COMPANY_APP_STATUS.TRIAL,
      trialEndsAt,
      planName: "Prueba",
    },
    select: { id: true },
  });
  if (app instanceof Error) {
    // Two clicks at once: the other request activated it.
    if (isUniqueViolation(app)) {
      return { created: false, status: COMPANY_APP_STATUS.TRIAL, trialEndsAt, appId: null, branchId: null, registerId: null, ownerStaffId: null, roleIds: {} };
    }
    throw app;
  }

  const roleIds: Record<string, string> = {};
  const roles = POS_SYSTEM_ROLES.map((r) => {
    const id = randomUUID();
    roleIds[r.key] = id;
    return { id, companyId, name: r.name, key: r.key, permissions: r.permissions, isSystem: true };
  });
  unwrap(await prisma.posRole.createMany({ data: roles, skipDuplicates: true }));

  // The main branch is named after the business unless the owner typed another name.
  let branchName = (input.branchName ?? "").trim().slice(0, 80);
  if (!branchName) {
    const company = unwrap(await prisma.saasCompany.findUnique({ where: { id: companyId }, select: { name: true } })) as { name: string | null } | null;
    branchName = (company?.name ?? "").trim().slice(0, 80) || "Sucursal principal";
  }

  const branchId = randomUUID();
  const registerId = randomUUID();
  unwrap(
    await prisma.posBranch.create({
      data: {
        id: branchId,
        company: { connect: { id: companyId } },
        name: branchName,
        timeZone: input.timeZone || POS_DEFAULT_TIME_ZONE,
        registers: { create: [{ id: registerId, name: "Caja 1", company: { connect: { id: companyId } } }] },
      },
      select: { id: true },
    }),
  );

  const owner = POS_SYSTEM_ROLES.find((r) => r.key === POS_SYSTEM_ROLE.OWNER)!;
  let ownerStaffId: string | null = null;
  const staff = await prisma.posStaff.create({
    data: {
      company: { connect: { id: companyId } },
      displayName: input.ownerName.slice(0, 80) || "Dueño",
      role: { connect: { id: roleIds[POS_SYSTEM_ROLE.OWNER] } },
      user: { connect: { id: input.ownerUserId } },
      maxDiscountPercent: owner.maxDiscountPercent,
    },
    select: { id: true },
  });
  if (staff instanceof Error) {
    // A staff row for this user can already exist if a previous activation was half done.
    if (!isUniqueViolation(staff)) throw staff;
  } else {
    ownerStaffId = staff.id;
  }

  clearPosAppStateCache(companyId);
  return {
    created: true,
    status: COMPANY_APP_STATUS.TRIAL,
    trialEndsAt,
    appId: app.id,
    branchId,
    registerId,
    ownerStaffId,
    roleIds,
  };
}
