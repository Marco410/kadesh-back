/**
 * Diagnosis request from the public services page (kadesh.com.mx/servicios).
 *
 * The same rules live in kadesh-business `src/components/services/validation.ts`: change both
 * together so the form and the API never disagree.
 */

export const DIAGNOSIS_PROJECT_TYPES = [
  { value: "custom_system", label: "Sistema a la medida" },
  { value: "mobile_app", label: "App móvil" },
  { value: "website", label: "Página web" },
  { value: "unsure", label: "No sé todavía" },
] as const;

export const DIAGNOSIS_BUDGETS = [
  { value: "under_10k", label: "Menos de $10,000" },
  { value: "10k_30k", label: "$10,000–$30,000" },
  { value: "30k_80k", label: "$30,000–$80,000" },
  { value: "over_80k", label: "Más de $80,000" },
  { value: "unsure", label: "No sé" },
] as const;

export type DiagnosisProjectType = (typeof DIAGNOSIS_PROJECT_TYPES)[number]["value"];
export type DiagnosisBudget = (typeof DIAGNOSIS_BUDGETS)[number]["value"];

export const DIAGNOSIS_LIMITS = {
  nameMax: 120,
  businessMax: 160,
  emailMax: 160,
  messageMin: 10,
  messageMax: 2000,
} as const;

export type DiagnosisInput = {
  name?: string | null;
  business?: string | null;
  whatsapp?: string | null;
  email?: string | null;
  projectType?: string | null;
  goal?: string | null;
  budget?: string | null;
};

export type DiagnosisRequest = {
  name: string;
  business: string;
  /** Digits with country code, no "+" (e.g. "524431234567"). */
  whatsappDigits: string;
  email: string | null;
  projectType: DiagnosisProjectType;
  goal: string;
  budget: DiagnosisBudget;
};

export type DiagnosisValidation =
  | { ok: true; value: DiagnosisRequest }
  | { ok: false; errors: Partial<Record<keyof DiagnosisInput, string>> };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Control characters except tab and line breaks.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function clean(value: string | null | undefined, keepLineBreaks = false): string {
  const text = (value ?? "").replace(CONTROL_CHARS, "");
  return (keepLineBreaks ? text : text.replace(/\s+/g, " ")).trim();
}

export type PhoneResult = { ok: true; digits: string } | { ok: false; reason: string };

/**
 * WhatsApp number: 10 digits for Mexico ("443 123 4567", "+52 443 123 4567", "521…"), or an
 * international number written with "+" or "00" and its country code (8 to 15 digits).
 */
export function normalizeWhatsappPhone(raw: string | null | undefined): PhoneResult {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return { ok: false, reason: "Escribe tu WhatsApp." };
  const international = trimmed.startsWith("+") || trimmed.startsWith("00");
  let digits = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("00")) digits = digits.slice(2);

  if (!international || digits.startsWith("52")) {
    let national = digits;
    if (digits.length === 13 && digits.startsWith("521")) national = digits.slice(3);
    else if (digits.length === 12 && digits.startsWith("52")) national = digits.slice(2);
    if (national.length === 10) return { ok: true, digits: `52${national}` };
    return {
      ok: false,
      reason: international
        ? "Un número de México lleva 10 dígitos después del +52."
        : "Escribe tu WhatsApp a 10 dígitos. Si no es de México, ponle + y la lada de tu país.",
    };
  }

  if (digits.length < 8 || digits.length > 15) {
    return { ok: false, reason: "Revisa el número: con lada internacional lleva de 8 a 15 dígitos." };
  }
  return { ok: true, digits };
}

export function validateDiagnosisInput(input: DiagnosisInput): DiagnosisValidation {
  const errors: Partial<Record<keyof DiagnosisInput, string>> = {};

  const name = clean(input.name);
  if (!name) errors.name = "Escribe tu nombre.";
  else if (name.length > DIAGNOSIS_LIMITS.nameMax) errors.name = "El nombre es muy largo.";

  const business = clean(input.business);
  if (!business) errors.business = "Escribe el nombre de tu negocio.";
  else if (business.length > DIAGNOSIS_LIMITS.businessMax) errors.business = "El nombre del negocio es muy largo.";

  const phone = normalizeWhatsappPhone(input.whatsapp);
  if (!phone.ok) errors.whatsapp = phone.reason;

  const email = clean(input.email).toLowerCase();
  if (email && (email.length > DIAGNOSIS_LIMITS.emailMax || !EMAIL_PATTERN.test(email))) {
    errors.email = "Revisa tu correo o déjalo vacío.";
  }

  const projectType = DIAGNOSIS_PROJECT_TYPES.find((option) => option.value === input.projectType)?.value;
  if (!projectType) errors.projectType = "Elige el tipo de proyecto.";

  const goal = clean(input.goal, true);
  if (goal.length < DIAGNOSIS_LIMITS.messageMin) {
    errors.goal = "Cuéntame en una o dos frases qué quieres resolver.";
  } else if (goal.length > DIAGNOSIS_LIMITS.messageMax) {
    errors.goal = `Máximo ${DIAGNOSIS_LIMITS.messageMax.toLocaleString("es-MX")} caracteres.`;
  }

  const budget = DIAGNOSIS_BUDGETS.find((option) => option.value === input.budget)?.value;
  if (!budget) errors.budget = "Elige un presupuesto aproximado (puede ser «No sé»).";

  if (Object.keys(errors).length > 0 || !phone.ok || !projectType || !budget) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    value: {
      name,
      business,
      whatsappDigits: phone.digits,
      email: email || null,
      projectType,
      goal,
      budget,
    },
  };
}

export function projectTypeLabel(value: DiagnosisProjectType): string {
  return DIAGNOSIS_PROJECT_TYPES.find((option) => option.value === value)?.label ?? value;
}

export function budgetLabel(value: DiagnosisBudget): string {
  return DIAGNOSIS_BUDGETS.find((option) => option.value === value)?.label ?? value;
}

/** "+52 443 123 4567" for Mexico, "+<digits>" for other countries. */
export function formatWhatsapp(digits: string): string {
  if (digits.length === 12 && digits.startsWith("52")) {
    const n = digits.slice(2);
    return `+52 ${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`;
  }
  return `+${digits}`;
}
