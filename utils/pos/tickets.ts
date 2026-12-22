import { unwrap } from "./errors";

/** The printable shape of a sale, shared by checkout, reprint and cancellation. */

export const POS_TICKET_TYPEDEFS = `
  type PosTicketLine {
    "The sale line's id (returns name it)."
    id: ID!
    variantId: ID
    name: String!
    sku: String
    unit: String
    quantityMilli: Int!
    unitPriceCents: Int!
    discountCents: Int!
    lineTotalCents: Int!
    "Already returned (devoluciones), in thousandths."
    returnedMilli: Int!
  }

  type PosTicketPayment {
    method: String!
    amountCents: Int!
    changeCents: Int!
    reference: String
    "mercadopago when charged on a connected terminal."
    provider: String
    cardLast4: String
    cardBrand: String
  }

  type PosTicket {
    id: ID!
    folio: String!
    status: String!
    createdAt: String!
    subtotalCents: Int!
    "IVA + IEPS inside the total."
    taxCents: Int!
    "The IEPS part of taxCents (IVA = taxCents - iepsCents)."
    iepsCents: Int!
    discountCents: Int!
    totalCents: Int!
    changeCents: Int!
    staffName: String
    branchId: ID
    branchName: String
    branchAddress: String
    branchPhone: String
    ticketHeader: String
    ticketFooter: String
    shiftId: ID
    cancelledAt: String
    cancelReason: String
    customerId: ID
    customerName: String
    customerPhone: String
    "What the customer owed right after this sale (only when part of it was on credit)."
    customerBalanceCents: Int
    "This sale gave a loyalty stamp."
    loyaltyStamped: Boolean!
    "This sale used a loyalty reward."
    loyaltyRedeemed: Boolean!
    "The customer's card after this sale (null without a card)."
    loyaltyStamps: Int
    loyaltyStampsRequired: Int
    loyaltyRewardsAvailable: Int
    loyaltySerial: String
    "Money already given back through returns."
    returnedCents: Int!
    lines: [PosTicketLine!]!
    payments: [PosTicketPayment!]!
  }
`;

export type PosTicket = {
  id: string;
  folio: string;
  status: string;
  createdAt: string;
  subtotalCents: number;
  taxCents: number;
  iepsCents: number;
  discountCents: number;
  totalCents: number;
  changeCents: number;
  staffName: string | null;
  branchId: string | null;
  branchName: string | null;
  branchAddress: string | null;
  branchPhone: string | null;
  ticketHeader: string | null;
  ticketFooter: string | null;
  shiftId: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  customerBalanceCents: number | null;
  loyaltyStamped: boolean;
  loyaltyRedeemed: boolean;
  loyaltyStamps: number | null;
  loyaltyStampsRequired: number | null;
  loyaltyRewardsAvailable: number | null;
  loyaltySerial: string | null;
  returnedCents: number;
  lines: Array<{
    id: string;
    variantId: string | null;
    name: string;
    sku: string | null;
    unit: string | null;
    quantityMilli: number;
    unitPriceCents: number;
    discountCents: number;
    lineTotalCents: number;
    returnedMilli: number;
  }>;
  payments: Array<{ method: string; amountCents: number; changeCents: number; reference: string | null; provider: string | null; cardLast4: string | null; cardBrand: string | null }>;
};

const TICKET_SELECT = {
  id: true,
  folio: true,
  status: true,
  createdAt: true,
  subtotalCents: true,
  taxCents: true,
  iepsCents: true,
  discountCents: true,
  totalCents: true,
  changeCents: true,
  shiftId: true,
  cancelledAt: true,
  cancelReason: true,
  staff: { select: { displayName: true } },
  branch: { select: { id: true, name: true, address: true, phone: true, ticketHeader: true, ticketFooter: true } },
  customer: {
    select: {
      id: true,
      name: true,
      phone: true,
      loyaltyCard: {
        select: { serial: true, stamps: true, rewardsAvailable: true, isActive: true, program: { select: { stampsRequired: true, isActive: true } } },
      },
    },
  },
  loyaltyRedeemed: true,
  returnedCents: true,
  loyaltyEvents: {
    where: { type: { in: ["stamp", "redeemed"] } },
    select: { type: true, resultingStamps: true, resultingRewards: true },
    orderBy: { createdAt: "asc" },
    take: 2,
  },
  customerMovements: { where: { type: "sale" }, select: { resultingBalanceCents: true }, take: 1 },
  items: {
    select: {
      id: true,
      returnedMilli: true,
      variantId: true,
      name: true,
      sku: true,
      unit: true,
      quantityMilli: true,
      unitPriceCents: true,
      discountCents: true,
      lineTotalCents: true,
    },
    orderBy: { id: "asc" },
  },
  payments: { select: { method: true, amountCents: true, changeCents: true, reference: true, provider: true, cardLast4: true, cardBrand: true }, orderBy: { id: "asc" } },
} as const;

export function rowToTicket(row: any): PosTicket {
  return {
    id: row.id,
    folio: row.folio,
    status: row.status,
    createdAt: new Date(row.createdAt ?? Date.now()).toISOString(),
    subtotalCents: row.subtotalCents,
    taxCents: row.taxCents,
    iepsCents: row.iepsCents ?? 0,
    discountCents: row.discountCents,
    totalCents: row.totalCents,
    changeCents: row.changeCents,
    staffName: row.staff?.displayName ?? null,
    branchId: row.branch?.id ?? null,
    branchName: row.branch?.name ?? null,
    branchAddress: row.branch?.address || null,
    branchPhone: row.branch?.phone || null,
    ticketHeader: row.branch?.ticketHeader ?? null,
    ticketFooter: row.branch?.ticketFooter ?? null,
    shiftId: row.shiftId ?? null,
    cancelledAt: row.cancelledAt ? new Date(row.cancelledAt).toISOString() : null,
    cancelReason: row.cancelReason || null,
    customerId: row.customer?.id ?? null,
    customerName: row.customer?.name ?? null,
    customerPhone: row.customer?.phone || null,
    customerBalanceCents: row.customerMovements?.[0]?.resultingBalanceCents ?? null,
    ...loyaltyOf(row),
    returnedCents: row.returnedCents ?? 0,
    lines: (row.items ?? []).map((i: any) => ({
      id: i.id,
      returnedMilli: i.returnedMilli ?? 0,
      variantId: i.variantId ?? null,
      name: i.name,
      sku: i.sku || null,
      unit: i.unit || null,
      quantityMilli: i.quantityMilli,
      unitPriceCents: i.unitPriceCents,
      discountCents: i.discountCents ?? 0,
      lineTotalCents: i.lineTotalCents,
    })),
    payments: (row.payments ?? []).map((p: any) => ({
      method: p.method,
      amountCents: p.amountCents,
      changeCents: p.changeCents ?? 0,
      reference: p.reference || null,
      provider: p.provider || null,
      cardLast4: p.cardLast4 || null,
      cardBrand: p.cardBrand || null,
    })),
  };
}

/** One sale of a company as a ticket (Prisma loads lines and payments in two batched reads). */
export async function loadTicket(prisma: any, companyId: string, where: { id?: string; clientUuid?: string }): Promise<PosTicket | null> {
  const row = unwrap(await prisma.posSale.findFirst({ where: { ...where, companyId }, select: TICKET_SELECT }));
  return row ? rowToTicket(row) : null;
}

/** The card as this sale left it; without events (no stamp today), the card as it is now. */
function loyaltyOf(row: any) {
  const card = row.customer?.loyaltyCard;
  const events = (row.loyaltyEvents ?? []) as Array<{ type: string; resultingStamps: number; resultingRewards: number }>;
  const last = events[events.length - 1];
  const active = !!card?.isActive && !!card.program?.isActive;
  return {
    loyaltyStamped: events.some((e) => e.type === "stamp"),
    loyaltyRedeemed: !!row.loyaltyRedeemed,
    loyaltyStamps: active ? (last?.resultingStamps ?? card.stamps) : null,
    loyaltyStampsRequired: active ? card.program.stampsRequired : null,
    loyaltyRewardsAvailable: active ? (last?.resultingRewards ?? card.rewardsAvailable) : null,
    loyaltySerial: active ? card.serial : null,
  };
}
