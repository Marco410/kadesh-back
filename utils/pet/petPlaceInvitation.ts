/**
 * WhatsApp invitation for a vet to claim its Kadesh Pet listing (Operaciones → Kadesh Pet →
 * Veterinarias). Pure logic plus the send flow with injected dependencies, so it is testable
 * without Keystone or Meta (`petPlaceInvitation.test.ts`). The Keystone wiring lives in
 * `graphql/customs/mutations/pet/veterinary/sendPetPlaceWhatsAppInvitation.ts`.
 * See `models/Pet/PetPlace/README.md` («Invitación por WhatsApp»).
 */
import { normalizeMxPhone } from "./phone";
import type { GraphApiError } from "../intregrations/whatsapp";
import { PIPELINE_STATUS } from "../../models/Saas/Tech/crm/constants";

export const PET_PLACE_INVITATION = {
  templateName: "invitacion_reclamar_veterinaria",
  language: "es_MX",
  imageUrl: "https://cdn.kadesh.com.mx/estaticas/KadeshPet_WhatsApp_Veterinarias.png",
  /** Must match the URL prefix of the template's link button approved in Meta. */
  publicBaseUrl: "https://pet.kadesh.com.mx/veterinarias/",
  /** Index 0 is the «No me interesa» quick reply; the link button is index 1. */
  urlButtonIndex: "1",
  declineReplyText: "No me interesa",
  contactSuffix: " · Kadesh Pet",
  activitySummary: "Invitación WhatsApp enviada",
} as const;

export type InvitationPlace = {
  id: string;
  name: string | null;
  slug: string | null;
  phone: string | null;
  claimStatus: string | null;
  verified: boolean | null;
  pipelineStatus: string | null;
  whatsappInvitationSentAt: Date | string | null;
  whatsappInvitationDeclinedAt: Date | string | null;
};

export type InvitationResult = {
  success: boolean;
  message: string;
  sentAt: string | null;
  wamid: string | null;
};

/** What the transaction writes when Meta accepted the message. */
export type InvitationRecord = {
  placeId: string;
  placeName: string;
  contactLabel: string;
  to: string;
  body: string;
  wamid: string;
  leadId: string | null;
  sentAt: Date;
  /** Pipeline before «03 - Contactado», restored if Meta later reports the message failed. */
  previousPipeline: string | null;
};

export type InvitationDeps = {
  loadPlace(id: string): Promise<InvitationPlace | null>;
  /** Approved template body from Meta (with `{{1}}`), or why it can't be used. */
  loadTemplateBody(): Promise<{ bodyText: string } | { error: string }>;
  sendTemplate(input: { to: string; components: unknown[] }): Promise<{ id: string }>;
  /** CRM lead of the sending company with this phone, so the vet's replies land in the same chat. */
  findLeadIdByPhone(to: string): Promise<string | null>;
  /** Message + pipeline + invitation fields + activity, in one DB transaction. */
  persist(record: InvitationRecord): Promise<void>;
  now(): Date;
};

/** Mexican number for WhatsApp: `to` is E.164 without "+" (what Meta expects). */
export function toMxWhatsAppNumber(
  raw: string | null | undefined,
): { ok: true; to: string; e164: string } | { ok: false; reason: string } {
  if (!raw?.trim()) return { ok: false, reason: "La veterinaria no tiene teléfono." };
  const result = normalizeMxPhone(raw);
  if (!result.ok) {
    return { ok: false, reason: `El teléfono «${raw.trim()}» no es válido: debe tener 10 dígitos de México.` };
  }
  return { ok: true, to: `52${result.digits}`, e164: `+52${result.digits}` };
}

export function invitationLink(slug: string): string {
  return `${PET_PLACE_INVITATION.publicBaseUrl}${slug}`;
}

export function invitationContactLabel(placeName: string): string {
  return `${placeName.trim()}${PET_PLACE_INVITATION.contactSuffix}`;
}

function formatMxDate(value: Date | string): string {
  return new Date(value).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "America/Mexico_City",
  });
}

/** Why the invitation can't be sent to this vet, or `null`. Same rules as the panel button. */
export function invitationBlockReason(place: InvitationPlace): string | null {
  if (!place.phone?.trim()) return "La veterinaria no tiene teléfono.";
  if (place.verified || place.claimStatus === "verified") return "La ficha ya está verificada.";
  if (place.claimStatus === "pending") return "La ficha ya está reclamada (en revisión).";
  if (place.whatsappInvitationDeclinedAt) return "Respondió «No me interesa».";
  if (place.whatsappInvitationSentAt) {
    return `Ya se le envió la invitación el ${formatMxDate(place.whatsappInvitationSentAt)}.`;
  }
  if (!place.slug?.trim()) return "La ficha no tiene URL (slug).";
  return null;
}

export function buildInvitationComponents(placeName: string, slug: string): unknown[] {
  return [
    {
      type: "header",
      parameters: [{ type: "image", image: { link: PET_PLACE_INVITATION.imageUrl } }],
    },
    { type: "body", parameters: [{ type: "text", text: placeName.trim() }] },
    {
      type: "button",
      sub_type: "url",
      index: PET_PLACE_INVITATION.urlButtonIndex,
      parameters: [{ type: "text", text: slug }],
    },
  ];
}

/** Template body as the vet reads it (`{{1}}` = clinic name). */
export function renderInvitationBody(bodyText: string, placeName: string): string {
  return bodyText.replace(/\{\{\s*1\s*\}\}/g, placeName.trim());
}

/** Clear message for the Meta errors the spec names; any other code shows Meta's own text. */
export function invitationErrorMessage(err: unknown): string {
  const code = (err as GraphApiError | null)?.graphCode;
  if (code === 132001) {
    return "La plantilla «invitacion_reclamar_veterinaria» no existe o no está aprobada en Meta.";
  }
  if (code === 131026) return "Ese número no tiene WhatsApp o no puede recibir el mensaje.";
  if (code === 131049 || code === 131050) {
    return "Meta limitó el envío o la veterinaria bloqueó los mensajes de marketing. No se envió.";
  }
  const raw = err instanceof Error ? err.message : "Error desconocido de Meta";
  return raw.replace(/^\[whatsapp\] Graph API error[^:]*:\s*/, "");
}

function normalizeReply(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N} ]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** The vet tapped the «No me interesa» quick reply (or typed exactly that). */
export function isDeclineReply(text: string | null | undefined): boolean {
  if (!text) return false;
  return normalizeReply(text) === normalizeReply(PET_PLACE_INVITATION.declineReplyText);
}

/**
 * Meta accepted the invitation and then reported it failed (webhook `failed`): undo what the
 * send did. If the pipeline is still «03 - Contactado» (an admin may have moved it since) it goes
 * to «02 - Seleccionado», not back to where it was: the vet was already chosen to be contacted, so
 * it stays in line for a retry. The invitation date and wamid are cleared so the button works again.
 */
export function invitationFailureUpdate(place: {
  pipelineStatus: string | null;
  whatsappInvitationPreviousPipeline: string | null;
}): {
  pipelineStatus: string | null;
  whatsappInvitationSentAt: null;
  whatsappInvitationWamid: null;
  whatsappInvitationPreviousPipeline: null;
} {
  const stillContacted = place.pipelineStatus === PIPELINE_STATUS.CONTACTADO;
  return {
    pipelineStatus: stillContacted ? PIPELINE_STATUS.SELECCIONADO : place.pipelineStatus,
    whatsappInvitationSentAt: null,
    whatsappInvitationWamid: null,
    whatsappInvitationPreviousPipeline: null,
  };
}

function fail(message: string): InvitationResult {
  return { success: false, message, sentAt: null, wamid: null };
}

/**
 * Vets with a send in flight in this process. Stops a double click (or two admins at once) from
 * sending twice: the second call is rejected before reaching Meta. Single Railway instance; with
 * more replicas this would need a DB lock.
 */
const inFlight = new Set<string>();

/**
 * Sends the invitation. Order matters: nothing is written unless Meta accepted the message, and
 * nothing is sent if the phone, the listing or the template is not usable.
 */
export async function sendPetPlaceInvitation(
  petPlaceId: string,
  deps: InvitationDeps,
): Promise<InvitationResult> {
  if (inFlight.has(petPlaceId)) {
    return fail("Ya se está enviando la invitación a esta veterinaria.");
  }
  inFlight.add(petPlaceId);
  try {
    const place = await deps.loadPlace(petPlaceId);
    if (!place) return fail("No encontramos esta veterinaria.");

    const blocked = invitationBlockReason(place);
    if (blocked) return fail(blocked);

    const phone = toMxWhatsAppNumber(place.phone);
    if (!phone.ok) return fail(phone.reason);

    const name = (place.name ?? "").trim() || "Veterinaria";
    const slug = (place.slug ?? "").trim();

    const template = await deps.loadTemplateBody();
    if ("error" in template) return fail(template.error);

    let wamid: string;
    try {
      const sent = await deps.sendTemplate({
        to: phone.to,
        components: buildInvitationComponents(name, slug),
      });
      wamid = sent.id;
    } catch (err) {
      return fail(invitationErrorMessage(err));
    }

    const sentAt = deps.now();
    const leadId = await deps.findLeadIdByPhone(phone.to).catch(() => null);

    try {
      await deps.persist({
        placeId: place.id,
        placeName: name,
        contactLabel: invitationContactLabel(name),
        to: phone.to,
        body: renderInvitationBody(template.bodyText, name),
        wamid,
        leadId,
        sentAt,
        previousPipeline: place.pipelineStatus ?? null,
      });
    } catch (err) {
      console.error(
        `[pet-place-invitation] Meta accepted ${wamid} but saving it failed (place ${place.id}):`,
        err,
      );
      return {
        success: false,
        message:
          "La invitación sí se envió, pero no se pudo guardar en Kadesh (pipeline y Chats sin cambios). No la reenvíes; avisa a soporte.",
        sentAt: sentAt.toISOString(),
        wamid,
      };
    }

    return { success: true, message: "Invitación enviada", sentAt: sentAt.toISOString(), wamid };
  } finally {
    inFlight.delete(petPlaceId);
  }
}
