import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildTemplatePayload,
  sanitizeTemplateParam,
  templateHeaderImageLink,
  unsupportedHeaderReason,
} from "./templatePayload";

const IMAGE_URL = "https://cdn.kadesh.com.mx/estaticas/presentacion_kadesh_negocios.png";
const env = { WHATSAPP_TEMPLATE_SERVICIOS_IMAGE_URL: IMAGE_URL };

test("servicios_software_presentacion: exact payload with image header and 2 body params", () => {
  const result = buildTemplatePayload({
    templateName: "servicios_software_presentacion",
    language: "es",
    params: ["Ana López", "Veterinaria Patitas"],
    env,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.ok && result.template, {
    name: "servicios_software_presentacion",
    language: { code: "es_MX" },
    components: [
      {
        type: "header",
        parameters: [{ type: "image", image: { link: IMAGE_URL } }],
      },
      {
        type: "body",
        parameters: [
          { type: "text", text: "Ana López" },
          { type: "text", text: "Veterinaria Patitas" },
        ],
      },
    ],
  });
});

test("invitacion_prueba_kadesh: exact payload with its own image and 3 body params", () => {
  const trialImage = "https://cdn.kadesh.com.mx/estaticas/kadesh_business_presentation.png";
  const result = buildTemplatePayload({
    templateName: "invitacion_prueba_kadesh",
    language: "es",
    params: ["buenas tardes", "Marco", "Ferretería El Clavo"],
    env: {},
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.ok && result.template, {
    name: "invitacion_prueba_kadesh",
    language: { code: "es_MX" },
    components: [
      { type: "header", parameters: [{ type: "image", image: { link: trialImage } }] },
      {
        type: "body",
        parameters: [
          { type: "text", text: "buenas tardes" },
          { type: "text", text: "Marco" },
          { type: "text", text: "Ferretería El Clavo" },
        ],
      },
    ],
  });
  assert.equal(unsupportedHeaderReason("invitacion_prueba_kadesh", "IMAGE"), null);

  const empty = buildTemplatePayload({
    templateName: "invitacion_prueba_kadesh",
    language: "es_MX",
    params: ["", " ", null],
    env: {},
  });
  assert.deepEqual(empty.ok && empty.params, ["buen día", "un asesor", "su negocio"]);
});

test("servicios_software_presentacion: empty values take their fallbacks", () => {
  const result = buildTemplatePayload({
    templateName: "servicios_software_presentacion",
    language: "es_MX",
    params: ["  ", null],
    env,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.ok && result.params, ["buen día", "su negocio"]);
});

test("servicios_software_presentacion: image falls back to the default URL without env", () => {
  const result = buildTemplatePayload({
    templateName: "servicios_software_presentacion",
    language: "es_MX",
    params: ["Ana", "Patitas"],
    env: {},
  });
  assert.equal(result.ok, true);
  const header = result.ok ? (result.template.components?.[0] as any) : null;
  assert.equal(header.parameters[0].image.link, IMAGE_URL);
});

test("servicios_software_presentacion: wrong parameter count does not build a payload", () => {
  const result = buildTemplatePayload({
    templateName: "servicios_software_presentacion",
    language: "es_MX",
    params: ["Ana"],
    env,
  });
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.code, "param_count");
});

test("servicios_software_presentacion: a non-https image is rejected", () => {
  const result = buildTemplatePayload({
    templateName: "servicios_software_presentacion",
    language: "es_MX",
    params: ["Ana", "Patitas"],
    env: { WHATSAPP_TEMPLATE_SERVICIOS_IMAGE_URL: "http://example.com/a.png" },
  });
  assert.equal(!result.ok && result.code, "header");
});

test("text params: no new lines, tabs or more than 4 consecutive spaces", () => {
  assert.equal(sanitizeTemplateParam("Ana\nLópez\t  de     la Cruz "), "Ana López de la Cruz");
  assert.equal(sanitizeTemplateParam("\n \r\n"), "");
});

test("unconfigured text template keeps the body-only payload", () => {
  const result = buildTemplatePayload({
    templateName: "kadesh_primer_contacto",
    language: "es_MX",
    params: ["Ana", "Kadesh\nNegocios"],
  });
  assert.deepEqual(result.ok && result.template, {
    name: "kadesh_primer_contacto",
    language: { code: "es_MX" },
    components: [
      {
        type: "body",
        parameters: [
          { type: "text", text: "Ana" },
          { type: "text", text: "Kadesh Negocios" },
        ],
      },
    ],
  });
});

test("unconfigured template without variables goes without components", () => {
  const result = buildTemplatePayload({ templateName: "hello_world", language: "en_US", params: [] });
  assert.deepEqual(result.ok && result.template, {
    name: "hello_world",
    language: { code: "en_US" },
  });
});

test("unconfigured template with an empty value is rejected", () => {
  const result = buildTemplatePayload({ templateName: "x", language: "es_MX", params: ["Ana", " "] });
  assert.equal(!result.ok && result.code, "empty_param");
});

test("header image link is read back from the payload for the chat message", () => {
  const withImage = buildTemplatePayload({
    templateName: "servicios_software_presentacion",
    language: "es_MX",
    params: ["Ana", "Patitas"],
    env,
  });
  const textOnly = buildTemplatePayload({ templateName: "x", language: "es_MX", params: ["Ana"] });
  assert.equal(withImage.ok && templateHeaderImageLink(withImage.template), IMAGE_URL);
  assert.equal(textOnly.ok && templateHeaderImageLink(textOnly.template), null);
});

test("a media header is only allowed on configured templates", () => {
  assert.equal(unsupportedHeaderReason("servicios_software_presentacion", "IMAGE"), null);
  assert.equal(unsupportedHeaderReason("otra", "TEXT"), null);
  assert.equal(unsupportedHeaderReason("otra", null), null);
  assert.match(unsupportedHeaderReason("otra", "IMAGE") ?? "", /IMAGE/);
});
