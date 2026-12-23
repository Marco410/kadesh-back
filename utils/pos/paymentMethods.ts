import { POS_PAYMENT_METHOD } from "../../models/Pos/constants";
import { posRuleError, unwrap } from "./errors";

/**
 * Which payment methods the register offers, and where customers send transfers
 * (`PosBusinessSettings`, Configuración → Métodos de pago). A business that never opened that
 * screen has them all on. Fiado is not here: it depends on the customer's credit limit.
 */

export const PAYMENT_METHODS_SELECT = { payCash: true, payCard: true, payCardTerminal: true, payTransfer: true } as const;

export type PaymentMethodSettings = { payCash: boolean; payCard: boolean; payCardTerminal: boolean; payTransfer: boolean };

/** 18 digits, the last one a check digit (weights 3, 7, 1). */
export function isValidClabe(value: string): boolean {
  if (!/^\d{18}$/.test(value)) return false;
  const sum = [...value.slice(0, 17)].reduce((total, digit, i) => total + ((Number(digit) * [3, 7, 1][i % 3]) % 10), 0);
  return (10 - (sum % 10)) % 10 === Number(value[17]);
}

/** 15 or 16 digits that pass Luhn. */
export function isValidCardNumber(value: string): boolean {
  if (!/^\d{15,16}$/.test(value)) return false;
  const sum = [...value].reverse().reduce((total, digit, i) => {
    const n = Number(digit) * (i % 2 ? 2 : 1);
    return total + (n > 9 ? n - 9 : n);
  }, 0);
  return sum % 10 === 0;
}

/**
 * Refuses a payment with a method the business turned off. A payment of 0 passes (a sale fully
 * covered by a reward is saved as $0 in cash). `viaTerminal`: the card goes to the Mercado Pago
 * terminal, which is turned on and off apart from the card charged elsewhere.
 */
export function assertMethodsEnabled(
  settings: PaymentMethodSettings | null,
  payments: Array<{ method: string; amountCents: number }>,
  viaTerminal = false,
): void {
  if (!settings) return;
  const off: Record<string, string | false> = {
    [POS_PAYMENT_METHOD.CASH]: !settings.payCash && "efectivo",
    [POS_PAYMENT_METHOD.CARD]: viaTerminal ? !settings.payCardTerminal && "tarjeta en la terminal Mercado Pago" : !settings.payCard && "tarjeta en otra terminal",
    [POS_PAYMENT_METHOD.TRANSFER]: !settings.payTransfer && "transferencia",
  };
  for (const p of payments) {
    const label = p.amountCents > 0 && off[p.method];
    if (label) throw posRuleError(`El negocio no acepta ${label}. Recarga la caja para ver los métodos de pago actuales.`, "method_off");
  }
}

export async function readPaymentMethods(prisma: any, companyId: string): Promise<PaymentMethodSettings | null> {
  return unwrap(await prisma.posBusinessSettings.findUnique({ where: { key: companyId }, select: PAYMENT_METHODS_SELECT })) as PaymentMethodSettings | null;
}
