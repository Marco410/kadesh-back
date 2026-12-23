/**
 * Transport for Red Nacional de Pagos' web service: SOAP 1.2 over HTTPS, no WSDL. Every function
 * takes one `xml` parameter, a string with its own XML, and answers with another XML inside
 * `<return>`. It knows nothing about products or sales: see rnpProvider.ts.
 *
 * The credentials travel inside the XML. Nothing this file throws or returns carries them: the
 * answer is cleaned (`redact`) before anyone can store or print it.
 */

export const RNP_ENDPOINT = "https://recargastodomexico.com/api/index.php";

export type RnpFunction = "obtenerSaldo" | "obtenerProductos" | "realizarRecarga" | "realizarServicio";
export type RnpCredentials = { user: string; password: string; apiKey: string };
export type XmlField = [name: string, value: string];

/** The full catalog is the largest answer; anything beyond this is not one of theirs. */
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const KEPT_BODY_CHARS = 2000;

/** Nothing reached RNP (no connection, or access refused before running anything). */
export class RnpNotSentError extends Error {
  constructor(
    message: string,
    readonly reason: "connection" | "access",
  ) {
    super(message);
    this.name = "RnpNotSentError";
  }
}

/** The request may have reached RNP, but there is no answer we can read: the outcome is unknown. */
export class RnpUnknownError extends Error {
  constructor(
    message: string,
    readonly body: string | null = null,
  ) {
    super(message);
    this.name = "RnpUnknownError";
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function escapeXml(value: string): string {
  // Control characters are not valid XML, escaped or not.
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function unescapeXml(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) => {
    if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? whole;
    const point = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
  });
}

/** An element's raw content: CDATA as it is, anything else with its entities decoded. */
function content(raw: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
  return cdata ? cdata[1] : unescapeXml(raw);
}

/** The text of the first `<name>` element, trimmed. Null when it is missing or empty. */
export function xmlText(xml: string, name: string): string | null {
  const match = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(xml);
  return (match && content(match[1]).trim()) || null;
}

/** Every `<name>` element: its attributes and inner XML. */
export function xmlElements(xml: string, name: string): Array<{ attributes: Record<string, string>; inner: string }> {
  const found: Array<{ attributes: Record<string, string>; inner: string }> = [];
  for (const match of xml.matchAll(new RegExp(`<${name}((?:\\s[^>]*)?)>([\\s\\S]*?)</${name}>`, "gi"))) {
    const attributes: Record<string, string> = {};
    for (const attribute of match[1].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attributes[attribute[1].toLowerCase()] = unescapeXml(attribute[2] ?? attribute[3] ?? "").trim();
    }
    found.push({ attributes, inner: match[2] });
  }
  return found;
}

export function buildEnvelope(fn: RnpFunction, root: string, fields: XmlField[]): string {
  // Every value is escaped, so none of them can close its element or the CDATA block.
  const inner = `<${root}>${fields.map(([name, value]) => `<${name}>${escapeXml(value)}</${name}>`).join("")}</${root}>`;
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:ns1="${RNP_ENDPOINT}">` +
    `<env:Body><ns1:${fn}><xml><![CDATA[${inner}]]></xml></ns1:${fn}></env:Body></env:Envelope>`
  );
}

/** The XML inside `<return>` (it comes with attributes, such as xsi:type). Null when there is none. */
export function readReturn(body: string): string | null {
  const match = /<(?:[\w-]+:)?return(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w-]+:)?return>/i.exec(body);
  const inner = match ? content(match[1]).trim() : "";
  return inner ? inner.replace(/<!--[\s\S]*?-->/g, "") : null;
}

function redact(text: string, credentials: RnpCredentials): string {
  let clean = text;
  for (const secret of [credentials.apiKey, credentials.password, credentials.user]) {
    if (!secret) continue;
    for (const form of new Set([secret, escapeXml(secret)])) clean = clean.split(form).join("[hidden]");
  }
  return clean;
}

/** Failures that happen before any byte of the request leaves: it is certain nothing was sold. */
const NOT_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

async function readBody(response: Response): Promise<string> {
  if (!response.body) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw new RnpUnknownError("The answer is larger than expected");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Calls one function once and returns the XML of its answer. It never retries.
 * `fields` go after the credentials, in the order the manual gives them.
 */
export async function callRnp(
  fn: RnpFunction,
  root: string,
  credentials: RnpCredentials,
  fields: XmlField[],
  options: { timeoutMs: number },
): Promise<string> {
  // Only tests set RNP_API_URL (a local server that imitates RNP).
  const url = process.env.RNP_API_URL?.trim() || RNP_ENDPOINT;
  const envelope = buildEnvelope(fn, root, [
    ["Tipo", "1"],
    ["ApiKey", credentials.apiKey],
    ["Usuario", credentials.user],
    ["Password", credentials.password],
    ...fields,
  ]);

  let body: string;
  let status: number;
  try {
    const response = await fetch(url, {
      method: "POST",
      // Following a redirect could send the sale twice.
      redirect: "manual",
      headers: {
        "content-type": `application/soap+xml; charset=utf-8; action="${RNP_ENDPOINT}#${fn}"`,
        // Without a User-Agent RNP answers "IP no permitida".
        "user-agent": "KadeshPOS/1.0",
      },
      body: envelope,
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    status = response.status;
    body = await readBody(response);
  } catch (error) {
    if (error instanceof RnpUnknownError) throw error;
    const code = (error as { cause?: { code?: string } })?.cause?.code ?? "";
    if (NOT_CONNECTED.has(code)) throw new RnpNotSentError(`Could not connect (${code})`, "connection");
    const timedOut = (error as Error)?.name === "TimeoutError";
    throw new RnpUnknownError(timedOut ? `No answer in ${options.timeoutMs} ms` : `Connection lost${code ? ` (${code})` : ""}`);
  }

  const inner = readReturn(body);
  if (inner) return redact(inner, credentials);

  // The documented refusal comes as JSON, before running anything: {"error":"… IP no permitida"}.
  if (/^\s*\{/.test(body) && /no permitida/i.test(unescapeUnicode(body))) throw new RnpNotSentError("RNP refused the access", "access");
  throw new RnpUnknownError(`Unreadable answer (HTTP ${status})`, redact(body, credentials).slice(0, KEPT_BODY_CHARS));
}

function unescapeUnicode(json: string): string {
  return json.replace(/\\u([0-9a-f]{4})/gi, (_whole, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}
