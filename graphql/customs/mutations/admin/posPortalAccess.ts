import type { KeystoneContext } from "@keystone-6/core/types";
import { GraphQLError } from "graphql";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import { isPlatformAdmin } from "../../../../utils/access/tenant";
import { logActivity } from "../../../../utils/activity/logActivity";
import { decrypt, encrypt } from "../../../../utils/helpers/encryption";
import { unwrap } from "../../../../utils/pos/errors";
import { clearServiceAccountCache, DEFAULT_SERVICE_ACCOUNT } from "../../../../utils/pos/servicePayments";
import { notifyServicesActivated } from "../../../../utils/pos/serviceRequest";

/**
 * A store's sign-in to the top-ups portal, from Negocios → empresa → Kadesh POS. Platform admins
 * only: it is Kadesh's own record and no POS query returns it.
 *
 * The portal gives a username, a password and a bank reference when the point of sale is created.
 * The password is encrypted before it is written. Saving never returns it; reading it back is a
 * separate mutation, one store at a time, so that every view leaves a trace. The password is never
 * logged or put in an error.
 *
 * The three values together activate services and top-ups in the store's POS (`activatedAt`);
 * removing any of them locks it again. Activating tells the store in its POS bell. `adminStartPosServiceReview` tells the store that its
 * request is being worked on.
 */

const typeDefs = `
  "A store's sign-in to the top-ups portal, without its password."
  type AdminPosPortalAccess {
    id: ID!
    portalUsername: String
    portalBankReference: String
    portalPasswordSetAt: String
    reviewStartedAt: String
    "Services are unlocked in the store's POS since then. Null = locked."
    activatedAt: String
  }

  input AdminPosPortalAccessInput {
    companyId: ID!
    username: String
    "Concept or bank reference for the store's deposits, as the portal gave it."
    bankReference: String
    "A new password. Leave it out to keep the stored one."
    password: String
    "Removes the stored password."
    removePassword: Boolean
  }

  type Mutation {
    adminSavePosPortalAccess(input: AdminPosPortalAccessInput!): AdminPosPortalAccess!
    adminRevealPosPortalPassword(companyId: ID!): String!
    adminStartPosServiceReview(companyId: ID!): AdminPosPortalAccess!
  }
`;

const definition = `
  adminSavePosPortalAccess(input: AdminPosPortalAccessInput!): AdminPosPortalAccess!
  adminRevealPosPortalPassword(companyId: ID!): String!
  "Marks the store's request as being worked on."
  adminStartPosServiceReview(companyId: ID!): AdminPosPortalAccess!
`;

const MAX_USERNAME = 120;
const MAX_REFERENCE = 64;
const MAX_PASSWORD = 200;

type Input = {
  companyId: string;
  username?: string | null;
  bankReference?: string | null;
  password?: string | null;
  removePassword?: boolean | null;
};

type Row = {
  id: string;
  portalUsername: string | null;
  portalBankReference: string | null;
  portalPasswordSetAt: Date | null;
  reviewStartedAt: Date | null;
  activatedAt: Date | null;
};

const SELECT = {
  id: true,
  portalUsername: true,
  portalBankReference: true,
  portalPasswordSetAt: true,
  reviewStartedAt: true,
  activatedAt: true,
} as const;

function view(row: Row) {
  return {
    id: row.id,
    portalUsername: row.portalUsername,
    portalBankReference: row.portalBankReference,
    portalPasswordSetAt: row.portalPasswordSetAt?.toISOString() ?? null,
    reviewStartedAt: row.reviewStartedAt?.toISOString() ?? null,
    activatedAt: row.activatedAt?.toISOString() ?? null,
  };
}

function fail(message: string, code = "BAD_USER_INPUT"): never {
  throw new GraphQLError(message, { extensions: { code } });
}

function requirePlatformAdmin(context: KeystoneContext): void {
  if (!isPlatformAdmin(context.session as any)) {
    fail("Solo un administrador de Kadesh puede ver o cambiar el acceso al portal de recargas.", "FORBIDDEN");
  }
}

const resolver = {
  adminSavePosPortalAccess: async (_root: unknown, { input }: { input: Input }, context: KeystoneContext) => {
    requirePlatformAdmin(context);
    const prisma = context.sudo().prisma as any;
    const { companyId } = input;

    const username = (input.username ?? "").trim();
    if (username.length > MAX_USERNAME) fail(`El usuario tiene más de ${MAX_USERNAME} caracteres.`);
    const bankReference = (input.bankReference ?? "").trim();
    if (bankReference.length > MAX_REFERENCE) fail(`La referencia bancaria tiene más de ${MAX_REFERENCE} caracteres.`);
    // Copying from the portal often drags a space or a line break along.
    const password = (input.password ?? "").trim();
    if (password.length > MAX_PASSWORD) fail(`La contraseña tiene más de ${MAX_PASSWORD} caracteres.`);
    if (password && input.removePassword) fail("Escribe una contraseña nueva o quítala, no las dos cosas.");

    const company = await prisma.saasCompany.findUnique({ where: { id: companyId }, select: { id: true, name: true } });
    if (!company) fail("No encontramos la empresa.");
    const current = unwrap(await prisma.posServiceAccount.findUnique({ where: { key: companyId }, select: SELECT })) as Row | null;

    let passwordData: Record<string, unknown> = {};
    if (password) {
      let portalPasswordEnc: string;
      try {
        portalPasswordEnc = encrypt(password);
      } catch {
        console.error("[adminSavePosPortalAccess] encryption is not configured (AI_ENCRYPTION_KEY)");
        fail("El servidor no puede cifrar la contraseña. Revisa AI_ENCRYPTION_KEY.", "INTERNAL_SERVER_ERROR");
      }
      passwordData = { portalPasswordEnc, portalPasswordSetAt: new Date() };
    } else if (input.removePassword) {
      passwordData = { portalPasswordEnc: null, portalPasswordSetAt: null };
    }

    const hasPassword = !!password || (!!current?.portalPasswordSetAt && !input.removePassword);
    const complete = !!username && !!bankReference && hasPassword;
    const activates = complete && !current?.activatedAt;
    const locks = !complete && !!current?.activatedAt;
    const data = {
      portalUsername: username || null,
      portalBankReference: bankReference || null,
      ...passwordData,
      ...(current?.reviewStartedAt ? {} : { reviewStartedAt: new Date() }),
      // Activating also undoes an old pause: the store has to see it on.
      ...(activates ? { activatedAt: new Date(), isActive: true } : {}),
      ...(locks ? { activatedAt: null } : {}),
    };
    let row: Row;
    try {
      // Keystone's client returns Prisma errors instead of throwing them.
      row = unwrap(
        await prisma.posServiceAccount.upsert({
          where: { key: companyId },
          create: { key: companyId, company: { connect: { id: companyId } }, ...DEFAULT_SERVICE_ACCOUNT, ...data },
          update: data,
          select: SELECT,
        }),
      );
    } catch (error) {
      // Prisma errors can echo the arguments: keep them out of the log and the answer.
      console.error("[adminSavePosPortalAccess] could not save", { companyId, code: (error as any)?.code ?? null });
      fail("No se pudo guardar. Intenta de nuevo.", "INTERNAL_SERVER_ERROR");
    }

    clearServiceAccountCache(companyId);
    if (activates) void notifyServicesActivated(context, companyId);

    const changes: string[] = [];
    if (activates) changes.push("activó servicios y recargas");
    if (locks) changes.push("bloqueó servicios y recargas");
    if (username !== (current?.portalUsername ?? "")) changes.push(username ? "cambió el usuario" : "quitó el usuario");
    if (password) changes.push(current?.portalPasswordSetAt ? "cambió la contraseña" : "guardó la contraseña");
    else if (input.removePassword && current?.portalPasswordSetAt) changes.push("quitó la contraseña");
    if (bankReference !== (current?.portalBankReference ?? "")) {
      changes.push(bankReference ? "cambió la referencia bancaria" : "quitó la referencia bancaria");
    }
    if (changes.length) {
      void logActivity(context, {
        type: ACTIVITY_EVENT.ADMIN_POS_PORTAL_ACCESS_CHANGED,
        companyId,
        entityType: "PosServiceAccount",
        entityId: row.id,
        // What changed, never the values.
        summary: `Acceso al portal de recargas de ${company.name}: ${changes.join(", ")}`,
      });
    }

    return view(row);
  },

  adminStartPosServiceReview: async (_root: unknown, { companyId }: { companyId: string }, context: KeystoneContext) => {
    requirePlatformAdmin(context);
    const prisma = context.sudo().prisma as any;
    // Only an open request moves forward: a second click or an activated store changes nothing.
    const { count } = unwrap(
      await prisma.posServiceAccount.updateMany({
        where: { key: companyId, requestedAt: { not: null }, reviewStartedAt: null, activatedAt: null },
        data: { reviewStartedAt: new Date() },
      }),
    ) as { count: number };
    const row = unwrap(
      await prisma.posServiceAccount.findUnique({ where: { key: companyId }, select: { ...SELECT, company: { select: { name: true } } } }),
    ) as (Row & { company: { name: string } | null }) | null;
    if (!row) fail("Esta empresa no ha enviado su solicitud.");
    if (count) {
      void logActivity(context, {
        type: ACTIVITY_EVENT.ADMIN_POS_PORTAL_ACCESS_CHANGED,
        companyId,
        entityType: "PosServiceAccount",
        entityId: row.id,
        summary: `Puso en trámite servicios y recargas de ${row.company?.name ?? "una tienda"}`,
      });
    }
    return view(row);
  },

  adminRevealPosPortalPassword: async (_root: unknown, { companyId }: { companyId: string }, context: KeystoneContext) => {
    requirePlatformAdmin(context);
    const prisma = context.sudo().prisma as any;
    const row = unwrap(
      await prisma.posServiceAccount.findUnique({
      where: { key: companyId },
      select: { id: true, portalPasswordEnc: true, company: { select: { name: true } } },
    }),
    ) as { id: string; portalPasswordEnc: string | null; company: { name: string } | null } | null;
    if (!row?.portalPasswordEnc) fail("Esta tienda no tiene contraseña guardada.");

    let password: string;
    try {
      password = decrypt(row.portalPasswordEnc);
    } catch {
      console.error("[adminRevealPosPortalPassword] the stored password cannot be decrypted", { companyId });
      fail("No se pudo leer la contraseña guardada. Captúrala de nuevo.", "INTERNAL_SERVER_ERROR");
    }
    void logActivity(context, {
      type: ACTIVITY_EVENT.ADMIN_POS_PORTAL_PASSWORD_VIEWED,
      companyId,
      entityType: "PosServiceAccount",
      entityId: row.id,
      summary: `Vio la contraseña del portal de recargas de ${row.company?.name ?? "una tienda"}`,
    });
    return password;
  },
};

export default { typeDefs, definition, resolver };
