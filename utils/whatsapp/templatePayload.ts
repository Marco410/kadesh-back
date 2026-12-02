/**
 * Builds the `template` object sent to the WhatsApp Cloud API.
 *
 * The original builder only knew text-only templates: it sent a single `body` component. A
 * template approved with an image header needs a `header` component with that image on every
 * send, or Meta answers #132012 "Parameter format does not match format in the created
 * template". Templates that need more than body text are declared here, by name.
 *
 * Quick-reply buttons with fixed text are part of the approved template and must NOT be sent as
 * a component. Only dynamic buttons (URL with a variable) would go here.
 */

export type TemplateHeaderConfig = {
  type: "image";
  /** Env var holding the public URL of the image. */
  linkEnv: string;
  /** Used when the env var is not set, so a missing variable does not break sending. */
  defaultLink: string;
};

export type TemplateConfig = {
  /** Language the template was approved in; it overrides whatever the caller sends. */
  language: string;
  header?: TemplateHeaderConfig;
  /**
   * One entry per positional body variable (`{{1}}`, `{{2}}`…), in order. `fallback` replaces an
   * empty value, because Meta rejects an empty text parameter.
   */
  bodyParams: Array<{ label: string; fallback: string }>;
};

export const TEMPLATE_CONFIGS: Record<string, TemplateConfig> = {
  servicios_software_presentacion: {
    language: "es_MX",
    header: {
      type: "image",
      linkEnv: "WHATSAPP_TEMPLATE_SERVICIOS_IMAGE_URL",
      defaultLink: "https://cdn.kadesh.com.mx/estaticas/presentacion_kadesh_negocios.png",
    },
    bodyParams: [
      { label: "nombre del contacto", fallback: "buen día" },
      { label: "nombre del negocio", fallback: "su negocio" },
    ],
  },
  // Invitation to try Kadesh (7-day free trial): "Hola {{1}}, soy {{2}}, de Kadesh. Podemos
  // ayudar a {{3}}…". The sender is a variable so any salesperson can send it (the picker's
  // «Mi nombre»). Meta wants placeholders numbered in reading order, hence sender before business.
  invitacion_prueba_kadesh: {
    language: "es_MX",
    header: {
      type: "image",
      linkEnv: "WHATSAPP_TEMPLATE_TRIAL_IMAGE_URL",
      defaultLink: "https://cdn.kadesh.com.mx/estaticas/kadesh_business_presentation.png",
    },
    bodyParams: [
      { label: "nombre del contacto", fallback: "buen día" },
      { label: "nombre de quien envía", fallback: "un asesor" },
      { label: "nombre del negocio", fallback: "su negocio" },
    ],
  },
};

export function getTemplateConfig(templateName: string): TemplateConfig | null {
  return TEMPLATE_CONFIGS[templateName] ?? null;
}

/**
 * Meta rejects a text parameter that has new lines or tabs, or more than 4 consecutive spaces.
 * Any whitespace run becomes a single space; the caller decides what to do with an empty result.
 */
export function sanitizeTemplateParam(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

export type TemplatePayload = {
  name: string;
  language: { code: string };
  components?: unknown[];
};

export type BuildTemplatePayloadResult =
  | { ok: true; template: TemplatePayload; params: string[] }
  | { ok: false; code: "empty_param" | "param_count" | "header"; error: string };

/**
 * Validates the parameters against the template's configuration and builds the payload.
 * Returns an error instead of throwing, so the caller can skip the API call and store the reason
 * on the message.
 *
 * - Configured template: exactly `bodyParams.length` values; empty ones take their fallback.
 * - Any other template: body-only, as before; every value must be non-empty.
 */
export function buildTemplatePayload({
  templateName,
  language,
  params,
  env = process.env,
}: {
  templateName: string;
  language: string;
  params: Array<string | null | undefined>;
  env?: Record<string, string | undefined>;
}): BuildTemplatePayloadResult {
  const config = getTemplateConfig(templateName);

  if (!config) {
    const clean = params.map(sanitizeTemplateParam);
    if (clean.some((p) => !p)) {
      return { ok: false, code: "empty_param", error: "Faltan datos por llenar en la plantilla" };
    }
    return {
      ok: true,
      params: clean,
      template: {
        name: templateName,
        language: { code: language },
        // A template without variables must go WITHOUT `components`: Meta rejects
        // `parameters: []` with "number of parameters does not match".
        ...(clean.length > 0
          ? {
              components: [
                { type: "body", parameters: clean.map((text) => ({ type: "text", text })) },
              ],
            }
          : {}),
      },
    };
  }

  const expected = config.bodyParams.length;
  if (params.length !== expected) {
    return {
      ok: false,
      code: "param_count",
      error: `La plantilla "${templateName}" pide ${expected} dato(s) (${config.bodyParams
        .map((p) => p.label)
        .join(", ")}) y se mandaron ${params.length}. No se envió.`,
    };
  }

  const clean = config.bodyParams.map(
    (param, i) => sanitizeTemplateParam(params[i]) || param.fallback,
  );

  const components: unknown[] = [];

  if (config.header) {
    const link = configuredHeaderImageLink(templateName, env) as string;
    if (!/^https:\/\//.test(link)) {
      return {
        ok: false,
        code: "header",
        error: `La imagen del encabezado de "${templateName}" no es una URL pública https (${config.header.linkEnv}). No se envió.`,
      };
    }
    components.push({
      type: "header",
      parameters: [{ type: "image", image: { link } }],
    });
  }

  if (clean.length > 0) {
    components.push({
      type: "body",
      parameters: clean.map((text) => ({ type: "text", text })),
    });
  }

  return {
    ok: true,
    params: clean,
    template: {
      name: templateName,
      language: { code: config.language },
      ...(components.length > 0 ? { components } : {}),
    },
  };
}

/** Image Kadesh sends in a configured template's header (env var, else the default link). */
export function configuredHeaderImageLink(
  templateName: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const header = getTemplateConfig(templateName)?.header;
  if (!header) return null;
  return env[header.linkEnv]?.trim() || header.defaultLink;
}

/** URL of the image header in a built payload, to keep it on the stored chat message. */
export function templateHeaderImageLink(template: TemplatePayload): string | null {
  for (const component of (template.components ?? []) as Array<{
    type?: string;
    parameters?: Array<{ type?: string; image?: { link?: string } }>;
  }>) {
    if (component.type !== "header") continue;
    const link = component.parameters?.find((p) => p.type === "image")?.image?.link;
    if (link) return link;
  }
  return null;
}

/** A template whose header is media can only be sent if it is configured above. */
export function unsupportedHeaderReason(
  templateName: string,
  headerFormat: string | null | undefined,
): string | null {
  const format = headerFormat?.toUpperCase();
  if (!format || format === "TEXT") return null;
  if (getTemplateConfig(templateName)?.header) return null;
  return `La plantilla "${templateName}" tiene encabezado de tipo ${format} y Kadesh todavía no sabe qué archivo mandarle. Hay que darla de alta en TEMPLATE_CONFIGS.`;
}
