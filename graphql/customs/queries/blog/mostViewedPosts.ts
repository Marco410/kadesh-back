import type { KeystoneContext } from "@keystone-6/core/types";
import { PRODUCT_OPTIONS } from "../../../../utils/constants/product";

/**
 * «Lo más leído» del blog: los artículos publicados con más vistas, ordenados en SQL. Sustituye a
 * bajar los 200 más recientes con su conteo y ordenarlos en el cliente (la app y la web lo hacían
 * así porque Keystone no ordena por un conteo).
 *
 * Pública. Devuelve `Post` con el acceso de quien pide, así que los campos (imagen, conteos) se
 * piden como en cualquier consulta de posts. Cacheada 10 min en memoria por productos y tamaño.
 */
const CACHE_MS = 10 * 60 * 1000;
const DEFAULT_TAKE = 5;
const MAX_TAKE = 20;

const typeDefs = ``;

const definition = `
  "Artículos publicados con más vistas. \`products\`: pet, saas o all (los del blog de cada app)."
  mostViewedPosts(products: [String!]!, take: Int): [Post!]!
`;

const VALID_PRODUCTS = new Set(PRODUCT_OPTIONS.map((option) => String(option.value)));

const cache = new Map<string, { ids: string[]; at: number }>();

async function topIds(context: KeystoneContext, products: string[], take: number): Promise<string[]> {
  const key = `${[...products].sort().join(",")}:${take}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.ids;
  const prisma = (context.sudo() as KeystoneContext & { prisma: any }).prisma;
  const rows = await prisma.$queryRaw`
    SELECT p.id
    FROM "Post" p
    LEFT JOIN "PostView" v ON v.post = p.id
    WHERE p.published = true
      AND p."publishedAt" <= NOW()
      AND p.product = ANY(${products})
    GROUP BY p.id
    ORDER BY COUNT(v.id) DESC, MAX(p."publishedAt") DESC
    LIMIT ${take}::int
  `;
  if (rows instanceof Error) throw rows;
  const ids = (rows as Array<{ id: string }>).map((row) => row.id);
  cache.set(key, { ids, at: Date.now() });
  return ids;
}

const resolver = {
  mostViewedPosts: async (_root: unknown, args: { products: string[]; take?: number | null }, context: KeystoneContext) => {
    const products = (args.products ?? []).filter((product) => VALID_PRODUCTS.has(product));
    if (products.length === 0) return [];
    const take = Math.min(MAX_TAKE, Math.max(1, Math.floor(args.take ?? DEFAULT_TAKE)));
    const ids = await topIds(context, products, take);
    if (ids.length === 0) return [];
    // Con el contexto de quien pide: si un post dejó de ser visible, simplemente no sale.
    const posts = (await context.db.Post.findMany({ where: { id: { in: ids } } })) as Array<{ id: string }>;
    const byId = new Map(posts.map((post) => [post.id, post]));
    return ids.map((id) => byId.get(id)).filter(Boolean);
  },
};

export default { typeDefs, definition, resolver };
