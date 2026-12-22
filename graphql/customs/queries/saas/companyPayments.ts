import type { KeystoneContext } from "@keystone-6/core/types";
import { denyOtherCompanyMessage, isCompanyAdmin, isPlatformAdmin, resolveAuthorizedCompanyId } from "../../../../utils/access/tenant";
import { GraphQLError } from "graphql";

/**
 * companyPayments: the last 12 charges of a Kadesh Negocios plan (paid, failed, refunded), for the
 * "Plan y pagos" block of the panel. Only the company administrator or the platform team.
 * One query of at most 12 rows, when that block opens. Kadesh POS charges are not tied to a
 * `SaasCompanySubscription`, so they never show here.
 */

const typeDefs = `
  type CompanyPayment {
    id: ID!
    amount: Float!
    status: String!
    createdAt: String!
    notes: String
    cardLast4: String
  }
`;

const definition = `
  companyPayments(companyId: ID): [CompanyPayment!]!
`;

const resolver = {
  companyPayments: async (_root: unknown, { companyId }: { companyId?: string | null }, context: KeystoneContext) => {
    const resolved = resolveAuthorizedCompanyId(context.session, companyId);
    if (!resolved) throw new GraphQLError(companyId ? denyOtherCompanyMessage() : "No se encontró un negocio asignado.");
    if (!isPlatformAdmin(context.session) && !isCompanyAdmin(context.session)) {
      throw new GraphQLError("Solo el administrador del negocio puede ver los pagos.");
    }
    const prisma = context.sudo().prisma as any;
    const rows = await prisma.saasPayment.findMany({
      where: { subscription: { companyId: resolved } },
      orderBy: { createdAt: "desc" },
      take: 12,
      select: { id: true, amount: true, status: true, createdAt: true, notes: true, paymentMethod: { select: { lastFourDigits: true } } },
    });
    if (rows instanceof Error) throw rows;
    return (rows as Array<Record<string, any>>).map((row) => ({
      id: row.id,
      amount: Number(row.amount ?? 0),
      status: row.status ?? "",
      createdAt: new Date(row.createdAt).toISOString(),
      // The Stripe reference stays for the team (admin and webhook); the customer sees the concept.
      notes: typeof row.notes === "string" ? row.notes.replace(/\s*\(Stripe [^)]*\)\s*$/, "") || null : null,
      cardLast4: row.paymentMethod?.lastFourDigits || null,
    }));
  },
};

export default { typeDefs, definition, resolver };
