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
  /**
   * Set only when this send moved the stage: the stage to restore if Meta later reports the
   * message as failed («01 - Detectado» when the lead had no status row).
   */
  previousPipeline: string | null;
  /** This send filled an empty «Primer contacto». */
  firstContactSet: boolean;
} | null;

function toResult(
  row: Record<string, unknown>,
  previousPipeline: string | null,
  firstContactSet: boolean,
): LeadContactedResult {
  return {
    statusId: row.id as string,
    pipelineStatus: row.pipelineStatus as string,
    firstContactDate: (row.firstContactDate as string | null) ?? null,
    previousPipeline,
    firstContactSet,
  };
}

/**
 * Undo of a start message that Meta could not deliver. The stage goes back only if it is still
 * «03 - Contactado» (someone may have moved it by hand since), and «Primer contacto» is cleared
 * only if this send filled it and nobody changed it. `null` = nothing to write.
 */
export function leadFailureUpdate(
  current: { pipelineStatus: string | null; firstContactDate: string | null },
  sent: { previousPipeline: string; firstContactSet: boolean; sentDay: string },
): { pipelineStatus?: string; firstContactDate?: null } | null {
  const data: { pipelineStatus?: string; firstContactDate?: null } = {};
  if (current.pipelineStatus === PIPELINE_STATUS.CONTACTADO && sent.previousPipeline !== PIPELINE_STATUS.CONTACTADO) {
    data.pipelineStatus = sent.previousPipeline;
  }
  if (sent.firstContactSet && current.firstContactDate?.slice(0, 10) === sent.sentDay) {
    data.firstContactDate = null;
  }
  return Object.keys(data).length > 0 ? data : null;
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
            previousPipeline: null,
            firstContactSet: false,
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
      return toResult(created, PIPELINE_STATUS.DETECTADO, true);
    }

    const updated = await sudo.query.TechStatusBusinessLead.updateOne({
      where: { id: current.id },
      data: {
        pipelineStatus: PIPELINE_STATUS.CONTACTADO,
        ...(current.firstContactDate ? {} : { firstContactDate: today }),
      },
      query: "id pipelineStatus firstContactDate",
    });
    return toResult(
      updated,
      current.pipelineStatus || PIPELINE_STATUS.DETECTADO,
      !current.firstContactDate,
    );
  } catch (err) {
    console.warn("[whatsapp] could not move the lead to Contactado", {
      leadId,
      companyId,
      err: err instanceof Error ? err.message : err,
    });
    return null;
  }
}
