import type { KeystoneContext } from "@keystone-6/core/types";
import { GraphQLError } from "graphql";
import { ACTIVITY_EVENT } from "../../../../models/ActivityEvent/constants";
import { isPlatformAdmin } from "../../../../utils/access/tenant";
import { logActivity } from "../../../../utils/activity/logActivity";
import { unwrap } from "../../../../utils/pos/errors";
import { cleanDepositAccounts, type DepositAccount, type DepositAccountInput } from "../../../../utils/pos/depositAccounts";
import { clearServiceAccountCache, DEFAULT_SERVICE_ACCOUNT } from "../../../../utils/pos/servicePayments";

/**
 * Where a store transfers to top up its two balances (recharges and services), from Negocios →
 * empresa → Kadesh POS. Platform admins only write them; the store reads them, with its bank
 * reference, in its POS (`posServiceSettings`). Each balance has a list: empty, or at
 * least two whole accounts.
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
    "Empty rows are ignored. None, or from 2 to 10."
    recharges: [AdminPosDepositAccountInput!]!
    services: [AdminPosDepositAccountInput!]!
  }
`;

const definition = `
  "Returns the id of the store's services account."
  adminSavePosDepositAccounts(input: AdminPosDepositAccountsInput!): ID!
`;

function fail(message: string, code = "BAD_USER_INPUT"): never {
  throw new GraphQLError(message, { extensions: { code } });
}

function accountsOf(input: DepositAccountInput[], label: string): DepositAccount[] {
  const result = cleanDepositAccounts(input, label);
  return "error" in result ? fail(result.error) : result.accounts;
}

const resolver = {
  adminSavePosDepositAccounts: async (
    _root: unknown,
    { input }: { input: { companyId: string; recharges: DepositAccountInput[]; services: DepositAccountInput[] } },
    context: KeystoneContext,
  ) => {
    if (!isPlatformAdmin(context.session as any)) fail("Solo un administrador de Kadesh cambia las cuentas para depositar.", "FORBIDDEN");
    const { companyId } = input;
    const recharges = accountsOf(input.recharges, "recargas");
    const services = accountsOf(input.services, "servicios");
    const prisma = context.sudo().prisma as any;
    const company = unwrap(await prisma.saasCompany.findUnique({ where: { id: companyId }, select: { name: true } })) as { name: string } | null;
    if (!company) fail("No encontramos la empresa.");

    const data = {
      rechargesDepositAccounts: recharges,
      servicesDepositAccounts: services,
      // The first of each, for fronts published before the lists.
      depositRechargesBank: recharges[0]?.bank ?? null,
      depositRechargesHolder: recharges[0]?.holder ?? null,
      depositRechargesClabe: recharges[0]?.clabe ?? null,
      depositServicesBank: services[0]?.bank ?? null,
      depositServicesHolder: services[0]?.holder ?? null,
      depositServicesClabe: services[0]?.clabe ?? null,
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
    const state = (accounts: DepositAccount[]) => (accounts.length ? `${accounts.length} (${accounts.map((a) => `termina en ${a.clabe.slice(-4)}`).join(", ")})` : "ninguna");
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
