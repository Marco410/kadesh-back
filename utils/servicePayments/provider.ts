import { POS_SERVICE_CATALOG_TTL_MS } from "../../models/Pos/constants";
import { MockProvider } from "./mockProvider";
import { RnpProvider } from "./rnpProvider";
import type { ProviderStore, ServicePaymentProvider, ServiceProduct } from "./types";

/**
 * The active provider, chosen by SERVICE_PAYMENTS_PROVIDER (mock | rnp). Unset: the mock outside
 * production, nothing in production (the feature answers "no disponible").
 */
let cached: { key: string; provider: ServicePaymentProvider | null } | null = null;

export function getServiceProvider(): ServicePaymentProvider | null {
  const configured = process.env.SERVICE_PAYMENTS_PROVIDER?.trim().toLowerCase() || "";
  const key = configured || (process.env.NODE_ENV === "production" ? "" : "mock");
  if (cached?.key === key) return cached.provider;
  const provider = key === "mock" ? new MockProvider() : key === "rnp" ? new RnpProvider() : null;
  cached = { key, provider };
  return provider;
}

/** Tests put their own provider in place. */
export function setServiceProviderForTests(provider: ServicePaymentProvider | null): void {
  cached = { key: process.env.SERVICE_PAYMENTS_PROVIDER?.trim().toLowerCase() || (process.env.NODE_ENV === "production" ? "" : "mock"), provider };
  catalogCache = null;
  catalogRequest = null;
}

let catalogCache: { at: number; provider: ServicePaymentProvider; items: ServiceProduct[] } | null = null;
let catalogRequest: { provider: ServicePaymentProvider; items: Promise<ServiceProduct[]> } | null = null;

/**
 * The catalog is the same for every store: one call to the provider per hour, made with the
 * credentials of the store that asked first. Registers that ask at the same time share that call.
 */
export async function getServiceCatalog(provider: ServicePaymentProvider, store: ProviderStore): Promise<ServiceProduct[]> {
  if (catalogCache && catalogCache.provider === provider && Date.now() - catalogCache.at < POS_SERVICE_CATALOG_TTL_MS) {
    return catalogCache.items;
  }
  if (catalogRequest?.provider === provider) {
    // The one in flight goes with another store's credentials: if it fails, this store tries its own.
    const shared = await catalogRequest.items.catch(() => null);
    if (shared) return shared;
  }
  const request = { provider, items: provider.getCatalog(store) };
  catalogRequest = request;
  try {
    const items = await request.items;
    catalogCache = { at: Date.now(), provider, items };
    return items;
  } finally {
    if (catalogRequest === request) catalogRequest = null;
  }
}
