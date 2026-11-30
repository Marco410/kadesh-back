import type { KeystoneContext } from "@keystone-6/core/types";
import { OPEN_CASE_STATUSES } from "../../../../models/Pet/Animal/Animal.outcome";
import { getSessionUserId } from "../../../../utils/access/tenant";

/**
 * Cuántos reportes de quien pide siguen abiertos (perdido, encontrado, rescatado, abandonado o en
 * adopción) según el registro más reciente de su bitácora. Un conteo en SQL: el inicio del perfil
 * (app y web) ya no baja hasta 100 reportes para contarlos en el cliente. Sin sesión, 0.
 */
const typeDefs = ``;

const definition = `
  "Reportes propios cuyo último estado es de caso abierto."
  myActiveReportsCount: Int!
`;

const resolver = {
  myActiveReportsCount: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const userId = getSessionUserId(context.session as any);
    if (!userId) return 0;
    const prisma = (context.sudo() as KeystoneContext & { prisma: any }).prisma;
    const rows = await prisma.$queryRaw`
      SELECT COUNT(*)::int AS count
      FROM "Animal" a
      JOIN LATERAL (
        SELECT l.status
        FROM "AnimalLog" l
        WHERE l."animal" = a.id
        ORDER BY l."date_status" DESC NULLS LAST, l."createdAt" DESC NULLS LAST
        LIMIT 1
      ) latest ON true
      WHERE a."user" = ${userId} AND latest.status = ANY(${OPEN_CASE_STATUSES})
    `;
    if (rows instanceof Error) throw rows;
    return Number((rows as Array<{ count: number }>)[0]?.count) || 0;
  },
};

export default { typeDefs, definition, resolver };
