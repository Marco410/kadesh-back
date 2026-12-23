import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { billReference, parseRnpCatalog, rechargePrice } from "./rnpCatalog";
import { classifyRnpError, RnpProvider, toCents } from "./rnpProvider";
import { escapeXml, readReturn, unescapeXml } from "./rnpSoap";
import { ProviderNotReadyError, ProviderNotSentError, ProviderUnreachableError, type ProviderStore, type SellInput } from "./types";

/**
 * The RNP adapter against a local server that answers like theirs. It never calls RNP.
 *
 *   pnpm test:service-payments
 */

type Handler = (request: { body: string; inner: string; headers: IncomingMessage["headers"] }, response: ServerResponse) => void;

let server: Server;
let handler: Handler;
let calls = 0;
const previousUrl = process.env.RNP_API_URL;

const SECRETS = { user: "store-user", password: "p&ss<w>ord", apiKey: "KEY-123456" };
const store: ProviderStore = { reference: "STORE-A", credentials: SECRETS };
const provider = new RnpProvider();

const soap = (inner: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope"><env:Body><ns1:r><return xsi:type="xsd:string">${escapeXml(inner)}</return></ns1:r></env:Body></env:Envelope>`;
const reply = (inner: string): Handler => (_request, response) => response.end(soap(inner));

before(async () => {
  server = createServer((request, response) => {
    calls += 1;
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const inner = /<xml><!\[CDATA\[([\s\S]*?)\]\]><\/xml>/.exec(body)?.[1] ?? "";
      handler({ body, inner, headers: request.headers }, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.RNP_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

after(() => {
  if (previousUrl === undefined) delete process.env.RNP_API_URL;
  else process.env.RNP_API_URL = previousUrl;
  server.closeAllConnections();
  server.close();
});

const topUp = (overrides: Partial<SellInput> = {}): SellInput => ({
  productId: "recharge:TELCEL",
  type: "recharge",
  sendAs: { carrier: "TELCEL", amount: null },
  reference: "5512345678",
  amountCents: 2000,
  externalId: "ours-1",
  email: null,
  ...overrides,
});
const sell = (input = topUp(), timeoutMs = 1000) => provider.sell(store, input, { timeoutMs });
const noSecrets = (value: unknown) => {
  const text = JSON.stringify(value);
  for (const secret of [SECRETS.user, SECRETS.apiKey, "p&ss", "p&amp;ss"]) assert.ok(!text.includes(secret), `${secret} leaked`);
};

describe("RNP adapter", () => {
  it("asks for the balance with the documented headers and the access inside the XML", async () => {
    let seen: { inner: string; headers: IncomingMessage["headers"] } | null = null;
    handler = (request, response) => {
      seen = request;
      reply("<Saldo><Resultado><Exito>ok</Exito><SaldoRecargas>1,123.45</SaldoRecargas><SaldoServicios>67.89</SaldoServicios></Resultado></Saldo>")(request, response);
    };
    assert.deepEqual(await provider.getBalance(store), { rechargesCents: 112_345, servicesCents: 6789 });
    assert.match(seen!.headers["content-type"]!, /application\/soap\+xml;.*action="https:\/\/recargastodomexico\.com\/api\/index\.php#obtenerSaldo"/);
    assert.equal(seen!.headers["user-agent"], "KadeshPOS/1.0");
    assert.equal(
      seen!.inner,
      "<PDV><Tipo>1</Tipo><ApiKey>KEY-123456</ApiKey><Usuario>store-user</Usuario><Password>p&amp;ss&lt;w&gt;ord</Password></PDV>",
    );
  });

  it("sells a top-up in whole pesos and keeps the sale's data without any credential", async () => {
    let inner = "";
    handler = (request, response) => {
      inner = request.inner;
      reply(
        "<Recarga><Resultado><Exito>Recarga realizada</Exito><NuevoSaldo>100.00</NuevoSaldo><Venta>123456</Venta><Autorizacion>F-9</Autorizacion></Resultado></Recarga>",
      )(request, response);
    };
    const result = await sell();
    assert.match(inner, /<Carrier>TELCEL<\/Carrier><Monto>20<\/Monto><Phone>5512345678<\/Phone><\/Recarga>$/);
    assert.equal(result.status, "approved");
    assert.equal(result.folio, "F-9");
    assert.equal(result.saleId, "123456");
    assert.equal(result.balanceAfterCents, 10_000);
    noSecrets(result);
  });

  it("sends a package by its code, never by its price", async () => {
    let inner = "";
    handler = (request, response) => {
      inner = request.inner;
      reply("<Recarga><Resultado><Exito>ok</Exito><Venta>1</Venta></Resultado></Recarga>")(request, response);
    };
    await sell(topUp({ type: "package", sendAs: { carrier: "TELCEL_SIN_LIMITE", amount: "20006" } }));
    assert.match(inner, /<Carrier>TELCEL_SIN_LIMITE<\/Carrier><Monto>20006<\/Monto>/);
  });

  it("pays a bill with its long number and the email, only for the amount of the bill", async () => {
    let inner = "";
    handler = (request, response) => {
      inner = request.inner;
      reply("<Recarga><Resultado><Exito>ok</Exito><Venta>2</Venta><Autorizacion>B</Autorizacion><Codigo></Codigo><Fecha>2026-12-23 13:45</Fecha></Resultado></Recarga>")(request, response);
    };
    const result = await sell(topUp({ type: "bill", sendAs: { carrier: "CFE", amount: null }, reference: "123456789012", amountCents: 35_050, email: "tienda@example.com" }));
    assert.match(inner, /^<Servicio>.*<Carrier>CFE<\/Carrier><Monto>350\.50<\/Monto><Phone>123456789012<\/Phone><Email>tienda@example\.com<\/Email><\/Servicio>$/);
    assert.equal(result.redeemCode, null, "an empty code is no code");
    assert.equal(result.providerDate, "2026-12-23 13:45");
  });

  it("a value cannot change the XML it travels in", async () => {
    let inner = "";
    handler = (request, response) => {
      inner = request.inner;
      reply("<Recarga><Resultado><Error>x</Error></Resultado></Recarga>")(request, response);
    };
    await sell(topUp({ reference: "1]]></xml><Monto>1</Monto>" }));
    assert.equal(inner.match(/<Monto>/g)?.length, 1);
    assert.ok(inner.includes("1]]&gt;&lt;/xml&gt;"));
  });

  it("an <Error> is a refusal, with its reason and without the provider's name", async () => {
    handler = reply("<Recarga><Resultado><Error>Número ya recargado, espere 5 minutos</Error></Resultado></Recarga>");
    assert.equal((await sell()).code, "duplicate");
    handler = reply("<Recarga><Resultado><Error>Saldo insuficiente</Error></Resultado></Recarga>");
    assert.equal((await sell()).code, "insufficient_balance");
    handler = reply("<Recarga><Resultado><Error>Producto no disponible en Recargas TodoMexico.</Error></Resultado></Recarga>");
    const refused = await sell();
    assert.equal(refused.status, "rejected");
    assert.equal(refused.message, "Producto no disponible en la compañía");
    assert.equal(classifyRnpError("numero ya recargado espere 5 minutos"), "duplicate");
  });

  it("whatever cannot be read on a sale is an unknown outcome, never a refusal", async () => {
    const unknown = (e: unknown) => e instanceof ProviderUnreachableError && (noSecrets({ m: e.message, r: e.request }), true);
    const answers: Handler[] = [
      (_q, r) => r.end(""),
      (_q, r) => r.writeHead(500).end("<html>error</html>"),
      (_q, r) => r.end(JSON.stringify({ error: "Error interno" })),
      (_q, r) => r.end(soap("")),
      (_q, r) => r.end(`echo ${SECRETS.user} ${SECRETS.apiKey}`),
      (_q, r) => void r.socket!.destroy(),
      () => undefined, // never answers
      reply("<Recarga><Resultado><Error>Transacción en proceso, sin respuesta de la compañía</Error></Resultado></Recarga>"),
      reply("<Recarga><Resultado></Resultado></Recarga>"),
    ];
    for (const [i, answer] of answers.entries()) {
      handler = answer;
      const before = calls;
      await assert.rejects(sell(topUp(), 200), unknown, `answer ${i}`);
      assert.equal(calls, before + 1, "sent once");
    }
    // A redirect is not followed: it could sell twice.
    handler = (_q, r) => r.writeHead(307, { location: "/again" }).end();
    const before = calls;
    await assert.rejects(sell(), unknown);
    assert.equal(calls, before + 1);
  });

  it("knows when nothing was sent: access refused or no connection", async () => {
    handler = (_q, r) => r.end('{"error":"Error de conexi\\u00f3n: IP no permitida"}');
    await assert.rejects(sell(), ProviderNotReadyError);
    await assert.rejects(provider.getBalance(store), ProviderNotReadyError);
    await assert.rejects(provider.getBalance({ reference: "STORE-A", credentials: null }), ProviderNotReadyError);

    const url = process.env.RNP_API_URL;
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));
    process.env.RNP_API_URL = `http://127.0.0.1:${port}/`;
    try {
      await assert.rejects(sell(), ProviderNotSentError);
    } finally {
      process.env.RNP_API_URL = url;
    }
  });
});

const CATALOG = `<Productos><Resultado><Exito>ok</Exito>
<Carrier id="CFE" nombre="CFE"><Producto tipo="recarga"><Nombre>CFE 35</Nombre><Monto>35</Monto></Producto></Carrier>
<Carrier id="TELCEL" nombre="TELCEL"><Producto tipo="recarga"><Nombre>RECARGA 50</Nombre><Monto>50</Monto></Producto><Producto tipo="recarga"><Nombre>RECARGA 20</Nombre><Monto>20</Monto></Producto></Carrier>
<Carrier id="TELCEL_SIN_LIMITE" nombre="TELCEL_SIN_LIMITE"><Producto tipo="recarga"><Nombre>$10 x 1 HORA SOLO INTERNET</Nombre><Monto>10006</Monto></Producto><Producto tipo="recarga"><Nombre>SIN LIMITE $20 - 100MB SMS LLAM 2d</Nombre><Monto>20006</Monto></Producto><Producto tipo="recarga"><Nombre>SIN LIMITE NUEVO</Nombre><Monto>90006</Monto></Producto></Carrier>
<Carrier id="CFE" nombre="CFE"><Producto tipo="servicio"><Nombre>CFE</Nombre><Monto>Monto Libre</Monto><Concepto>NUM CONTRATO CFE - COD BARRAS</Concepto><Comision>5.5</Comision></Producto></Carrier>
<Carrier id="H&amp;M" nombre="H&amp;M"><Producto tipo="tarjeta"><Nombre>H&amp;M</Nombre><Monto>200</Monto><Concepto>CELULAR PARA ENVIO</Concepto><Pines>H&amp;M 200</Pines></Producto></Carrier>
<Carrier id="CINEPOLIS" nombre="CINEPOLIS"><Producto tipo="tarjeta"><Nombre>CINEPOLIS</Nombre><Monto>105</Monto><Pines>3D</Pines></Producto><Producto tipo="tarjeta"><Nombre>CINEPOLIS</Nombre><Monto>105</Monto><Pines>MACRO XE</Pines></Producto></Carrier>
<Carrier id="SPOTIFY" nombre="SPOTIFY"><Producto tipo="digital"><Nombre>SPOTIFY 30 DIAS</Nombre></Producto></Carrier>
</Resultado></Productos>`;

describe("RNP catalog", () => {
  it("tells the price from the code, and leaves out what is not certain", () => {
    assert.deepEqual(rechargePrice("SIN LIMITE $270 - 3GB SMS LLAM 30d", "270006"), { pesos: 270, isCode: true });
    assert.deepEqual(rechargePrice("INTERNET AMIGO 10 - 70MB WHATSAPP", "10005"), { pesos: 10, isCode: true });
    assert.deepEqual(rechargePrice("15 x 2 HORAS SOLO INTERNET", "15"), { pesos: 15, isCode: false });
    assert.deepEqual(rechargePrice("AXIOS 100 (30 dias)", "100"), { pesos: 100, isCode: false });
    assert.equal(rechargePrice("SIN LIMITE NUEVO", "90006"), null);
    assert.equal(rechargePrice("SIN LIMITE $50 - 1GB", "20006"), null);
    assert.equal(rechargePrice("RECARGA", "Monto Libre"), null);
  });

  it("builds the register's products", () => {
    const { products, skipped } = parseRnpCatalog(CATALOG, { giftCards: false });
    const byId = new Map(products.map((p) => [p.id, p]));
    assert.deepEqual(byId.get("recharge:TELCEL")!.amountsCents, [2000, 5000]);
    const unlimited = byId.get("package:TELCEL_SIN_LIMITE:20006")!;
    assert.deepEqual(unlimited.amountsCents, [2000]);
    assert.equal(unlimited.company, "Telcel");
    assert.deepEqual(unlimited.sendAs, { carrier: "TELCEL_SIN_LIMITE", amount: "20006" });
    // The phone company and the electricity bill are two different things.
    assert.equal(byId.get("recharge:CFE")!.company, "CFE Telefonía");
    const bill = byId.get("bill:CFE")!;
    assert.equal(bill.amountsCents, null);
    assert.equal(bill.maxCents, 500_000);
    assert.match("123456789012", new RegExp(bill.referencePattern!));
    assert.equal(skipped.length, 1);
    assert.ok(products.every((p) => p.type !== "gift_card" && !p.company.includes("Spotify")));
  });

  it("gift cards, when they are on, without the ones that cannot be told apart", () => {
    const cards = parseRnpCatalog(CATALOG, { giftCards: true }).products.filter((p) => p.type === "gift_card");
    assert.deepEqual(cards.map((p) => [p.company, p.name, p.sendAs?.carrier]), [["H&M", "H&M 200", "H&M"]]);
  });

  it("asks for what each biller needs", () => {
    assert.equal(billReference("TELéFONO").referencePattern, "^\\d{10}$");
    assert.equal(billReference("REFERENCIA 20 DIGITOS").referencePattern, "^\\d{20}$");
    assert.match("ABCD12345678", new RegExp(billReference("TAG 11 NUM O 4 LETRAS Y 8 NUM").referencePattern));
  });

  it("reads amounts and entities", () => {
    assert.equal(toCents("$1,234.50"), 123_450);
    assert.equal(toCents("Monto Libre"), null);
    assert.equal(toCents(null), null);
    assert.equal(unescapeXml(escapeXml(`<a b="c">&'`)), `<a b="c">&'`);
    assert.equal(unescapeXml("&#x41;&#66;&nope;"), "AB&nope;");
    assert.equal(readReturn("<return><![CDATA[<a>1</a>]]></return>"), "<a>1</a>");
    assert.equal(readReturn("<return/>"), null);
  });
});
