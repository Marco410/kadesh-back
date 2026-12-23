import type { KeystoneContext } from "@keystone-6/core/types";
import { NOTIFICATION_PRODUCT } from "../../../../models/Notification/constants";
import { requirePosActor } from "../../../../utils/pos/actor";
import { posPrisma, unwrap } from "../../../../utils/pos/errors";

/**
 * The bell of the POS panel: the `pos` notices of the person at the screen. It goes by the POS
 * actor and not the session, so on a shared register each PIN sees its own and never the owner's.
 * Someone with no Kadesh account of their own has none. Unread: one count. List: one count and up
 * to 20 rows.
 */

const typeDefs = `
  type PosNotice {
    id: ID!
    title: String!
    body: String
    "A path of the POS."
    url: String
    readAt: String
    createdAt: String!
  }
`;

const definition = `
  posUnreadNotices: Int!
  posNotices(take: Int): [PosNotice!]!
`;

const MAX_TAKE = 20;

const resolver = {
  posUnreadNotices: async (_root: unknown, _args: unknown, context: KeystoneContext) => {
    const { userId } = await requirePosActor(context);
    if (!userId) return 0;
    return unwrap(await posPrisma(context).notification.count({ where: { recipientId: userId, product: NOTIFICATION_PRODUCT.POS, readAt: null } }));
  },

  posNotices: async (_root: unknown, { take }: { take?: number | null }, context: KeystoneContext) => {
    const { userId } = await requirePosActor(context);
    if (!userId) return [];
    const rows = unwrap(
      await posPrisma(context).notification.findMany({
        where: { recipientId: userId, product: NOTIFICATION_PRODUCT.POS },
        orderBy: { createdAt: "desc" },
        take: Math.min(Math.max(take ?? MAX_TAKE, 1), MAX_TAKE),
        select: { id: true, title: true, body: true, url: true, readAt: true, createdAt: true },
      }),
    ) as Array<{ id: string; title: string; body: string; url: string; readAt: Date | null; createdAt: Date }>;
    return rows.map((row) => ({
      ...row,
      body: row.body || null,
      url: row.url || null,
      readAt: row.readAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    }));
  },
};

export default { typeDefs, definition, resolver };
