import type { KeystoneContext } from "@keystone-6/core/types";
import { NOTIFICATION_PRODUCT } from "../../../../models/Notification/constants";
import { requirePosActor } from "../../../../utils/pos/actor";
import { posPrisma, unwrap } from "../../../../utils/pos/errors";

/** Marks the POS notices of the person at the screen as read: one, or all of them without `id`. */

const typeDefs = ``;

const definition = `
  "Returns how many are still unread."
  posMarkNoticesRead(id: ID): Int!
`;

const resolver = {
  posMarkNoticesRead: async (_root: unknown, { id }: { id?: string | null }, context: KeystoneContext) => {
    const { userId } = await requirePosActor(context);
    if (!userId) return 0;
    const where = { recipientId: userId, product: NOTIFICATION_PRODUCT.POS, readAt: null };
    const { notification } = posPrisma(context);
    unwrap(await notification.updateMany({ where: { ...where, ...(id ? { id } : {}) }, data: { readAt: new Date() } }));
    return unwrap(await notification.count({ where }));
  },
};

export default { typeDefs, definition, resolver };
