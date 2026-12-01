import assert from "node:assert/strict";
import { test } from "node:test";
import { contactedAction, leadFailureUpdate, todayInMexico } from "./leadContacted";

test("a lead without a status row gets one in Contactado", () => {
  assert.equal(contactedAction(null), "create");
});

test("Detectado and Seleccionado move forward to Contactado", () => {
  assert.equal(contactedAction({ pipelineStatus: "01 - Detectado" }), "update");
  assert.equal(contactedAction({ pipelineStatus: "02 - Seleccionado" }), "update");
  assert.equal(contactedAction({ pipelineStatus: null }), "update");
});

test("a lead already contacted or further along keeps its stage", () => {
  for (const stage of [
    "03 - Contactado",
    "04 - Sin Respuesta",
    "05 - Interesado",
    "07 - Propuesta Enviada",
    "12 - Cerrado Ganado",
    "14 - Descartado",
  ]) {
    assert.equal(contactedAction({ pipelineStatus: stage }), null, stage);
  }
});

test("first contact date is the day in Mexico, not UTC", () => {
  // 2026-12-02 03:30 UTC is still Dec 1 in Mexico City.
  assert.equal(todayInMexico(new Date("2026-12-02T03:30:00Z")), "2026-12-01");
  assert.equal(todayInMexico(new Date("2026-12-02T18:00:00Z")), "2026-12-02");
});

test("a failed start message puts the lead back where it was", () => {
  const sent = { previousPipeline: "01 - Detectado", firstContactSet: true, sentDay: "2026-12-01" };
  assert.deepEqual(
    leadFailureUpdate({ pipelineStatus: "03 - Contactado", firstContactDate: "2026-12-01" }, sent),
    { pipelineStatus: "01 - Detectado", firstContactDate: null },
  );
  assert.deepEqual(
    leadFailureUpdate(
      { pipelineStatus: "03 - Contactado", firstContactDate: "2026-11-02" },
      { previousPipeline: "02 - Seleccionado", firstContactSet: false, sentDay: "2026-12-01" },
    ),
    { pipelineStatus: "02 - Seleccionado" },
  );
});

test("a failed start message does not undo what someone changed by hand", () => {
  const sent = { previousPipeline: "01 - Detectado", firstContactSet: true, sentDay: "2026-12-01" };
  // Moved to Interesado by hand and first contact edited: nothing to write.
  assert.equal(
    leadFailureUpdate({ pipelineStatus: "05 - Interesado", firstContactDate: "2026-11-20" }, sent),
    null,
  );
  // Stage moved by hand, first contact still the one this send wrote: only that is cleared.
  assert.deepEqual(
    leadFailureUpdate({ pipelineStatus: "05 - Interesado", firstContactDate: "2026-12-01" }, sent),
    { firstContactDate: null },
  );
});
