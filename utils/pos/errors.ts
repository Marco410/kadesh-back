import type { KeystoneContext } from "@keystone-6/core/types";
import { GraphQLError } from "graphql";
import { POS_RULE_ERROR_CODE } from "../../models/Pos/constants";

/**
 * A rule said no (no stock, wrong PIN, paused register…). The message is shown as-is in the
 * register, so it is written for the cashier, in Spanish. `appErrorsPlugin` does not log it.
 * `details` go in `extensions` for the register to act on (e.g. the current prices).
 */
export function posRuleError(message: string, reason?: string, details?: Record<string, unknown>): GraphQLError {
  return new GraphQLError(message, { extensions: { ...details, code: POS_RULE_ERROR_CODE, reason: reason ?? null } });
}

/** Prisma without access control. Every POS resolver scopes its own `where` by company. */
export function posPrisma(context: KeystoneContext): any {
  return (context.sudo() as KeystoneContext & { prisma: any }).prisma;
}

/** Keystone's prisma returns errors as values instead of throwing them. */
export function unwrap<T>(value: T | Error): T {
  if (value instanceof Error) throw value;
  return value;
}
