import { normalizeText, parseRnpCatalog } from "./rnpCatalog";
import { callRnp, RnpNotSentError, RnpUnknownError, xmlText, type RnpFunction, type XmlField } from "./rnpSoap";
import {
  ProviderNotReadyError,
  ProviderNotSentError,
  ProviderUnreachableError,
  type DebtResult,
  type ProviderBalance,
  type ProviderCredentials,
  type ProviderStore,
  type SellInput,
  type SellResult,
  type ServicePaymentProvider,
  type ServiceProduct,
  type StatusResult,
} from "./types";

/**
 * Red Nacional de Pagos, managed network (SOAP, see rnpSoap.ts). Every call goes with the user,
 * password and API key of the store it is for: there is no Kadesh-wide account.
 *
 * - Top-ups and packages go through `realizarRecarga` and spend the top-ups balance; bills and gift
 *   cards through `realizarServicio`, from the services balance (a bill costs $7 more).
 * - `<Error>` means it was not done and costs nothing. Anything unreadable on a sale is an unknown
 *   outcome, never a rejection.
 * - RNP has no way to ask about an operation nor a field for our own id: `supportsStatusQuery` is
 *   false. When they publish one, turn it on and write `getStatus`.
 * - No debt query: the cashier types the amount of the bill.
 *
 * Gift cards stay out of the catalog until RNP says two things: which value tells apart the ones
 * that share name and price, and whether they also cost $7. RNP_GIFT_CARDS=true shows them.
 */

const BALANCE_TIMEOUT_MS = 15_000;
const CATALOG_TIMEOUT_MS = 45_000;

/** Pesos as RNP writes them ("1,234.50") to cents. Null when it is not an amount. */
export function toCents(value: string | null): number | null {
  const clean = (value ?? "").replace(/[$,\s]/g, "");
  return /^-?\d+(\.\d+)?$/.test(clean) ? Math.round(Number(clean) * 100) : null;
}

type ErrorKind = "insufficient_balance" | "duplicate" | "credentials" | "unknown_outcome" | "invalid_reference" | "rejected";

/** RNP has no error codes: the text is compared without accents, case or punctuation. */
export function classifyRnpError(message: string): ErrorKind {
  const text = normalizeText(message);
  if (/5 MINUTOS|YA RECARGADO/.test(text)) return "duplicate";
  if (/SALDO/.test(text)) return "insufficient_balance";
  // An error that does not say how it ended is not a "no".
  if (/PENDIENTE|EN PROCESO|SIN RESPUESTA|TIME ?OUT|TIEMPO DE ESPERA/.test(text)) return "unknown_outcome";
  if (/USUARIO|CONTRASENA|PASSWORD|CLAVE DE ACCESO|API ?KEY|CREDENCIAL|IP NO|PERMISO|WEB ?SERVICE/.test(text)) return "credentials";
  if (/NUMERO|TELEFONO|REFERENCIA|CONTRATO/.test(text)) return "invalid_reference";
  return "rejected";
}

/** The store and its customers never see the provider's name. */
function publicMessage(message: string): string {
  return message
    .replace(/red nacional de pagos|recargas ?todo ?mexico(\.com)?|\bRNP\b/gi, "la compañía")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/, "")
    .slice(0, 200);
}

function credentialsOf(store: ProviderStore): ProviderCredentials {
  const c = store.credentials;
  if (!c?.user || !c.password || !c.apiKey) throw new ProviderNotReadyError("La tienda aún no tiene completo su acceso de servicios.");
  return c;
}

/** Balance and catalog: nothing is sold, so every failure is simply "could not ask". */
async function query(fn: RnpFunction, root: string, store: ProviderStore, fields: XmlField[], timeoutMs: number): Promise<string> {
  let xml: string;
  try {
    xml = await callRnp(fn, root, credentialsOf(store), fields, { timeoutMs });
  } catch (error) {
    if (error instanceof RnpNotSentError && error.reason === "access") throw new ProviderNotReadyError("El proveedor rechazó el acceso de la tienda.");
    if (error instanceof RnpNotSentError || error instanceof RnpUnknownError) throw new ProviderUnreachableError(error.message);
    throw error;
  }
  const failure = xmlText(xml, "Error");
  if (failure) {
    // Their text, never our values.
    console.error(`[services] ${fn} answered an error:`, failure.slice(0, 200));
    if (classifyRnpError(failure) === "credentials") throw new ProviderNotReadyError("El proveedor rechazó el acceso de la tienda.");
    throw new ProviderUnreachableError(`${fn} answered an error`);
  }
  return xml;
}

export class RnpProvider implements ServicePaymentProvider {
  readonly name = "rnp" as const;
  readonly supportsStatusQuery = false;

  async getBalance(store: ProviderStore): Promise<ProviderBalance> {
    const xml = await query("obtenerSaldo", "PDV", store, [], BALANCE_TIMEOUT_MS);
    const rechargesCents = toCents(xmlText(xml, "SaldoRecargas"));
    const servicesCents = toCents(xmlText(xml, "SaldoServicios"));
    if (rechargesCents === null || servicesCents === null) throw new ProviderUnreachableError("The balance came without its amounts");
    return { rechargesCents, servicesCents };
  }

  async getCatalog(store: ProviderStore): Promise<ServiceProduct[]> {
    const xml = await query("obtenerProductos", "Productos", store, [["Categoria", "todos"]], CATALOG_TIMEOUT_MS);
    const { products, skipped } = parseRnpCatalog(xml, { giftCards: process.env.RNP_GIFT_CARDS === "true" });
    if (skipped.length) console.warn(`[services] ${skipped.length} products left out, their price is not certain:`, skipped.slice(0, 20).join("; "));
    // An empty catalog would stay cached for an hour.
    if (!products.length) throw new ProviderUnreachableError("The catalog came empty");
    return products;
  }

  async queryDebt(): Promise<DebtResult> {
    return { available: false };
  }

  async sell(store: ProviderStore, input: SellInput, options: { timeoutMs: number }): Promise<SellResult> {
    if (!input.sendAs) throw new ProviderNotReadyError("The product has no provider code");
    const credentials = credentialsOf(store);
    const isRecharge = input.type === "recharge" || input.type === "package";
    const fn: RnpFunction = isRecharge ? "realizarRecarga" : "realizarServicio";
    const amount = input.sendAs.amount ?? (isRecharge ? String(input.amountCents / 100) : (input.amountCents / 100).toFixed(2));
    const fields: XmlField[] = [
      ["Carrier", input.sendAs.carrier],
      ["Monto", amount],
      ["Phone", input.reference],
      ...(isRecharge ? [] : [["Email", input.email ?? ""] as XmlField]),
    ];
    // What is kept for reconciliation: the fields of the sale, without any credential.
    const request = { function: fn, externalId: input.externalId, ...Object.fromEntries(fields) };

    let xml: string;
    try {
      xml = await callRnp(fn, isRecharge ? "Recarga" : "Servicio", credentials, fields, options);
    } catch (error) {
      if (error instanceof RnpNotSentError) {
        if (error.reason === "access") throw new ProviderNotReadyError("El proveedor rechazó el acceso de la tienda.");
        throw new ProviderNotSentError(error.message);
      }
      if (error instanceof RnpUnknownError) {
        throw new ProviderUnreachableError(error.body ? `${error.message}: ${error.body}` : error.message, request);
      }
      throw error;
    }

    const failure = xmlText(xml, "Error");
    if (failure) {
      const kind = classifyRnpError(failure);
      if (kind === "unknown_outcome") throw new ProviderUnreachableError(`RNP: ${failure.slice(0, 200)}`, request);
      if (kind === "credentials") {
        console.error("[services] RNP refused the store's access on a sale:", failure.slice(0, 200));
        return { status: "rejected", folio: null, message: "servicios no está disponible en tu tienda, escríbenos a soporte", code: "rejected", request, response: { xml } };
      }
      return { status: "rejected", folio: null, message: publicMessage(failure), code: kind, request, response: { xml } };
    }
    // Neither done nor refused: only `<Exito>` proves the sale.
    if (!xmlText(xml, "Exito")) throw new ProviderUnreachableError(`Answer without a result: ${xml.slice(0, 1000)}`, request);
    const saleId = xmlText(xml, "Venta");
    return {
      status: "approved",
      folio: xmlText(xml, "Autorizacion") ?? saleId,
      message: null,
      code: null,
      saleId,
      redeemCode: xmlText(xml, "Codigo"),
      providerDate: xmlText(xml, "Fecha"),
      balanceAfterCents: toCents(xmlText(xml, "NuevoSaldo")),
      request,
      response: { xml },
    };
  }

  /** Never called while `supportsStatusQuery` is false. */
  async getStatus(): Promise<StatusResult> {
    throw new ProviderNotReadyError("RNP has no status query");
  }
}
