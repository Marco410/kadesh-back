import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_ACTIVITY, POS_VAT_DEFAULT_RATES, POS_VAT_MODE, POS_VAT_RATES } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { logPosActivity } from "../../../../utils/pos/activity";
import { requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { readBusinessInfo } from "../../../../utils/pos/business";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";

/**
 * Configuración → Impuestos (`settings.manage`). Prices always include taxes.
 * - posSaveTaxSettings: whether the business charges VAT and shows it on the ticket, and the VAT
 *   of its new products. Changing it does not touch past sales. Queries: 1 upsert + 2 to return.
 * - posApplyVatRate: puts one VAT (or «exento») on all the products, or on one category's. One
 *   updateMany; the register sees it on the next sale. Queries: 1 (+1 to check the category).
 */

const typeDefs = `
  input PosTaxSettingsInput {
    "itemized | included | none"
    vatMode: String!
    "1600 or 800"
    defaultVatBps: Int!
  }

  input PosApplyVatRateInput {
    "1600, 800 or 0. Ignored when exempt."
    taxBps: Int!
    exempt: Boolean!
    "Only this category's products; null for all."
    categoryId: ID
  }
`;

const definition = `
  posSaveTaxSettings(input: PosTaxSettingsInput!): PosBusinessInfo!
  "How many products changed."
  posApplyVatRate(input: PosApplyVatRateInput!): Int!
`;

const MODES = new Set<string>(Object.values(POS_VAT_MODE));

const resolver = {
  posSaveTaxSettings: async (_root: unknown, { input }: { input: { vatMode: string; defaultVatBps: number } }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SETTINGS_MANAGE, "Tu rol no puede cambiar los impuestos.");
    await assertPosWritable(context, actor.companyId);
    if (!MODES.has(input.vatMode)) throw posRuleError("Elige cómo manejas el IVA.", "bad_vat_mode");
    if (!(POS_VAT_DEFAULT_RATES as readonly number[]).includes(input.defaultVatBps)) throw posRuleError("La tasa de IVA debe ser 16 % u 8 %.", "bad_rate");

    const prisma = posPrisma(context);
    const data = { vatMode: input.vatMode, defaultVatBps: input.defaultVatBps };
    unwrap(
      await prisma.posBusinessSettings.upsert({
        where: { key: actor.companyId },
        create: { ...data, key: actor.companyId, company: { connect: { id: actor.companyId } } },
        update: data,
        select: { id: true },
      }),
    );
    const label = input.vatMode === POS_VAT_MODE.NONE ? "no cobra IVA" : input.vatMode === POS_VAT_MODE.INCLUDED ? "IVA sin desglosar" : "IVA desglosado";
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.TAXES_CHANGED,
      summary: `Cambió los impuestos: ${label}, ${input.defaultVatBps / 100} % en productos nuevos`,
      metadata: data,
    });
    return readBusinessInfo(context, prisma, actor.companyId);
  },

  posApplyVatRate: async (
    _root: unknown,
    { input }: { input: { taxBps: number; exempt: boolean; categoryId?: string | null } },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SETTINGS_MANAGE, "Tu rol no puede cambiar los impuestos.");
    await assertPosWritable(context, actor.companyId);
    const exempt = !!input.exempt;
    if (!exempt && !(POS_VAT_RATES as readonly number[]).includes(input.taxBps)) throw posRuleError("La tasa de IVA debe ser 16 %, 8 % o 0 %.", "bad_rate");

    const prisma = posPrisma(context);
    let categoryName: string | null = null;
    if (input.categoryId) {
      const category = unwrap(await prisma.posCategory.findFirst({ where: { id: input.categoryId, companyId: actor.companyId }, select: { name: true } })) as {
        name: string;
      } | null;
      if (!category) throw posRuleError("Esa categoría no existe.", "bad_category");
      categoryName = category.name;
    }
    const result = unwrap(
      await prisma.posProduct.updateMany({
        where: { companyId: actor.companyId, ...(input.categoryId ? { categoryId: input.categoryId } : {}) },
        data: { taxBps: exempt ? 0 : input.taxBps, vatExempt: exempt },
      }),
    ) as { count: number };
    const rate = exempt ? "exento" : `${input.taxBps / 100} %`;
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.TAXES_CHANGED,
      summary: `Puso IVA ${rate} a ${result.count} productos${categoryName ? ` de «${categoryName}»` : ""}`,
      metadata: { taxBps: exempt ? 0 : input.taxBps, exempt, categoryId: input.categoryId ?? null, count: result.count },
    });
    return result.count;
  },
};

export default { typeDefs, definition, resolver };
