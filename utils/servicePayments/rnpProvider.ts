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
 * Configuration (Railway env vars, never in the code):
 *   RNP_API_URL      base URL RNP gives us
 *   RNP_USER         API user of Kadesh's managed network
 *   RNP_PASSWORD     its password
 *   RNP_NETWORK_ID   the managed network's id (each store adds its own reference)
 * RNP authorizes the connection by fixed public IP: every call goes out from kadesh-back.
 *
 * TODO(rnp) when the manual arrives:
 * - Authentication (token, its life, refresh) and request signing if any.
 * - Map `getBalance` to the balance query by store reference: two balances, top-ups and services.
 * - Map `getCatalog` to the product list: type, carrier, product id, allowed amounts, debt query.
 * - `queryDebt`: only for the billers that support it; otherwise `{ available: false }`.
 * - `sell`: send our `externalId` as the operation's own id (RNP's "referencia del comercio" or
 *   similar) so `getStatus` can find it. A timeout or network error must throw
 *   `ProviderUnreachableError` (never retry here). Map RNP's insufficient-balance code to
 *   `code: "insufficient_balance"`.
 * - `getStatus`: query by our `externalId`; "does not exist" must be `not_found`.
 * - Store the full request and response: the caller saves them for reconciliation.
 */

function config() {
  const url = process.env.RNP_API_URL?.trim();
  const user = process.env.RNP_USER?.trim();
  const password = process.env.RNP_PASSWORD?.trim();
  const networkId = process.env.RNP_NETWORK_ID?.trim();
  if (!url || !user || !password || !networkId) {
    throw new ProviderNotReadyError("Faltan las variables RNP_API_URL, RNP_USER, RNP_PASSWORD o RNP_NETWORK_ID.");
  }
  return { url, user, password, networkId };
}

export class RnpProvider implements ServicePaymentProvider {
  readonly name = "rnp" as const;

  async getBalance(_store: ProviderStore): Promise<ProviderBalance> {
    config();
    throw new ProviderNotReadyError("TODO(rnp): getBalance");
  }

  async getCatalog(): Promise<ServiceProduct[]> {
    config();
    throw new ProviderNotReadyError("TODO(rnp): getCatalog");
  }

  async queryDebt(_store: ProviderStore, _productId: string, _reference: string): Promise<DebtResult> {
    config();
    throw new ProviderNotReadyError("TODO(rnp): queryDebt");
  }

  async sell(_store: ProviderStore, _input: SellInput, _options: { timeoutMs: number }): Promise<SellResult> {
    config();
    throw new ProviderNotReadyError("TODO(rnp): sell");
  }

  async getStatus(_store: ProviderStore, _externalId: string, _options: { timeoutMs: number }): Promise<StatusResult> {
    config();
    throw new ProviderNotReadyError("TODO(rnp): getStatus");
  }
}
