import { randomUUID } from "crypto";
import {
  POS_CARD_CHARGE_OPEN,
  POS_CARD_CHARGE_STATUS,
  POS_CARD_CHECK_STALE_MS,
  POS_CARD_FINALIZE_MAX_ATTEMPTS,
  POS_CARD_ORDER_EXPIRATION,
  POS_CARD_ORDER_EXPIRATION_MS,
  type PosCardChargeStatus,
} from "../../models/Pos/constants";
import { CardAccountError } from "./tokens";
import { CardProviderError, type CardProvider, type OrderSnapshot } from "./types";

/**
 * The life of a card charge, apart from the database and the provider so it can be tested
 * (core.test.ts). The rules that keep the customer's money safe:
 *
 * 1. A register has at most one open charge. Pressing "Cobrar" again (double click, retry, reload)
 *    with the same `attemptKey` returns the same charge and the same order; with another key while
 *    one is open, it is refused. A second order is never sent while the first may still be charged.
 * 2. The row is saved before calling the provider. If the provider's answer is lost, the order is
 *    found again: the next check repeats the same idempotent create, and the webhook carries our id
 *    (`external_reference`).
 * 3. A status only moves forward (waiting → approved → paid, or waiting → rejected/canceled/expired);
 *    a repeated or late notification changes nothing.
 * 4. Approved means the money was taken: the sale is saved with the prepared checkout, and if that
 *    fails every later check tries again; after POS_CARD_FINALIZE_MAX_ATTEMPTS it goes to review,
 *    never to rejected.
 * 5. The provider is asked only when the webhook has been quiet for POS_CARD_CHECK_STALE_MS, and
 *    one request at a time per charge (the claim on `lastCheckedAt`).
 */

export type ChargeRow = {
  id: string;
  companyId: string;
  registerId: string;
  shiftId: string;
  terminalId: string;
  clientUuid: string;
  attemptKey: string;
  saleId: string;
  amountCents: number;
  status: PosCardChargeStatus;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  providerStatus: string | null;
  providerStatusDetail: string | null;
  cardLast4: string | null;
  cardBrand: string | null;
  cardType: string | null;
  installments: number | null;
  authorizationCode: string | null;
  message: string | null;
  cancelRequested: boolean;
  finalizeAttempts: number;
  refundedCents: number;
  lastCheckedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
};

export type ChargePatch = Partial<Omit<ChargeRow, "id" | "companyId" | "createdAt">> & {
  providerResponse?: unknown;
  resolvedAt?: Date | null;
  /** Appended to `providerLog`. */
  log?: Record<string, unknown>;
};

export interface ChargeRepo {
  findById(companyId: string, id: string): Promise<ChargeRow | null>;
  findByAttempt(companyId: string, attemptKey: string): Promise<ChargeRow | null>;
  /** Any company: the webhook names only the order. */
  findByOrderId(orderId: string): Promise<ChargeRow | null>;
  findOpenForRegister(companyId: string, registerId: string): Promise<ChargeRow[]>;
  insert(row: ChargeRow & { extra: Record<string, unknown> }): Promise<void>;
  /** Writes only when the row's status is one of `statusIn` (when given) and, with `checkedBefore`, when it was not checked since. */
  update(companyId: string, id: string, patch: ChargePatch, guard?: { statusIn?: readonly string[]; checkedBefore?: Date }): Promise<boolean>;
}

export type ChargeDeps = {
  repo: ChargeRepo;
  provider: CardProvider;
  /** A valid access token of the company's account (renewed when it is about to expire). */
  accessToken(companyId: string): Promise<string>;
  /** Saves the sale of an approved charge. Idempotent: the sale's id and clientUuid are fixed. */
  finalize(charge: ChargeRow): Promise<void>;
  now(): Date;
};

export class CardRuleError extends Error {
  constructor(message: string, readonly reason: string) {
    super(message);
    this.name = "CardRuleError";
  }
}

const S = POS_CARD_CHARGE_STATUS;
const FINAL: readonly string[] = [S.PAID, S.REJECTED, S.CANCELED, S.EXPIRED, S.ERROR, S.REVIEW];

/** What a rejected card means for the cashier. */
export function rejectionMessage(detail: string | null): string {
  switch (detail) {
    case "insufficient_amount":
    case "insufficient_funds":
      return "Fondos insuficientes.";
    case "rejected_by_issuer":
    case "rejected_by_bank":
      return "El banco rechazó la tarjeta.";
    case "high_risk":
    case "rejected_high_risk":
      return "Mercado Pago rechazó el cobro por seguridad.";
    case "invalid_card":
    case "card_disabled":
    case "expired_card":
      return "La tarjeta no es válida o está vencida.";
    case "max_attempts_exceeded":
      return "Se agotaron los intentos con esta tarjeta.";
    default:
      return "La terminal rechazó el cobro.";
  }
}

/** Why the provider would not create the order. */
export function createErrorMessage(error: CardProviderError): string {
  switch (error.code) {
    case "already_queued_order_for_terminal":
      return "La terminal tiene otro cobro pendiente. Cancélalo en la terminal y vuelve a intentar.";
    case "forbidden_checking_terminal_owner":
    case "terminal_not_found":
      return "Esta terminal no pertenece a la cuenta de Mercado Pago conectada. Revísala en Configuración → Cobro con tarjeta.";
    case "terminal_not_in_pdv_mode":
    case "terminal_not_integrated":
      return "La terminal no está en modo integrado. Actívalo en Configuración → Cobro con tarjeta.";
    default:
      return `Mercado Pago no aceptó el cobro${error.message ? `: ${error.message}` : "."}`;
  }
}

/** The charge's status for an order snapshot, and what to write with it. */
export function statusFromSnapshot(snapshot: OrderSnapshot, current: ChargeRow): { status: PosCardChargeStatus; message: string | null } {
  switch (snapshot.status) {
    case "processed": {
      const paymentOk = !snapshot.payment?.status || ["processed", "approved", "accredited"].includes(snapshot.payment.status);
      return paymentOk
        ? { status: S.APPROVED, message: null }
        : { status: S.REJECTED, message: rejectionMessage(snapshot.payment?.statusDetail ?? null) };
    }
    case "refunded":
      // Refunded before its sale existed: someone gave the money back outside the POS.
      return current.status === S.PAID
        ? { status: S.PAID, message: current.message }
        : { status: S.REVIEW, message: "El cobro se reembolsó desde Mercado Pago antes de guardar la venta." };
    case "failed":
      return { status: S.REJECTED, message: rejectionMessage(snapshot.payment?.statusDetail ?? snapshot.statusDetail) };
    case "canceled":
      return {
        status: S.CANCELED,
        message: snapshot.statusDetail === "canceled_on_terminal" ? "Se canceló en la terminal." : "Cobro cancelado.",
      };
    case "expired":
      return { status: S.EXPIRED, message: "La terminal no recibió la tarjeta a tiempo." };
    case "action_required":
      return { status: S.WAITING, message: "Revisa la terminal: pide una acción al cliente." };
    case "created":
    case "at_terminal":
      return { status: S.WAITING, message: null };
    default:
      return { status: current.status, message: current.message };
  }
}

function snapshotPatch(snapshot: OrderSnapshot): ChargePatch {
  return {
    providerOrderId: snapshot.orderId || undefined,
    providerStatus: snapshot.status,
    providerStatusDetail: snapshot.payment?.statusDetail ?? snapshot.statusDetail,
    providerPaymentId: snapshot.payment?.id || undefined,
    cardLast4: snapshot.payment?.last4 ?? undefined,
    cardBrand: snapshot.payment?.brand ?? undefined,
    cardType: snapshot.payment?.type ?? undefined,
    installments: snapshot.payment?.installments ?? undefined,
    authorizationCode: snapshot.payment?.authorizationCode ?? undefined,
    refundedCents: snapshot.refundedCents,
    providerResponse: snapshot.raw,
  };
}

/**
 * Applies what the provider says to the charge. Only forward moves are written: a final charge
 * keeps its status (a late notification only updates the refunded amount of a paid one).
 */
export async function applySnapshot(deps: ChargeDeps, charge: ChargeRow, snapshot: OrderSnapshot, source: string): Promise<ChargeRow> {
  if (snapshot.amountCents != null && snapshot.amountCents !== charge.amountCents && snapshot.status === "processed") {
    // Never expected: the order is ours and its amount fixed. A person looks at it.
    await deps.repo.update(charge.companyId, charge.id, { ...snapshotPatch(snapshot), status: S.REVIEW, message: "El monto cobrado no coincide con la venta.", resolvedAt: deps.now(), log: { at: deps.now().toISOString(), source, status: snapshot.status, amountMismatch: snapshot.amountCents } }, { statusIn: POS_CARD_CHARGE_OPEN });
    return (await deps.repo.findById(charge.companyId, charge.id)) ?? charge;
  }
  const { status, message } = statusFromSnapshot(snapshot, charge);
  if (FINAL.includes(charge.status)) {
    if (charge.status === S.PAID && snapshot.refundedCents !== charge.refundedCents) {
      await deps.repo.update(charge.companyId, charge.id, { refundedCents: snapshot.refundedCents, providerStatus: snapshot.status, log: { at: deps.now().toISOString(), source, status: snapshot.status, refundedCents: snapshot.refundedCents } });
    }
    return (await deps.repo.findById(charge.companyId, charge.id)) ?? charge;
  }
  const patch: ChargePatch = {
    ...snapshotPatch(snapshot),
    lastCheckedAt: deps.now(),
    log: { at: deps.now().toISOString(), source, status: snapshot.status, detail: snapshot.payment?.statusDetail ?? snapshot.statusDetail },
  };
  if (status !== charge.status || message !== charge.message) {
    patch.status = status;
    patch.message = message;
    if (FINAL.includes(status)) patch.resolvedAt = deps.now();
  }
  await deps.repo.update(charge.companyId, charge.id, patch, { statusIn: POS_CARD_CHARGE_OPEN });
  const fresh = (await deps.repo.findById(charge.companyId, charge.id)) ?? charge;
  return fresh.status === S.APPROVED ? finalizeCharge(deps, fresh, source) : fresh;
}

/** Saves the sale of an approved charge; on failure it stays approved and the next read tries again. */
export async function finalizeCharge(deps: ChargeDeps, charge: ChargeRow, source: string): Promise<ChargeRow> {
  if (charge.status !== S.APPROVED) return charge;
  try {
    await deps.finalize(charge);
    await deps.repo.update(
      charge.companyId,
      charge.id,
      { status: S.PAID, message: null, resolvedAt: deps.now(), log: { at: deps.now().toISOString(), source, finalized: true } },
      { statusIn: [S.APPROVED] },
    );
  } catch (error) {
    const attempts = charge.finalizeAttempts + 1;
    const review = attempts >= POS_CARD_FINALIZE_MAX_ATTEMPTS;
    await deps.repo.update(
      charge.companyId,
      charge.id,
      {
        finalizeAttempts: attempts,
        ...(review
          ? { status: S.REVIEW, message: "La terminal cobró pero la venta no se pudo guardar. Revísala en Ventas → Cobros con tarjeta.", resolvedAt: deps.now() }
          : { message: "Cobro aprobado. Guardando la venta…" }),
        log: { at: deps.now().toISOString(), source, finalizeError: String((error as Error)?.message ?? error).slice(0, 300) },
      },
      { statusIn: [S.APPROVED] },
    );
  }
  return (await deps.repo.findById(charge.companyId, charge.id)) ?? charge;
}

export type StartChargeInput = {
  companyId: string;
  registerId: string;
  shiftId: string;
  terminalId: string;
  clientUuid: string;
  attemptKey: string;
  /** The id the sale will have (made when it was priced). */
  saleId: string;
  amountCents: number;
  description: string;
  /** Written with the row (account, branch, staff, prepared checkout…). */
  extra: Record<string, unknown>;
};

/** Sends the charge to the terminal (rule 1 and 2 above). */
export async function startCharge(deps: ChargeDeps, input: StartChargeInput): Promise<ChargeRow> {
  const same = await deps.repo.findByAttempt(input.companyId, input.attemptKey);
  if (same) return checkCharge(deps, input.companyId, same.id, { source: "retry" });

  const open = await deps.repo.findOpenForRegister(input.companyId, input.registerId);
  const resumable = open.find((c) => c.clientUuid === input.clientUuid);
  if (resumable) return checkCharge(deps, input.companyId, resumable.id, { source: "resume" });
  if (open.length) throw new CardRuleError("Hay un cobro esperando en la terminal. Termínalo o cancélalo antes de cobrar otro.", "terminal_busy");

  const now = deps.now();
  const row: ChargeRow = {
    id: randomUUID(),
    companyId: input.companyId,
    registerId: input.registerId,
    shiftId: input.shiftId,
    terminalId: input.terminalId,
    clientUuid: input.clientUuid,
    attemptKey: input.attemptKey,
    saleId: input.saleId,
    amountCents: input.amountCents,
    status: S.PENDING,
    providerOrderId: null,
    providerPaymentId: null,
    providerStatus: null,
    providerStatusDetail: null,
    cardLast4: null,
    cardBrand: null,
    cardType: null,
    installments: null,
    authorizationCode: null,
    message: null,
    cancelRequested: false,
    finalizeAttempts: 0,
    refundedCents: 0,
    lastCheckedAt: now,
    expiresAt: new Date(now.getTime() + POS_CARD_ORDER_EXPIRATION_MS),
    createdAt: now,
  };
  await deps.repo.insert({ ...row, extra: { ...input.extra, description: input.description } });

  // Two presses with different keys at the same moment both passed the check above: the older
  // charge wins and the newer one stops here, before any order is sent.
  const openNow = await deps.repo.findOpenForRegister(input.companyId, input.registerId);
  const first = [...openNow].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))[0];
  if (first && first.id !== row.id) {
    await deps.repo.update(input.companyId, row.id, { status: S.ERROR, message: "Otro cobro de esta caja se envió primero.", resolvedAt: now }, { statusIn: [S.PENDING] });
    throw new CardRuleError("Hay un cobro esperando en la terminal. Termínalo o cancélalo antes de cobrar otro.", "terminal_busy");
  }

  return sendOrder(deps, row, input.description, "start");
}

async function sendOrder(deps: ChargeDeps, charge: ChargeRow, description: string, source: string): Promise<ChargeRow> {
  let snapshot: OrderSnapshot;
  try {
    const token = await deps.accessToken(charge.companyId);
    snapshot = await deps.provider.createOrder(token, {
      idempotencyKey: charge.attemptKey,
      externalReference: charge.id,
      terminalId: charge.terminalId,
      amountCents: charge.amountCents,
      description,
      expiration: POS_CARD_ORDER_EXPIRATION,
    });
  } catch (error) {
    if (error instanceof CardProviderError && error.definitive && error.code !== "idempotency_key_already_used") {
      await deps.repo.update(
        charge.companyId,
        charge.id,
        { status: S.ERROR, message: createErrorMessage(error), resolvedAt: deps.now(), providerResponse: error.raw, log: { at: deps.now().toISOString(), source, createError: error.code, http: error.httpStatus } },
        { statusIn: [S.PENDING] },
      );
    } else if (error instanceof CardRuleError || error instanceof CardAccountError) {
      await deps.repo.update(charge.companyId, charge.id, { status: S.ERROR, message: error.message, resolvedAt: deps.now() }, { statusIn: [S.PENDING] });
      throw error;
    } else {
      // Unknown: the order may exist. It stays pending; the next check repeats the same create
      // (same idempotency key) and the webhook finds it by our id.
      await deps.repo.update(
        charge.companyId,
        charge.id,
        { message: "Confirmando con la terminal…", lastCheckedAt: deps.now(), log: { at: deps.now().toISOString(), source, createUnknown: String((error as Error)?.message ?? error).slice(0, 200) } },
        { statusIn: [S.PENDING] },
      );
    }
    return (await deps.repo.findById(charge.companyId, charge.id)) ?? charge;
  }
  return applySnapshot(deps, charge, snapshot, source);
}

/**
 * What the register, the cut and the report read. From the database, unless the charge is open
 * and nobody asked the provider for POS_CARD_CHECK_STALE_MS (or `force`).
 */
export async function checkCharge(deps: ChargeDeps, companyId: string, id: string, options: { force?: boolean; source?: string } = {}): Promise<ChargeRow> {
  const charge = await deps.repo.findById(companyId, id);
  if (!charge) throw new CardRuleError("No encontramos ese cobro.", "no_charge");
  const source = options.source ?? "check";
  if (charge.status === S.APPROVED) return finalizeCharge(deps, charge, source);
  if (!POS_CARD_CHARGE_OPEN.includes(charge.status)) return charge;

  const now = deps.now();
  const staleBefore = new Date(now.getTime() - (options.force ? 0 : POS_CARD_CHECK_STALE_MS));
  if (!options.force && charge.lastCheckedAt && charge.lastCheckedAt > staleBefore) return charge;
  // One request at a time per charge: whoever moves lastCheckedAt asks; the others read.
  const claimed = await deps.repo.update(companyId, id, { lastCheckedAt: now }, { statusIn: POS_CARD_CHARGE_OPEN, checkedBefore: options.force ? new Date(now.getTime() + 1) : staleBefore });
  if (!claimed) return (await deps.repo.findById(companyId, id)) ?? charge;

  if (!charge.providerOrderId) return sendOrder(deps, charge, "Venta en Kadesh POS", source);
  try {
    const token = await deps.accessToken(companyId);
    const snapshot = await deps.provider.getOrder(token, charge.providerOrderId);
    return applySnapshot(deps, charge, snapshot, source);
  } catch {
    // The provider did not answer: the charge keeps its status and the next read asks again.
    return (await deps.repo.findById(companyId, id)) ?? charge;
  }
}

/**
 * The cashier cancels. Only what the provider confirms is written: canceled at once when the order
 * had not reached the terminal; asked to the terminal (and confirmed by the webhook) when it had.
 * If the terminal is already charging, the charge stays and the cashier is told so.
 */
export async function cancelCharge(deps: ChargeDeps, companyId: string, id: string): Promise<ChargeRow> {
  let charge = await deps.repo.findById(companyId, id);
  if (!charge) throw new CardRuleError("No encontramos ese cobro.", "no_charge");
  if (!POS_CARD_CHARGE_OPEN.includes(charge.status)) return charge;
  if (charge.status === S.APPROVED) {
    throw new CardRuleError("La terminal ya aprobó el cobro: no se puede cancelar. Se guarda la venta; si el cliente no la quiere, haz una devolución.", "already_approved");
  }
  if (!charge.providerOrderId) {
    // The create may still be in flight: ask first, so a live order is never left behind.
    charge = await checkCharge(deps, companyId, id, { force: true, source: "cancel" });
    if (!charge.providerOrderId) {
      if (charge.status === S.PENDING) throw new CardRuleError("Estamos confirmando el cobro con la terminal. Espera unos segundos.", "pending");
      return charge;
    }
    if (!POS_CARD_CHARGE_OPEN.includes(charge.status) || charge.status === S.APPROVED) return charge;
  }
  const token = await deps.accessToken(companyId);
  const result = await deps.provider.cancelOrder(token, charge.providerOrderId!, {
    idempotencyKey: `${charge.attemptKey}:cancel`,
    atTerminal: charge.providerStatus === "at_terminal" || charge.providerStatus === "action_required",
  });
  if (result.accepted) {
    await deps.repo.update(companyId, id, { cancelRequested: true, log: { at: deps.now().toISOString(), source: "cancel", accepted: true } }, { statusIn: POS_CARD_CHARGE_OPEN });
    if (result.snapshot) return applySnapshot(deps, { ...charge, cancelRequested: true }, result.snapshot, "cancel");
    return checkCharge(deps, companyId, id, { force: true, source: "cancel" });
  }
  const fresh = await checkCharge(deps, companyId, id, { force: true, source: "cancel" });
  if (POS_CARD_CHARGE_OPEN.includes(fresh.status) && fresh.status !== S.APPROVED) {
    throw new CardRuleError("La terminal ya está procesando la tarjeta. Espera el resultado o cancela desde la terminal.", "cannot_cancel");
  }
  return fresh;
}

/**
 * A webhook named an order. The body is never trusted: the order is read from the provider. When
 * our row does not know the order yet (its create answer was lost), it is found by our id.
 */
export async function handleOrderNotification(
  deps: ChargeDeps,
  input: { orderId: string; companyId: string },
): Promise<ChargeRow | null> {
  const known = await deps.repo.findByOrderId(input.orderId);
  if (known && known.companyId !== input.companyId) return null;
  const token = await deps.accessToken(input.companyId);
  const snapshot = await deps.provider.getOrder(token, input.orderId);
  let charge = known;
  if (!charge && snapshot.externalReference) {
    charge = await deps.repo.findById(input.companyId, snapshot.externalReference);
    if (charge && !charge.providerOrderId) {
      await deps.repo.update(input.companyId, charge.id, { providerOrderId: input.orderId });
      charge = { ...charge, providerOrderId: input.orderId };
    }
  }
  if (!charge || charge.providerOrderId !== input.orderId) return null;
  return applySnapshot(deps, charge, snapshot, "webhook");
}
