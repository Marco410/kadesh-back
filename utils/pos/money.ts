import { POS_PAYMENT_METHOD, POS_QTY_SCALE, type PosPaymentMethod } from "../../models/Pos/constants";

/**
 * Money math of the POS. Everything is an integer:
 * - money in MXN cents;
 * - quantities in thousandths (`POS_QTY_SCALE`): 1 piece = 1000, 0.250 kg = 250;
 * - tax rates in basis points: 1600 = 16 %.
 *
 * Prices include taxes (what the shelf says is what the customer pays). The taxes inside a line
 * are worked out backwards: IEPS applies to the base, VAT to base + IEPS.
 */

export function lineGrossCents(unitPriceCents: number, quantityMilli: number): number {
  return Math.round((unitPriceCents * quantityMilli) / POS_QTY_SCALE);
}

/** Taxes contained in a tax-included amount. */
export function includedTaxCents(amountCents: number, vatBps: number, iepsBps: number): number {
  return splitIncludedTax(amountCents, vatBps, iepsBps).taxCents;
}

/**
 * The taxes inside a tax-included amount, apart: IEPS on the base, VAT on base + IEPS. The VAT is
 * what is left (`taxCents − iepsCents`), so the parts always add up to the amount.
 */
export function splitIncludedTax(amountCents: number, vatBps: number, iepsBps: number): { baseCents: number; iepsCents: number; vatCents: number; taxCents: number } {
  if (amountCents <= 0) return { baseCents: amountCents, iepsCents: 0, vatCents: 0, taxCents: 0 };
  const factor = (1 + iepsBps / 10_000) * (1 + vatBps / 10_000);
  const baseCents = Math.round(amountCents / factor);
  const taxCents = amountCents - baseCents;
  const iepsCents = Math.min(taxCents, Math.round((baseCents * iepsBps) / 10_000));
  return { baseCents, iepsCents, vatCents: taxCents - iepsCents, taxCents };
}

export type PricedLineInput = {
  unitPriceCents: number;
  quantityMilli: number;
  discountCents: number;
  vatBps: number;
  iepsBps: number;
};

export type PricedLine = {
  grossCents: number;
  discountCents: number;
  lineTotalCents: number;
  taxCents: number;
  /** The IEPS part of `taxCents`. */
  iepsCents: number;
};

export function priceLine(input: PricedLineInput): PricedLine {
  const grossCents = lineGrossCents(input.unitPriceCents, input.quantityMilli);
  const discountCents = Math.max(0, Math.min(grossCents, Math.round(input.discountCents || 0)));
  const lineTotalCents = grossCents - discountCents;
  const taxes = splitIncludedTax(lineTotalCents, input.vatBps, input.iepsBps);
  return { grossCents, discountCents, lineTotalCents, taxCents: taxes.taxCents, iepsCents: taxes.iepsCents };
}

export type SaleTotals = {
  subtotalCents: number;
  taxCents: number;
  discountCents: number;
  totalCents: number;
};

export function sumSale(lines: Array<Pick<PricedLine, "discountCents" | "lineTotalCents" | "taxCents">>): SaleTotals {
  let totalCents = 0;
  let taxCents = 0;
  let discountCents = 0;
  for (const line of lines) {
    totalCents += line.lineTotalCents;
    taxCents += line.taxCents;
    discountCents += line.discountCents;
  }
  return { subtotalCents: totalCents - taxCents, taxCents, discountCents, totalCents };
}

export type PaymentInput = { method: PosPaymentMethod; amountCents: number; reference?: string | null };
export type SettledPayment = PaymentInput & { changeCents: number };

/**
 * Checks that the payments cover the total and gives the change. Only cash can give change:
 * card and transfer must not go over what is left to pay. Returns null + a message when it
 * does not add up.
 */
export function settlePayments(
  totalCents: number,
  payments: PaymentInput[],
): { payments: SettledPayment[]; changeCents: number } | { error: string } {
  // Nothing to pay (a free reward, a 100 % discount): no payment rows, whatever the front sent
  // as long as it is zero.
  if (totalCents === 0 && payments.every((p) => p.amountCents === 0)) return { payments: [], changeCents: 0 };
  if (!payments.length) return { error: "Agrega al menos una forma de pago." };
  let nonCash = 0;
  let cash = 0;
  for (const p of payments) {
    if (!Number.isInteger(p.amountCents) || p.amountCents <= 0) return { error: "Cada pago debe ser mayor a cero." };
    if (p.method === POS_PAYMENT_METHOD.CASH) cash += p.amountCents;
    else nonCash += p.amountCents;
  }
  if (nonCash > totalCents) return { error: "Tarjeta, transferencia y fiado no pueden pasar del total." };
  const paid = cash + nonCash;
  if (paid < totalCents) return { error: "Falta dinero para cubrir el total." };
  const changeCents = paid - totalCents;
  if (changeCents > cash) return { error: "Solo el efectivo puede dar cambio." };

  // The change is recorded on the last cash payment.
  let pending = changeCents;
  const settled: SettledPayment[] = payments.map((p) => ({ ...p, changeCents: 0 }));
  for (let i = settled.length - 1; i >= 0 && pending > 0; i -= 1) {
    if (settled[i].method !== POS_PAYMENT_METHOD.CASH) continue;
    const take = Math.min(pending, settled[i].amountCents);
    settled[i].changeCents = take;
    pending -= take;
  }
  return { payments: settled, changeCents };
}

/** "$1,234.50" */
export function formatPosMoney(cents: number): string {
  return `$${(cents / 100).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
