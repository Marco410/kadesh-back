import { unwrap } from "./errors";

/** The printable shape of a sale, shared by checkout, reprint and cancellation. */

export const POS_TICKET_TYPEDEFS = `
  type PosTicketLine {
    variantId: ID
    name: String!
    sku: String
    unit: String
    quantityMilli: Int!
    unitPriceCents: Int!
    discountCents: Int!
    lineTotalCents: Int!
  }

  type PosTicketPayment {
    method: String!
    amountCents: Int!
    changeCents: Int!
    reference: String
  }

  type PosTicket {
    id: ID!
    folio: String!
    status: String!
    createdAt: String!
    subtotalCents: Int!
    taxCents: Int!
    discountCents: Int!
    totalCents: Int!
    changeCents: Int!
    staffName: String
    branchId: ID
    branchName: String
    ticketHeader: String
    ticketFooter: String
    shiftId: ID
    cancelledAt: String
    cancelReason: String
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
  discountCents: number;
  totalCents: number;
  changeCents: number;
  staffName: string | null;
  branchId: string | null;
  branchName: string | null;
  ticketHeader: string | null;
  ticketFooter: string | null;
  shiftId: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  lines: Array<{
    variantId: string | null;
    name: string;
    sku: string | null;
    unit: string | null;
    quantityMilli: number;
    unitPriceCents: number;
    discountCents: number;
    lineTotalCents: number;
  }>;
  payments: Array<{ method: string; amountCents: number; changeCents: number; reference: string | null }>;
};

const TICKET_SELECT = {
  id: true,
  folio: true,
  status: true,
  createdAt: true,
  subtotalCents: true,
  taxCents: true,
  discountCents: true,
  totalCents: true,
  changeCents: true,
  shiftId: true,
  cancelledAt: true,
  cancelReason: true,
  staff: { select: { displayName: true } },
  branch: { select: { id: true, name: true, ticketHeader: true, ticketFooter: true } },
  items: {
    select: {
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
  payments: { select: { method: true, amountCents: true, changeCents: true, reference: true }, orderBy: { id: "asc" } },
} as const;

export function rowToTicket(row: any): PosTicket {
  return {
    id: row.id,
    folio: row.folio,
    status: row.status,
    createdAt: new Date(row.createdAt ?? Date.now()).toISOString(),
    subtotalCents: row.subtotalCents,
    taxCents: row.taxCents,
    discountCents: row.discountCents,
    totalCents: row.totalCents,
    changeCents: row.changeCents,
    staffName: row.staff?.displayName ?? null,
    branchId: row.branch?.id ?? null,
    branchName: row.branch?.name ?? null,
    ticketHeader: row.branch?.ticketHeader ?? null,
    ticketFooter: row.branch?.ticketFooter ?? null,
    shiftId: row.shiftId ?? null,
    cancelledAt: row.cancelledAt ? new Date(row.cancelledAt).toISOString() : null,
    cancelReason: row.cancelReason || null,
    lines: (row.items ?? []).map((i: any) => ({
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
    })),
  };
}

/** One sale of a company as a ticket (Prisma loads lines and payments in two batched reads). */
export async function loadTicket(prisma: any, companyId: string, where: { id?: string; clientUuid?: string }): Promise<PosTicket | null> {
  const row = unwrap(await prisma.posSale.findFirst({ where: { ...where, companyId }, select: TICKET_SELECT }));
  return row ? rowToTicket(row) : null;
}
