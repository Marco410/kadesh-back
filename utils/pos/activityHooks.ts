import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_ACTIVITY } from "../../models/Pos/constants";
import { isSudoContext } from "../activity/listActivityHooks";
import { logPosActivity, type PosActivityInput } from "./activity";
import { getPosActor } from "./actor";
import { posPrisma, unwrap } from "./errors";

/**
 * `afterOperation` hooks for what the panel edits through the generated API: staff, roles,
 * branches and registers. Only a person's edits are logged (not sudo writes such as activation).
 * One insert per change, plus a role-name lookup when someone's role changes. Never throws.
 */

type Kind = "staff" | "role" | "branch" | "register";
type Row = Record<string, any>;
type Args = { operation: "create" | "update" | "delete"; item?: Row; originalItem?: Row; context: KeystoneContext };

const ACTION = {
  staff: POS_ACTIVITY.STAFF_CHANGED,
  role: POS_ACTIVITY.ROLE_CHANGED,
  branch: POS_ACTIVITY.BRANCH_CHANGED,
  register: POS_ACTIVITY.REGISTER_CHANGED,
} as const;

const NOUN = { staff: "a", role: "el rol", branch: "la sucursal", register: "la caja" } as const;
const ENTITY = { staff: "PosStaff", role: "PosRole", branch: "PosBranch", register: "PosRegister" } as const;

function nameOf(kind: Kind, row: Row | undefined): string {
  return String((kind === "staff" ? row?.displayName : row?.name) ?? "").trim();
}

async function roleName(context: KeystoneContext, id: string | null | undefined): Promise<string> {
  if (!id) return "sin rol";
  const row = unwrap(await posPrisma(context).posRole.findUnique({ where: { id }, select: { name: true } })) as { name: string } | null;
  return row?.name ?? "otro rol";
}

async function describe(kind: Kind, args: Args): Promise<string | null> {
  const { operation, item, originalItem, context } = args;
  const name = nameOf(kind, item);
  const label = kind === "staff" ? name : `${NOUN[kind]} «${name}»`;
  if (operation === "create") {
    if (kind === "staff") return `Dio de alta a ${name} con el rol ${await roleName(context, item?.roleId)}`;
    return `Creó ${label}`;
  }
  if (operation !== "update" || !item || !originalItem) return null;
  const changes: string[] = [];
  const before = nameOf(kind, originalItem);
  if (before && before !== name) changes.push(`antes «${before}»`);
  if (originalItem.isActive !== item.isActive) changes.push(item.isActive ? "la reactivó" : "la desactivó");
  if (kind === "staff") {
    if (originalItem.roleId !== item.roleId) changes.push(`rol: ${await roleName(context, originalItem.roleId)} → ${await roleName(context, item.roleId)}`);
    if (originalItem.maxDiscountPercent !== item.maxDiscountPercent) {
      changes.push(`tope de descuento ${originalItem.maxDiscountPercent ?? 0} % → ${item.maxDiscountPercent ?? 0} %`);
    }
  }
  if (kind === "role" && JSON.stringify(originalItem.permissions ?? []) !== JSON.stringify(item.permissions ?? [])) changes.push("cambió sus permisos");
  if (kind === "branch" && (originalItem.ticketHeader !== item.ticketHeader || originalItem.ticketFooter !== item.ticketFooter)) changes.push("cambió el ticket");
  if (!changes.length) return kind === "staff" ? `Editó los datos de ${name}` : `Editó ${label}`;
  return `Cambió ${kind === "staff" ? `a ${name}` : label}: ${changes.join(", ")}`;
}

export function posChangeLogHook(kind: Kind) {
  return async (args: Args) => {
    try {
      if (isSudoContext(args.context) || args.operation === "delete") return;
      const { actor } = await getPosActor(args.context);
      if (!actor) return;
      const summary = await describe(kind, args);
      if (!summary) return;
      const input: PosActivityInput = {
        action: ACTION[kind],
        summary,
        entityType: ENTITY[kind],
        entityId: args.item?.id ?? null,
        branchId: kind === "branch" ? args.item?.id : kind === "register" ? args.item?.branchId ?? null : null,
      };
      logPosActivity(args.context, actor, input);
    } catch (error) {
      console.error("[pos] could not log a change:", kind, error);
    }
  };
}
