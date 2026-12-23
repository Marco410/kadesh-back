import { randomUUID } from "crypto";
import {
  balanceKindOf,
  ProviderUnreachableError,
  withTimeout,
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
 * Provider for development and tests. State lives in memory (lost on restart). The last four
 * digits of the reference choose what happens, so every case can be tried from the register:
 *
 *   …1111  rejected (invalid reference)
 *   …2222  answers late (`lateMs`): the register sees it "en proceso" and it ends approved
 *   …3333  answers late and ends rejected
 *   …4444  the request never reaches the provider: the status says not_found
 *   other  approved
 *
 * Insufficient balance happens for real: every store starts with the default balances and each
 * approved operation spends them (`setBalance` changes them in tests).
 */

const RECHARGE_AMOUNTS = [2000, 3000, 5000, 10000, 15000, 20000, 30000, 50000];

const PHONE = { referenceLabel: "Número a 10 dígitos", referencePattern: "^\\d{10}$" };

const CATALOG: ServiceProduct[] = [
  ...["Telcel", "AT&T", "Movistar", "Bait", "Virgin Mobile"].map((company) => ({
    id: `recharge-${company.toLowerCase().replace(/[^a-z]/g, "")}`,
    type: "recharge" as const,
    company,
    name: `Tiempo aire ${company}`,
    amountsCents: RECHARGE_AMOUNTS,
    minCents: null,
    maxCents: null,
    supportsDebtQuery: false,
    ...PHONE,
  })),
  {
    id: "package-telcel-internet",
    type: "package",
    company: "Telcel",
    name: "Paquete Internet Amigo",
    amountsCents: [5000, 10000, 20000],
    minCents: null,
    maxCents: null,
    supportsDebtQuery: false,
    ...PHONE,
  },
  {
    id: "package-att-unlimited",
    type: "package",
    company: "AT&T",
    name: "Paquete Ilimitado",
    amountsCents: [10000, 20000],
    minCents: null,
    maxCents: null,
    supportsDebtQuery: false,
    ...PHONE,
  },
  {
    id: "bill-cfe",
    type: "bill",
    company: "CFE",
    name: "Luz CFE",
    amountsCents: null,
    minCents: 100,
    maxCents: 1_500_000,
    supportsDebtQuery: true,
    referenceLabel: "Número de servicio (30 dígitos del código de barras)",
    referencePattern: "^\\d{12,30}$",
  },
  {
    id: "bill-telmex",
    type: "bill",
    company: "Telmex",
    name: "Telmex",
    amountsCents: null,
    minCents: 100,
    maxCents: 1_000_000,
    supportsDebtQuery: true,
    referenceLabel: "Teléfono a 10 dígitos",
    referencePattern: "^\\d{10}$",
  },
  {
    id: "bill-water",
    type: "bill",
    company: "Agua municipal",
    name: "Agua",
    amountsCents: null,
    minCents: 100,
    maxCents: 1_000_000,
    supportsDebtQuery: false,
    referenceLabel: "Número de cuenta",
    referencePattern: "^[0-9A-Za-z]{6,20}$",
  },
  ...[
    { company: "Google Play", id: "gift-google-play" },
    { company: "Spotify", id: "gift-spotify" },
  ].map(({ company, id }) => ({
    id,
    type: "gift_card" as const,
    company,
    name: `Tarjeta ${company}`,
    amountsCents: [10000, 20000, 50000],
    minCents: null,
    maxCents: null,
    supportsDebtQuery: false,
    referenceLabel: "Teléfono del cliente (para mandarle el código)",
    referencePattern: "^\\d{10}$",
  })),
];

type Operation = {
  externalId: string;
  storeRef: string;
  final: "approved" | "rejected";
  folio: string | null;
  /** Before this moment the provider still says pending. */
  settledAt: number;
};

export type MockProviderOptions = {
  latencyMs?: number;
  lateMs?: number;
  startingBalance?: ProviderBalance;
};

export class MockProvider implements ServicePaymentProvider {
  readonly name = "mock" as const;
  readonly supportsStatusQuery: boolean = true;
  private readonly balances = new Map<string, ProviderBalance>();
  private readonly operations = new Map<string, Operation>();
  private readonly latencyMs: number;
  private readonly lateMs: number;
  private readonly startingBalance: ProviderBalance;
  /** How many sales reached the provider: tests check that nothing was sent twice. */
  sellCalls = 0;
  statusCalls = 0;

  constructor(options: MockProviderOptions = {}) {
    this.latencyMs = options.latencyMs ?? 400;
    this.lateMs = options.lateMs ?? 20_000;
    this.startingBalance = options.startingBalance ?? { rechargesCents: 150_000, servicesCents: 300_000 };
  }

  setBalance(store: ProviderStore, balance: ProviderBalance): void {
    this.balances.set(store.reference, { ...balance });
  }

  private balanceOf(store: ProviderStore): ProviderBalance {
    let balance = this.balances.get(store.reference);
    if (!balance) {
      balance = { ...this.startingBalance };
      this.balances.set(store.reference, balance);
    }
    return balance;
  }

  /** `detached`: a late answer nobody waits for anymore must not keep the process (or a test) alive. */
  private wait(ms: number, detached = false): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      if (detached) timer.unref();
    });
  }

  async getBalance(store: ProviderStore): Promise<ProviderBalance> {
    await this.wait(Math.min(this.latencyMs, 50));
    return { ...this.balanceOf(store) };
  }

  async getCatalog(): Promise<ServiceProduct[]> {
    return CATALOG.map((p) => ({ ...p }));
  }

  async queryDebt(store: ProviderStore, productId: string, reference: string): Promise<DebtResult> {
    const product = CATALOG.find((p) => p.id === productId);
    if (!product?.supportsDebtQuery) return { available: false };
    await this.wait(this.latencyMs);
    // A stable amount per reference: between $150 and $1,149.
    const digits = reference.replace(/\D/g, "").slice(-5) || "0";
    const amountCents = 15_000 + (Number(digits) % 1000) * 100;
    const request = { productId, reference, store: store.reference };
    const response = { amountCents, dueDate: "2027-01-15", holderName: "CLIENTE DE PRUEBA" };
    return { available: true, amountCents, dueDate: response.dueDate, holderName: response.holderName, request, response };
  }

  async sell(store: ProviderStore, input: SellInput, options: { timeoutMs: number }): Promise<SellResult> {
    const request = { store: store.reference, ...input };
    const scenario = input.reference.slice(-4);
    if (scenario === "4444") {
      await this.wait(Math.min(this.latencyMs, options.timeoutMs));
      throw new ProviderUnreachableError("Connection reset before the provider received the request", request);
    }
    this.sellCalls += 1;
    const product = CATALOG.find((p) => p.id === input.productId);
    if (!product) {
      return { status: "rejected", folio: null, message: "Producto inexistente", code: "rejected", request, response: { error: "unknown product" } };
    }

    // Decided at once (no await before it), so two registers cannot both spend the same balance.
    const balance = this.balanceOf(store);
    const kind = balanceKindOf(product.type);
    const cost = input.amountCents + (product.type === "bill" ? 700 : 0);
    const available = kind === "services" ? balance.servicesCents : balance.rechargesCents;
    let final: Operation["final"] = "approved";
    let code: SellResult["code"] = null;
    let message: string | null = null;
    if (available < cost) {
      final = "rejected";
      code = "insufficient_balance";
      message = "Saldo insuficiente";
    } else if (scenario === "1111") {
      final = "rejected";
      code = "invalid_reference";
      message = "Referencia inválida";
    } else if (scenario === "3333") {
      final = "rejected";
      code = "rejected";
      message = "Operación declinada por la compañía";
    }
    if (final === "approved") {
      if (kind === "services") balance.servicesCents -= cost;
      else balance.rechargesCents -= cost;
    }
    const folio = final === "approved" ? `MOCK-${randomUUID().slice(0, 8).toUpperCase()}` : null;
    const late = scenario === "2222" || scenario === "3333";
    this.operations.set(input.externalId, {
      externalId: input.externalId,
      storeRef: store.reference,
      final,
      folio,
      settledAt: Date.now() + (late ? this.lateMs : 0),
    });

    const answer = (async (): Promise<SellResult> => {
      await this.wait(late ? this.lateMs : this.latencyMs, late);
      const redeemCode = final === "approved" && product.type === "gift_card" ? `MOCK-${randomUUID().slice(0, 13).toUpperCase()}` : null;
      return { status: final, folio, message, code, redeemCode, request, response: { status: final, folio, message, redeemCode } };
    })();
    return withTimeout(answer, options.timeoutMs, request);
  }

  async getStatus(store: ProviderStore, externalId: string, options: { timeoutMs: number }): Promise<StatusResult> {
    const request = { store: store.reference, externalId };
    this.statusCalls += 1;
    const answer = (async (): Promise<StatusResult> => {
      await this.wait(Math.min(this.latencyMs, 50));
      const op = this.operations.get(externalId);
      if (!op || op.storeRef !== store.reference) {
        return { status: "not_found", folio: null, message: null, request, response: { status: "not_found" } };
      }
      if (Date.now() < op.settledAt) return { status: "pending", folio: null, message: null, request, response: { status: "pending" } };
      const message = op.final === "rejected" ? "Operación declinada por la compañía" : null;
      return { status: op.final, folio: op.folio, message, request, response: { status: op.final, folio: op.folio } };
    })();
    return withTimeout(answer, options.timeoutMs, request);
  }
}
