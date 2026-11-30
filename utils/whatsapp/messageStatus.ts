/**
 * Delivery status of a message we sent (Chats ticks), from the WhatsApp webhook `statuses`.
 * Meta can deliver them out of order (a `read` before its `delivered`), so a status only moves
 * forward: sent → delivered → read, and `failed` only replaces sent/delivered.
 */
import { invitationErrorMessage } from "../pet/petPlaceInvitation";

export type WebhookMessageStatus = {
  id?: string;
  status?: string;
  errors?: Array<{ code?: number; title?: string; message?: string; error_data?: { details?: string } }>;
};

export type MessageStatusUpdate = {
  wamid: string;
  /** Only rows currently in one of these statuses are updated. */
  fromStatuses: string[];
  data: { status: string; errorMessage?: string };
};

export function messageStatusUpdate(status: WebhookMessageStatus): MessageStatusUpdate | null {
  if (!status.id) return null;
  switch (status.status) {
    case "delivered":
      return { wamid: status.id, fromStatuses: ["sent"], data: { status: "delivered" } };
    case "read":
      return { wamid: status.id, fromStatuses: ["sent", "delivered"], data: { status: "read" } };
    case "failed": {
      const error = status.errors?.[0];
      const graphLike = Object.assign(
        new Error(
          [error?.title || error?.message, error?.error_data?.details].filter(Boolean).join(": ") ||
            "Meta no pudo entregar el mensaje",
        ),
        { graphCode: error?.code },
      );
      return {
        wamid: status.id,
        fromStatuses: ["sent", "delivered"],
        data: { status: "failed", errorMessage: invitationErrorMessage(graphLike) },
      };
    }
    default:
      // `sent` is what we already saved when Meta accepted the message.
      return null;
  }
}
