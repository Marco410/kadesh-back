import { randomInt } from "crypto";
import { POS_LOYALTY_REWARD_TYPE, POS_LOYALTY_SERIAL_PREFIX, POS_QTY_SCALE } from "../../models/Pos/constants";
import { posRuleError, unwrap } from "./errors";

/**
 * Loyalty stamp cards: shared pieces of the sale statement, the cancellation and the loyalty
 * mutations. The reward math lives here and is mirrored in kadesh-pos (src/lib/loyalty.ts):
 * the register shows the same total the back charges.
 */

/** No 0/O, 1/I/L: a cashier can type it if the barcode does not scan. */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

function randomCode(length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

/** "KL7M3QX9RT2A": public, random, Code 128 friendly. */
export function newLoyaltySerial(): string {
  return `${POS_LOYALTY_SERIAL_PREFIX}${randomCode(10)}`;
}

export function newJoinSlug(): string {
  return randomCode(8).toLowerCase();
}

export function isLoyaltySerial(value: string | null | undefined): boolean {
  return typeof value === "string" && new RegExp(`^${POS_LOYALTY_SERIAL_PREFIX}[${ALPHABET}]{10}$`).test(value.trim().toUpperCase());
}

export type LoyaltyProgramRow = {
  id: string;
  isActive: boolean;
  cardTitle: string;
  stampsRequired: number;
  minPurchaseCents: number;
  rewardType: string;
  rewardVariantId: string | null;
  rewardPercent: number;
  rewardAmountCents: number;
  rewardLabel: string;
  brandColor: string;
  terms: string;
  joinSlug: string;
};

export const LOYALTY_PROGRAM_SELECT = {
  id: true,
  isActive: true,
  cardTitle: true,
  stampsRequired: true,
  minPurchaseCents: true,
  rewardType: true,
  rewardVariantId: true,
  rewardPercent: true,
  rewardAmountCents: true,
  rewardLabel: true,
  brandColor: true,
  terms: true,
  joinSlug: true,
};

export async function loadLoyaltyProgram(prisma: any, companyId: string): Promise<LoyaltyProgramRow | null> {
  return unwrap(await prisma.posLoyaltyProgram.findFirst({ where: { companyId }, select: LOYALTY_PROGRAM_SELECT })) as LoyaltyProgramRow | null;
}

/** "Un café gratis" / "10 % de descuento" / "$50.00 de descuento". */
export function rewardText(p: Pick<LoyaltyProgramRow, "rewardLabel" | "rewardType" | "rewardPercent" | "rewardAmountCents">, variantName?: string | null): string {
  if (p.rewardLabel?.trim()) return p.rewardLabel.trim();
  if (p.rewardType === POS_LOYALTY_REWARD_TYPE.PERCENT) return `${p.rewardPercent} % de descuento`;
  if (p.rewardType === POS_LOYALTY_REWARD_TYPE.AMOUNT) {
    return `${new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" }).format(p.rewardAmountCents / 100)} de descuento`;
  }
  return variantName ? `${variantName} gratis` : "Un producto gratis";
}

export type RewardLine = {
  variantId: string;
  unitPriceCents: number;
  quantityMilli: number;
  grossCents: number;
  /** The cashier's own discount on the line. */
  discountCents: number;
};

/**
 * The reward's discount on each line, on top of the cashier's discount (never past the line):
 * - product: one piece of the reward variant (the first line of it with at least one piece);
 * - percent: that percent of each line, rounded down;
 * - amount: spread over the lines in proportion, rounded down, the cents left to the first lines.
 * Same code in kadesh-pos/src/lib/loyalty.ts.
 */
export function rewardDiscounts(
  lines: RewardLine[],
  program: Pick<LoyaltyProgramRow, "rewardType" | "rewardVariantId" | "rewardPercent" | "rewardAmountCents">,
): number[] | { error: "missing_product" | "nothing" } {
  const room = lines.map((l) => Math.max(0, l.grossCents - l.discountCents));
  const out = lines.map(() => 0);
  if (program.rewardType === POS_LOYALTY_REWARD_TYPE.PRODUCT) {
    const index = lines.findIndex((l, i) => l.variantId === program.rewardVariantId && l.quantityMilli >= POS_QTY_SCALE && room[i] > 0);
    if (index < 0) return { error: "missing_product" };
    out[index] = Math.min(room[index], lines[index].unitPriceCents);
    return out;
  }
  if (program.rewardType === POS_LOYALTY_REWARD_TYPE.PERCENT) {
    const pct = Math.max(0, Math.min(100, program.rewardPercent));
    for (let i = 0; i < lines.length; i += 1) out[i] = Math.floor((room[i] * pct) / 100);
    return out.some((v) => v > 0) ? out : { error: "nothing" };
  }
  const totalRoom = room.reduce((s, v) => s + v, 0);
  const amount = Math.max(0, Math.min(program.rewardAmountCents, totalRoom));
  if (!amount) return { error: "nothing" };
  let given = 0;
  for (let i = 0; i < lines.length; i += 1) {
    out[i] = Math.floor((amount * room[i]) / totalRoom);
    given += out[i];
  }
  for (let i = 0; i < lines.length && given < amount; i += 1) {
    const add = Math.min(room[i] - out[i], amount - given);
    out[i] += add;
    given += add;
  }
  return out;
}

export function rewardError(kind: "missing_product" | "nothing", variantName?: string | null) {
  return kind === "missing_product"
    ? posRuleError(`Para canjear el premio, agrega ${variantName ? `«${variantName}»` : "el producto del premio"} al carrito.`, "reward_missing_product")
    : posRuleError("El premio no aplica a esta venta.", "reward_nothing");
}

/** The card as the customer sees it (public page) and the register reads it. */
export const POS_LOYALTY_TYPEDEFS = `
  type PosLoyaltyCardInfo {
    id: ID!
    serial: String!
    customerId: ID
    customerName: String!
    stamps: Int!
    stampsRequired: Int!
    rewardsAvailable: Int!
    lifetimeStamps: Int!
    rewardsRedeemed: Int!
    rewardText: String!
    isActive: Boolean!
    "False when the business turned the program off."
    programActive: Boolean!
    createdAt: String!
  }
`;

export const LOYALTY_CARD_SELECT = {
  id: true,
  serial: true,
  stamps: true,
  rewardsAvailable: true,
  lifetimeStamps: true,
  rewardsRedeemed: true,
  isActive: true,
  createdAt: true,
  customer: { select: { id: true, name: true } },
};

export function toCardInfo(card: any, program: LoyaltyProgramRow | null, variantName?: string | null) {
  return {
    id: card.id,
    serial: card.serial,
    customerId: card.customer?.id ?? null,
    customerName: card.customer?.name ?? "",
    stamps: card.stamps,
    stampsRequired: program?.stampsRequired ?? 10,
    rewardsAvailable: card.rewardsAvailable,
    lifetimeStamps: card.lifetimeStamps,
    rewardsRedeemed: card.rewardsRedeemed,
    rewardText: program ? rewardText(program, variantName) : "",
    isActive: card.isActive,
    programActive: !!program?.isActive,
    createdAt: new Date(card.createdAt).toISOString(),
  };
}

/** Name of the reward variant ("Café americano"), for the texts. One query, only for product rewards. */
export async function rewardVariantName(prisma: any, program: LoyaltyProgramRow | null): Promise<string | null> {
  if (!program?.rewardVariantId || program.rewardType !== POS_LOYALTY_REWARD_TYPE.PRODUCT) return null;
  const v = unwrap(
    await prisma.posVariant.findFirst({ where: { id: program.rewardVariantId }, select: { title: true, product: { select: { name: true } } } }),
  ) as any;
  if (!v) return null;
  return v.title ? `${v.product?.name ?? ""} ${v.title}`.trim() : (v.product?.name ?? null);
}
