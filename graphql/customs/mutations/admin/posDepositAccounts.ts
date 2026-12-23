import type { KeystoneContext } from "@keystone-6/core/types";
import { GraphQLError } from "graphql";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import { isPlatformAdmin } from "../../../../utils/access/tenant";
import { logActivity } from "../../../../utils/activity/logActivity";
import { unwrap } from "../../../../utils/pos/errors";
import { isValidClabe } from "../../../../utils/pos/paymentMethods";
import { clearServiceAccountCache, DEFAULT_SERVICE_ACCOUNT } from "../../../../utils/pos/servicePayments";

/**
 * Where a store transfers to top up its two balances (recharges and services), from Negocios →
 * empresa → Kadesh POS. Platform admins only write them; the store reads them, with its bank
 * reference, in its POS (`posServiceSettings`). Each account is saved whole or empty.
 */

const typeDefs = `
  input AdminPosDepositAccountInput {
    bank: String
    holder: String
    "18 digits; spaces are ignored."
    clabe: String
  }

  input AdminPosDepositAccountsInput {
    companyId: ID!
    recharges: AdminPosDepositAccountInput!
    services: AdminPosDepositAccountInput!
  }
`;

const definition = `
  "Returns the id of the store's services account."
  adminSavePosDepositAccounts(input: AdminPosDepositAccountsInput!): ID!
`;

const MAX_TEXT = 120;

type AccountInput = { bank?: string | null; holder?: string | null; clabe?: string | null };
type Account = { bank: string | null; holder: string | null; clabe: string | null };

function fail(message: string, code = "BAD_USER_INPUT"): never {
  throw new GraphQLError(message, { extensions: { code } });
}

function cleanAccount(input: AccountInput, label: string): Account {
  const bank = (input.bank ?? "").trim();
  const holder = (input.holder ?? "").trim();
  const clabe = (input.clabe ?? "").replace(/[\s-]/g, "");
  if (!bank && !holder && !clabe) return { bank: null, holder: null, clabe: null };
  if (!bank || !holder || !clabe) fail(`Completa banco, beneficiario y CLABE de la cuenta de ${label}, o deja los tres vacíos.`);
  if (bank.length > MAX_TEXT || holder.length > MAX_TEXT) fail(`El banco y el beneficiario llevan hasta ${MAX_TEXT} caracteres.`);
  if (!isValidClabe(clabe)) fail(`La CLABE de ${label} no es válida. Revisa sus 18 dígitos.`);
  return { bank, holder, clabe };
}

const resolver = {
  adminSavePosDepositAccounts: async (
    _root: unknown,
    { input }: { input: { companyId: string; recharges: AccountInput; services: AccountInput } },
    context: KeystoneContext,
  ) => {
    if (!isPlatformAdmin(context.session as any)) fail("Solo un administrador de Kadesh cambia las cuentas para depositar.", "FORBIDDEN");
    const { companyId } = input;
    const recharges = cleanAccount(input.recharges, "recargas");
    const services = cleanAccount(input.services, "servicios");
    const prisma = context.sudo().prisma as any;
    const company = unwrap(await prisma.saasCompany.findUnique({ where: { id: companyId }, select: { name: true } })) as { name: string } | null;
    if (!company) fail("No encontramos la empresa.");

    const data = {
      depositRechargesBank: recharges.bank,
      depositRechargesHolder: recharges.holder,
      depositRechargesClabe: recharges.clabe,
      depositServicesBank: services.bank,
      depositServicesHolder: services.holder,
      depositServicesClabe: services.clabe,
    };
    let row: { id: string };
    try {
      row = unwrap(
        await prisma.posServiceAccount.upsert({
          where: { key: companyId },
          create: { key: companyId, company: { connect: { id: companyId } }, ...DEFAULT_SERVICE_ACCOUNT, ...data },
          update: data,
          select: { id: true },
        }),
      );
    } catch (error) {
      // Prisma errors can echo the arguments: keep the accounts out of the log.
      console.error("[adminSavePosDepositAccounts] could not save", { companyId, code: (error as any)?.code ?? null });
      fail("No se pudo guardar. Intenta de nuevo.", "INTERNAL_SERVER_ERROR");
    }
    clearServiceAccountCache(companyId);
    const state = (account: Account) => (account.clabe ? `termina en ${account.clabe.slice(-4)}` : "vacía");
    void logActivity(context, {
      type: ACTIVITY_EVENT.ADMIN_POS_SERVICE_ACCOUNT_CHANGED,
      companyId,
      entityType: "PosServiceAccount",
      entityId: row.id,
      summary: `Cuentas para depositar de ${company.name}: recargas ${state(recharges)}, servicios ${state(services)}`,
    });
    return row.id;
  },
};

export default { typeDefs, definition, resolver };
