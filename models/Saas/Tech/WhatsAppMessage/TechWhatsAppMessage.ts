import { list } from "@keystone-6/core";
import { checkbox, relationship, select, text, timestamp } from "@keystone-6/core/fields";
import { techWhatsAppMessageAccess } from "./TechWhatsAppMessage.access";

export default list({
  access: techWhatsAppMessageAccess,
  ui: {
    listView: {
      initialColumns: [
        "createdAt",
        "company",
        "businessLead",
        "direction",
        "status",
        "body",
      ],
    },
  },
  fields: {
    company: relationship({
      ref: "SaasCompany.whatsappMessages",
      many: false,
      ui: { description: "Empresa dueña del número de WhatsApp" },
    }),
    businessLead: relationship({
      ref: "TechBusinessLead.whatsappMessages",
      many: false,
      ui: { description: "Lead asociado (vacío si no matcheó ningún teléfono conocido)" },
    }),
    /** Conversación interna con alguien del equipo (vendedor) en vez de con un lead. Un
     * mensaje tiene `businessLead` O `teamMember`; si no tiene ninguno, no se pudo matchear
     * el teléfono y solo lo ven los admins de la empresa. */
    teamMember: relationship({
      ref: "User.whatsappMessagesAsTeamMember",
      many: false,
      ui: {
        description:
          "Miembro del equipo con quien es esta conversación interna (en vez de un lead)",
      },
    }),
    /** Quién abrió el chat interno. Junto con `teamMember` define quién puede verlo
     * (ver whatsappMessageScopedWhere): solo esas dos personas, además de los admins. */
    internalInitiator: relationship({
      ref: "User.whatsappInternalChatsStarted",
      many: false,
      ui: {
        description:
          "Quién abrió la conversación interna. Con teamMember define quién la puede ver.",
      },
    }),
    /** Kadesh Pet vet this conversation is about (invitation to claim the listing). One-sided
     * relation: replies inherit it from the latest message to the same phone (webhook). */
    petPlace: relationship({
      ref: "PetPlace",
      many: false,
      ui: { description: "Veterinaria de Kadesh Pet a la que se invitó a reclamar su ficha" },
    }),
    direction: select({
      type: "string",
      options: [
        { label: "Entrante", value: "inbound" },
        { label: "Saliente", value: "outbound" },
        { label: "Sin identificar", value: "unknown" },
      ],
      validation: { isRequired: true },
      isIndexed: true,
    }),
    source: select({
      type: "string",
      options: [
        { label: "Cloud API", value: "api" },
        { label: "Importado", value: "imported" },
      ],
      defaultValue: "api",
      isIndexed: true,
      ui: { description: "Si llegó en vivo por la Cloud API o se importó de un .txt exportado" },
    }),
    senderLabel: text({
      db: { isNullable: true },
      ui: {
        description:
          "Nombre del remitente: en un .txt importado, tal cual venía (direction 'unknown'); en un mensaje entrante en vivo, el nombre de perfil de WhatsApp de quien escribió.",
      },
    }),
    waMessageId: text({
      db: { isNullable: true },
      isIndexed: "unique",
      ui: { description: "ID de Meta. Usado para no duplicar reintentos del webhook." },
    }),
    fromPhone: text({ db: { isNullable: true } }),
    toPhone: text({ db: { isNullable: true } }),
    body: text({ ui: { displayMode: "textarea" } }),
    messageKind: select({
      type: "string",
      options: [
        { label: "Texto", value: "text" },
        { label: "Plantilla (inicio de conversación)", value: "template" },
      ],
      defaultValue: "text",
    }),
    mediaKey: text({
      db: { isNullable: true },
      ui: {
        createView: { fieldMode: "hidden" },
        itemView: { fieldMode: "read" },
        description: "Key del archivo en R2 (no la URL — se firma al vuelo, ver mediaUrl)",
      },
    }),
    mediaType: select({
      type: "string",
      options: [
        { label: "Imagen", value: "image" },
        { label: "Documento", value: "document" },
      ],
      db: { isNullable: true },
    }),
    mediaFileName: text({ db: { isNullable: true } }),
    mediaLink: text({
      db: { isNullable: true },
      ui: {
        createView: { fieldMode: "hidden" },
        itemView: { fieldMode: "read" },
        description:
          "Public URL of media sent by link (template image header). Used by mediaUrl when there is no mediaKey.",
      },
    }),
    leadPreviousPipeline: text({
      db: { isNullable: true },
      ui: {
        createView: { fieldMode: "hidden" },
        itemView: { fieldMode: "read" },
        description:
          "Lead stage before this start template moved it to «03 - Contactado». If Meta later reports the message as failed, the webhook puts it back. Cleared once handled.",
      },
    }),
    leadFirstContactSet: checkbox({
      defaultValue: false,
      ui: {
        createView: { fieldMode: "hidden" },
        itemView: { fieldMode: "read" },
        description: "This start template filled the lead's empty «Primer contacto» (cleared again if it fails).",
      },
    }),
    status: select({
      type: "string",
      options: [
        { label: "Enviado", value: "sent" },
        { label: "Entregado", value: "delivered" },
        { label: "Leído", value: "read" },
        { label: "Recibido", value: "received" },
        { label: "Falló", value: "failed" },
      ],
      defaultValue: "sent",
    }),
    sentBy: relationship({
      ref: "User.whatsappMessagesSent",
      many: false,
      ui: { description: "Usuario que mandó el mensaje (solo salientes)" },
    }),
    errorMessage: text({
      db: { isNullable: true },
      ui: { displayMode: "textarea", description: "Error si el envío falló" },
    }),
    createdAt: timestamp({
      defaultValue: { kind: "now" },
      ui: { description: "Momento del mensaje" },
    }),
  },
});
