import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanDepositAccounts, DEPOSIT_ACCOUNTS_MAX, readDepositAccounts } from "./depositAccounts";

/** A made-up CLABE with a right check digit. */
function clabe(n: number): string {
  const base = `99900000000000${String(n).padStart(3, "0")}`;
  const sum = [...base].reduce((total, digit, i) => total + ((Number(digit) * [3, 7, 1][i % 3]) % 10), 0);
  return `${base}${(10 - (sum % 10)) % 10}`;
}
const account = (n: number) => ({ bank: `Bank ${n}`, holder: "Example", clabe: clabe(n) });
const errorOf = (input: Parameters<typeof cleanDepositAccounts>[0]) => {
  const result = cleanDepositAccounts(input, "recargas");
  return "error" in result ? result.error : null;
};

describe("deposit accounts", () => {
  it("keeps two or more, drops empty rows and ignores spaces in the CLABE", () => {
    const spaced = { ...account(2), clabe: clabe(2).replace(/(\d{6})/g, "$1 ") };
    assert.deepEqual(cleanDepositAccounts([account(1), { bank: " " }, spaced, account(3)], "recargas"), { accounts: [account(1), account(2), account(3)] });
  });

  it("allows none, but not a single one", () => {
    assert.deepEqual(cleanDepositAccounts([{}, {}], "recargas"), { accounts: [] });
    assert.match(errorOf([account(1), {}]) ?? "", /al menos 2/);
  });

  it("names the row that is incomplete, wrong or repeated", () => {
    assert.match(errorOf([account(1), { bank: "Bank 2" }]) ?? "", /Completa .* cuenta 2 de recargas/);
    assert.match(errorOf([account(1), { ...account(2), clabe: "123" }]) ?? "", /cuenta 2 de recargas no es válida/);
    assert.match(errorOf([account(1), account(1)]) ?? "", /cuenta 2 de recargas está repetida/);
  });

  it("has a limit", () => {
    assert.match(errorOf(Array.from({ length: DEPOSIT_ACCOUNTS_MAX + 1 }, (_, i) => account(i))) ?? "", /hasta 10/);
  });

  it("reads only whole accounts from the column", () => {
    assert.deepEqual(readDepositAccounts(null), []);
    assert.deepEqual(readDepositAccounts([account(1), { bank: "x" }, null]), [account(1)]);
  });
});
