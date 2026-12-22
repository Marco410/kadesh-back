import type { KeystoneContext } from "@keystone-6/core/types";
import type { PosActivityAction } from "../../models/Pos/constants";
import { requestIp } from "../activity/requestMeta";
import { scrubMetadata } from "../activity/logActivity";
import { getPosActor, type PosActor } from "./actor";
import { getSessionUserId } from "../access/tenant";
import { requestDeviceId } from "./device";
import { posPrisma, unwrap } from "./errors";

/**
 * The owner's activity log (PosActivity): who did what, on which device, branch and register.
 * One insert per event (plus one lookup of the device row per request, shared by every event of
 * that request). Never awaited by the caller and never throws: a failed log must not undo a sale.
 */

export type PosActivityInput = {
  action: PosActivityAction;
  summary: string;
  branchId?: string | null;
  /** Default: the register where the PIN was typed. */
  registerId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  amountCents?: number | null;
  metadata?: Record<string, unknown> | null;
  /** Sign-in and PIN already know the device row they just wrote. */
  deviceId?: string | null;
  /** Staff who typed a supervisor PIN: their name is added to the summary (one lookup). */
  authorizedById?: string | null;
};

export type ActivityWho = Pick<PosActor, "companyId" | "userId" | "staffId" | "staffName"> & { registerId?: string | null };

const MAX_SUMMARY = 300;

const money = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
/** "1 producto", "3 productos" for the summaries. */
export function counted(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}
/** "$1,234.50" for the summaries. */
export function mxn(cents: number): string {
  return money.format((cents ?? 0) / 100);
}

export function logPosActivity(context: KeystoneContext, who: ActivityWho, input: PosActivityInput): void {
  void write(context, who, input).catch((error) => console.error("[pos] could not write activity:", input.action.key, error));
}

async function write(context: KeystoneContext, who: ActivityWho, input: PosActivityInput) {
  const deviceId = input.deviceId !== undefined ? input.deviceId : await requestDeviceId(context, who.companyId);
  const registerId = input.registerId !== undefined ? input.registerId : who.registerId ?? null;
  const prisma = posPrisma(context);
  let summary = input.summary;
  if (input.authorizedById) {
    const boss = unwrap(
      await prisma.posStaff.findFirst({ where: { id: input.authorizedById, companyId: who.companyId }, select: { displayName: true } }),
    ) as { displayName: string } | null;
    summary += ` · autorizó ${boss?.displayName || "un supervisor"}`;
  }
  unwrap(
    await prisma.posActivity.create({
      data: {
        companyId: who.companyId,
        branchId: input.branchId ?? null,
        registerId,
        staffId: who.staffId ?? null,
        staffName: (who.staffName ?? "").slice(0, 120),
        userId: who.userId ?? null,
        deviceId,
        action: input.action.key,
        category: input.action.category,
        summary: summary.slice(0, MAX_SUMMARY),
        entityType: input.entityType ?? "",
        entityId: input.entityId ?? "",
        amountCents: input.amountCents ?? null,
        metadata: (scrubMetadata({ ...(input.metadata ?? {}), ...(input.authorizedById ? { authorizedById: input.authorizedById } : {}) }) ?? undefined) as any,
        ip: requestIp(context.req) ?? "",
      },
      select: { id: true },
    }),
  );
}

/** For code that has the company but not the POS actor (billing): the request's actor, else the account. */
export function logPosActivityForSession(context: KeystoneContext, companyId: string, input: PosActivityInput): void {
  void getPosActor(context)
    .then(({ actor }) =>
      logPosActivity(
        context,
        actor ?? { companyId, userId: getSessionUserId(context.session as any), staffId: null, staffName: (context.session as any)?.data?.name ?? "" },
        input,
      ),
    )
    .catch((error) => console.error("[pos] could not write activity:", input.action.key, error));
}
