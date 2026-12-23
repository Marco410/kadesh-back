import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_SERVICE_RECONCILE_TAKE, POS_SERVICE_STATUS, type PosServiceStatus } from "../../models/Pos/constants";
import { isUniqueViolation } from "../store/orders";
import { posPrisma, posRuleError, unwrap } from "./errors";
import {
  profitOf,
  reconcileServicePayments,
  ServicePaymentError,
  type ServiceAccount,
  type ServicePaymentRepo,
  type ServicePaymentRow,
} from "../servicePayments/core";
import { decrypt } from "../helpers/encryption";
import { MockProvider } from "../servicePayments/mockProvider";
import { getServiceProvider } from "../servicePayments/provider";
import type { ProviderBalance, ServiceProduct } from "../servicePayments/types";

/**
 * Database side of services and top-ups (PosServiceAccount, PosServicePayment): the Prisma
 * repository the core logic runs on, the business's account (cached a minute) and the GraphQL
 * shapes the register and the panel read. See utils/servicePayments/core.ts for the rules.
 */

export const POS_SERVICE_TYPEDEFS = `
  type PosServiceProduct {
    id: ID!
    "recharge | package | bill | gift_card"
    type: String!
    company: String!
    name: String!
    "Fixed amounts; null when any amount between min and max is allowed."
    amountsCents: [Int!]
    minCents: Int
    maxCents: Int
    supportsDebtQuery: Boolean!
    referenceLabel: String!
    referencePattern: String
  }

  type PosServiceBalance {
    rechargesCents: Int!
    servicesCents: Int!
    lowRecharges: Boolean!
    lowServices: Boolean!
  }

  type PosDepositAccount {
    bank: String!
    holder: String!
    clabe: String!
  }

  type PosServiceAccountInfo {
    "Services are on for this business."
    active: Boolean!
    "The store's reference with RNP: the concept of its deposits."
    storeReference: String
    "What goes in the concept of its deposits: the portal's bank reference, or the store's reference."
    depositReference: String
    "Where it transfers to top up its recharges balance. Null until Kadesh types it."
    rechargesDeposit: PosDepositAccount
    "Where it transfers to top up its services balance."
    servicesDeposit: PosDepositAccount
    rechargeCommissionBps: Int!
    billFeeCents: Int!
    lowRechargesCents: Int!
    lowServicesCents: Int!
    "What the provider charges the store for each bill payment."
    billProviderCostCents: Int!
    "The person may change the fee, the commission and the alerts (services.manage)."
    canManage: Boolean!
  }

  "The business's request to turn services on, and how it is going."
  type PosServiceRequestInfo {
    "none | requested | in_review | active | paused"
    state: String!
    requestedAt: String
    reviewStartedAt: String
    activatedAt: String
    "Who asked, as saved with the request; before it, the signed-in account's own name and email."
    fullName: String!
    email: String!
    "The register can charge services now. False while active when the provider's reference or key is missing."
    canCharge: Boolean!
  }

  "A service payment as the register and the panel read it. Not the generated PosServicePayment list type, which has other fields."
  type PosServicePaymentView {
    id: ID!
    clientUuid: String!
    type: String!
    productName: String
    carrier: String
    reference: String!
    amountCents: Int!
    feeCents: Int!
    "What the customer pays: amount + fee."
    totalCents: Int!
    "pending | approved | rejected | unconfirmed"
    status: String!
    folio: String
    message: String
    "The provider never got it: a new attempt is safe."
    retryable: Boolean!
    needsManualReview: Boolean!
    "When the register may ask again (unconfirmed only)."
    nextCheckAt: String
    createdAt: String!
    resolvedAt: String
    staffName: String
    registerName: String
    branchName: String
    "Fee + commission − provider cost. Null without cost.view."
    profitCents: Int
    commissionCents: Int
    providerCostCents: Int
  }

  type PosServicePaymentPage {
    total: Int!
    items: [PosServicePaymentView!]!
  }

  type PosServiceDebt {
    available: Boolean!
    amountCents: Int
    dueDate: String
    holderName: String
  }

  type PosServicePayResult {
    payment: PosServicePaymentView!
    "The balances after the operation (null when the provider could not be asked)."
    balance: PosServiceBalance
  }
`;

/* ---------- Account ---------- */

const ACCOUNT_TTL_MS = 60_000;
const ACCOUNT_CACHE_MAX = 500;
const accountCache = new Map<string, { at: number; account: StoredServiceAccount }>();

export function clearServiceAccountCache(companyId?: string | null): void {
  if (companyId) accountCache.delete(companyId);
  else accountCache.clear();
}

/**
 * A business's services settings as stored, or the defaults when it has no row yet. Services are
 * locked until Kadesh activates the store (`activatedAt`). `id` is null until the first save, and
 * `storeReference` and `apiKeyEnc` are null until Kadesh types what RNP gave the store. The cache
 * keeps the API key encrypted: it is decrypted only for a call (`withCredentials`).
 */
export type StoredServiceAccount = Omit<ServiceAccount, "storeReference" | "apiKey"> & {
  storeReference: string | null;
  apiKeyEnc: string | null;
  /** The store's deposits: the concept and the two accounts it transfers to. */
  portalBankReference: string | null;
  depositRechargesBank: string | null;
  depositRechargesHolder: string | null;
  depositRechargesClabe: string | null;
  depositServicesBank: string | null;
  depositServicesHolder: string | null;
  depositServicesClabe: string | null;
  activatedAt: Date | null;
};

export const DEFAULT_SERVICE_ACCOUNT = {
  isActive: true,
  rechargeCommissionBps: 0,
  billFeeCents: 1000,
  lowRechargesCents: 50_000,
  lowServicesCents: 100_000,
} as const;

/** Activated by Kadesh, not paused, and a provider is configured on this server. */
export function servicesAvailable(account: Pick<StoredServiceAccount, "isActive" | "activatedAt">): boolean {
  return !!account.activatedAt && account.isActive && getServiceProvider() !== null;
}

const DEPOSIT_SELECT = {
  portalBankReference: true,
  depositRechargesBank: true,
  depositRechargesHolder: true,
  depositRechargesClabe: true,
  depositServicesBank: true,
  depositServicesHolder: true,
  depositServicesClabe: true,
} as const;

const NO_DEPOSIT = {
  portalBankReference: null,
  depositRechargesBank: null,
  depositRechargesHolder: null,
  depositRechargesClabe: null,
  depositServicesBank: null,
  depositServicesHolder: null,
  depositServicesClabe: null,
};

/** How the store deposits, as its own people see it. */
export function depositInfo(account: StoredServiceAccount) {
  const view = (bank: string | null, holder: string | null, clabe: string | null) => (bank && holder && clabe ? { bank, holder, clabe } : null);
  return {
    depositReference: account.portalBankReference || account.storeReference,
    rechargesDeposit: view(account.depositRechargesBank, account.depositRechargesHolder, account.depositRechargesClabe),
    servicesDeposit: view(account.depositServicesBank, account.depositServicesHolder, account.depositServicesClabe),
  };
}

export async function loadServiceAccount(context: KeystoneContext, companyId: string): Promise<StoredServiceAccount> {
  const hit = accountCache.get(companyId);
  if (hit && Date.now() - hit.at < ACCOUNT_TTL_MS) return hit.account;
  const row = unwrap(
    await posPrisma(context).posServiceAccount.findFirst({
      where: { companyId },
      select: {
        id: true,
        storeReference: true,
        apiKeyEnc: true,
        ...DEPOSIT_SELECT,
        activatedAt: true,
        isActive: true,
        rechargeCommissionBps: true,
        billFeeCents: true,
        lowRechargesCents: true,
        lowServicesCents: true,
      },
    }),
  ) as Omit<StoredServiceAccount, "companyId"> | null;
  const account: StoredServiceAccount = row
    ? { ...row, companyId, storeReference: row.storeReference?.trim() || null, apiKeyEnc: row.apiKeyEnc || null }
    : { id: null, companyId, storeReference: null, apiKeyEnc: null, activatedAt: null, ...NO_DEPOSIT, ...DEFAULT_SERVICE_ACCOUNT };
  if (accountCache.size >= ACCOUNT_CACHE_MAX) accountCache.clear();
  accountCache.set(companyId, { at: Date.now(), account });
  return account;
}

/** Services on for this business (reports and settings do not need the store's reference). */
export async function requireServicesOn(context: KeystoneContext, companyId: string): Promise<StoredServiceAccount> {
  const account = await loadServiceAccount(context, companyId);
  if (!servicesAvailable(account)) {
    throw posRuleError("Los servicios y recargas no están activos en este negocio.", "services_off");
  }
  return account;
}

/**
 * The store's reference and its own API key, ready for a call, or null when RNP has not registered
 * it yet (no reference or no key) or the stored key cannot be read. The mock needs neither, so
 * outside production every business can try it. The key is never logged: a failure says only
 * which business.
 */
export function withCredentials(account: StoredServiceAccount): ServiceAccount | null {
  const { apiKeyEnc, activatedAt: _activatedAt, ...rest } = account;
  if (getServiceProvider() instanceof MockProvider) {
    return { ...rest, storeReference: account.storeReference ?? `MOCK-${account.companyId}`, apiKey: null };
  }
  if (!account.storeReference || !apiKeyEnc) return null;
  let apiKey: string;
  try {
    apiKey = decrypt(apiKeyEnc);
  } catch {
    console.error("[services] the stored API key cannot be decrypted", { companyId: account.companyId });
    return null;
  }
  return { ...rest, storeReference: account.storeReference, apiKey };
}

/**
 * The business's account, ready to talk to the provider: on, and with the reference and API key
 * RNP gave the store.
 */
export async function requireServiceAccount(context: KeystoneContext, companyId: string): Promise<ServiceAccount> {
  const account = withCredentials(await requireServicesOn(context, companyId));
  if (!account) {
    throw posRuleError(
      "Tu tienda aún no tiene su referencia de servicios. Escríbenos a soporte para activarla.",
      "services_not_registered",
    );
  }
  return account;
}

/** The business's row, created with the defaults the first time it is saved. Returns its id. */
export async function ensureServiceAccountRow(context: KeystoneContext, companyId: string): Promise<string> {
  const row = unwrap(
    await posPrisma(context).posServiceAccount.upsert({
      where: { key: companyId },
      create: { key: companyId, company: { connect: { id: companyId } }, ...DEFAULT_SERVICE_ACCOUNT },
      update: {},
      select: { id: true },
    }),
  ) as { id: string };
  clearServiceAccountCache(companyId);
  return row.id;
}

/**
 * Asks the provider about the business's operations still waiting for an answer, before a read
 * shows them (register, cut, report) or a shift is closed. One indexed query when there are none;
 * at most POS_SERVICE_RECONCILE_TAKE provider calls when there are. Never fails the read.
 */
export async function reconcileOnRead(
  context: KeystoneContext,
  companyId: string,
  options: { shiftId?: string; force?: boolean } = {},
): Promise<void> {
  try {
    const provider = getServiceProvider();
    if (!provider) return;
    const stored = await loadServiceAccount(context, companyId);
    if (!servicesAvailable(stored)) return;
    const account = withCredentials(stored);
    if (!account) return;
    const deps = { repo: prismaServicePaymentRepo(context, account.id), provider, apiKey: account.apiKey };
    await reconcileServicePayments(deps, companyId, new Date(), POS_SERVICE_RECONCILE_TAKE, options);
  } catch (error) {
    console.error("[reconcileOnRead]", error);
  }
}

export function toServiceError(error: unknown): never {
  if (error instanceof ServicePaymentError) throw posRuleError(error.message, error.reason, error.details);
  throw error;
}

export function balanceInfo(balance: ProviderBalance, account: Pick<ServiceAccount, "lowRechargesCents" | "lowServicesCents">) {
  return {
    rechargesCents: balance.rechargesCents,
    servicesCents: balance.servicesCents,
    lowRecharges: balance.rechargesCents < account.lowRechargesCents,
    lowServices: balance.servicesCents < account.lowServicesCents,
  };
}

export function productInfo(p: ServiceProduct) {
  return { ...p, amountsCents: p.amountsCents ?? null };
}

/* ---------- Repository ---------- */

const ROW_SELECT = {
  id: true,
  companyId: true,
  clientUuid: true,
  externalId: true,
  storeReference: true,
  type: true,
  productId: true,
  productName: true,
  carrier: true,
  reference: true,
  amountCents: true,
  feeCents: true,
  providerCostCents: true,
  commissionCents: true,
  status: true,
  folio: true,
  message: true,
  retryable: true,
  needsManualReview: true,
  checkAttempts: true,
  nextCheckAt: true,
  providerRequest: true,
  providerResponse: true,
  providerLog: true,
  createdAt: true,
  resolvedAt: true,
  shiftId: true,
  registerId: true,
  branchId: true,
  staffId: true,
} as const;

function fromDb(row: any): ServicePaymentRow {
  return { ...row, providerLog: Array.isArray(row.providerLog) ? row.providerLog : [] };
}

export function prismaServicePaymentRepo(context: KeystoneContext, accountId: string | null = null): ServicePaymentRepo {
  const prisma = posPrisma(context);
  const findByClientUuid = async (companyId: string, clientUuid: string) => {
    const row = unwrap(await prisma.posServicePayment.findFirst({ where: { companyId, clientUuid }, select: ROW_SELECT }));
    return row ? fromDb(row) : null;
  };
  return {
    findByClientUuid,
    async insert(row) {
      const connect = (id: string | null) => (id ? { connect: { id } } : undefined);
      try {
        const created = unwrap(
          await prisma.posServicePayment.create({
            data: {
              company: { connect: { id: row.companyId } },
              account: connect(accountId),
              branch: connect(row.branchId),
              register: connect(row.registerId),
              shift: connect(row.shiftId),
              staff: connect(row.staffId),
              clientUuid: row.clientUuid,
              externalId: row.externalId,
              storeReference: row.storeReference,
              type: row.type,
              productId: row.productId,
              productName: row.productName,
              carrier: row.carrier,
              reference: row.reference,
              amountCents: row.amountCents,
              feeCents: row.feeCents,
              providerCostCents: row.providerCostCents,
              commissionCents: row.commissionCents,
              status: row.status,
              retryable: row.retryable,
              needsManualReview: row.needsManualReview,
              checkAttempts: row.checkAttempts,
              providerRequest: row.providerRequest as any,
              providerLog: row.providerLog as any,
            },
            select: ROW_SELECT,
          }),
        );
        return { row: fromDb(created), created: true };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const existing = await findByClientUuid(row.companyId, row.clientUuid);
        if (!existing) throw error;
        return { row: existing, created: false };
      }
    },
    async transition(id, from, patch) {
      const data: Record<string, unknown> = { ...patch };
      // A JSON column takes no plain null: an empty answer is simply not written.
      if (data.providerResponse == null) delete data.providerResponse;
      const result = unwrap(
        await prisma.posServicePayment.updateMany({
          where: { id, status: from.status, ...(from.checkAttempts !== undefined ? { checkAttempts: from.checkAttempts } : {}) },
          data,
        }),
      ) as { count: number };
      if (!result.count) return null;
      const row = unwrap(await prisma.posServicePayment.findUnique({ where: { id }, select: ROW_SELECT }));
      return row ? fromDb(row) : null;
    },
    async findById(companyId, id) {
      const row = unwrap(await prisma.posServicePayment.findFirst({ where: { id, companyId }, select: ROW_SELECT }));
      return row ? fromDb(row) : null;
    },
    async findDue(companyId, now, take, options = {}) {
      const rows = unwrap(
        await prisma.posServicePayment.findMany({
          where: {
            companyId,
            ...(options.shiftId ? { shiftId: options.shiftId } : {}),
            OR: [
              { status: POS_SERVICE_STATUS.UNCONFIRMED, needsManualReview: false, ...(options.force ? {} : { nextCheckAt: { lte: now } }) },
              { status: POS_SERVICE_STATUS.PENDING, createdAt: { lt: new Date(now.getTime() - 60_000) } },
            ],
          },
          orderBy: { nextCheckAt: "asc" },
          take,
          select: ROW_SELECT,
        }),
      ) as any[];
      return rows.map(fromDb);
    },
  };
}

/* ---------- GraphQL shape ---------- */

export type PaymentNames = { staffName?: string | null; registerName?: string | null; branchName?: string | null };

export function paymentInfo(row: ServicePaymentRow, names: PaymentNames, canSeeProfit: boolean) {
  return {
    id: row.id,
    clientUuid: row.clientUuid,
    type: row.type,
    productName: row.productName,
    carrier: row.carrier,
    reference: row.reference,
    amountCents: row.amountCents,
    feeCents: row.feeCents,
    totalCents: row.amountCents + row.feeCents,
    status: row.status as PosServiceStatus,
    folio: row.folio,
    message: row.message,
    retryable: row.retryable,
    needsManualReview: row.needsManualReview,
    nextCheckAt: row.status === POS_SERVICE_STATUS.UNCONFIRMED && row.nextCheckAt ? new Date(row.nextCheckAt).toISOString() : null,
    createdAt: new Date(row.createdAt).toISOString(),
    resolvedAt: row.resolvedAt ? new Date(row.resolvedAt).toISOString() : null,
    staffName: names.staffName ?? null,
    registerName: names.registerName ?? null,
    branchName: names.branchName ?? null,
    profitCents: canSeeProfit ? profitOf(row) : null,
    commissionCents: canSeeProfit ? row.commissionCents : null,
    providerCostCents: canSeeProfit ? row.providerCostCents : null,
  };
}

/** The names of a page of operations: three lookups by id, however many rows. */
export async function loadPaymentNames(context: KeystoneContext, companyId: string, rows: Array<Pick<ServicePaymentRow, "staffId" | "registerId" | "branchId">>) {
  const prisma = posPrisma(context);
  const ids = (key: "staffId" | "registerId" | "branchId") => [...new Set(rows.map((r) => r[key]).filter((v): v is string => !!v))];
  const [staff, registers, branches] = await Promise.all([
    ids("staffId").length ? prisma.posStaff.findMany({ where: { companyId, id: { in: ids("staffId") } }, select: { id: true, displayName: true } }) : [],
    ids("registerId").length ? prisma.posRegister.findMany({ where: { companyId, id: { in: ids("registerId") } }, select: { id: true, name: true } }) : [],
    ids("branchId").length ? prisma.posBranch.findMany({ where: { companyId, id: { in: ids("branchId") } }, select: { id: true, name: true } }) : [],
  ]);
  const staffName = new Map((unwrap(staff) as any[]).map((s) => [s.id, s.displayName as string]));
  const registerName = new Map((unwrap(registers) as any[]).map((r) => [r.id, r.name as string]));
  const branchName = new Map((unwrap(branches) as any[]).map((b) => [b.id, b.name as string]));
  return (row: Pick<ServicePaymentRow, "staffId" | "registerId" | "branchId">): PaymentNames => ({
    staffName: row.staffId ? staffName.get(row.staffId) ?? null : null,
    registerName: row.registerId ? registerName.get(row.registerId) ?? null : null,
    branchName: row.branchId ? branchName.get(row.branchId) ?? null : null,
  });
}
