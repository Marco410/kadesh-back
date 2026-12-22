import type { KeystoneContext } from "@keystone-6/core/types";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import { Role } from "../../../../models/Role/constants";
import { hasRole } from "../../../../auth/permissions";
import { getSessionCompanyId, getSessionUserId } from "../../../../utils/access/tenant";
import { logActivity } from "../../../../utils/activity/logActivity";
import { activatePos } from "../../../../utils/pos/activation";
import { posPrisma, posRuleError } from "../../../../utils/pos/errors";
import { grantPosAiAllowance } from "../../../../utils/saas/companyCredits";

/**
 * posActivate: turns Kadesh POS on for the company of the session, with a free trial (see
 * utils/pos/activation.ts for what it creates). Only a company admin can do it. Calling it again
 * does nothing and returns the current state.
 *
 * Runs once per company: about 6 writes, plus the month's AI credits (about 4 more).
 */

const typeDefs = `
  type PosActivateResult {
    status: String!
    trialEndsAt: String
    created: Boolean!
  }
`;

const definition = `
  posActivate(branchName: String, timeZone: String): PosActivateResult!
`;

const resolver = {
  posActivate: async (
    _root: unknown,
    { branchName, timeZone }: { branchName?: string | null; timeZone?: string | null },
    context: KeystoneContext,
  ) => {
    const userId = getSessionUserId(context.session);
    const companyId = getSessionCompanyId(context.session);
    if (!userId || !companyId) throw posRuleError("Inicia sesión con la cuenta de tu negocio.", "no_session");
    if (!hasRole(context.session, [Role.ADMIN_COMPANY])) {
      throw posRuleError("Solo el administrador del negocio puede activar Kadesh POS.", "forbidden");
    }
    if (timeZone) {
      try {
        new Intl.DateTimeFormat("es-MX", { timeZone });
      } catch {
        throw posRuleError("Zona horaria no válida.", "bad_tz");
      }
    }

    const data = context.session?.data ?? {};
    const ownerName = [data.name, data.lastName].filter(Boolean).join(" ") || "Dueño";
    const result = await activatePos(posPrisma(context), { companyId, ownerUserId: userId, ownerName, branchName, timeZone });

    if (result.created) {
      // The month's Kadesh AI credits; activation still succeeds if this fails.
      await grantPosAiAllowance(context, companyId).catch((err) => console.error("[pos] AI credits on activation", err));
      void logActivity(context, {
        type: ACTIVITY_EVENT.POS_ACTIVATED,
        summary: "Activó Kadesh POS (prueba)",
        entityType: "SaasCompanyApp",
        entityId: result.appId,
        metadata: { branchId: result.branchId, trialEndsAt: result.trialEndsAt?.toISOString() ?? null },
      });
    }
    return { status: result.status, trialEndsAt: result.trialEndsAt?.toISOString() ?? null, created: result.created };
  },
};

export default { typeDefs, definition, resolver };
