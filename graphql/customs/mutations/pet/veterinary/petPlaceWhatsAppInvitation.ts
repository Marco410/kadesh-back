import { KeystoneContext } from "@keystone-6/core/types";
import { decrypt } from "../../../../../utils/helpers/encryption";
import {
  listWhatsAppTemplates,
  sendWhatsAppTemplateMessage,
} from "../../../../../utils/intregrations/whatsapp";
import { findByPhone } from "../../../../../utils/whatsapp/matchPhone";
import {
  getSessionCompanyId,
  getSessionUserId,
  isPlatformAdmin,
} from "../../../../../utils/access/tenant";
import {
  ACTIVITY_EVENT,
  ACTIVITY_SOURCE,
  categoryForType,
} from "../../../../../models/ActivityEvent/constants";
import { PIPELINE_STATUS } from "../../../../../models/Saas/Tech/crm/constants";
import {
  PET_PLACE_INVITATION,
  invitationBlockReason,
  invitationLink,
  renderInvitationBody,
  sendPetPlaceInvitation,
  toMxWhatsAppNumber,
  type InvitationDeps,
  type InvitationPlace,
} from "../../../../../utils/pet/petPlaceInvitation";

/**
 * Operaciones → Kadesh Pet → Veterinarias: WhatsApp invitation to claim the listing.
 * The flow and its rules are in `utils/pet/petPlaceInvitation.ts`; this file only wires Keystone,
 * Prisma and Meta. It uses the WhatsApp Business connection of the admin's company (the same
 * number, token and inbox as the Chats tab), never credentials in code.
 */

const PLACE_QUERY =
  "id name slug phone claimStatus verified pipelineStatus whatsappInvitationSentAt whatsappInvitationDeclinedAt";

type CompanyWhatsapp = {
  id: string;
  whatsappPhoneNumberId: string | null;
  whatsappBusinessAccountId: string | null;
  whatsappAccessTokenEncrypted: string | null;
};

type Access =
  | { ok: true; userId: string; company: CompanyWhatsapp; accessToken: string }
  | { ok: false; message: string };

async function resolveAccess(context: KeystoneContext): Promise<Access> {
  const userId = getSessionUserId(context.session);
  if (!userId) return { ok: false, message: "Inicia sesión." };
  if (!isPlatformAdmin(context.session)) {
    return { ok: false, message: "Solo un administrador de Kadesh puede enviar invitaciones." };
  }
  const companyId = getSessionCompanyId(context.session);
  if (!companyId) {
    return { ok: false, message: "Tu usuario no tiene una empresa con WhatsApp Business." };
  }
  const company = (await context.sudo().query.SaasCompany.findOne({
    where: { id: companyId },
    query: "id whatsappPhoneNumberId whatsappBusinessAccountId whatsappAccessTokenEncrypted",
  })) as CompanyWhatsapp | null;
  if (
    !company?.whatsappPhoneNumberId ||
    !company.whatsappBusinessAccountId ||
    !company.whatsappAccessTokenEncrypted
  ) {
    return {
      ok: false,
      message: "WhatsApp Business no está conectado en tu empresa (Panel → WhatsApp → Configuración).",
    };
  }
  return { ok: true, userId, company, accessToken: decrypt(company.whatsappAccessTokenEncrypted) };
}

async function loadPlace(context: KeystoneContext, id: string): Promise<InvitationPlace | null> {
  return (await context.sudo().query.PetPlace.findOne({
    where: { id },
    query: PLACE_QUERY,
  })) as InvitationPlace | null;
}

/** The approved template body from Meta: the source of truth for the preview and the saved text. */
async function loadTemplateBody(
  company: CompanyWhatsapp,
  accessToken: string,
): Promise<{ bodyText: string; buttons: string[] } | { error: string }> {
  const notReady = `La plantilla «${PET_PLACE_INVITATION.templateName}» no existe o no está aprobada en Meta.`;
  try {
    const candidates = await listWhatsAppTemplates({
      wabaId: company.whatsappBusinessAccountId as string,
      accessToken,
      name: PET_PLACE_INVITATION.templateName,
    });
    const template = candidates.find(
      (t) =>
        t.name === PET_PLACE_INVITATION.templateName &&
        t.language === PET_PLACE_INVITATION.language,
    );
    if (!template) return { error: notReady };
    if (template.status !== "APPROVED") {
      return { error: `${notReady} Estado en Meta: ${template.status}.` };
    }
    return { bodyText: template.bodyText, buttons: template.buttonTexts };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message.replace(/^\[whatsapp\] Graph API error[^:]*:\s*/, "")
          : "No se pudo leer la plantilla en Meta.",
    };
  }
}

/** Keystone's prisma can return an error instead of throwing: rethrow so the transaction aborts. */
function unwrap<T>(value: T): T {
  if (value instanceof Error) throw value;
  return value;
}

function buildDeps(
  context: KeystoneContext,
  access: Extract<Access, { ok: true }>,
): InvitationDeps {
  const { company, accessToken, userId } = access;
  const prisma = context.sudo().prisma as any;

  return {
    loadPlace: (id) => loadPlace(context, id),
    loadTemplateBody: () => loadTemplateBody(company, accessToken),
    sendTemplate: ({ to, components }) =>
      sendWhatsAppTemplateMessage({
        phoneNumberId: company.whatsappPhoneNumberId as string,
        accessToken,
        to,
        templateName: PET_PLACE_INVITATION.templateName,
        language: PET_PLACE_INVITATION.language,
        bodyParams: [],
        components,
      }),
    findLeadIdByPhone: async (to) => {
      const lead = await findByPhone<{ id: string; phone?: string | null }>(
        to,
        async (fragment, take) =>
          (await context.sudo().query.TechBusinessLead.findMany({
            where: {
              saasCompany: { some: { id: { equals: company.id } } },
              phone: { contains: fragment },
            },
            query: "id phone",
            take,
          })) as Array<{ id: string; phone: string | null }>,
      );
      return lead?.id ?? null;
    },
    persist: async (record) => {
      const results = await prisma.$transaction([
        // a + b: the message is the conversation (Chats groups by lead or phone), with the
        // contact label and the link to the vet so replies inherit it.
        prisma.techWhatsAppMessage.create({
          data: {
            companyId: company.id,
            businessLeadId: record.leadId,
            petPlaceId: record.placeId,
            direction: "outbound",
            source: "api",
            senderLabel: record.contactLabel,
            waMessageId: record.wamid,
            toPhone: record.to,
            body: record.body,
            messageKind: "template",
            mediaType: "image",
            mediaLink: PET_PLACE_INVITATION.imageUrl,
            status: "sent",
            sentById: userId,
            createdAt: record.sentAt,
          },
        }),
        // c + d: pipeline and the last invitation sent.
        prisma.petPlace.update({
          where: { id: record.placeId },
          data: {
            pipelineStatus: PIPELINE_STATUS.CONTACTADO,
            whatsappInvitationSentAt: record.sentAt,
            whatsappInvitationWamid: record.wamid,
            whatsappInvitationPreviousPipeline: record.previousPipeline,
          },
        }),
        // c: history (date, user, «Invitación WhatsApp enviada»).
        prisma.activityEvent.create({
          data: {
            type: ACTIVITY_EVENT.PET_PLACE_WHATSAPP_INVITED,
            category: categoryForType(ACTIVITY_EVENT.PET_PLACE_WHATSAPP_INVITED),
            actorId: userId,
            companyId: company.id,
            entityType: "PetPlace",
            entityId: record.placeId,
            summary: `${PET_PLACE_INVITATION.activitySummary} a «${record.placeName}»`.slice(0, 500),
            metadata: {
              pipelineFrom: record.previousPipeline,
              pipelineStatus: PIPELINE_STATUS.CONTACTADO,
              wamid: record.wamid,
            },
            source: ACTIVITY_SOURCE.ADMIN,
            createdAt: record.sentAt,
          },
        }),
      ]);
      if (Array.isArray(results)) results.forEach(unwrap);
      else unwrap(results);
    },
    now: () => new Date(),
  };
}

const typeDefs = `
  type PetPlaceWhatsAppInvitationResult {
    success: Boolean!
    message: String!
    sentAt: String
    wamid: String
  }

  type PetPlaceWhatsAppInvitationPreview {
    success: Boolean!
    message: String!
    """Why it can't be sent (no phone, claimed, already invited…). Null when it can."""
    blockedReason: String
    placeName: String
    """+52 and 10 digits."""
    phoneE164: String
    link: String
    imageUrl: String!
    """Approved template body with the clinic name filled in. Null if Meta's template is not usable."""
    body: String
    """Button labels of the approved template, in order (e.g. «No me interesa», then the link)."""
    buttons: [String!]!
  }
`;

const mutation = {
  typeDefs,
  definition: `
    sendPetPlaceWhatsAppInvitation(petPlaceId: ID!): PetPlaceWhatsAppInvitationResult!
  `,
  resolver: {
    sendPetPlaceWhatsAppInvitation: async (
      _root: unknown,
      { petPlaceId }: { petPlaceId: string },
      context: KeystoneContext,
    ) => {
      const access = await resolveAccess(context);
      if (!access.ok) return { success: false, message: access.message, sentAt: null, wamid: null };
      return sendPetPlaceInvitation(petPlaceId, buildDeps(context, access));
    },
  },
};

const query = {
  // The types are declared once, in the mutation's typeDefs.
  typeDefs: "",
  definition: `
    petPlaceWhatsAppInvitationPreview(petPlaceId: ID!): PetPlaceWhatsAppInvitationPreview!
  `,
  resolver: {
    petPlaceWhatsAppInvitationPreview: async (
      _root: unknown,
      { petPlaceId }: { petPlaceId: string },
      context: KeystoneContext,
    ) => {
      const empty = {
        blockedReason: null,
        placeName: null,
        phoneE164: null,
        link: null,
        imageUrl: PET_PLACE_INVITATION.imageUrl,
        body: null,
        buttons: [] as string[],
      };
      const access = await resolveAccess(context);
      if (!access.ok) return { success: false, message: access.message, ...empty };

      const place = await loadPlace(context, petPlaceId);
      if (!place) return { success: false, message: "No encontramos esta veterinaria.", ...empty };

      const name = (place.name ?? "").trim() || "Veterinaria";
      const phone = toMxWhatsAppNumber(place.phone);
      const base = {
        ...empty,
        blockedReason: invitationBlockReason(place) ?? (phone.ok ? null : phone.reason),
        placeName: name,
        phoneE164: phone.ok ? phone.e164 : null,
        link: place.slug ? invitationLink(place.slug) : null,
      };

      const template = await loadTemplateBody(access.company, access.accessToken);
      if ("error" in template) return { success: false, message: template.error, ...base };
      return {
        success: true,
        message: "OK",
        ...base,
        body: renderInvitationBody(template.bodyText, name),
        buttons: template.buttons,
      };
    },
  },
};

export default { mutation, query };
