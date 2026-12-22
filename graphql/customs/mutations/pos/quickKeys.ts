import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_QUICK_KEYS_MAX } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { canUseBranch, requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { cleanQuickKeyIds, readQuickKeys } from "../../queries/pos/quickKeys";

/**
 * posSaveQuickKeys (`catalog.edit`): the products pinned in a branch's register, in order,
 * replacing the whole list (pin, unpin and reorder are the same call). Only active variants of
 * the business are kept. Queries: 1 check + 1 update, then the tiles again (posQuickKeys).
 */

const definition = `
  posSaveQuickKeys(branchId: ID!, variantIds: [ID!]!): PosQuickKeys!
`;

const resolver = {
  posSaveQuickKeys: async (_root: unknown, { branchId, variantIds }: { branchId: string; variantIds: string[] }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.CATALOG_EDIT, "Tu rol no puede acomodar los accesos rápidos.");
    await assertPosWritable(context, actor.companyId);
    if (!canUseBranch(actor, branchId)) throw posRuleError("No trabajas en esta sucursal.", "branch");
    if ((variantIds ?? []).length > POS_QUICK_KEYS_MAX) {
      throw posRuleError(`Puedes fijar hasta ${POS_QUICK_KEYS_MAX} productos.`, "too_many");
    }
    const ids = cleanQuickKeyIds(variantIds);
    const prisma = posPrisma(context);
    const valid = ids.length
      ? (unwrap(
          await prisma.posVariant.findMany({ where: { id: { in: ids }, companyId: actor.companyId, isActive: true }, select: { id: true } }),
        ) as Array<{ id: string }>)
      : [];
    const keep = new Set(valid.map((v) => v.id));
    const result = unwrap(
      await prisma.posBranch.updateMany({
        where: { id: branchId, companyId: actor.companyId },
        data: { quickKeys: ids.filter((id) => keep.has(id)) },
      }),
    ) as { count: number };
    if (!result.count) throw posRuleError("No encontramos esa sucursal.", "no_branch");
    return readQuickKeys(context, actor, branchId);
  },
};

export default { typeDefs: "", definition, resolver };
