import type { KeystoneContext } from "@keystone-6/core/types";
import { ACTIVITY_APP } from "../../models/ActivityEvent/constants";
import { POS_ACTIVITY } from "../../models/Pos/constants";
import { requestApp, requestUserAgent } from "../activity/requestMeta";
import { logPosActivity } from "./activity";
import { deviceLabel, requestDeviceId, touchPosDevice } from "./device";
import { posPrisma, unwrap } from "./errors";

/**
 * Sign-ins to the POS for the owner's "Actividad". Called by the password login wrapper
 * (graphql/customs/mutations/auth/passwordLoginAudit.ts) only for requests of the POS app.
 * Queries: the account (1), its staff row (1), the device (1 upsert), the activity (1). A failed
 * password records nothing new about the device: only an existing one is linked. Never throws.
 */
export async function recordPosLogin(context: KeystoneContext, userId: string | null, success: boolean): Promise<void> {
  try {
    if (!userId || requestApp(context.req) !== ACTIVITY_APP.POS_WEB) return;
    const prisma = posPrisma(context);
    const user = unwrap(await prisma.user.findUnique({ where: { id: userId }, select: { name: true, companyId: true } })) as {
      name: string | null;
      companyId: string | null;
    } | null;
    if (!user?.companyId) return;
    const companyId = user.companyId;
    const staff = unwrap(
      await prisma.posStaff.findFirst({ where: { userId, companyId }, select: { id: true, displayName: true } }),
    ) as { id: string; displayName: string } | null;
    const who = { companyId, userId, staffId: staff?.id ?? null, staffName: staff?.displayName ?? user.name ?? "" };
    const device = success
      ? await touchPosDevice(context, { companyId, userId, staffId: who.staffId, staffName: who.staffName, force: true, clearRevoked: true })
      : await requestDeviceId(context, companyId);
    const where = deviceLabel(requestUserAgent(context.req));
    logPosActivity(context, who, {
      action: success ? POS_ACTIVITY.LOGIN : POS_ACTIVITY.LOGIN_FAILED,
      summary: success ? `Inició sesión en ${where}` : `Falló la contraseña al entrar desde ${where}`,
      deviceId: device,
      registerId: null,
    });
  } catch (error) {
    console.error("[pos] could not record the sign-in:", error);
  }
}
