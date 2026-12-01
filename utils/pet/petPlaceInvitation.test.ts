import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PET_PLACE_INVITATION,
  buildInvitationComponents,
  invitationBlockReason,
  invitationErrorMessage,
  invitationFailureUpdate,
  isDeclineReply,
  sendPetPlaceInvitation,
  toMxWhatsAppNumber,
  type InvitationDeps,
  type InvitationPlace,
  type InvitationRecord,
} from "./petPlaceInvitation";
import { messageStatusUpdate } from "../whatsapp/messageStatus";

/** Run with `pnpm test:pet-place-invitation`. */

const TEMPLATE_BODY = "Hola {{1}}, tu ficha ya está en Kadesh Pet.";

function place(overrides: Partial<InvitationPlace> = {}): InvitationPlace {
  return {
    id: "place-1",
    name: "Clínica Patitas",
    slug: "clinica-patitas-morelia",
    phone: "443 521 5638",
    claimStatus: "unclaimed",
    verified: false,
    pipelineStatus: "02 - Seleccionado",
    whatsappInvitationSentAt: null,
    whatsappInvitationDeclinedAt: null,
    ...overrides,
  };
}

function graphError(code: number, message = "Meta error") {
  return Object.assign(new Error(`[whatsapp] Graph API error: ${message}`), { graphCode: code });
}

/** Fake deps that record what reached Meta and the DB. */
function fakeDeps(
  row: InvitationPlace | null,
  overrides: Partial<InvitationDeps> = {},
) {
  const sent: Array<{ to: string; components: unknown[] }> = [];
  const persisted: InvitationRecord[] = [];
  const deps: InvitationDeps = {
    loadPlace: async () => row,
    loadTemplateBody: async () => ({ bodyText: TEMPLATE_BODY }),
    sendTemplate: async (input) => {
      sent.push(input);
      return { id: "wamid.TEST" };
    },
    findLeadIdByPhone: async () => null,
    persist: async (record) => {
      persisted.push(record);
    },
    now: () => new Date("2026-11-30T18:00:00.000Z"),
    ...overrides,
  };
  return { deps, sent, persisted };
}

describe("sendPetPlaceInvitation", () => {
  it("sends the template and saves message, pipeline and history once", async () => {
    const { deps, sent, persisted } = fakeDeps(place());
    const result = await sendPetPlaceInvitation("place-1", deps);

    assert.equal(result.success, true);
    assert.equal(result.wamid, "wamid.TEST");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "524435215638");
    assert.deepEqual(sent[0].components, buildInvitationComponents("Clínica Patitas", "clinica-patitas-morelia"));

    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].body, "Hola Clínica Patitas, tu ficha ya está en Kadesh Pet.");
    assert.equal(persisted[0].contactLabel, "Clínica Patitas · Kadesh Pet");
    assert.equal(persisted[0].wamid, "wamid.TEST");
    assert.equal(persisted[0].to, "524435215638");
    assert.equal(persisted[0].previousPipeline, "02 - Seleccionado");
  });

  it("rejects an invalid phone without calling Meta or the DB", async () => {
    const { deps, sent, persisted } = fakeDeps(place({ phone: "12345" }));
    const result = await sendPetPlaceInvitation("place-1", deps);

    assert.equal(result.success, false);
    assert.match(result.message, /no es válido/);
    assert.equal(sent.length, 0);
    assert.equal(persisted.length, 0);
  });

  it("does not touch the DB when Meta rejects the message", async () => {
    for (const [code, expected] of [
      [132001, /no existe o no está aprobada/],
      [131026, /no tiene WhatsApp/],
      [131049, /marketing/],
      [131050, /marketing/],
      [100, /Invalid parameter/],
    ] as const) {
      const { deps, persisted } = fakeDeps(place(), {
        sendTemplate: async () => {
          throw graphError(code, "Invalid parameter");
        },
      });
      const result = await sendPetPlaceInvitation("place-1", deps);
      assert.equal(result.success, false, `code ${code}`);
      assert.match(result.message, expected);
      assert.equal(persisted.length, 0, `code ${code}`);
    }
  });

  it("does not send when the template is not approved", async () => {
    const { deps, sent, persisted } = fakeDeps(place(), {
      loadTemplateBody: async () => ({ error: "La plantilla no está aprobada" }),
    });
    const result = await sendPetPlaceInvitation("place-1", deps);
    assert.equal(result.success, false);
    assert.equal(sent.length, 0);
    assert.equal(persisted.length, 0);
  });

  it("sends only once on a double click", async () => {
    let row = place();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { deps, sent, persisted } = fakeDeps(null, {
      loadPlace: async () => row,
      sendTemplate: async (input) => {
        sent.push(input);
        await gate; // Meta is slow: the second click arrives meanwhile.
        return { id: "wamid.TEST" };
      },
      persist: async (record) => {
        persisted.push(record);
        row = { ...row, whatsappInvitationSentAt: record.sentAt };
      },
    });

    const first = sendPetPlaceInvitation("place-1", deps);
    const second = await sendPetPlaceInvitation("place-1", deps);
    release();
    const firstResult = await first;
    const third = await sendPetPlaceInvitation("place-1", deps);

    assert.equal(firstResult.success, true);
    assert.equal(second.success, false);
    assert.match(second.message, /Ya se está enviando/);
    assert.equal(third.success, false);
    assert.match(third.message, /Ya se le envió la invitación/);
    assert.equal(sent.length, 1);
    assert.equal(persisted.length, 1);
  });
});

describe("invitationBlockReason", () => {
  it("explains why the button is disabled", () => {
    assert.match(invitationBlockReason(place({ phone: "" })) ?? "", /no tiene teléfono/);
    assert.match(invitationBlockReason(place({ verified: true })) ?? "", /verificada/);
    assert.match(invitationBlockReason(place({ claimStatus: "pending" })) ?? "", /reclamada/);
    assert.match(
      invitationBlockReason(place({ whatsappInvitationDeclinedAt: "2026-11-01T00:00:00Z" })) ?? "",
      /No me interesa/,
    );
    assert.match(
      invitationBlockReason(place({ whatsappInvitationSentAt: "2026-11-20T18:00:00Z" })) ?? "",
      /20 nov/,
    );
    assert.equal(invitationBlockReason(place({ claimStatus: "rejected" })), null);
    assert.equal(invitationBlockReason(place()), null);
  });
});

describe("helpers", () => {
  it("normalizes Mexican numbers to E.164", () => {
    assert.deepEqual(toMxWhatsAppNumber("+52 1 443 521 5638"), {
      ok: true,
      to: "524435215638",
      e164: "+524435215638",
    });
    assert.equal(toMxWhatsAppNumber("(443) 521-56").ok, false);
    assert.equal(toMxWhatsAppNumber(null).ok, false);
  });

  it("puts the link button at index 1 with the slug", () => {
    const components = buildInvitationComponents(" Vet ", "vet-morelia") as Array<Record<string, any>>;
    assert.equal(components[0].parameters[0].image.link, PET_PLACE_INVITATION.imageUrl);
    assert.equal(components[1].parameters[0].text, "Vet");
    assert.equal(components[2].index, "1");
    assert.equal(components[2].parameters[0].text, "vet-morelia");
  });

  it("recognizes the «No me interesa» reply", () => {
    assert.equal(isDeclineReply("No me interesa"), true);
    assert.equal(isDeclineReply("  no me interesa. "), true);
    assert.equal(isDeclineReply("Sí me interesa"), false);
    assert.equal(isDeclineReply(null), false);
  });

  it("maps unknown Meta errors to Meta's text", () => {
    assert.equal(invitationErrorMessage(graphError(1, "Algo raro")), "Algo raro");
  });
});

describe("invitationFailureUpdate", () => {
  it("moves the vet to «02 - Seleccionado» and frees the button", () => {
    assert.deepEqual(
      invitationFailureUpdate({
        pipelineStatus: "03 - Contactado",
        whatsappInvitationPreviousPipeline: "01 - Detectado",
      }),
      {
        pipelineStatus: "02 - Seleccionado",
        whatsappInvitationSentAt: null,
        whatsappInvitationWamid: null,
        whatsappInvitationPreviousPipeline: null,
      },
    );
  });

  it("uses «02 - Seleccionado» when there was no previous pipeline", () => {
    assert.equal(
      invitationFailureUpdate({ pipelineStatus: "03 - Contactado", whatsappInvitationPreviousPipeline: null })
        .pipelineStatus,
      "02 - Seleccionado",
    );
  });

  it("keeps a pipeline an admin changed after the send", () => {
    assert.equal(
      invitationFailureUpdate({ pipelineStatus: "05 - Interesado", whatsappInvitationPreviousPipeline: "01 - Detectado" })
        .pipelineStatus,
      "05 - Interesado",
    );
  });
});

describe("messageStatusUpdate", () => {
  it("only moves forward", () => {
    assert.deepEqual(messageStatusUpdate({ id: "w", status: "delivered" })?.fromStatuses, ["sent"]);
    assert.deepEqual(messageStatusUpdate({ id: "w", status: "read" })?.fromStatuses, ["sent", "delivered"]);
    assert.equal(messageStatusUpdate({ id: "w", status: "sent" }), null);
    assert.equal(messageStatusUpdate({ status: "read" }), null);
  });

  it("keeps a clear reason on failure", () => {
    const update = messageStatusUpdate({ id: "w", status: "failed", errors: [{ code: 131026, title: "Undeliverable" }] });
    assert.equal(update?.data.status, "failed");
    assert.match(update?.data.errorMessage ?? "", /no tiene WhatsApp/);
  });
});
