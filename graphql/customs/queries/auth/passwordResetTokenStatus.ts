import type { KeystoneContext } from "@keystone-6/core/types";
import { checkPasswordResetToken } from "../../../../utils/auth/passwordReset";

/**
 * The reset page asks this once when it opens, so a used or expired link says so before the
 * person types a new password. `valid` | `expired` | `invalid`. One user lookup, no session.
 */
const typeDefs = ``;

const definition = `
  passwordResetTokenStatus(token: String!): String!
`;

const resolver = {
  passwordResetTokenStatus: async (
    _root: unknown,
    { token }: { token: string },
    context: KeystoneContext,
  ): Promise<string> => (await checkPasswordResetToken(context, String(token ?? ""))).status,
};

export default { typeDefs, definition, resolver };
