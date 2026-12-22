import { posRuleError } from "./errors";

/** The money of a return, apart from the database (tested in utils/cardPayments/core.test.ts). */

export type ReturnLineInput = { itemId: string; quantityMilli: number; restock: boolean };

export type SaleItemRow = { id: string; name: string; variantId: string | null; quantityMilli: number; returnedMilli: number; lineTotalCents: number; unitCostCents: number };

/**
 * Money of each returned line: its share of what the line charged (discounts included). The last
 * pieces of a line take what is left, so a line returned in parts adds up to its total.
 */
export function returnAmounts(items: SaleItemRow[], lines: ReturnLineInput[]): Array<{ item: SaleItemRow; line: ReturnLineInput; amountCents: number }> {
  const byId = new Map(items.map((i) => [i.id, i]));
  const seen = new Set<string>();
  return lines.map((line) => {
    const item = byId.get(line.itemId);
    if (!item) throw posRuleError("Ese producto no es de esta venta.", "bad_item");
    if (seen.has(line.itemId)) throw posRuleError("Un producto aparece dos veces en la devolución.", "dup_item");
    seen.add(line.itemId);
    if (!Number.isInteger(line.quantityMilli) || line.quantityMilli <= 0) throw posRuleError("Cantidad a devolver no válida.", "bad_quantity");
    const left = item.quantityMilli - item.returnedMilli;
    if (line.quantityMilli > left) throw posRuleError(`De «${item.name}» quedan ${left / 1000} por devolver.`, "over_return");
    const before = Math.round((item.lineTotalCents * item.returnedMilli) / item.quantityMilli);
    const after = item.returnedMilli + line.quantityMilli === item.quantityMilli
      ? item.lineTotalCents
      : Math.round((item.lineTotalCents * (item.returnedMilli + line.quantityMilli)) / item.quantityMilli);
    return { item, line, amountCents: after - before };
  });
}
