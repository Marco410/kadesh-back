import type { KeystoneContext, ListAccessControl } from "@keystone-6/core/types";
import { POS_PERMISSION, type PosPermission } from "../../models/Pos/permissions";
import { isSudoContext } from "../activity/listActivityHooks";
import { getSessionCompanyId, isPlatformAdmin } from "../access/tenant";
import { getPosActor, type PosActor } from "./actor";
import { getPosAppState } from "./app";
import { isCompanyAppReadable, isCompanyAppWritable } from "../../models/Saas/SaasCompanyApp/constants";

/**
 * Access presets for the `Pos*` lists. Every row belongs to one company (`company`), and every
 * rule filters by the company of the session, never by what the front sends.
 *
 * - Catalog and settings lists: read with POS access; write with a permission while the POS
 *   can sell (trial, active, grace).
 * - Ledger lists (sales, stock, movements, shifts, payments): read-only in the generated API.
 *   Only the custom mutations in graphql/customs/mutations/pos write them.
 * - Nothing is deleted through the API: rows are deactivated, cancelled or reversed.
 */

type Args = { session?: any; context: KeystoneContext };

export function posCompanyWhere(session: any): Record<string, unknown> | false {
  const companyId = getSessionCompanyId(session);
  return companyId ? { company: { id: { equals: companyId } } } : false;
}

async function readableActor({ session, context }: Args): Promise<PosActor | null> {
  if (!getSessionCompanyId(session)) return null;
  const { actor } = await getPosActor(context);
  if (!actor) return null;
  const { status } = await getPosAppState(context, actor.companyId);
  return isCompanyAppReadable(status) ? actor : null;
}

async function writableActor(args: Args, permission: PosPermission): Promise<boolean> {
  const actor = await readableActor(args);
  if (!actor || !actor.permissions.has(permission)) return false;
  const { status } = await getPosAppState(args.context, actor.companyId);
  return isCompanyAppWritable(status);
}

const canRead = async (args: Args) => isPlatformAdmin(args.session) || !!(await readableActor(args));
const companyFilter = ({ session }: Args) => (isPlatformAdmin(session) ? true : posCompanyWhere(session));
const nothing = () => false;

/** Lists the owner edits from the panel (catalog, branches, staff…), gated by `permission`. */
export function posEditableAccess(permission: PosPermission): ListAccessControl<any> {
  const canWrite = async (args: Args) => isPlatformAdmin(args.session) || writableActor(args, permission);
  return {
    operation: { query: canRead, create: canWrite, update: canWrite, delete: nothing },
    filter: { query: companyFilter, update: companyFilter },
  };
}

export const posCatalogAccess = posEditableAccess(POS_PERMISSION.CATALOG_EDIT);
export const posSettingsAccess = posEditableAccess(POS_PERMISSION.SETTINGS_MANAGE);

/** Ledger lists: read through the API, written only by the POS mutations (sudo). */
export function posLedgerAccessWith(queryFilter: (args: Args) => any = companyFilter): ListAccessControl<any> {
  return {
    operation: { query: canRead, create: nothing, update: nothing, delete: nothing },
    filter: { query: queryFilter },
  };
}

export const posLedgerAccess = posLedgerAccessWith();

/**
 * Ledgers the POS front never reads through the generated API (it uses custom queries that apply
 * the role's rules): only Kadesh's team sees them, in the Admin UI. Otherwise any actor could sum
 * a blind cut, read other customers' statements or costs in AI readings.
 */
export const posPlatformOnlyAccess: ListAccessControl<any> = {
  operation: { query: ({ session }: Args) => isPlatformAdmin(session), create: nothing, update: nothing, delete: nothing },
  filter: { query: ({ session }: Args) => isPlatformAdmin(session) },
};

/**
 * A ledger read through the generated API only by roles with one of `anyOf`, limited to the
 * branches the person works in (`branchPath`).
 */
export function posPermissionLedgerAccess(
  anyOf: PosPermission[],
  branchPath: (ids: string[]) => Record<string, unknown>,
): ListAccessControl<any> {
  const allowed = async (args: Args) => {
    const actor = await readableActor(args);
    return !!actor && anyOf.some((p) => actor.permissions.has(p));
  };
  return {
    operation: {
      query: async (args: Args) => isPlatformAdmin(args.session) || allowed(args),
      create: nothing,
      update: nothing,
      delete: nothing,
    },
    filter: {
      query: async (args: Args) => {
        if (isPlatformAdmin(args.session)) return true;
        const company = posCompanyWhere(args.session);
        if (!company) return false;
        const { actor } = await getPosActor(args.context);
        if (!actor) return false;
        return actor.branchIds ? { AND: [company, branchPath(actor.branchIds)] } : company;
      },
    },
  };
}

/**
 * Sales and their lines: with `reports.view`, the branches the person works in; without it, only
 * what that person sold.
 */
export function posSalesFilter(staffPath: (staffId: string) => Record<string, unknown>, branchPath: (ids: string[]) => Record<string, unknown>) {
  return async ({ session, context }: Args) => {
    if (isPlatformAdmin(session)) return true;
    const company = posCompanyWhere(session);
    if (!company) return false;
    const { actor } = await getPosActor(context);
    if (!actor) return false;
    if (actor.permissions.has(POS_PERMISSION.REPORTS_VIEW)) {
      return actor.branchIds ? { AND: [company, branchPath(actor.branchIds)] } : company;
    }
    if (!actor.staffId) return false;
    return { AND: [company, staffPath(actor.staffId)] };
  };
}

/**
 * List-level `resolveInput`: a new row always belongs to the session's company, and an update can
 * never move a row to another company. Sudo (POS mutations, seed) passes, and platform admins keep
 * the company they chose.
 */
export function forcePosCompany({ operation, resolvedData, context }: any) {
  if (isSudoContext(context)) return resolvedData;
  if (isPlatformAdmin(context.session)) {
    // An admin may pick any company in the Admin UI; working in their own POS they send none.
    const ownCompanyId = getSessionCompanyId(context.session);
    if (operation !== "create" || resolvedData.company || !ownCompanyId) return resolvedData;
    return { ...resolvedData, company: { connect: { id: ownCompanyId } } };
  }
  const next = { ...resolvedData };
  if (operation === "create") {
    const companyId = getSessionCompanyId(context.session);
    if (companyId) next.company = { connect: { id: companyId } };
  } else {
    delete next.company;
  }
  return next;
}
