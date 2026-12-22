/**
 * Límites contra abuso (fase 6.5). Cada regla cuenta intentos por IP o por persona en una ventana.
 * Al pasarse, la mutación responde `RATE_LIMITED` con un mensaje para la persona, queda
 * `security.rate_limited` en Actividad y, si se repite o es de login, se avisa a los admins.
 *
 * Los admins de plataforma y la automatización de reportes (`PET_AUTOMATION_TOKEN`) no tienen límite.
 */

export type RateLimitScope = "ip" | "user";

export type RateLimitRule = {
  /** Llave estable (va en Actividad y en Seguridad). */
  key: string;
  /** Texto para Operaciones. */
  label: string;
  /** Campos raíz de mutación que cuentan. */
  fields: readonly string[];
  scope: RateLimitScope;
  limit: number;
  windowMs: number;
  /** Avisar a los admins desde la primera vez (p. ej. fuerza bruta en login). */
  alertAlways?: boolean;
  /**
   * Solo cuenta sin sesión. `createUser` también lo usan los admins de empresa para dar de alta a
   * su equipo; eso no es un registro.
   */
  anonymousOnly?: boolean;
};

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Login con contraseña: solo cuentan los intentos fallidos (ver `passwordLoginAudit.ts`). */
export const LOGIN_FAILED_RULES = {
  perIp: { key: "login_failed_ip", label: "Logins fallidos por IP", limit: 10, windowMs: 15 * MINUTE },
  perEmail: { key: "login_failed_email", label: "Logins fallidos por correo", limit: 5, windowMs: 15 * MINUTE },
} as const;

export const RATE_LIMIT_RULES: readonly RateLimitRule[] = [
  {
    key: "google_login_ip",
    label: "Logins con Google por IP",
    fields: ["authenticateUserWithGoogle"],
    scope: "ip",
    limit: 20,
    windowMs: 15 * MINUTE,
  },
  {
    key: "signup_ip",
    label: "Registros por IP",
    fields: ["createUser", "registerUser"],
    scope: "ip",
    limit: 5,
    windowMs: HOUR,
    anonymousOnly: true,
  },
  {
    // Cada intento manda un correo. Por correo hay otro tope (3 por hora) en passwordReset.ts.
    key: "password_reset_request_ip",
    label: "Enlaces para cambiar contraseña por IP",
    fields: ["requestPasswordReset"],
    scope: "ip",
    limit: 10,
    windowMs: HOUR,
  },
  {
    key: "password_reset_ip",
    label: "Cambios de contraseña con enlace por IP",
    fields: ["resetPassword"],
    scope: "ip",
    limit: 20,
    windowMs: HOUR,
  },
  {
    // Las contraseñas actuales equivocadas además se topan en 5 cada 15 min (passwordReset.ts).
    key: "password_change_user",
    label: "Cambios de contraseña desde el perfil por persona",
    fields: ["changeMyPassword"],
    scope: "user",
    limit: 10,
    windowMs: HOUR,
  },
  {
    key: "animal_report_user",
    label: "Reportes de animales por persona",
    fields: ["createAnimal", "createAnimalReport"],
    scope: "user",
    limit: 10,
    windowMs: HOUR,
  },
  {
    key: "animal_report_ip",
    label: "Reportes de animales por IP",
    fields: ["createAnimal", "createAnimalReport"],
    scope: "ip",
    limit: 20,
    windowMs: HOUR,
  },
  {
    // «Lo vi» se manda sin cuenta. Varias personas pueden compartir IP (datos móviles), por eso no es más bajo.
    key: "animal_sighting_ip",
    label: "Avistamientos («Lo vi») por IP",
    fields: ["reportAnimalSighting"],
    scope: "ip",
    limit: 10,
    windowMs: HOUR,
  },
  {
    key: "animal_sighting_ip_day",
    label: "Avistamientos («Lo vi») por IP al día",
    fields: ["reportAnimalSighting"],
    scope: "ip",
    limit: 30,
    windowMs: DAY,
  },
  {
    key: "pet_event_user",
    label: "Eventos publicados por persona",
    fields: ["submitPetEvent"],
    scope: "user",
    limit: 5,
    windowMs: DAY,
  },
  {
    key: "rescue_org_user",
    label: "Espacios de rescate activados por persona",
    fields: ["activateRescueOrganization"],
    scope: "user",
    limit: 3,
    windowMs: DAY,
  },
  {
    // Buscar por correo dice si la cuenta existe: tope contra quien quiera adivinar correos.
    key: "rescue_member_user",
    label: "Personas agregadas a espacios de rescate",
    fields: ["addRescueOrganizationMember"],
    scope: "user",
    limit: 30,
    windowMs: HOUR,
  },
  {
    key: "adoption_application_user",
    label: "Solicitudes de adopción por persona",
    fields: ["submitAdoptionApplication"],
    scope: "user",
    limit: 10,
    windowMs: DAY,
  },
  {
    key: "adoption_application_edit_user",
    label: "Ediciones de solicitudes de adopción por persona",
    fields: ["editAdoptionApplication"],
    scope: "user",
    limit: 20,
    windowMs: DAY,
  },
  {
    key: "pet_transfer_code_user",
    label: "Códigos de traspaso de mascotas generados",
    fields: ["createPetTransferCode"],
    scope: "user",
    limit: 20,
    windowMs: DAY,
  },
  {
    // Contra quien quiera adivinar códigos: ver y canjear cuentan juntos.
    key: "pet_transfer_redeem_user",
    label: "Intentos de canjear un código de traspaso",
    fields: ["previewPetTransferCode", "redeemPetTransferCode"],
    scope: "user",
    limit: 15,
    windowMs: HOUR,
    alertAlways: true,
  },
  {
    key: "paw_ranking_user",
    label: "Cambios de visibilidad en el ranking de huellitas por persona",
    fields: ["setPawRankingVisibility"],
    scope: "user",
    limit: 10,
    windowMs: HOUR,
  },
  {
    key: "comment_user",
    label: "Comentarios por persona",
    fields: ["createAnimalComment", "createPostComment"],
    scope: "user",
    limit: 30,
    windowMs: HOUR,
  },
  {
    key: "review_user",
    label: "Reseñas por persona",
    fields: ["createReview"],
    scope: "user",
    limit: 10,
    windowMs: DAY,
  },
  {
    key: "store_review_user",
    label: "Reseñas de productos por persona",
    fields: ["submitStoreProductReview", "deleteMyStoreProductReview"],
    scope: "user",
    limit: 20,
    windowMs: DAY,
  },
  {
    // «Dame una patita»: each attempt may open a Stripe PaymentIntent (card testing target).
    key: "donation_ip",
    label: "Donaciones («Dame una patita») por IP",
    fields: ["startDonation", "settleDonation"],
    scope: "ip",
    limit: 10,
    windowMs: HOUR,
  },
  {
    // Each attempt reserves stock and may open a Stripe PaymentIntent.
    key: "store_order_ip",
    label: "Pedidos de la tienda por IP",
    fields: ["placeStoreOrder"],
    scope: "ip",
    limit: 15,
    windowMs: HOUR,
  },
  {
    key: "store_order_actions_user",
    label: "Comprobantes, pagos y cancelaciones de pedidos por persona",
    fields: ["uploadStoreTransferProof", "resumeStoreOrderPayment", "cancelMyStoreOrder"],
    scope: "user",
    limit: 30,
    windowMs: HOUR,
  },
  {
    key: "store_address_user",
    label: "Direcciones de envío guardadas por persona",
    fields: ["saveMyStoreAddress", "deleteMyStoreAddress"],
    scope: "user",
    limit: 30,
    windowMs: HOUR,
  },
  {
    key: "store_wishlist_user",
    label: "Cambios en la lista de deseos por persona",
    fields: ["setStoreWishlist"],
    scope: "user",
    limit: 120,
    windowMs: HOUR,
  },
  {
    key: "contact_ip",
    label: "Mensajes de contacto por IP",
    fields: ["createContactForm", "createContactForms"],
    scope: "ip",
    limit: 5,
    windowMs: HOUR,
  },
  {
    // Public diagnosis form on kadesh.com.mx/servicios (each one creates a CRM lead and an email).
    key: "services_diagnosis_ip",
    label: "Solicitudes de diagnóstico (página de servicios) por IP",
    fields: ["requestServiceDiagnosis"],
    scope: "ip",
    limit: 5,
    windowMs: HOUR,
  },
  {
    key: "pet_place_ip",
    label: "Veterinarias registradas por IP",
    fields: ["createPetPlace"],
    scope: "ip",
    limit: 3,
    windowMs: DAY,
  },
];

export const RATE_LIMIT_RULE_LABELS: Record<string, string> = {
  ...Object.fromEntries(RATE_LIMIT_RULES.map((rule) => [rule.key, rule.label])),
  [LOGIN_FAILED_RULES.perIp.key]: LOGIN_FAILED_RULES.perIp.label,
  [LOGIN_FAILED_RULES.perEmail.key]: LOGIN_FAILED_RULES.perEmail.label,
};

/** Veces que la misma IP o persona se pasa de un límite en una hora antes de avisar a los admins. */
export const ALERT_AFTER_EXCEEDED = 3;
/** Entre dos avisos por la misma IP o persona. */
export const ALERT_COOLDOWN_MS = 30 * MINUTE;

export const RATE_LIMITED_CODE = "RATE_LIMITED";
export const IP_BLOCKED_CODE = "IP_BLOCKED";

export function rateLimitedMessage(retryAfterSec: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSec / 60));
  return `Hiciste demasiadas solicitudes. Intenta de nuevo en ${minutes} ${minutes === 1 ? "minuto" : "minutos"}.`;
}

export const IP_BLOCKED_MESSAGE =
  "Tu acceso a Kadesh está bloqueado. Escríbenos a contacto@kadesh.com.mx para revisarlo.";
