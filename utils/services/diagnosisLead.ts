import type { KeystoneContext } from "@keystone-6/core/types";
import {
  LEAD_SOURCE,
  OPPORTUNITY_LEVEL,
  PIPELINE_STATUS,
  SALES_ACTIVITY_TYPE,
} from "../../models/Saas/Tech/crm/constants";
import { NOTIFICATION_TYPE } from "../../models/Notification/constants";
import { ACTIVITY_EVENT, ACTIVITY_SOURCE } from "../../models/ActivityEvent/constants";
import { logActivity } from "../activity/logActivity";
import { notify } from "../notifications/notify";
import {
  emailInfoTable,
  escapeHtml,
  renderEmailLayout,
} from "../helpers/emailLayout";
import { sendEmail } from "../intregrations/smtpMail";
import {
  budgetLabel,
  formatWhatsapp,
  projectTypeLabel,
  type DiagnosisBudget,
  type DiagnosisRequest,
} from "./diagnosisRequest";

/** CRM workspace (inside Kadesh's own company) where every request lands. Created if missing. */
export const SERVICES_WORKSPACE_NAME = "Servicios de desarrollo";
const DEFAULT_NOTIFY_EMAIL = "contacto@kadesh.com.mx";
/** Stored in the ContactForm fallback when the person left the optional email empty. */
const NO_EMAIL_PLACEHOLDER = "sin correo";
const SAAS_SITE_URL = (process.env.SAAS_FRONTEND_URL?.trim() || "https://kadesh.com.mx").replace(/\/$/, "");

/**
 * Kadesh's own `SaasCompany` (the CRM where Marco works his leads). Without it the request is
 * kept as a `ContactForm` row so nothing is lost.
 */
function servicesCompanyId(): string | null {
  return process.env.KADESH_SERVICES_COMPANY_ID?.trim() || null;
}

/** Optional: the user the lead and its activity are assigned to (and a member of the workspace). */
function servicesSalesUserId(): string | null {
  return process.env.KADESH_SERVICES_SALES_USER_ID?.trim() || null;
}

function notifyEmails(): string[] {
  const raw = process.env.SERVICES_LEAD_NOTIFY_EMAILS?.trim() || DEFAULT_NOTIFY_EMAIL;
  return raw.split(",").map((email) => email.trim()).filter(Boolean);
}

/** One value kept in memory: the workspace id does not change once created. */
let cachedWorkspace: { companyId: string; id: string } | null = null;

async function resolveWorkspaceId(context: KeystoneContext, companyId: string): Promise<string> {
  if (cachedWorkspace?.companyId === companyId) return cachedWorkspace.id;
  const sudo = context.sudo();
  const [existing] = (await sudo.query.SaasWorkspace.findMany({
    where: { company: { id: { equals: companyId } }, name: { equals: SERVICES_WORKSPACE_NAME } },
    take: 1,
    query: "id",
  })) as Array<{ id: string }>;
  let id = existing?.id;
  if (!id) {
    const salesUserId = servicesSalesUserId();
    const created = (await sudo.query.SaasWorkspace.createOne({
      data: {
        name: SERVICES_WORKSPACE_NAME,
        company: { connect: { id: companyId } },
        ...(salesUserId && { members: { connect: [{ id: salesUserId }] } }),
      },
      query: "id",
    })) as { id: string };
    id = created.id;
  }
  cachedWorkspace = { companyId, id };
  return id;
}

function opportunityFor(budget: DiagnosisBudget): string {
  if (budget === "30k_80k" || budget === "over_80k") return OPPORTUNITY_LEVEL.ALTA;
  if (budget === "under_10k") return OPPORTUNITY_LEVEL.BAJA;
  return OPPORTUNITY_LEVEL.MEDIA;
}

/** Every form field, as plain text for the lead notes and the activity. */
function requestSummary(request: DiagnosisRequest): string {
  return [
    `Solicitud de diagnóstico desde la página de servicios (${SAAS_SITE_URL}/servicios).`,
    `Nombre: ${request.name}`,
    `Negocio: ${request.business}`,
    `WhatsApp: ${formatWhatsapp(request.whatsappDigits)}`,
    `Correo: ${request.email ?? "—"}`,
    `Tipo de proyecto: ${projectTypeLabel(request.projectType)}`,
    `Presupuesto aproximado: ${budgetLabel(request.budget)}`,
    "",
    "Qué quiere resolver:",
    request.goal,
  ].join("\n");
}

export type SavedDiagnosis = {
  /** Set when it was saved as a CRM lead. */
  leadId: string | null;
  /** True when the lead already existed (same WhatsApp) and only got a new activity. */
  reusedLead: boolean;
};

/**
 * Saves the request as a lead in Kadesh's CRM, in the "Servicios de desarrollo" workspace (via a
 * sales activity, which is how a lead shows up in a workspace). The same WhatsApp reuses its lead.
 * If the CRM is not configured or fails, it is kept as a `ContactForm` row. Throws only if both fail.
 */
export async function saveDiagnosisRequest(
  context: KeystoneContext,
  request: DiagnosisRequest,
): Promise<SavedDiagnosis> {
  const summary = requestSummary(request);
  const companyId = servicesCompanyId();

  if (companyId) {
    try {
      return await saveAsCrmLead(context, companyId, request, summary);
    } catch (error) {
      console.error("[services] Could not save the diagnosis request in the CRM:", error);
    }
  } else {
    console.warn("[services] KADESH_SERVICES_COMPANY_ID is not set: diagnosis saved as ContactForm.");
  }

  await context.sudo().query.ContactForm.createOne({
    data: {
      name: request.name,
      // ContactForm requires an email and the diagnosis form makes it optional.
      email: request.email || NO_EMAIL_PLACEHOLDER,
      phone: formatWhatsapp(request.whatsappDigits),
      subject: `Diagnóstico (página de servicios): ${request.business}`.slice(0, 200),
      message: summary,
    },
    query: "id",
  });
  return { leadId: null, reusedLead: false };
}

async function saveAsCrmLead(
  context: KeystoneContext,
  companyId: string,
  request: DiagnosisRequest,
  summary: string,
): Promise<SavedDiagnosis> {
  const sudo = context.sudo();
  const salesUserId = servicesSalesUserId();
  const phone = `+${request.whatsappDigits}`;
  const workspaceId = await resolveWorkspaceId(context, companyId);

  const [existing] = (await sudo.query.TechBusinessLead.findMany({
    // `saasCompany` is a to-many relation on TechBusinessLead.
    where: { saasCompany: { some: { id: { equals: companyId } } }, phone: { equals: phone } },
    take: 1,
    query: "id",
  })) as Array<{ id: string }>;

  let leadId = existing?.id;
  if (!leadId) {
    const lead = (await sudo.query.TechBusinessLead.createOne({
      data: {
        businessName: request.business,
        category: projectTypeLabel(request.projectType),
        phone,
        email: request.email ?? "",
        source: LEAD_SOURCE.SERVICES_PAGE,
        // Both are to-many relations on TechBusinessLead.
        saasCompany: { connect: [{ id: companyId }] },
        ...(salesUserId && { salesPerson: { connect: [{ id: salesUserId }] } }),
      },
      query: "id",
    })) as { id: string };
    leadId = lead.id;

    await sudo.query.TechStatusBusinessLead.createOne({
      data: {
        businessLead: { connect: { id: leadId } },
        saasCompany: { connect: { id: companyId } },
        pipelineStatus: PIPELINE_STATUS.DETECTADO,
        opportunityLevel: opportunityFor(request.budget),
        productOffered: projectTypeLabel(request.projectType),
        notes: summary,
        ...(salesUserId && { salesPerson: { connect: { id: salesUserId } } }),
      },
    });
  }

  const activityData = (wsId: string) => ({
    title: `Diagnóstico gratis: ${request.name} (${request.business})`.slice(0, 200),
    type: SALES_ACTIVITY_TYPE.OTRA,
    result: "Pidió diagnóstico en la página de servicios",
    comments: summary,
    businessLead: { connect: { id: leadId } },
    workspace: { connect: { id: wsId } },
    ...(salesUserId && { assignedSeller: { connect: { id: salesUserId } } }),
  });
  try {
    await sudo.query.TechSalesActivity.createOne({ data: activityData(workspaceId) });
  } catch (error) {
    // The cached workspace may have been deleted: look it up again once.
    cachedWorkspace = null;
    const freshId = await resolveWorkspaceId(context, companyId);
    if (freshId === workspaceId) throw error;
    await sudo.query.TechSalesActivity.createOne({ data: activityData(freshId) });
  }

  void logActivity(context, {
    type: ACTIVITY_EVENT.SERVICES_DIAGNOSIS_REQUESTED,
    summary: existing ? "Volvió a pedir un diagnóstico en la página de servicios" : "Pidió un diagnóstico en la página de servicios",
    source: ACTIVITY_SOURCE.WEB,
    actorId: null,
    companyId,
    entityType: "TechBusinessLead",
    entityId: leadId,
    metadata: { projectType: request.projectType, budget: request.budget, reusedLead: Boolean(existing) },
  });

  return { leadId, reusedLead: Boolean(existing) };
}

/**
 * Email to contacto@kadesh.com.mx (or `SERVICES_LEAD_NOTIFY_EMAILS`) and the bell of the platform
 * admins, which also goes out by WhatsApp with `kadesh_admin_diagnostico_servicios` to admins who
 * have WhatsApp notices on. Never throws (call with `void`).
 */
export async function notifyDiagnosisRequest(
  context: KeystoneContext,
  request: DiagnosisRequest,
  saved: SavedDiagnosis,
): Promise<void> {
  const leadUrl = saved.leadId ? `/panel/clientes/lead/${saved.leadId}` : null;
  const whatsapp = formatWhatsapp(request.whatsappDigits);

  await Promise.allSettled([
    notify(context, {
      audience: "platform_admins",
      product: "saas",
      type: NOTIFICATION_TYPE.SERVICES_DIAGNOSIS_REQUESTED,
      title: `Diagnóstico solicitado: ${request.business}`.slice(0, 200),
      body: `${projectTypeLabel(request.projectType)} · ${budgetLabel(request.budget)}`,
      entityType: saved.leadId ? "TechBusinessLead" : "ContactForm",
      entityId: saved.leadId ?? "",
      url: leadUrl,
      // The bell opens a modal with these (only platform admins receive this notice).
      metadata: diagnosisNoticeMetadata(request, whatsapp, saved),
      templateValues: {
        name: request.name,
        business: request.business,
        projectType: projectTypeLabel(request.projectType),
        whatsapp,
      },
    }),
    sendDiagnosisEmail(request, whatsapp, leadUrl ? `${SAAS_SITE_URL}${leadUrl}` : null, saved.reusedLead),
  ]).then((results) => {
    for (const result of results) {
      if (result.status === "rejected") console.error("[services] Diagnosis notice failed:", result.reason);
    }
  });
}

/**
 * What the front shows in the notice's detail modal (`DiagnosisNoticeMetadata` in kadesh-business,
 * `src/components/notifications/queries.ts`). Labels, not codes: the front only displays them.
 */
function diagnosisNoticeMetadata(request: DiagnosisRequest, whatsapp: string, saved: SavedDiagnosis) {
  return {
    name: request.name,
    business: request.business,
    whatsapp,
    whatsappDigits: request.whatsappDigits,
    email: request.email ?? null,
    projectType: projectTypeLabel(request.projectType),
    budget: budgetLabel(request.budget),
    goal: request.goal,
    reusedLead: saved.reusedLead,
  };
}

async function sendDiagnosisEmail(
  request: DiagnosisRequest,
  whatsapp: string,
  leadUrl: string | null,
  reusedLead: boolean,
): Promise<void> {
  const waLink = `https://wa.me/${request.whatsappDigits}`;
  const rows: Array<[string, string]> = [
    ["Nombre", escapeHtml(request.name)],
    ["Negocio", escapeHtml(request.business)],
    ["WhatsApp", `<a href="${escapeHtml(waLink)}">${escapeHtml(whatsapp)}</a>`],
    ["Correo", request.email ? escapeHtml(request.email) : "—"],
    ["Tipo de proyecto", escapeHtml(projectTypeLabel(request.projectType))],
    ["Presupuesto", escapeHtml(budgetLabel(request.budget))],
    ["Qué quiere resolver", escapeHtml(request.goal).replace(/\n/g, "<br/>")],
  ];
  if (leadUrl) {
    rows.push(["En el CRM", `<a href="${escapeHtml(leadUrl)}">Abrir el lead</a>${reusedLead ? " (ya existía)" : ""}`]);
  } else {
    rows.push(["En el CRM", "No se guardó como lead: quedó en Mensajes de contacto."]);
  }

  const html = renderEmailLayout({
    brand: "saas",
    preheader: `${request.name} (${request.business}) pidió un diagnóstico gratis.`,
    eyebrow: "Página de servicios",
    title: "Nueva solicitud de diagnóstico",
    bodyHtml: emailInfoTable(rows),
    footerNote: "Prometiste responder por WhatsApp en menos de 24 horas hábiles.",
  });

  await sendEmail({
    to: notifyEmails(),
    subject: `Diagnóstico solicitado: ${request.business}`,
    html,
  });
}
