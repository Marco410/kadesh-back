import { isValidClabe } from "./paymentMethods";

/** The accounts a store may transfer to for one of its balances (top-ups or services). */
export type DepositAccount = { bank: string; holder: string; clabe: string };
export type DepositAccountInput = { bank?: string | null; holder?: string | null; clabe?: string | null };

/** The provider gives at least two per balance. */
export const DEPOSIT_ACCOUNTS_MIN = 2;
export const DEPOSIT_ACCOUNTS_MAX = 10;
const MAX_TEXT = 120;

/** What the JSON column holds, without anything incomplete. */
export function readDepositAccounts(value: unknown): DepositAccount[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const { bank, holder, clabe } = (item ?? {}) as Partial<Record<keyof DepositAccount, unknown>>;
    return typeof bank === "string" && typeof holder === "string" && typeof clabe === "string" && bank && holder && clabe ? [{ bank, holder, clabe }] : [];
  });
}

/**
 * The accounts typed for one balance: empty rows are dropped and each account is whole. None at all
 * is allowed (not typed yet). Returns the message for the admin when something is wrong.
 */
export function cleanDepositAccounts(input: DepositAccountInput[], label: string): { accounts: DepositAccount[] } | { error: string } {
  const accounts: DepositAccount[] = [];
  for (const [index, row] of input.entries()) {
    const bank = (row.bank ?? "").trim();
    const holder = (row.holder ?? "").trim();
    const clabe = (row.clabe ?? "").replace(/[\s-]/g, "");
    if (!bank && !holder && !clabe) continue;
    const name = `la cuenta ${index + 1} de ${label}`;
    if (!bank || !holder || !clabe) return { error: `Completa banco, beneficiario y CLABE de ${name}, o deja los tres vacíos.` };
    if (bank.length > MAX_TEXT || holder.length > MAX_TEXT) return { error: `El banco y el beneficiario de ${name} llevan hasta ${MAX_TEXT} caracteres.` };
    if (!isValidClabe(clabe)) return { error: `La CLABE de ${name} no es válida. Revisa sus 18 dígitos.` };
    if (accounts.some((account) => account.clabe === clabe)) return { error: `La CLABE de ${name} está repetida.` };
    accounts.push({ bank, holder, clabe });
  }
  if (accounts.length > 0 && accounts.length < DEPOSIT_ACCOUNTS_MIN) return { error: `Captura al menos ${DEPOSIT_ACCOUNTS_MIN} cuentas de ${label}.` };
  if (accounts.length > DEPOSIT_ACCOUNTS_MAX) return { error: `Puedes guardar hasta ${DEPOSIT_ACCOUNTS_MAX} cuentas de ${label}.` };
  return { accounts };
}
