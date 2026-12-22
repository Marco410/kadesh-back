import { randomUUID } from "crypto";
import type { KeystoneContext } from "@keystone-6/core/types";
import { counted, logPosActivity } from "../../../../utils/pos/activity";
import { POS_ACTIVITY } from "../../../../models/Pos/constants";
import {
  POS_LOYALTY_EVENT_TYPE,
  POS_LOYALTY_JOIN_PER_COMPANY,
  POS_LOYALTY_JOIN_PER_IP,
  POS_LOYALTY_REWARD_TYPE,
  POS_LOYALTY_STAMPS_MAX,
  POS_LOYALTY_STAMPS_MIN,
  POS_CUSTOMER_MAX_CENTS,
} from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { requestIp } from "../../../../utils/activity/requestMeta";
import { normalizeSearchText } from "../../../../utils/helpers/normalizeSearchText";
import { createRateLimiter } from "../../../../utils/security/rateLimit";
import { isUniqueViolation } from "../../../../utils/store/orders";
import { hasPosPermission, requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import {
  LOYALTY_CARD_SELECT,
  LOYALTY_PROGRAM_SELECT,
  loadLoyaltyProgram,
  newJoinSlug,
  newLoyaltySerial,
  rewardText,
  rewardVariantName,
  toCardInfo,
  type LoyaltyProgramRow,
} from "../../../../utils/pos/loyalty";

/**
 * Loyalty stamp cards, write side. The stamps themselves come from `posCheckout` (and go back
 * with `posCancelSale`); here:
 *
 * - posSaveLoyaltyProgram (`customers.edit`): the business's card: goal, minimum purchase, reward.
 * - posEnrollLoyalty (`sale.create`): the register gives a card to a customer, found by phone or
 *   created with credit 0 (a cashier cannot give credit). Returns the existing card if there is one.
 * - posAdjustLoyaltyCard (`customers.edit`): set stamps / rewards by hand, with a note.
 * - posJoinLoyalty (public, no session): sign-up from the counter QR (`/unirse/<slug>`), capped
 *   per IP and per business. A phone that already has a card gets no card back here (whoever
 *   knows a number could take its rewards): the register sends it again.
 *
 * Queries: save 2–3; enroll 3–4; adjust 2; join 4–5.
 */

const typeDefs = `
  type PosLoyaltyProgramInfo {
    id: ID!
    isActive: Boolean!
    cardTitle: String!
    stampsRequired: Int!
    minPurchaseCents: Int!
    rewardType: String!
    rewardVariantId: ID
    rewardVariantName: String
    rewardPercent: Int!
    rewardAmountCents: Int!
    rewardLabel: String
    rewardText: String!
    brandColor: String!
    terms: String
    joinSlug: String!
  }

  input PosLoyaltyProgramInput {
    isActive: Boolean!
    cardTitle: String
    stampsRequired: Int!
    minPurchaseCents: Int
    rewardType: String!
    rewardVariantId: ID
    rewardPercent: Int
    rewardAmountCents: Int
    rewardLabel: String
    brandColor: String
    terms: String
    "New QR for the counter: the old posters stop working."
    regenerateJoinSlug: Boolean
  }
`;

const definition = `
  posSaveLoyaltyProgram(input: PosLoyaltyProgramInput!): PosLoyaltyProgramInfo!
  posEnrollLoyalty(customerId: ID, name: String, phone: String): PosLoyaltyCardInfo!
  posAdjustLoyaltyCard(cardId: ID!, stamps: Int!, rewardsAvailable: Int!, note: String!, isActive: Boolean): PosLoyaltyCardInfo!
  posJoinLoyalty(joinSlug: String!, name: String!, phone: String!): PosPublicLoyaltyCard!
`;

const joinPerIp = createRateLimiter(POS_LOYALTY_JOIN_PER_IP);
const joinPerCompany = createRateLimiter(POS_LOYALTY_JOIN_PER_COMPANY);

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** "443 123 4567" → "4431234567"; "+52 1 443…" → "4431234567". Null when it is not a phone. */
export function cleanPhone(raw: string | null | undefined): string | null {
  let digits = (raw ?? "").replace(/\D/g, "");
  if (digits.length === 13 && digits.startsWith("521")) digits = digits.slice(3);
  if (digits.length === 12 && digits.startsWith("52")) digits = digits.slice(2);
  return digits.length === 10 ? digits : null;
}

export async function programInfo(prisma: any, program: LoyaltyProgramRow) {
  const variantName = await rewardVariantName(prisma, program);
  return {
    ...program,
    rewardLabel: program.rewardLabel || null,
    terms: program.terms || null,
    rewardVariantName: variantName,
    rewardText: rewardText(program, variantName),
  };
}

/** Finds the customer by phone or creates them, then their card. Shared by the register and the QR. */
async function enroll(
  prisma: any,
  companyId: string,
  program: LoyaltyProgramRow,
  who: { customerId?: string | null; name?: string | null; phone?: string | null },
  /** Public sign-up: never hand out a card that already exists (whoever knows a phone would get it). */
  publicSignUp = false,
) {
  let customerId = who.customerId ?? null;
  if (customerId) {
    const found = unwrap(await prisma.posCustomer.findFirst({ where: { id: customerId, companyId }, select: { id: true, isActive: true } })) as any;
    if (!found?.isActive) throw posRuleError("No encontramos ese cliente.", "no_customer");
  } else {
    const name = (who.name ?? "").trim().slice(0, 120);
    const phone = cleanPhone(who.phone);
    if (!name) throw posRuleError("Escribe el nombre.", "no_name");
    if (!phone) throw posRuleError("Escribe un celular de 10 dígitos.", "bad_phone");
    const existing = unwrap(
      await prisma.posCustomer.findFirst({ where: { companyId, phone, isActive: true }, select: { id: true }, orderBy: { createdAt: "asc" } }),
    ) as any;
    customerId =
      existing?.id ??
      (
        unwrap(
          await prisma.posCustomer.create({
            data: { company: { connect: { id: companyId } }, name, nameSearch: normalizeSearchText(name), phone, creditLimitCents: 0 },
            select: { id: true },
          }),
        ) as any
      ).id;
  }

  const current = unwrap(await prisma.posLoyaltyCard.findFirst({ where: { customerId, companyId }, select: LOYALTY_CARD_SELECT })) as any;
  if (current && publicSignUp) {
    throw posRuleError("Ese celular ya tiene tarjeta. Pide en caja que te la vuelvan a mandar.", "already_enrolled");
  }
  if (current) return current;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const created = await prisma.posLoyaltyCard.create({
      data: {
        company: { connect: { id: companyId } },
        customer: { connect: { id: customerId } },
        program: { connect: { id: program.id } },
        serial: newLoyaltySerial(),
      },
      select: LOYALTY_CARD_SELECT,
    });
    if (!(created instanceof Error)) return created;
    if (!isUniqueViolation(created)) throw created;
    // The same customer enrolled at the same time from two places: return that card.
    const again = unwrap(await prisma.posLoyaltyCard.findFirst({ where: { customerId, companyId }, select: LOYALTY_CARD_SELECT }));
    if (again) return again;
  }
  throw posRuleError("No pudimos crear la tarjeta. Intenta de nuevo.", "serial");
}

export async function publicCard(context: KeystoneContext, card: any, program: LoyaltyProgramRow | null, companyId: string) {
  const prisma = posPrisma(context);
  const [company, variantName] = await Promise.all([
    context.sudo().query.SaasCompany.findOne({ where: { id: companyId }, query: "name logo { url }" }),
    rewardVariantName(prisma, program),
  ]);
  const info = toCardInfo(card, program, variantName);
  return {
    serial: info.serial,
    firstName: (info.customerName.split(/\s+/)[0] ?? "").slice(0, 40),
    businessName: (company as any)?.name ?? "",
    logoUrl: (company as any)?.logo?.url ?? null,
    cardTitle: program?.cardTitle || "Tarjeta de cliente frecuente",
    brandColor: program?.brandColor && COLOR_RE.test(program.brandColor) ? program.brandColor : "#D7263D",
    stamps: info.stamps,
    stampsRequired: info.stampsRequired,
    rewardsAvailable: info.rewardsAvailable,
    rewardText: info.rewardText,
    terms: program?.terms || null,
    active: info.isActive && info.programActive,
  };
}

const resolver = {
  posSaveLoyaltyProgram: async (_root: unknown, { input }: { input: any }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.CUSTOMERS_EDIT, "Tu rol no puede configurar la tarjeta de lealtad.");
    await assertPosWritable(context, actor.companyId);

    const stampsRequired = input.stampsRequired;
    if (!Number.isInteger(stampsRequired) || stampsRequired < POS_LOYALTY_STAMPS_MIN || stampsRequired > POS_LOYALTY_STAMPS_MAX) {
      throw posRuleError(`La meta debe ser de ${POS_LOYALTY_STAMPS_MIN} a ${POS_LOYALTY_STAMPS_MAX} sellos.`, "bad_goal");
    }
    const minPurchaseCents = input.minPurchaseCents ?? 0;
    if (!Number.isInteger(minPurchaseCents) || minPurchaseCents < 0 || minPurchaseCents > POS_CUSTOMER_MAX_CENTS) {
      throw posRuleError("La compra mínima no es válida.", "bad_min");
    }
    const rewardType = input.rewardType;
    if (!Object.values(POS_LOYALTY_REWARD_TYPE).includes(rewardType)) throw posRuleError("Tipo de premio no válido.", "bad_reward");
    const prisma = posPrisma(context);
    let rewardVariantId: string | null = null;
    let rewardPercent = 0;
    let rewardAmountCents = 0;
    if (rewardType === POS_LOYALTY_REWARD_TYPE.PRODUCT) {
      if (!input.rewardVariantId) throw posRuleError("Elige el producto que regalas.", "no_variant");
      const v = unwrap(
        await prisma.posVariant.findFirst({ where: { id: input.rewardVariantId, companyId: actor.companyId }, select: { id: true } }),
      );
      if (!v) throw posRuleError("No encontramos ese producto.", "no_variant");
      rewardVariantId = input.rewardVariantId;
    } else if (rewardType === POS_LOYALTY_REWARD_TYPE.PERCENT) {
      rewardPercent = input.rewardPercent;
      if (!Number.isInteger(rewardPercent) || rewardPercent < 1 || rewardPercent > 100) {
        throw posRuleError("El descuento debe ser de 1 a 100 %.", "bad_percent");
      }
    } else {
      rewardAmountCents = input.rewardAmountCents;
      if (!Number.isInteger(rewardAmountCents) || rewardAmountCents < 100 || rewardAmountCents > POS_CUSTOMER_MAX_CENTS) {
        throw posRuleError("El descuento debe ser de al menos $1.00.", "bad_amount");
      }
    }
    const brandColor = COLOR_RE.test(input.brandColor ?? "") ? input.brandColor : "#D7263D";
    const data = {
      isActive: !!input.isActive,
      cardTitle: (input.cardTitle ?? "").trim().slice(0, 60) || "Tarjeta de cliente frecuente",
      stampsRequired,
      minPurchaseCents,
      rewardType,
      rewardVariant: rewardVariantId ? { connect: { id: rewardVariantId } } : undefined,
      rewardPercent,
      rewardAmountCents,
      rewardLabel: (input.rewardLabel ?? "").trim().slice(0, 80),
      brandColor,
      terms: (input.terms ?? "").trim().slice(0, 500),
    };

    const existing = await loadLoyaltyProgram(prisma, actor.companyId);
    if (existing) {
      unwrap(
        await prisma.posLoyaltyProgram.update({
          where: { id: existing.id },
          data: {
            ...data,
            rewardVariant: rewardVariantId ? { connect: { id: rewardVariantId } } : existing.rewardVariantId ? { disconnect: true } : undefined,
            ...(input.regenerateJoinSlug ? { joinSlug: newJoinSlug() } : {}),
          },
          select: { id: true },
        }),
      );
    } else {
      const created = await prisma.posLoyaltyProgram.create({
        data: { ...data, company: { connect: { id: actor.companyId } }, key: actor.companyId, joinSlug: newJoinSlug() },
        select: { id: true },
      });
      // Two saves at the same time: the other one created it; save again over it.
      if (created instanceof Error && !isUniqueViolation(created)) throw created;
      if (created instanceof Error) {
        const other = await loadLoyaltyProgram(prisma, actor.companyId);
        if (other) unwrap(await prisma.posLoyaltyProgram.update({ where: { id: other.id }, data, select: { id: true } }));
      }
    }
    const saved = await loadLoyaltyProgram(prisma, actor.companyId);
    if (!saved) throw posRuleError("No pudimos guardar el programa.", "save");
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.LOYALTY_PROGRAM_CHANGED,
      summary: `${saved.isActive ? "Guardó" : "Pausó"} la tarjeta de lealtad: ${saved.stampsRequired} sellos por premio${input.regenerateJoinSlug ? " (cambió el QR del mostrador)" : ""}`,
      entityType: "PosLoyaltyProgram",
      entityId: saved.id,
    });
    return programInfo(prisma, saved);
  },

  posEnrollLoyalty: async (
    _root: unknown,
    args: { customerId?: string | null; name?: string | null; phone?: string | null },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    if (!hasPosPermission(actor, POS_PERMISSION.SALE_CREATE) && !hasPosPermission(actor, POS_PERMISSION.CUSTOMERS_EDIT)) {
      throw posRuleError("Tu rol no puede dar tarjetas.", "forbidden");
    }
    await assertPosWritable(context, actor.companyId);
    const prisma = posPrisma(context);
    const program = await loadLoyaltyProgram(prisma, actor.companyId);
    if (!program?.isActive) throw posRuleError("Primero activa la tarjeta de lealtad en Configuración → Tarjeta de lealtad.", "no_program");
    const card = await enroll(prisma, actor.companyId, program, args);
    return toCardInfo(card, program, await rewardVariantName(prisma, program));
  },

  posAdjustLoyaltyCard: async (
    _root: unknown,
    args: { cardId: string; stamps: number; rewardsAvailable: number; note: string; isActive?: boolean | null },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.CUSTOMERS_EDIT, "Tu rol no puede ajustar tarjetas.");
    await assertPosWritable(context, actor.companyId);
    const note = (args.note ?? "").trim().slice(0, 200);
    if (!note) throw posRuleError("Escribe el motivo del ajuste.", "no_note");
    const prisma = posPrisma(context);
    const program = await loadLoyaltyProgram(prisma, actor.companyId);
    const max = (program?.stampsRequired ?? POS_LOYALTY_STAMPS_MAX) - 1;
    if (!Number.isInteger(args.stamps) || args.stamps < 0 || args.stamps > max) {
      throw posRuleError(`Los sellos van de 0 a ${max}.`, "bad_stamps");
    }
    if (!Number.isInteger(args.rewardsAvailable) || args.rewardsAvailable < 0 || args.rewardsAvailable > 99) {
      throw posRuleError("Premios no válidos.", "bad_rewards");
    }
    const rows = unwrap(
      await prisma.$queryRawUnsafe(
        `
WITH c AS (
  UPDATE "PosLoyaltyCard" x
  SET "stamps" = $3::int, "rewardsAvailable" = $4::int,
    "isActive" = COALESCE($5::boolean, x."isActive"), "updatedAt" = now()
  FROM (SELECT "id", "stamps", "rewardsAvailable" FROM "PosLoyaltyCard" WHERE "id" = $1::text AND "company" = $2::text FOR UPDATE) old
  WHERE x."id" = old."id"
  RETURNING x."id", x."stamps", x."rewardsAvailable", old."stamps" AS "oldStamps", old."rewardsAvailable" AS "oldRewards"
),
e AS (
  INSERT INTO "PosLoyaltyEvent" ("id", "company", "card", "type", "stampsDelta", "rewardsDelta", "resultingStamps", "resultingRewards", "staff", "note")
  SELECT $6::text, $2::text, c."id", $7::text, c."stamps" - c."oldStamps", c."rewardsAvailable" - c."oldRewards", c."stamps", c."rewardsAvailable", $8::text, $9::text
  FROM c
  RETURNING 1
)
SELECT c."id" FROM c`,
        args.cardId,
        actor.companyId,
        args.stamps,
        args.rewardsAvailable,
        typeof args.isActive === "boolean" ? args.isActive : null,
        randomUUID(),
        POS_LOYALTY_EVENT_TYPE.ADJUSTMENT,
        actor.staffId,
        note,
      ),
    ) as any[];
    if (!rows[0]) throw posRuleError("No encontramos esa tarjeta.", "no_card");
    const card = unwrap(await prisma.posLoyaltyCard.findFirst({ where: { id: args.cardId }, select: LOYALTY_CARD_SELECT }));
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.LOYALTY_ADJUSTED,
      summary: `Ajustó una tarjeta de lealtad a ${counted(args.stamps, "sello", "sellos")} y ${counted(args.rewardsAvailable, "premio", "premios")}: ${note}`,
      entityType: "PosLoyaltyCard",
      entityId: args.cardId,
    });
    return toCardInfo(card, program, await rewardVariantName(prisma, program));
  },

  posJoinLoyalty: async (_root: unknown, args: { joinSlug: string; name: string; phone: string }, context: KeystoneContext) => {
    const ip = requestIp(context.req) ?? "?";
    if (!joinPerIp.hit(`ip:${ip}`).ok) {
      throw posRuleError("Demasiados intentos desde aquí. Espera unos minutos o pide tu tarjeta en caja.", "rate_limited");
    }
    const slug = (args.joinSlug ?? "").trim().toLowerCase().slice(0, 32);
    const prisma = posPrisma(context);
    const program = unwrap(
      await prisma.posLoyaltyProgram.findFirst({ where: { joinSlug: slug }, select: { ...LOYALTY_PROGRAM_SELECT, companyId: true } }),
    ) as (LoyaltyProgramRow & { companyId: string }) | null;
    if (!program?.isActive) throw posRuleError("Este código ya no está activo. Pide tu tarjeta en caja.", "no_program");
    if (!joinPerCompany.hit(`co:${program.companyId}`).ok) {
      throw posRuleError("Por hoy ya no se pueden dar más tarjetas desde el código. Pídela en caja.", "rate_limited");
    }
    await assertPosWritable(context, program.companyId);
    const card = await enroll(prisma, program.companyId, program, { name: args.name, phone: args.phone }, true);
    return publicCard(context, card, program, program.companyId);
  },
};

export default { typeDefs, definition, resolver };
