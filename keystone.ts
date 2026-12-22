import "./env";
import lists from "./models/schema";
import { config } from "@keystone-6/core";
import { withAuth, session } from "./auth/auth";
import { sessionEndedNoticePlugin, withSessionGuards } from "./auth/sessionGuards";
import { impersonationReadOnlyPlugin } from "./auth/impersonation";
import { posRegisterDevicePlugin } from "./utils/pos/registerDevice";
import { appErrorsPlugin } from "./utils/activity/appErrorsPlugin";
import { rateLimitPlugin } from "./utils/security/rateLimitPlugin";
import { registerIpBlocklist } from "./utils/security/blockedIps";
import extendGraphqlSchema from "./graphql/extendedSchema";
import { isPlatformAdmin } from "./utils/access/tenant";
import registerWhatsAppWebhook from "./webhooks/whatsapp";
import registerClickUpWebhook from "./webhooks/clickup";
import registerMetaDataDeletionWebhook from "./webhooks/metaDataDeletion";
import registerStripeWebhook from "./webhooks/stripe";
import registerMercadoPagoRoutes from "./webhooks/mercadoPago";
import registerMetaCatalogFeed from "./feeds/metaCatalogFeed";
import { logPlatformWhatsappStatus } from "./utils/notifications/whatsapp";

// Setup environment variables
const path = require("path");
const dotenv = require("dotenv");

dotenv.config({ path: path.resolve(process.cwd(), "config", ".env.dev") });

const {
  S3_BUCKET_NAME: bucketName = "",
  S3_REGION: region = "auto",
  S3_ACCESS_KEY_ID: accessKeyId = "",
  S3_SECRET_ACCESS_KEY: secretAccessKey = "",
  S3_ENDPOINT: endpoint = "",
} = process.env;

const hasObjectStorage = !!(bucketName && accessKeyId && secretAccessKey);
const useDevPrefix = (process.env.ENVIROMENT ?? "").toUpperCase() === "DEV";
const prefix = (prod: string) => (useDevPrefix ? `dev/${prod}` : prod);

const s3Common = {
  kind: "s3" as const,
  bucketName,
  region: region || "auto",
  accessKeyId,
  secretAccessKey,
  ...(endpoint
    ? { endpoint, forcePathStyle: true }
    : {}),
  signed: { expiry: 3600 } as const,
};

const storage: Record<string, any> = {
  my_local_images: {
    kind: "local",
    type: "image",
    generateUrl: (path: string) =>
      `http://${process.env.DB_HOST}:3000/images${path}`,
    serverRoute: { path: "/images" },
    storagePath: "public/images",
  },
  ...(hasObjectStorage
    ? {
        s3_files: {
          ...s3Common,
          type: "image",
        },
        s3_categories: {
          ...s3Common,
          type: "image",
          pathPrefix: prefix("categories/"),
        },
        s3_posts: {
          ...s3Common,
          type: "image",
          pathPrefix: prefix("posts/"),
        },
        s3_profile: {
          ...s3Common,
          type: "image",
          pathPrefix: prefix("profiles/"),
        },
        s3_animals: {
          ...s3Common,
          type: "image",
          pathPrefix: prefix("animals/"),
        },
        s3_pets: {
          ...s3Common,
          type: "image",
          pathPrefix: prefix("pets/"),
        },
        s3_ads: {
          ...s3Common,
          type: "image",
          pathPrefix: prefix("ads/"),
        },
        s3_events: {
          ...s3Common,
          type: "image",
          pathPrefix: prefix("events/"),
        },
        s3_rescue: {
          ...s3Common,
          type: "image",
          pathPrefix: prefix("rescue/"),
        },
        s3_store: {
          ...s3Common,
          type: "image",
          pathPrefix: prefix("store/"),
        },
        s3_pos: {
          ...s3Common,
          type: "image",
          pathPrefix: prefix("pos/"),
        },
        s3_tech_files: {
          ...s3Common,
          type: "file",
          pathPrefix: prefix("tech-files/"),
        },
        s3_company_logo: {
          ...s3Common,
          type: "file",
          pathPrefix: prefix("company-logo/"),
        },
      }
    : {
        s3_files: {
          kind: "local",
          type: "image",
          serverRoute: { path: "/images" },
          storagePath: "public/images",
        },
        s3_categories: {
          kind: "local",
          type: "image",
          serverRoute: { path: "/images" },
          storagePath: "public/images",
        },
        s3_posts: {
          kind: "local",
          type: "image",
          serverRoute: { path: "/images" },
          storagePath: "public/images",
        },
        s3_profile: {
          kind: "local",
          type: "image",
          serverRoute: { path: "/images" },
          storagePath: "public/images",
        },
        s3_animals: {
          kind: "local",
          type: "image",
          serverRoute: { path: "/images" },
          storagePath: "public/images",
        },
        s3_pets: {
          kind: "local",
          type: "image",
          serverRoute: { path: "/images" },
          storagePath: "public/images",
        },
        s3_ads: {
          kind: "local",
          type: "image",
          serverRoute: { path: "/images" },
          storagePath: "public/images",
        },
        s3_events: {
          kind: "local",
          type: "image",
          serverRoute: { path: "/images" },
          storagePath: "public/images",
        },
        s3_rescue: {
          kind: "local",
          type: "image",
          serverRoute: { path: "/images" },
          storagePath: "public/images",
        },
        s3_store: {
          kind: "local",
          type: "image",
          serverRoute: { path: "/images" },
          storagePath: "public/images",
        },
        s3_pos: {
          kind: "local",
          type: "image",
          serverRoute: { path: "/images" },
          storagePath: "public/images",
        },
        s3_tech_files: {
          kind: "local",
          type: "file",
          serverRoute: { path: "/files" },
          storagePath: "public/files",
        },
        s3_company_logo: {
          kind: "local",
          type: "file",
          serverRoute: { path: "/images" },
          storagePath: "public/images",
        },
      }),
};

// withSessionGuards va por fuera de withAuth: revisa la sesión ya con sus datos (suspensión, versión, "entrar como").
export default withSessionGuards(withAuth(
  config({
    db: {
      provider: "postgresql",
      // Sin connection_limit, Prisma abre núcleos × 2 + 1 conexiones y en Railway cuenta los
      // núcleos del host (97 conexiones). Cada una le cuesta RAM a Postgres aunque esté inactiva.
      url: `postgres://${process.env.POSTGRES_USER}:${process.env.POSTGRES_PASSWORD}@${process.env.DB_HOST}:${process.env.DB_PORT}/${process.env.POSTGRES_DB}?connect_timeout=300&connection_limit=${Number(process.env.DB_CONNECTION_LIMIT) || 5}&pool_timeout=${Number(process.env.DB_POOL_TIMEOUT) || 20}`,
      prismaClientPath: "node_modules/.prisma/client",
    },
    ui: {
      isAccessAllowed: (context) => isPlatformAdmin(context.session),
    },
    server: {
      cors: true,
      maxFileSize: 200 * 1024 * 1024,
      port: Number(process.env.LOCAL_PORT) || 3001,
      extendExpressApp: (app, context) => {
        // IPs bloqueadas desde Operaciones → Seguridad: cortan antes de la sesión y de Apollo.
        registerIpBlocklist(app, context);
        // Dice en el log de arranque si los avisos a admins por WhatsApp pueden salir.
        logPlatformWhatsappStatus();
        registerWhatsAppWebhook(app, context);
        registerClickUpWebhook(app, context);
        registerMetaDataDeletionWebhook(app, context);
        registerStripeWebhook(app, context);
        // Kadesh POS: card terminals (Mercado Pago OAuth callback and order notifications).
        registerMercadoPagoRoutes(app, context);
        // Feed de la tienda de Kadesh Pet para el catálogo de Meta y URLs estables de sus fotos.
        registerMetaCatalogFeed(app, context);
      },
    },
    storage,
    graphql: {
      extendGraphqlSchema,
      // Default de body-parser es 100kb — insuficiente para el .txt de historial de WhatsApp
      // mandado como variable de la mutación importWhatsAppChatExport.
      bodyParser: { limit: "15mb" },
      apolloConfig: {
        // Never send the server's stack to the browser, whatever NODE_ENV says.
        includeStacktraceInErrorResponses: false,
        plugins: [
          // Con un token de "entrar como" no pasa ninguna mutación (solo lectura).
          impersonationReadOnlyPlugin,
          // Un equipo de caja (Kadesh POS) solo corre operaciones del POS: nada de la cuenta.
          posRegisterDevicePlugin,
          // Token que ya no vale (sesiones cerradas, suspensión, vencido): se avisa al front.
          sessionEndedNoticePlugin,
          // Errores que ve alguien con sesión: quedan en Actividad → Errores (sin variables).
          appErrorsPlugin,
          // Límites contra abuso (registros, reportes, comentarios, reseñas, contacto…).
          rateLimitPlugin,
          {
            async requestDidStart() {
              return {
                async didEncounterErrors(requestContext: {
                  errors?: readonly { message: string; extensions?: unknown }[];
                }) {
                  for (const error of requestContext.errors ?? []) {
                    console.error(
                      "[graphql] validación",
                      error.message,
                      error.extensions ?? "",
                    );
                  }
                },
              };
            },
          },
        ],
      },
    },
    lists,
    session,
  }),
));
