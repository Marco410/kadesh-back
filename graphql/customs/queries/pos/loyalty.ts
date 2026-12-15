import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_MAX_TAKE } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { normalizeSearchText } from "../../../../utils/helpers/normalizeSearchText";
import { clampInt } from "../admin/shared";
import { requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosReadable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import {
  isLoyaltySerial,
  LOYALTY_CARD_SELECT,
  LOYALTY_PROGRAM_SELECT,
  loadLoyaltyProgram,
  rewardVariantName,
  toCardInfo,
  type LoyaltyProgramRow,
} from "../../../../utils/pos/loyalty";
import { CUSTOMER_DETAIL_SELECT, toCustomerDetail } from "../../mutations/pos/customers";
import { programInfo, publicCard } from "../../mutations/pos/loyalty";

/**
 * Loyalty stamp cards, read side.
 *
 * - posLoyaltySetup: the business's card (null until it is set up). The register asks once.
 * - posFindLoyaltyCard: the register scanned a card (exact serial, 1 indexed query + customer).
 * - posSearchLoyaltyCards: the panel's list, server search, paged (take ≤ 50 by default, count apart).
 * - posLoyaltyCardEvents: the kárdex of a card, 30 per page.
 * - posPublicLoyaltyCard / posPublicLoyaltyProgram: no session. The card page (`/t/<serial>`) and
 *   the counter QR page (`/unirse/<slug>`). They show the customer's first name, the stamps and
 *   the business; never a phone or what the customer owes. The serial is random (31^10), so
 *   cards cannot be guessed.
 */

const typeDefs = `
  type PosPublicLoyaltyCard {
    serial: String!
    firstName: String!
    businessName: String!
    logoUrl: String
    cardTitle: String!
    brandColor: String!
    stamps: Int!
    stampsRequired: Int!
    rewardsAvailable: Int!
    rewardText: String!
    terms: String
    "False when the card or the program is off."
    active: Boolean!
  }

  type PosPublicLoyaltyProgram {
    businessName: String!
    logoUrl: String
    cardTitle: String!
    brandColor: String!
    stampsRequired: Int!
    rewardText: String!
    terms: String
  }

  type PosLoyaltyLookup {
    card: PosLoyaltyCardInfo!
    customer: PosCustomerDetail!
  }

  type PosLoyaltyCardRow {
    id: ID!
    serial: String!
    customerId: ID
    customerName: String!
    customerPhone: String
    stamps: Int!
    rewardsAvailable: Int!
    lifetimeStamps: Int!
    rewardsRedeemed: Int!
    isActive: Boolean!
    updatedAt: String!
  }

  type PosLoyaltyCardPage {
    items: [PosLoyaltyCardRow!]!
    total: Int!
    "Cards with a reward waiting."
    withRewards: Int!
  }

  type PosLoyaltyEventRow {
    id: ID!
    type: String!
    stampsDelta: Int!
    rewardsDelta: Int!
    resultingStamps: Int!
    resultingRewards: Int!
    saleId: ID
    saleFolio: String
    staffName: String
    note: String
    createdAt: String!
  }

  type PosLoyaltyEventPage {
    items: [PosLoyaltyEventRow!]!
    total: Int!
  }
`;

const definition = `
  posLoyaltySetup: PosLoyaltyProgramInfo
  posFindLoyaltyCard(serial: String!): PosLoyaltyLookup!
  posSearchLoyaltyCards(q: String, withRewards: Boolean, take: Int, skip: Int): PosLoyaltyCardPage!
  posLoyaltyCardEvents(cardId: ID!, take: Int, skip: Int): PosLoyaltyEventPage!
  posPublicLoyaltyCard(serial: String!): PosPublicLoyaltyCard
  posPublicLoyaltyProgram(joinSlug: String!): PosPublicLoyaltyProgram
`;

const resolver = {
  posLoyaltySetup: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    const prisma = posPrisma(context);
    const program = await loadLoyaltyProgram(prisma, actor.companyId);
    return program ? programInfo(prisma, program) : null;
  },

  posFindLoyaltyCard: async (_root: unknown, { serial }: { serial: string }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    await assertPosReadable(context, actor.companyId);
    const code = (serial ?? "").trim().toUpperCase();
    if (!isLoyaltySerial(code)) throw posRuleError("Ese código no es una tarjeta de cliente.", "not_a_card");
    const prisma = posPrisma(context);
    const [card, program] = await Promise.all([
      prisma.posLoyaltyCard.findFirst({
        where: { serial: code, companyId: actor.companyId },
        select: { ...LOYALTY_CARD_SELECT, customer: { select: CUSTOMER_DETAIL_SELECT } },
      }),
      loadLoyaltyProgram(prisma, actor.companyId),
    ]);
    const row = unwrap(card) as any;
    if (!row?.customer) throw posRuleError("Esta tarjeta no es de este negocio.", "no_card");
    if (!row.isActive) throw posRuleError(`La tarjeta de ${row.customer.name} está desactivada.`, "card_off");
    return {
      card: toCardInfo(row, program, await rewardVariantName(prisma, program)),
      customer: toCustomerDetail(row.customer),
    };
  },

  posSearchLoyaltyCards: async (
    _root: unknown,
    args: { q?: string | null; withRewards?: boolean | null; take?: number; skip?: number },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.CUSTOMERS_EDIT, "Tu rol no puede ver las tarjetas.");
    await assertPosReadable(context, actor.companyId);
    const take = clampInt(args.take, 1, POS_MAX_TAKE, 50);
    const skip = clampInt(args.skip, 0, 100_000, 0);
    const where: Record<string, unknown> = { companyId: actor.companyId };
    if (args.withRewards) where.rewardsAvailable = { gt: 0 };
    const raw = (args.q ?? "").trim();
    if (raw) {
      const digits = raw.replace(/\D/g, "");
      where.OR = [
        { customer: { nameSearch: { contains: normalizeSearchText(raw) } } },
        ...(digits.length >= 3 ? [{ customer: { phone: { contains: digits } } }] : []),
        ...(isLoyaltySerial(raw) ? [{ serial: raw.toUpperCase() }] : []),
      ];
    }
    const prisma = posPrisma(context);
    const [rows, total, withRewards] = await Promise.all([
      prisma.posLoyaltyCard.findMany({
        where,
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        take,
        skip,
        select: {
          id: true,
          serial: true,
          stamps: true,
          rewardsAvailable: true,
          lifetimeStamps: true,
          rewardsRedeemed: true,
          isActive: true,
          updatedAt: true,
          customer: { select: { id: true, name: true, phone: true } },
        },
      }),
      prisma.posLoyaltyCard.count({ where }),
      prisma.posLoyaltyCard.count({ where: { companyId: actor.companyId, rewardsAvailable: { gt: 0 } } }),
    ]);
    return {
      total: unwrap(total) as number,
      withRewards: unwrap(withRewards) as number,
      items: (unwrap(rows) as any[]).map((r) => ({
        id: r.id,
        serial: r.serial,
        customerId: r.customer?.id ?? null,
        customerName: r.customer?.name ?? "",
        customerPhone: r.customer?.phone || null,
        stamps: r.stamps,
        rewardsAvailable: r.rewardsAvailable,
        lifetimeStamps: r.lifetimeStamps,
        rewardsRedeemed: r.rewardsRedeemed,
        isActive: r.isActive,
        updatedAt: new Date(r.updatedAt).toISOString(),
      })),
    };
  },

  posLoyaltyCardEvents: async (_root: unknown, args: { cardId: string; take?: number; skip?: number }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.CUSTOMERS_EDIT, "Tu rol no puede ver las tarjetas.");
    await assertPosReadable(context, actor.companyId);
    const take = clampInt(args.take, 1, POS_MAX_TAKE, 30);
    const skip = clampInt(args.skip, 0, 100_000, 0);
    const where = { cardId: args.cardId, companyId: actor.companyId };
    const prisma = posPrisma(context);
    const [rows, total] = await Promise.all([
      prisma.posLoyaltyEvent.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take,
        skip,
        select: {
          id: true,
          type: true,
          stampsDelta: true,
          rewardsDelta: true,
          resultingStamps: true,
          resultingRewards: true,
          note: true,
          createdAt: true,
          sale: { select: { id: true, folio: true } },
          staff: { select: { displayName: true } },
        },
      }),
      prisma.posLoyaltyEvent.count({ where }),
    ]);
    return {
      total: unwrap(total) as number,
      items: (unwrap(rows) as any[]).map((r) => ({
        id: r.id,
        type: r.type,
        stampsDelta: r.stampsDelta,
        rewardsDelta: r.rewardsDelta,
        resultingStamps: r.resultingStamps,
        resultingRewards: r.resultingRewards,
        saleId: r.sale?.id ?? null,
        saleFolio: r.sale?.folio ?? null,
        staffName: r.staff?.displayName ?? null,
        note: r.note || null,
        createdAt: new Date(r.createdAt).toISOString(),
      })),
    };
  },

  posPublicLoyaltyCard: async (_root: unknown, { serial }: { serial: string }, context: KeystoneContext) => {
    const code = (serial ?? "").trim().toUpperCase();
    if (!isLoyaltySerial(code)) return null;
    const prisma = posPrisma(context);
    const card = unwrap(
      await prisma.posLoyaltyCard.findFirst({
        where: { serial: code },
        select: { ...LOYALTY_CARD_SELECT, companyId: true, program: { select: LOYALTY_PROGRAM_SELECT } },
      }),
    ) as any;
    if (!card) return null;
    return publicCard(context, card, card.program as LoyaltyProgramRow | null, card.companyId);
  },

  posPublicLoyaltyProgram: async (_root: unknown, { joinSlug }: { joinSlug: string }, context: KeystoneContext) => {
    const slug = (joinSlug ?? "").trim().toLowerCase().slice(0, 32);
    if (!slug) return null;
    const prisma = posPrisma(context);
    const program = unwrap(
      await prisma.posLoyaltyProgram.findFirst({ where: { joinSlug: slug, isActive: true }, select: { ...LOYALTY_PROGRAM_SELECT, companyId: true } }),
    ) as (LoyaltyProgramRow & { companyId: string }) | null;
    if (!program) return null;
    const [company, info] = await Promise.all([
      context.sudo().query.SaasCompany.findOne({ where: { id: program.companyId }, query: "name logo { url }" }),
      programInfo(prisma, program),
    ]);
    return {
      businessName: (company as any)?.name ?? "",
      logoUrl: (company as any)?.logo?.url ?? null,
      cardTitle: info.cardTitle,
      brandColor: info.brandColor,
      stampsRequired: info.stampsRequired,
      rewardText: info.rewardText,
      terms: info.terms,
    };
  },
};

export default { typeDefs, definition, resolver };
