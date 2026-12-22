import {
  ProviderNotReadyError,
  type DebtResult,
  type ProviderBalance,
  type ProviderStore,
  type SellInput,
  type SellResult,
  type ServicePaymentProvider,
  type ServiceProduct,
  type StatusResult,
} from "./types";

/**
 * Red Nacional de Pagos, managed network. Skeleton only: RNP sends its technical manual after the
 * account is paid for. Until then every method throws `ProviderNotReadyError`, so production
 * cannot sell by mistake.
 *
 * Authentication is per store: RNP registers each store (Kadesh sends its data and the commission
 * assigned to it) and gives it a reference and its own API key. Every call goes with the key of the
 * store it is for (`store.apiKey`, decrypted from PosServiceAccount only for the call). There is
 * no Kadesh-wide user or password.
 *
 * Configuration (Railway env vars, never in the code):
 *   RNP_API_URL      base URL RNP gives us
 * RNP authorizes the connection by fixed public IP: every call goes out from kadesh-back.
 *
 * The API key never leaves this file in anything that is stored or printed: the `request` each
 * method returns (saved on the payment for reconciliation) is built from the body only, never from
 * the headers, and errors never include it.
 *
 * TODO(rnp) when the manual arrives:
 * - The header that carries the key (`headersFor` assumes `x-api-key`) and request signing if any.
 * - Map `getBalance` to the balance query by store reference: two balances, top-ups and services.
 * - Map `getCatalog` to the product list: type, carrier, product id, allowed amounts, debt query.
 * - `queryDebt`: only for the billers that support it; otherwise `{ available: false }`.
 * - `sell`: send our `externalId` as the operation's own id (RNP's "referencia del comercio" or
 *   similar) so `getStatus` can find it. A timeout or network error must throw
 *   `ProviderUnreachableError` (never retry here). Map RNP's insufficient-balance code to
 *   `code: "insufficient_balance"`, and a refused key to `ProviderNotReadyError`.
 * - `getStatus`: query by our `externalId`; "does not exist" must be `not_found`.
 * - Store the full request body and response: the caller saves them for reconciliation.
 */

function baseUrl(): string {
  const url = process.env.RNP_API_URL?.trim();
  if (!url) throw new ProviderNotReadyError("Falta la variable RNP_API_URL.");
  return url.replace(/\/+$/, "");
}

/** The store's credentials for one call. A store without its key cannot call RNP. */
export function headersFor(store: ProviderStore): Record<string, string> {
  const apiKey = store.apiKey?.trim();
  if (!apiKey || !store.reference) throw new ProviderNotReadyError("La tienda aún no tiene su referencia y su API Key de servicios.");
  return { "x-api-key": apiKey, "content-type": "application/json", accept: "application/json" };
}

/** Everything a call needs: the base URL and the store's headers. Checked before any request. */
function prepare(store: ProviderStore) {
  return { url: baseUrl(), headers: headersFor(store) };
}

export class RnpProvider implements ServicePaymentProvider {
  readonly name = "rnp" as const;

  async getBalance(store: ProviderStore): Promise<ProviderBalance> {
    prepare(store);
    throw new ProviderNotReadyError("TODO(rnp): getBalance");
  }

  async getCatalog(store: ProviderStore): Promise<ServiceProduct[]> {
    prepare(store);
    throw new ProviderNotReadyError("TODO(rnp): getCatalog");
  }

  async queryDebt(store: ProviderStore, _productId: string, _reference: string): Promise<DebtResult> {
    prepare(store);
    throw new ProviderNotReadyError("TODO(rnp): queryDebt");
  }

  async sell(store: ProviderStore, _input: SellInput, _options: { timeoutMs: number }): Promise<SellResult> {
    prepare(store);
    throw new ProviderNotReadyError("TODO(rnp): sell");
  }

  async getStatus(store: ProviderStore, _externalId: string, _options: { timeoutMs: number }): Promise<StatusResult> {
    prepare(store);
    throw new ProviderNotReadyError("TODO(rnp): getStatus");
  }
}
