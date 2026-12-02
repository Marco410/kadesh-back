import type { KeystoneContext } from "@keystone-6/core/types";
import { getSessionUserId } from "../../../../utils/access/tenant";

/**
 * Perfil → Contraseña asks this once to choose between «Cambiar contraseña» (current + new) and
 * «Crear contraseña» by emailed link (accounts made by a vet or with Google have none).
 * `false` without a session. One row read, only the `password` column.
 */
const typeDefs = ``;

const definition = `
  myAccountHasPassword: Boolean!
`;

const resolver = {
  myAccountHasPassword: async (_root: unknown, _args: unknown, context: KeystoneContext): Promise<boolean> => {
    const userId = getSessionUserId(context.session as any);
    if (!userId) return false;
    const user = await context.prisma.user.findUnique({ where: { id: userId }, select: { password: true } });
    if (!user || user instanceof Error) return false;
    return Boolean(user.password);
  },
};

export default { typeDefs, definition, resolver };
