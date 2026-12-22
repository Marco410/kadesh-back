import assert from "node:assert/strict";
import { test } from "node:test";
import { priceLine, splitIncludedTax, sumSale } from "./money";

test("16 % VAT inside a $116.00 price", () => {
  assert.deepEqual(splitIncludedTax(11600, 1600, 0), { baseCents: 10000, iepsCents: 0, vatCents: 1600, taxCents: 1600 });
});

test("8 % VAT (border region)", () => {
  assert.deepEqual(splitIncludedTax(10800, 800, 0), { baseCents: 10000, iepsCents: 0, vatCents: 800, taxCents: 800 });
});

test("0 % and exempt carry no tax", () => {
  assert.deepEqual(splitIncludedTax(5000, 0, 0), { baseCents: 5000, iepsCents: 0, vatCents: 0, taxCents: 0 });
});

test("IEPS on the base, VAT on base + IEPS", () => {
  // base 100.00, IEPS 8 % = 8.00, VAT 16 % of 108.00 = 17.28 → 125.28
  assert.deepEqual(splitIncludedTax(12528, 1600, 800), { baseCents: 10000, iepsCents: 800, vatCents: 1728, taxCents: 2528 });
});

test("the parts always add up to the amount", () => {
  for (const amount of [1, 7, 99, 1850, 12345, 999999]) {
    for (const [vat, ieps] of [[1600, 0], [800, 0], [1600, 800], [1600, 2650], [0, 800]]) {
      const t = splitIncludedTax(amount, vat, ieps);
      assert.equal(t.baseCents + t.iepsCents + t.vatCents, amount);
      assert.ok(t.iepsCents >= 0 && t.vatCents >= 0);
    }
  }
});

test("priceLine keeps the IEPS part after a discount", () => {
  const line = priceLine({ unitPriceCents: 12528, quantityMilli: 2000, discountCents: 12528, vatBps: 1600, iepsBps: 800 });
  assert.equal(line.lineTotalCents, 12528);
  assert.equal(line.taxCents, 2528);
  assert.equal(line.iepsCents, 800);
  assert.deepEqual(sumSale([line]), { subtotalCents: 10000, taxCents: 2528, discountCents: 12528, totalCents: 12528 });
});
