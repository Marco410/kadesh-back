import type { KeystoneContext } from "@keystone-6/core/types";
import { GraphQLError } from "graphql";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import { isPlatformAdmin } from "../../../../utils/access/tenant";
import { logActivity } from "../../../../utils/activity/logActivity";
import { encrypt } from "../../../../utils/helpers/encryption";
import { unwrap } from "../../../../utils/pos/errors";
import { clearServiceAccountCache, DEFAULT_SERVICE_ACCOUNT } from "../../../../utils/pos/servicePayments";
import { notifyServicesActivated } from "../../../../utils/pos/serviceRequest";

/**
 * A store's services account with Red Nacional de Pagos, from Negocios → empresa → Kadesh POS.
 * Platform admins only: businesses never see or change it.
 *
 * RNP registers each store: Kadesh sends the store's data and the commission assigned to it, and
 * RNP answers with the store's reference and its own API key. This saves the three of them and
 * turns the service on or off. The API key is encrypted before it is written and is never
 * returned, logged or put in an error: the answer only says whether there is one, its last four
 * characters and when it was set.
 */

const typeDefs = `
  "A store's services account as Kadesh's team sees it. Never carries the API key."
  type AdminPosServiceAccount {
    id: ID!
    isActive: Boolean!
    storeReference: String
    rechargeCommissionBps: Int!
    billFeeCents: Int!
    hasApiKey: Boolean!
    apiKeyLast4: String
    apiKeySetAt: String
    updatedAt: String
  }

  input AdminPosServiceAccountInput {
    companyId: ID!
    isActive: Boolean!
    "The reference RNP gave the store. Empty while it is not registered."
    storeReference: String
    "Commission RNP pays the store on top-ups, in basis points (500 = 5 %)."
    rechargeCommissionBps: Int!
    "A new API key from RNP. Leave it out to keep the stored one."
    apiKey: String
    "Removes the stored API key (the store stops selling with RNP)."
    removeApiKey: Boolean
  }

  type Mutation {
    adminSavePosServiceAccount(input: AdminPosServiceAccountInput!): AdminPosServiceAccount!
  }
`;

const definition = `
  adminSavePosServiceAccount(input: AdminPosServiceAccountInput!): AdminPosServiceAccount!
`;

const MAX_REFERENCE = 64;
const MAX_COMMISSION_BPS = 699;
const API_KEY_MIN = 8;
const API_KEY_MAX = 512;

type Input = {
  companyId: string;
  isActive: boolean;
  storeReference?: string | null;
  rechargeCommissionBps: number;
  apiKey?: string | null;
  removeApiKey?: boolean | null;
};

const SELECT = {
  id: true,
  isActive: true,
  storeReference: true,
  rechargeCommissionBps: true,
  billFeeCents: true,
  apiKeyLast4: true,
  apiKeySetAt: true,
  updatedAt: true,
} as const;

type Row = {
  id: string;
  isActive: boolean;
  storeReference: string | null;
  rechargeCommissionBps: number;
  billFeeCents: number;
  apiKeyLast4: string | null;
  apiKeySetAt: Date | null;
  updatedAt: Date | null;
};

function fail(message: string, code = "BAD_USER_INPUT"): never {
  throw new GraphQLError(message, { extensions: { code } });
}

function view(row: Row) {
  return {
    id: row.id,
    isActive: row.isActive,
    storeReference: row.storeReference?.trim() || null,
    rechargeCommissionBps: row.rechargeCommissionBps,
    billFeeCents: row.billFeeCents,
    hasApiKey: !!row.apiKeyLast4,
    apiKeyLast4: row.apiKeyLast4,
    apiKeySetAt: row.apiKeySetAt?.toISOString() ?? null,
    updatedAt: row.updatedAt?.toISOString() ?? null,
  };
}

const resolver = {
  adminSavePosServiceAccount: async (_root: unknown, { input }: { input: Input }, context: KeystoneContext) => {
    if (!isPlatformAdmin(context.session as any)) fail("Solo un administrador de Kadesh configura los servicios de una tienda.", "FORBIDDEN");
    const prisma = context.sudo().prisma as any;
    const companyId = input.companyId;
    const company = await prisma.saasCompany.findUnique({ where: { id: companyId }, select: { id: true, name: true } });
    if (!company) fail("No encontramos la empresa.");

    const reference = (input.storeReference ?? "").trim();
    if (reference.length > MAX_REFERENCE) fail(`La referencia tiene más de ${MAX_REFERENCE} caracteres.`);
    const bps = input.rechargeCommissionBps;
    if (!Number.isInteger(bps) || bps < 0 || bps > MAX_COMMISSION_BPS) fail("La comisión va de 0 a 6.99 %.");
    const newKey = (input.apiKey ?? "").trim();
    if (newKey && (newKey.length < API_KEY_MIN || newKey.length > API_KEY_MAX || /\s/.test(newKey))) {
      fail("La API Key no parece válida: revisa que esté completa y sin espacios.");
    }
    if (newKey && input.removeApiKey) fail("Escribe una API Key nueva o quítala, no las dos cosas.");

    const current = (await prisma.posServiceAccount.findUnique({
      where: { key: companyId },
      select: { ...SELECT, apiKeyEnc: true, activatedAt: true },
    })) as (Row & { apiKeyEnc: string | null; activatedAt: Date | null }) | null;
    const currentReference = current?.storeReference?.trim() || "";
    const keepsKey = !!current?.apiKeyEnc && !input.removeApiKey;
    const willHaveKey = !!newKey || keepsKey;

    // The reference and the key come together from RNP: one without the other cannot sell.
    if (reference && !willHaveKey) fail("Falta la API Key que RNP dio para esta tienda.");
    if (!reference && willHaveKey) fail("Falta la referencia que RNP dio para esta tienda.");
    if (reference && currentReference && reference !== currentReference && !newKey) {
      fail("Cambiaste la referencia: escribe también la API Key que RNP dio con ella.");
    }

    let apiKeyData: Record<string, unknown> = {};
    if (newKey) {
      let apiKeyEnc: string;
      try {
        apiKeyEnc = encrypt(newKey);
      } catch {
        console.error("[adminSavePosServiceAccount] encryption is not configured (AI_ENCRYPTION_KEY)");
        fail("El servidor no puede cifrar la API Key. Revisa AI_ENCRYPTION_KEY.", "INTERNAL_SERVER_ERROR");
      }
      apiKeyData = { apiKeyEnc, apiKeyLast4: newKey.slice(-4), apiKeySetAt: new Date() };
    } else if (input.removeApiKey) {
      apiKeyData = { apiKeyEnc: null, apiKeyLast4: null, apiKeySetAt: null };
    }

    const data = {
      isActive: input.isActive,
      storeReference: reference, // the column is not nullable: empty = not registered
      rechargeCommissionBps: bps,
      ...apiKeyData,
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
      // Prisma errors can echo the arguments: never let the key reach a log or the answer.
      console.error("[adminSavePosServiceAccount] could not save", { companyId, code: (error as any)?.code ?? null });
      fail("No se pudo guardar. Intenta de nuevo.", "INTERNAL_SERVER_ERROR");
    }
    clearServiceAccountCache(companyId);
    // Already activated, and only now it can charge (its key arrived or the pause ended): tell the store.
    const couldCharge = !!current?.isActive && !!current.apiKeyEnc;
    if (current?.activatedAt && !couldCharge && input.isActive && willHaveKey) void notifyServicesActivated(context, companyId);

    const changes: string[] = [];
    if (!current || current.isActive !== input.isActive) changes.push(input.isActive ? "prendió servicios" : "apagó servicios");
    if (reference !== currentReference) changes.push(reference ? "cambió la referencia" : "quitó la referencia");
    if (newKey) changes.push(current?.apiKeyEnc ? "cambió la API Key" : "capturó la API Key");
    else if (input.removeApiKey && current?.apiKeyEnc) changes.push("quitó la API Key");
    if ((current?.rechargeCommissionBps ?? DEFAULT_SERVICE_ACCOUNT.rechargeCommissionBps) !== bps) {
      changes.push(`comisión ${(bps / 100).toFixed(2)} %`);
    }
    if (changes.length) {
      void logActivity(context, {
        type: ACTIVITY_EVENT.ADMIN_POS_SERVICE_ACCOUNT_CHANGED,
        companyId,
        entityType: "PosServiceAccount",
        entityId: row.id,
        summary: `Servicios y recargas de ${company.name}: ${changes.join(", ")}`,
        // Never the key: only whether it changed and its last four characters.
        metadata: {
          isActive: input.isActive,
          storeReference: reference || null,
          rechargeCommissionBps: bps,
          apiKeyChanged: !!newKey,
          apiKeyRemoved: !!input.removeApiKey && !!current?.apiKeyEnc,
          apiKeyLast4: row.apiKeyLast4,
        },
      });
    }
    return view(row);
  },
};

export default { typeDefs, definition, resolver };
