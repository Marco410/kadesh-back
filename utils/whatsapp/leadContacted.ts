import type { KeystoneContext } from "@keystone-6/core/types";
import { PIPELINE_STATUS } from "../../models/Saas/Tech/crm/constants";
import { DEFAULT_TIME_ZONE } from "../geo/mexicoStates";

/**
 * Sending a start template to a lead means it was contacted: the pipeline moves to
 * «03 - Contactado». It only moves forward: a lead that is already further along (interested,
 * proposal sent, closed…) or marked «Sin respuesta» keeps its stage, so a second outreach never
 * pulls a deal backwards.
 */
const ADVANCES_TO_CONTACTED: ReadonlySet<string> = new Set([
  PIPELINE_STATUS.DETECTADO,
  PIPELINE_STATUS.SELECCIONADO,
]);

export type ContactedAction = "create" | "update" | null;

/** What to do with the lead's status row: `current` is null when the company has no row yet. */
export function contactedAction(current: { pipelineStatus?: string | null } | null): ContactedAction {
  if (!current) return "create";
  if (!current.pipelineStatus || ADVANCES_TO_CONTACTED.has(current.pipelineStatus)) return "update";
  return null;
}

/** `YYYY-MM-DD` in Mexico time, for the `firstContactDate` calendar day. */
export function todayInMexico(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: DEFAULT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export type LeadContactedResult = {
  statusId: string;
  pipelineStatus: string;
  firstContactDate: string | null;
} | null;

function toResult(row: Record<string, unknown>): LeadContactedResult {
  return {
    statusId: row.id as string,
    pipelineStatus: row.pipelineStatus as string,
    firstContactDate: (row.firstContactDate as string | null) ?? null,
  };
}

/**
 * Moves the lead to «03 - Contactado» for this company. Goes through the list API (not Prisma)
 * so `recordStageChange` writes the stage history. Never throws: the message was already sent,
 * and a pipeline hiccup must not turn a delivered message into an error.
 */
export async function markLeadContacted(
  context: KeystoneContext,
  { leadId, companyId }: { leadId: string; companyId: string },
): Promise<LeadContactedResult> {
  try {
    const sudo = context.sudo();
    const [current] = (await sudo.query.TechStatusBusinessLead.findMany({
      where: {
        businessLead: { id: { equals: leadId } },
        saasCompany: { id: { equals: companyId } },
      },
      take: 1,
      query: "id pipelineStatus firstContactDate",
    })) as Array<{ id: string; pipelineStatus: string | null; firstContactDate: string | null }>;

    const action = contactedAction(current ?? null);
    if (!action) {
      return current
        ? {
            statusId: current.id,
            pipelineStatus: current.pipelineStatus ?? "",
            firstContactDate: current.firstContactDate,
          }
        : null;
    }

    const today = todayInMexico();
    if (action === "create") {
      const created = await sudo.query.TechStatusBusinessLead.createOne({
        data: {
          businessLead: { connect: { id: leadId } },
          saasCompany: { connect: { id: companyId } },
          pipelineStatus: PIPELINE_STATUS.CONTACTADO,
          firstContactDate: today,
        },
        query: "id pipelineStatus firstContactDate",
      });
      return toResult(created);
    }

    const updated = await sudo.query.TechStatusBusinessLead.updateOne({
      where: { id: current.id },
      data: {
        pipelineStatus: PIPELINE_STATUS.CONTACTADO,
        ...(current.firstContactDate ? {} : { firstContactDate: today }),
      },
      query: "id pipelineStatus firstContactDate",
    });
    return toResult(updated);
  } catch (err) {
    console.warn("[whatsapp] could not move the lead to Contactado", {
      leadId,
      companyId,
      err: err instanceof Error ? err.message : err,
    });
    return null;
  }
}
