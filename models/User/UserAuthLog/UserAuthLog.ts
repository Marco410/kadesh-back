import { list } from "@keystone-6/core";
import {
  text,
  integer,
  timestamp,
  relationship,
  checkbox,
  json,
  select,
} from "@keystone-6/core/fields";
import { userAuthLogAccess } from "./UserAuthLog.access";
import { USER_AUTH_LOG_SOURCE } from "./constants";

export default list({
  access: userAuthLogAccess,
  ui: {
    listView: {
      initialColumns: [
        "createdAt",
        "source",
        "step",
        "success",
        "emailMasked",
        "user",
        "message",
      ],
    },
  },
  fields: {
    user: relationship({
      ref: "User.authLogs",
      many: false,
      ui: { description: "Usuario afectado (vacío si falló antes de crear cuenta)" },
    }),
    source: select({
      type: "string",
      options: [
        { label: "registerUser", value: USER_AUTH_LOG_SOURCE.REGISTER_USER },
        { label: "customAuth", value: USER_AUTH_LOG_SOURCE.CUSTOM_AUTH },
        {
          label: "authenticateUserWithGoogle",
          value: USER_AUTH_LOG_SOURCE.GOOGLE_AUTH,
        },
        { label: "passwordReset", value: USER_AUTH_LOG_SOURCE.PASSWORD_RESET },
      ],
      ui: { description: "Mutación / flujo" },
    }),
    step: text({
      isIndexed: true,
      ui: { description: "Código de resultado (USER_AUTH_LOG_STEP)" },
    }),
    success: checkbox({
      defaultValue: false,
    }),
    message: text({
      ui: { displayMode: "textarea", description: "Mensaje o error (sin datos sensibles)" },
    }),
    emailMasked: text({
      ui: { description: "Email del intento (enmascarado)" },
    }),
    responseSnapshot: json({
      ui: { description: "Payload devuelto o metadatos (sin tokens)" },
    }),
    durationMs: integer({
      db: { isNullable: true },
      ui: { description: "Duración del intento en ms" },
    }),
    ip: text({
      db: { isNullable: true },
      isIndexed: true,
      ui: { description: "IP de la petición (ver CLIENT_IP_HEADER en utils/activity/requestMeta.ts)" },
    }),
    userAgent: text({
      db: { isNullable: true },
      ui: { description: "Navegador o cliente del intento" },
    }),
    createdAt: timestamp({
      defaultValue: { kind: "now" },
      ui: { description: "Momento del evento" },
    }),
  },
});
