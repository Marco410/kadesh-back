import { KeystoneContext } from "@keystone-6/core/types";
import { decrypt } from "../../../../utils/helpers/encryption";
import {
  listWhatsAppTemplates,
  sendWhatsAppTemplateMessage,
  type WhatsAppTemplateSummary,
} from "../../../../utils/intregrations/whatsapp";
import {
  buildTemplatePayload,
  getTemplateConfig,
  templateHeaderImageLink,
  unsupportedHeaderReason,
} from "../../../../utils/whatsapp/templatePayload";
import { markLeadContacted, type LeadContactedResult } from "../../../../utils/whatsapp/leadContacted";
import { resolveWhatsAppTarget } from "./target";

const typeDefs = `
  type StartWhatsAppConversationResult {
    success: Boolean!
    message: String!
    """Lead's pipeline row after sending (moves to «03 - Contactado» from Detectado/Seleccionado)."""
    statusId: ID
    pipelineStatus: String
    firstContactDate: String
  }

  type Mutation {
    startWhatsAppConversation(businessLeadId: ID, teamMemberId: ID, phone: String, templateName: String, templateLanguage: String, templateParams: [String!]): StartWhatsAppConversationResult!
  }
`;

const definition = `
  startWhatsAppConversation(businessLeadId: ID, teamMemberId: ID, phone: String, templateName: String, templateLanguage: String, templateParams: [String!]): StartWhatsAppConversationResult!
`;

function toResult(
  success: boolean,
  message: string,
  status: LeadContactedResult = null,
) {
  return {
    success,
    message,
    statusId: status?.statusId ?? null,
    pipelineStatus: status?.pipelineStatus ?? null,
    firstContactDate: status?.firstContactDate ?? null,
  };
}

/** Sustituye `{{1}}`, `{{2}}`… por los valores que se mandaron, para guardar lo que de verdad leyó el destinatario. */
function renderTemplateBody(bodyText: string, params: string[]): string {
  return bodyText.replace(/\{\{\s*(\d+)\s*\}\}/g, (match, index) => {
    const value = params[Number(index) - 1];
    return value === undefined ? match : value;
  });
}

const resolver = {
  startWhatsAppConversation: async (
    _root: unknown,
    {
      businessLeadId,
      teamMemberId,
      phone,
      templateName,
      templateLanguage,
      templateParams,
    }: {
      businessLeadId?: string | null;
      teamMemberId?: string | null;
      phone?: string | null;
      templateName?: string | null;
      templateLanguage?: string | null;
      templateParams?: string[] | null;
    },
    context: KeystoneContext,
  ) => {
    const session = context.session;

    const { target, error } = await resolveWhatsAppTarget(
      { businessLeadId, teamMemberId, phone },
      context,
    );
    if (!target) return toResult(false, error ?? "No se pudo resolver el destinatario");

    const company = await context.sudo().query.SaasCompany.findOne({
      where: { id: target.companyId },
      query:
        "id name whatsappPhoneNumberId whatsappBusinessAccountId whatsappAccessTokenEncrypted whatsappTemplateName whatsappTemplateLanguage whatsappTemplateStatus",
    });

    if (!company?.whatsappPhoneNumberId || !company?.whatsappAccessTokenEncrypted) {
      return toResult(false, "WhatsApp no está conectado para esta empresa");
    }

    const accessToken = decrypt(company.whatsappAccessTokenEncrypted);
    const requestedName = templateName?.trim() || null;

    // Plantilla elegida a mano: se valida contra Meta, que es donde vive la verdad sobre si
    // sigue aprobada y cuántas variables pide. Sin esto, un desfase entre lo que ve el usuario
    // y lo que tiene Meta se traduce en un error críptico de la Graph API al enviar.
    let chosen: WhatsAppTemplateSummary | null = null;

    if (requestedName) {
      if (!company.whatsappBusinessAccountId) {
        return toResult(false, "Falta el WhatsApp Business Account ID de la empresa");
      }
      try {
        const candidates = await listWhatsAppTemplates({
          wabaId: company.whatsappBusinessAccountId,
          accessToken,
          name: requestedName,
        });
        const exact = candidates.filter((t) => t.name === requestedName);
        chosen =
          (templateLanguage && exact.find((t) => t.language === templateLanguage)) ||
          exact[0] ||
          null;
      } catch (err) {
        return toResult(
          false,
          err instanceof Error
            ? err.message.replace(/^\[whatsapp\] Graph API error[^:]*:\s*/, "")
            : "No se pudo leer la plantilla en Meta",
        );
      }

      if (!chosen) {
        return toResult(false, `La plantilla "${requestedName}" ya no existe en tu cuenta de Meta`);
      }
      if (chosen.status !== "APPROVED") {
        return toResult(
          false,
          `La plantilla "${requestedName}" no está aprobada por Meta (estado: ${chosen.status})`,
        );
      }
    } else if (company.whatsappTemplateStatus !== "approved" || !company.whatsappTemplateName) {
      const statusMessage =
        company.whatsappTemplateStatus === "rejected"
          ? "La plantilla para iniciar conversaciones fue rechazada por Meta. Contacta a soporte de Kadesh."
          : "La plantilla para iniciar conversaciones todavía está pendiente de aprobación de Meta. Intenta de nuevo en un rato.";
      return toResult(false, statusMessage);
    }

    // Los valores por defecto sólo aplican a la plantilla que crea Kadesh ({{1}} destinatario,
    // {{2}} empresa). Para una plantilla propia, los manda quien la elige.
    const rawParams = chosen ? (templateParams ?? []) : [target.displayName, company.name];

    const sendName = chosen?.name ?? (company.whatsappTemplateName as string);
    const sendLanguage =
      chosen?.language || company.whatsappTemplateLanguage || "es_MX";

    const baseData = {
      company: { connect: { id: target.companyId } },
      ...target.link,
      direction: "outbound",
      messageKind: "template",
      toPhone: target.to,
      sentBy: session?.data?.id ? { connect: { id: session.data.id } } : undefined,
    };

    // Validation failures stop before calling Meta and stay in the chat as a failed message,
    // so whoever sent it sees why instead of a cryptic Graph API code.
    const failBeforeSending = async (reason: string) => {
      await context.sudo().query.TechWhatsAppMessage.createOne({
        data: {
          ...baseData,
          body: `(plantilla "${sendName}")`,
          status: "failed",
          errorMessage: reason,
        },
      });
      return toResult(false, reason);
    };

    if (chosen) {
      const headerProblem = unsupportedHeaderReason(chosen.name, chosen.headerFormat);
      if (headerProblem) return failBeforeSending(headerProblem);

      const config = getTemplateConfig(chosen.name);
      const expected = config ? config.bodyParams.length : chosen.variableCount;
      if (config && chosen.variableCount !== expected) {
        return failBeforeSending(
          `La plantilla "${chosen.name}" en Meta pide ${chosen.variableCount} dato(s), pero Kadesh la tiene configurada con ${expected}. No se envió.`,
        );
      }
      if (rawParams.length !== expected) {
        return failBeforeSending(
          `La plantilla "${chosen.name}" pide ${expected} dato(s) y se mandaron ${rawParams.length}. No se envió.`,
        );
      }
    }

    const built = buildTemplatePayload({
      templateName: sendName,
      language: sendLanguage,
      params: rawParams,
    });
    if (!built.ok) {
      // Empty values on a template without fallbacks come from the form: no message is stored.
      if (built.code === "empty_param") return toResult(false, built.error);
      return failBeforeSending(built.error);
    }
    const params = built.params;

    try {
      const sent = await sendWhatsAppTemplateMessage({
        phoneNumberId: company.whatsappPhoneNumberId,
        accessToken,
        to: target.to,
        templateName: built.template.name,
        language: built.template.language.code,
        bodyParams: [],
        components: built.template.components,
      });

      const renderedBody = chosen
        ? renderTemplateBody(chosen.bodyText, params)
        : `Hola ${params[0]}, te escribe ${params[1]}. ¿Tienes un momento para platicar?`;

      // A lead that got a start message was contacted: move its pipeline (forward only). Done
      // before saving the message so the message can carry what to undo if Meta fails it later.
      const status = businessLeadId
        ? await markLeadContacted(context, { leadId: businessLeadId, companyId: target.companyId })
        : null;

      // The header image goes with the message so the chat shows what the recipient got; the
      // wamid lets the status webhook move the ticks and, on «failed», restore the stage.
      const headerImage = templateHeaderImageLink(built.template);
      await context.sudo().query.TechWhatsAppMessage.createOne({
        data: {
          ...baseData,
          body: renderedBody,
          status: "sent",
          waMessageId: sent.id,
          ...(headerImage ? { mediaType: "image", mediaLink: headerImage } : {}),
          ...(status?.previousPipeline
            ? {
                leadPreviousPipeline: status.previousPipeline,
                leadFirstContactSet: status.firstContactSet,
              }
            : {}),
        },
      });

      return toResult(true, "Conversación iniciada", status);
    } catch (err) {
      await context.sudo().query.TechWhatsAppMessage.createOne({
        data: {
          ...baseData,
          body: `(plantilla "${sendName}")`,
          status: "failed",
          errorMessage: err instanceof Error ? err.message : "Error desconocido",
        },
      });
      return toResult(
        false,
        err instanceof Error ? err.message : "No se pudo iniciar la conversación",
      );
    }
  },
};

export default { typeDefs, definition, resolver };
