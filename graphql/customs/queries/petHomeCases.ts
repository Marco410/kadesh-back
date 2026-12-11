import { KeystoneContext } from "@keystone-6/core/types";
import { HOME_OUTCOMES } from "../../../models/Pet/Animal/Animal.outcome";
import { animalDisplayName } from "../../../utils/pet/animalName";
import { getAnimalCoverUrls } from "../../../utils/pet/animalCovers";
import { publicStoryText } from "./petReunionStories";

/**
 * Todos los casos cerrados con hogar (volvió con su familia, adoptado, otro hogar), paginados,
 * para la sección «Ya volvieron a casa» de la portada y la página `/animales/ya-en-casa` de
 * KADESH Pet. A diferencia de `petReunionStories`, no exige historia: la historia sale solo si la
 * persona aceptó publicarla (`storyConsent`); si no, `story` va en null y el caso sale igual con lo
 * que ya es público en su ficha (nombre, ciudad, foto).
 *
 * `storiesFirst` pone primero los que traen historia (la portada); la página va del cierre más
 * reciente al más viejo. Pública y sin sesión. Caché en memoria de 10 min por página (la portada y
 * la página la piden con la misma ventana; las fotos son URLs firmadas de 1 h). Dos consultas por
 * página (la lista con el total y las portadas en lote), nunca una por caso.
 */
const CACHE_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 30;
const DEFAULT_TAKE = 12;
const MAX_TAKE = 24;
const MAX_SKIP = 10_000;

const typeDefs = `
  type PetHomeCase {
    id: ID!
    slug: String
    "Nombre, o la descripción («Perra café») si no se sabe."
    displayName: String!
    "reunited | adopted | other_home"
    outcome: String!
    closedAt: String
    "Solo con storyConsent. Recortada a 280 caracteres, sin teléfonos, correos ni enlaces."
    story: String
    city: String
    state: String
    coverUrl: String
  }

  type PetHomeCasesResult {
    "Todos los casos cerrados con hogar (sin repetidos unidos a otro)."
    total: Int!
    cases: [PetHomeCase!]!
  }
`;

const definition = `petHomeCases(take: Int, skip: Int, storiesFirst: Boolean): PetHomeCasesResult!`;

type CaseRow = {
  id: string;
  slug: string | null;
  name: string;
  sex: string | null;
  color: string | null;
  typeName: string | null;
  outcome: string;
  closedAt: Date | null;
  story: string | null;
  city: string | null;
  state: string | null;
  total: number;
};

type PetHomeCase = {
  id: string;
  slug: string | null;
  displayName: string;
  outcome: string;
  closedAt: string | null;
  story: string | null;
  city: string | null;
  state: string | null;
  coverUrl: string | null;
};

type PetHomeCasesResult = { total: number; cases: PetHomeCase[] };

const cache = new Map<string, { value: PetHomeCasesResult; at: number }>();

async function countCases(prisma: any): Promise<number> {
  const rows = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS n FROM "Animal"
    WHERE outcome = ANY(${HOME_OUTCOMES}::text[]) AND "duplicateOf" IS NULL
  `;
  if (rows instanceof Error) throw rows;
  return (rows as Array<{ n: number }>)[0]?.n ?? 0;
}

async function loadCases(
  context: KeystoneContext,
  take: number,
  skip: number,
  storiesFirst: boolean,
): Promise<PetHomeCasesResult> {
  const prisma = (context.sudo() as KeystoneContext & { prisma: any }).prisma;
  // `COUNT(*) OVER ()` trae el total en la misma consulta; si la página viene vacía (skip de más)
  // se cuenta aparte para no responder 0.
  const rows = await prisma.$queryRaw`
    SELECT a.id, a.slug, a.name, a.sex, a.color, t.name AS "typeName", a.outcome, a."closedAt",
           CASE WHEN a."storyConsent" = true THEN a."outcomeStory" END AS story,
           last.city, last.state, COUNT(*) OVER ()::int AS total
    FROM "Animal" a
    LEFT JOIN "AnimalType" t ON t.id = a."animal_type"
    LEFT JOIN LATERAL (
      SELECT l.city, l.state FROM "AnimalLog" l
      WHERE l."animal" = a.id
      ORDER BY l."date_status" DESC NULLS LAST, l."createdAt" DESC NULLS LAST
      LIMIT 1
    ) last ON true
    WHERE a.outcome = ANY(${HOME_OUTCOMES}::text[])
      AND a."duplicateOf" IS NULL
    ORDER BY
      (${storiesFirst}::boolean AND a."storyConsent" = true AND btrim(coalesce(a."outcomeStory", '')) <> '') DESC,
      a."closedAt" DESC NULLS LAST,
      a.id
    LIMIT ${take}::int OFFSET ${skip}::int
  `;
  if (rows instanceof Error) throw rows;

  const list = rows as CaseRow[];
  const total = list[0]?.total ?? (await countCases(prisma));
  const covers = await getAnimalCoverUrls(list.map((row) => row.id), context);

  return {
    total,
    cases: list.map((row) => {
      const story = row.story ? publicStoryText(row.story) : "";
      return {
        id: row.id,
        slug: row.slug,
        displayName: animalDisplayName({ name: row.name, typeName: row.typeName, sex: row.sex, color: row.color }),
        outcome: row.outcome,
        closedAt: row.closedAt ? new Date(row.closedAt).toISOString() : null,
        // Si al quitar contacto no queda nada que contar, el caso sale sin historia.
        story: story.length >= 10 ? story : null,
        city: row.city || null,
        state: row.state || null,
        coverUrl: covers.get(row.id) ?? null,
      };
    }),
  };
}

const resolver = {
  petHomeCases: async (
    _root: unknown,
    args: { take?: number | null; skip?: number | null; storiesFirst?: boolean | null },
    context: KeystoneContext,
  ): Promise<PetHomeCasesResult> => {
    const take = Math.min(Math.max(1, Math.floor(args.take ?? DEFAULT_TAKE)), MAX_TAKE);
    const skip = Math.min(Math.max(0, Math.floor(args.skip ?? 0)), MAX_SKIP);
    const storiesFirst = args.storiesFirst === true;
    const key = `${take}:${skip}:${storiesFirst ? 1 : 0}`;
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && now - hit.at < CACHE_MS) return hit.value;
    try {
      const value = await loadCases(context, take, skip, storiesFirst);
      if (cache.size >= CACHE_MAX_ENTRIES) {
        for (const [entryKey, entry] of cache) {
          if (now - entry.at >= CACHE_MS) cache.delete(entryKey);
        }
        if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
      }
      cache.set(key, { value, at: now });
      return value;
    } catch (error) {
      console.error("[petHomeCases]", error);
      return hit?.value ?? { total: 0, cases: [] };
    }
  },
};

export default { typeDefs, definition, resolver };
