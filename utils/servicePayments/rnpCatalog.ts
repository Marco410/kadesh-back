import type { ServiceProduct } from "./types";
import { unescapeXml, xmlElements, xmlText } from "./rnpSoap";

/**
 * RNP's catalog (`obtenerProductos`, category `todos`) as the register's products. Pure: the tests
 * feed it answers with the shape of the real one (checked on 2026-12-23: 243 top-ups, 35 bills,
 * 134 gift cards).
 *
 * The amount needs care. In Telcel's packages `<Monto>` is a code, not the price: 20006 is the
 * $20 one, sold by sending 20006. A price is only accepted when the name confirms it; a product
 * whose price is not certain is left out, never guessed.
 */

export const RNP_MIN_CENTS = 100;
export const RNP_MAX_CENTS = 500_000;

type Entry = { carrierId: string; type: string; name: string; amount: string; concept: string; label: string };

const COMPANY: Record<string, string> = {
  TELCEL_INTERNET_AMIGO: "Telcel",
  TELCEL_SIN_LIMITE: "Telcel",
  IUSACELL_ATT: "AT&T",
  VIRGIN: "Virgin Mobile",
  MIMOVIL: "Mi Móvil",
  BIENESTAR: "Internet Bienestar",
  TELEVIA: "Televía",
};
/** The most used ones first; the rest in alphabetical order. */
const FIRST = ["Telcel", "AT&T", "Movistar", "Unefon", "Bait", "Virgin Mobile", "CFE", "Telmex", "Izzi", "Total Play", "Megacable", "Sky"];
const UPPERCASE = new Set(["CFE", "OUI", "TV", "CDMX", "VETV", "SIMAS", "ABIB", "PUBG", "H&M"]);
const LOWERCASE = new Set(["DE", "Y"]);

const PHONE = { referenceLabel: "Número a 10 dígitos", referencePattern: "^\\d{10}$" };

export function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9$&.]+/g, " ")
    .trim();
}

function companyOf(carrierId: string): string {
  const known = COMPANY[carrierId];
  if (known) return known;
  return carrierId
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((word, i) => {
      const upper = word.toUpperCase();
      if (UPPERCASE.has(upper)) return upper;
      if (i > 0 && LOWERCASE.has(upper)) return word.toLowerCase();
      return upper[0] + word.slice(1).toLowerCase();
    })
    .join(" ");
}

/**
 * A top-up's price in pesos, or null when it is not certain. Either the amount is the price (the
 * name says the same number) or it is a code: price × 1000 plus a few units, again matching the
 * first number of the name ("SIN LIMITE $20 - 100MB…" with 20006).
 */
export function rechargePrice(name: string, amount: string): { pesos: number; isCode: boolean } | null {
  if (!/^\d+$/.test(amount)) return null;
  const value = Number(amount);
  const numbers = (name.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (value > 0 && value * 100 <= RNP_MAX_CENTS && numbers.includes(value)) return { pesos: value, isCode: false };
  const pesos = Math.floor(value / 1000);
  if (pesos > 0 && pesos * 100 <= RNP_MAX_CENTS && numbers[0] === pesos) return { pesos, isCode: true };
  return null;
}

/** What the cashier types for a bill, from the text RNP gives (`<Concepto>`). */
export function billReference(concept: string): { referenceLabel: string; referencePattern: string } {
  const text = normalizeText(concept);
  const digits = /\b(\d+) DIGITOS\b/.exec(text)?.[1];
  if (/CFE/.test(text)) return { referenceLabel: "Número de servicio o código de barras del recibo", referencePattern: "^\\d{10,40}$" };
  if (/CELULAR/.test(text)) return { referenceLabel: "Celular a 10 dígitos", referencePattern: "^\\d{10}$" };
  if (/TELEFONO/.test(text)) return { referenceLabel: "Teléfono a 10 dígitos", referencePattern: "^\\d{10}$" };
  if (digits) return { referenceLabel: `Referencia de ${digits} dígitos`, referencePattern: `^\\d{${digits}}$` };
  if (/BARRAS/.test(text)) return { referenceLabel: "Código de barras del recibo, sin guiones", referencePattern: "^\\d{6,40}$" };
  const letters = "^[0-9A-Za-z]{4,40}$";
  if (/^TAG/.test(text)) return { referenceLabel: "Número de TAG, con sus letras", referencePattern: letters };
  if (/CREDITO/.test(text)) return { referenceLabel: "Número de crédito o referencia", referencePattern: letters };
  if (/CUENTA/.test(text)) return { referenceLabel: "Número de cuenta", referencePattern: letters };
  return { referenceLabel: "Referencia del recibo", referencePattern: letters };
}

function entriesOf(xml: string): Entry[] {
  return xmlElements(xml, "Carrier").flatMap((carrier) =>
    xmlElements(carrier.inner, "Producto").map((product) => {
      const name = (xmlText(product.inner, "Nombre") ?? "").replace(/\s+/g, " ");
      return {
        carrierId: carrier.attributes.id ?? "",
        type: (product.attributes.tipo ?? "").toLowerCase(),
        name,
        amount: xmlText(product.inner, "Monto") ?? "",
        concept: xmlText(product.inner, "Concepto") ?? "",
        label: (xmlText(product.inner, "Pines") ?? name).replace(/\s+/g, " "),
      };
    }),
  );
}

/** "TELCEL 20" and "RECARGA 20" are plain airtime; "BAIT Internet Casa 99" is a package. */
function isPlainAirtime(entry: Entry, pesos: number): boolean {
  const compact = (value: string) => normalizeText(value).replace(/[\s$]/g, "");
  const name = compact(entry.name);
  return name === `RECARGA${pesos}` || name === `${compact(entry.carrierId)}${pesos}`;
}

export type ParsedCatalog = { products: ServiceProduct[]; skipped: string[] };

export function parseRnpCatalog(xml: string, options: { giftCards: boolean }): ParsedCatalog {
  const products: ServiceProduct[] = [];
  const skipped: string[] = [];
  const airtime = new Map<string, ServiceProduct>();
  const base = { minCents: null, maxCents: null, supportsDebtQuery: false };
  const entries = entriesOf(xml).filter((entry) => entry.carrierId && entry.name);

  // Some gift cards share name and price (two Cinépolis tickets of $105): which one would be sold
  // cannot be told, so none of them is offered.
  const cardKey = (entry: Entry) => `${entry.name}|${entry.amount}`;
  const cardCount = new Map<string, number>();
  for (const entry of entries) if (entry.type === "tarjeta") cardCount.set(cardKey(entry), (cardCount.get(cardKey(entry)) ?? 0) + 1);

  for (const entry of entries) {
    const company = companyOf(entry.carrierId);
    if (entry.type === "recarga") {
      const price = rechargePrice(entry.name, entry.amount);
      if (!price) {
        skipped.push(`${entry.carrierId}: ${entry.name} (${entry.amount})`);
        continue;
      }
      // CFE's phone company, not the electricity bill.
      const phoneCompany = company === "CFE" ? "CFE Telefonía" : company;
      const cents = price.pesos * 100;
      if (!price.isCode && isPlainAirtime(entry, price.pesos)) {
        let product = airtime.get(entry.carrierId);
        if (!product) {
          product = {
            ...base,
            ...PHONE,
            id: `recharge:${entry.carrierId}`,
            type: "recharge",
            company: phoneCompany,
            name: `Tiempo aire ${phoneCompany}`,
            amountsCents: [],
            sendAs: { carrier: entry.carrierId, amount: null },
          };
          airtime.set(entry.carrierId, product);
          products.push(product);
        }
        if (!product.amountsCents!.includes(cents)) product.amountsCents!.push(cents);
      } else {
        products.push({
          ...base,
          ...PHONE,
          id: `package:${entry.carrierId}:${entry.amount}`,
          type: "package",
          company: phoneCompany,
          name: entry.name,
          amountsCents: [cents],
          sendAs: { carrier: entry.carrierId, amount: entry.amount },
        });
      }
      continue;
    }

    const isFixed = /^\d+(\.\d{1,2})?$/.test(entry.amount);
    const cents = isFixed ? Math.round(Number(entry.amount) * 100) : null;
    const inRange = cents === null || (cents >= RNP_MIN_CENTS && cents <= RNP_MAX_CENTS);
    if (entry.type === "servicio") {
      if (!inRange || (!isFixed && normalizeText(entry.amount) !== "MONTO LIBRE")) {
        skipped.push(`${entry.carrierId}: ${entry.name} (${entry.amount})`);
        continue;
      }
      products.push({
        ...base,
        ...billReference(entry.concept),
        id: `bill:${entry.name}`,
        type: "bill",
        company,
        name: isFixed ? entry.name : company,
        amountsCents: cents === null ? null : [cents],
        minCents: cents === null ? RNP_MIN_CENTS : null,
        maxCents: cents === null ? RNP_MAX_CENTS : null,
        sendAs: { carrier: entry.name, amount: null },
      });
    } else if (entry.type === "tarjeta" && options.giftCards) {
      if (cents === null || !inRange || cardCount.get(cardKey(entry)) !== 1) {
        skipped.push(`${entry.carrierId}: ${entry.label} (${entry.amount})`);
        continue;
      }
      products.push({
        ...base,
        ...billReference(entry.concept),
        id: `gift:${entry.name}:${entry.amount}`,
        type: "gift_card",
        company,
        name: unescapeXml(entry.label),
        amountsCents: [cents],
        sendAs: { carrier: entry.name, amount: null },
      });
    }
    // `digital` comes without a price and RNP asked not to sell it; other types are unknown.
  }

  for (const product of airtime.values()) product.amountsCents!.sort((a, b) => a - b);
  const rank = (company: string) => {
    const i = FIRST.indexOf(company);
    return i < 0 ? FIRST.length : i;
  };
  const price = (product: ServiceProduct) => product.amountsCents?.[0] ?? 0;
  products.sort((a, b) => rank(a.company) - rank(b.company) || a.company.localeCompare(b.company, "es") || price(a) - price(b));
  return { products, skipped };
}
