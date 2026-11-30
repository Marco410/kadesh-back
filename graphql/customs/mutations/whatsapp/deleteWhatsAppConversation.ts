import { KeystoneContext } from "@keystone-6/core/types";
import { getSessionCompanyId } from "../../../../utils/access/tenant";
import { phoneTail } from "../../../../utils/whatsapp/matchPhone";
import { deleteStorageObjects } from "../../../../utils/intregrations/s3Storage";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import { logActivity } from "../../../../utils/activity/logActivity";
import { canManageCompanyWhatsapp, denyCompanyWhatsappAccessMessage } from "./access";

/**
 * Deletes a whole conversation from Chats: every `TechWhatsAppMessage` of the company with that
 * lead, teammate or phone (the same grouping as `whatsappConversations`), plus its files in R2.
 * Permanent. Only admins who can configure WhatsApp (or platform admins): a salesperson cannot
 * erase the history of a client. It does not touch the lead, the person or the vet listing, and it
 * does not delete anything on the other person's phone (WhatsApp has no API for that).
 */
const typeDefs = `
  type DeleteWhatsAppConversationResult {
    success: Boolean!
    message: String!
    deletedCount: Int!
  }
`;

const definition = `
  deleteWhatsAppConversation(businessLeadId: ID, teamMemberId: ID, phone: String): DeleteWhatsAppConversationResult!
`;

function toResult(success: boolean, message: string, deletedCount = 0) {
  return { success, message, deletedCount };
}

const resolver = {
  deleteWhatsAppConversation: async (
    _root: unknown,
    {
      businessLeadId,
      teamMemberId,
      phone,
    }: { businessLeadId?: string | null; teamMemberId?: string | null; phone?: string | null },
    context: KeystoneContext,
  ) => {
    const session = context.session;
    const companyId = getSessionCompanyId(session);
    if (!companyId || !canManageCompanyWhatsapp(session, companyId)) {
      return toResult(false, denyCompanyWhatsappAccessMessage(session));
    }

    const given = [businessLeadId, teamMemberId, phone].filter(Boolean).length;
    if (given !== 1) {
      return toResult(false, "Indica un cliente, un miembro del equipo o un teléfono (solo uno).");
    }

    let conversation: Record<string, unknown>;
    let label: string;
    if (businessLeadId) {
      conversation = { businessLeadId };
      label = "un cliente";
    } else if (teamMemberId) {
      conversation = { teamMemberId };
      label = "un miembro del equipo";
    } else {
      const tail = phoneTail(phone);
      if (tail.length < 8) return toResult(false, "Ese teléfono no es válido.");
      // A number that is not a client yet: messages without lead or teammate, by phone.
      conversation = {
        businessLeadId: null,
        teamMemberId: null,
        OR: [{ fromPhone: { endsWith: tail } }, { toPhone: { endsWith: tail } }],
      };
      label = `el número …${tail.slice(-4)}`;
    }

    const prisma = context.sudo().prisma as any;
    const where = { companyId, ...conversation };

    const withFiles = await prisma.techWhatsAppMessage.findMany({
      where: { ...where, mediaKey: { not: null } },
      select: { mediaKey: true },
    });
    if (withFiles instanceof Error) return toResult(false, "No se pudo borrar la conversación.");

    const deleted = await prisma.techWhatsAppMessage.deleteMany({ where });
    if (deleted instanceof Error) return toResult(false, "No se pudo borrar la conversación.");
    const count: number = deleted?.count ?? 0;
    if (count === 0) return toResult(false, "Esa conversación ya no tiene mensajes.");

    // Files after the rows: if R2 fails the chat is still gone, and the leftover objects are
    // only reported (they are private and unreachable without a row pointing to them).
    const keys = (withFiles as Array<{ mediaKey: string | null }>)
      .map((m) => m.mediaKey)
      .filter((k): k is string => Boolean(k));
    let failedFiles = 0;
    try {
      failedFiles = await deleteStorageObjects(keys);
    } catch (err) {
      failedFiles = keys.length;
      console.error(`[whatsapp] no se pudieron borrar ${keys.length} archivo(s) en R2`, err);
    }

    void logActivity(context, {
      type: ACTIVITY_EVENT.WHATSAPP_CONVERSATION_DELETED,
      companyId,
      entityType: businessLeadId ? "TechBusinessLead" : teamMemberId ? "User" : null,
      entityId: businessLeadId ?? teamMemberId ?? null,
      summary: `Borró el chat con ${label} (${count} mensaje${count === 1 ? "" : "s"})`,
      metadata: { messages: count, files: keys.length, filesNotDeleted: failedFiles },
    });

    return toResult(
      true,
      `Conversación borrada (${count} mensaje${count === 1 ? "" : "s"}).`,
      count,
    );
  },
};

export default { typeDefs, definition, resolver };
