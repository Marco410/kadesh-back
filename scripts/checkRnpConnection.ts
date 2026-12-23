/**
 * Read-only check of the connection with Red Nacional de Pagos: balances and catalog. Both are
 * free, and there is no selling function here on purpose. It never prints a credential, and it
 * does not touch the database.
 *
 *   pnpm rnp:check                      # balances and a summary of the catalog
 *   pnpm rnp:check --save <file.xml>    # also saves the catalog's XML
 *
 * Uses RNP_API_USER, RNP_API_PASSWORD and RNP_API_KEY (or RDP_API_KEY) of config/.env.dev. Only
 * this script reads them: sales always use the credentials of the store that charges.
 */
import "../env";
import { writeFileSync } from "fs";
import { callRnp, xmlElements, xmlText } from "../utils/servicePayments/rnpSoap";

async function main() {
  const user = process.env.RNP_API_USER?.trim();
  const password = process.env.RNP_API_PASSWORD?.trim();
  const apiKey = (process.env.RNP_API_KEY || process.env.RDP_API_KEY)?.trim();
  if (!user || !password || !apiKey) throw new Error("Missing RNP_API_USER, RNP_API_PASSWORD or RNP_API_KEY in config/.env.dev");
  const credentials = { user, password, apiKey };

  const balance = await callRnp("obtenerSaldo", "PDV", credentials, [], { timeoutMs: 30_000 });
  console.log("Balance:", {
    error: xmlText(balance, "Error"),
    ok: xmlText(balance, "Exito"),
    recharges: xmlText(balance, "SaldoRecargas"),
    services: xmlText(balance, "SaldoServicios"),
  });

  const catalog = await callRnp("obtenerProductos", "Productos", credentials, [["Categoria", "todos"]], { timeoutMs: 60_000 });
  const carriers = xmlElements(catalog, "Carrier");
  const types: Record<string, number> = {};
  for (const carrier of carriers) {
    for (const product of xmlElements(carrier.inner, "Producto")) {
      const type = product.attributes.tipo ?? "(none)";
      types[type] = (types[type] ?? 0) + 1;
    }
  }
  console.log("Catalog:", { error: xmlText(catalog, "Error"), ok: xmlText(catalog, "Exito"), carriers: carriers.length, types });

  const at = process.argv.indexOf("--save");
  if (at > 0 && process.argv[at + 1]) {
    writeFileSync(process.argv[at + 1], catalog);
    console.log("Catalog saved");
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : "Unknown error");
  process.exitCode = 1;
});
