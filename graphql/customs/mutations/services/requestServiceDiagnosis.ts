import type { KeystoneContext } from "@keystone-6/core/types";
import {
  validateDiagnosisInput,
  type DiagnosisInput,
} from "../../../../utils/services/diagnosisRequest";
import {
  notifyDiagnosisRequest,
  saveDiagnosisRequest,
} from "../../../../utils/services/diagnosisLead";

/**
 * Public diagnosis form of kadesh.com.mx/servicios. No session needed.
 *
 * Saves the request as a lead in Kadesh's own CRM (workspace "Servicios de desarrollo", source
 * "Página de servicios") and tells Marco by email and bell/WhatsApp. See `utils/services/README.md`.
 *
 * Anti-spam: a honeypot field (`website`, hidden in the form; if it comes filled the answer is a
 * fake success and nothing is saved) and a per-IP limit (`services_diagnosis_ip` in
 * `utils/security/constants.ts`). The answer never carries ids or internal data.
 */

const typeDefs = `
  input ServiceDiagnosisInput {
    name: String!
    business: String!
    "10 digits for Mexico, or + and the country code."
    whatsapp: String!
    email: String
    "custom_system | mobile_app | website | unsure"
    projectType: String!
    "What the person wants to solve."
    goal: String!
    "under_10k | 10k_30k | 30k_80k | over_80k | unsure"
    budget: String!
    "Honeypot: always empty for people."
    website: String
  }

  type ServiceDiagnosisFieldError {
    field: String!
    message: String!
  }

  type ServiceDiagnosisResult {
    success: Boolean!
    "INVALID | ERROR"
    code: String
    message: String!
    fieldErrors: [ServiceDiagnosisFieldError!]
  }
`;

const definition = `requestServiceDiagnosis(input: ServiceDiagnosisInput!): ServiceDiagnosisResult!`;

const SUCCESS_MESSAGE = "Listo, te escribo por WhatsApp en menos de 24 horas hábiles.";

const resolver = {
  requestServiceDiagnosis: async (
    _root: unknown,
    { input }: { input: DiagnosisInput & { website?: string | null } },
    context: KeystoneContext,
  ) => {
    if (input.website?.trim()) {
      return { success: true, code: null, message: SUCCESS_MESSAGE, fieldErrors: null };
    }

    const validation = validateDiagnosisInput(input);
    if (!validation.ok) {
      return {
        success: false,
        code: "INVALID",
        message: "Revisa los datos marcados.",
        fieldErrors: Object.entries(validation.errors).map(([field, message]) => ({ field, message })),
      };
    }

    try {
      const saved = await saveDiagnosisRequest(context, validation.value);
      void notifyDiagnosisRequest(context, validation.value, saved);
      return { success: true, code: null, message: SUCCESS_MESSAGE, fieldErrors: null };
    } catch (error) {
      console.error("[services] requestServiceDiagnosis failed:", error);
      return {
        success: false,
        code: "ERROR",
        message: "No pudimos enviar tu solicitud. Intenta de nuevo o escríbeme por WhatsApp.",
        fieldErrors: null,
      };
    }
  },
};

export default { typeDefs, definition, resolver };
