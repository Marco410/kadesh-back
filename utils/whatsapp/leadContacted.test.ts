import assert from "node:assert/strict";
import { test } from "node:test";
import { contactedAction, todayInMexico } from "./leadContacted";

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
