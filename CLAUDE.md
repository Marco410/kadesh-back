# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

Kadesh backend: a [Keystone 6](https://keystonejs.com) CMS/API app (Node + TypeScript) backed by PostgreSQL via Prisma. Keystone generates the GraphQL API, admin UI, and Prisma schema from the list definitions in `models/`; custom queries/mutations are merged into the generated schema in `graphql/`.

## Commands

```
yarn dev                    # start Keystone dev server (admin UI + GraphQL API) on :3000
yarn build                  # production build
yarn start                  # run production build
yarn migrate                # HUMANO ONLY — never run by the agent. keystone prisma migrate dev after editing models
yarn migration:status       # HUMANO ONLY — never run by the agent
yarn db:seed                # run seed.ts (IS_BUILDING=true tsx seed.ts) against utils/seed/
```

There is no lint or test script configured in this repo.

Local Postgres for development is provided by `docker-compose.yml` (`docker compose up db`), configured via `config/.env.dev` (copy from `config/.env.template`). `env.ts` loads `config/.env.dev` via dotenv and is imported first in `keystone.ts`.

Required env vars (see `config/.env.template`): `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `DB_HOST`, `DB_PORT`, `GOOGLE_MAPS_API_KEY`, plus object storage (`S3_BUCKET_NAME`, `S3_REGION=auto`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`). Storage is Cloudflare R2 via Keystone's S3 adapter; missing keys fall back to local disk.

## Architecture

**Entry point**: `keystone.ts` builds the Keystone `config()`, wiring together `models/schema.ts` (lists), `auth/auth.ts` (session/auth), and `graphql/extendedSchema.ts` (custom GraphQL). Storage: `my_local_images` (local disk, `/images`) plus `s3_*` backends that target Cloudflare R2 when `S3_ENDPOINT` is set (signed URLs, 1h).

**Models** (`models/`): lists live under `models/Pet/` (KadeshPet), `models/Saas/` (CRM, billing, `Saas/Tech`), or the `models/` root if both products use them (`User`, `Role`). Register every list in `models/schema.ts`. Related sub-lists stay nested, e.g. `models/Pet/Animal/AnimalBreed/AnimalBreed.ts`, `models/Pet/PetPlace/PetPlaceLike/PetPlaceLike.ts`. Editing `models/schema.ts` or any list's fields changes the generated `schema.prisma` / `schema.graphql`. **Do not create or run Prisma migrations, and do not ask the human to run `pnpm migrate`**: in dev, `pnpm dev` syncs the database with the lists when it starts. The human runs `pnpm migrate` only before the PR that goes to prod.

Per-list conventions:
- `access` is a plain object/function passed to `list({ access, fields })`, usually imported from a colocated `<Name>.access.ts` (see `models/User/User.access.ts`) or a preset from `utils/access/presets.ts` (`adminOnlyAccess`, `publicReadAdminWriteAccess`, `anonymousCreateAccess`, `userRowAccess`, `viewRowAccess`). There is no open-access default anymore: never give a list `() => true` for update/delete.
- Field-level and input validation goes in a colocated `<Name>.hooks.ts` (e.g. `models/User/User.hooks.ts`, `models/TokenNotification/TokenNotification.hooks.ts`), exporting hook objects (`validateInput`, `resolveInput`) that are wired into the relevant `fields: { ... }` entries via Keystone's `hooks` field option.
- Enum-like values are plain TS `enum`s colocated with the model, e.g. `models/Role/constants.ts`.

**Auth** (`auth/`):
- `auth/auth.ts` sets up `@keystone-6/auth` (`withAuth`), keyed on `User.email`, with a stateless cookie session (`auth/auth.ts` session secret from `SESSION_SECRET`, falls back to a random one outside production). `sessionData` determines what's available on `context.session.data` in access/hooks.
- `auth/sessionGuards.ts` wraps the session strategy in `keystone.ts` (`withSessionGuards(withAuth(...))`): every request drops sessions whose `sessionVersion` changed, suspended users/companies, anonymized users, and expired "entrar como" tokens. `auth/impersonation.ts` is an Apollo plugin that blocks mutations for impersonation tokens. When a request sent a token that is no longer valid (revoked, suspended, anonymized, expired), `sessionEndedNoticePlugin` adds `extensions.session: { status, message }` to the response so the front sends the person to the login with that message. If you add fields it needs, add them to `sessionData` in `auth/auth.ts`.
- `auth/permissions.ts` provides `hasRole(session, allowedRoles)` and `validateAccess(session, roles)`. **`Role.ADMIN` always has every permission** — `hasRole` implicitly appends it to any allowed-roles list. List access files (e.g. `User.access.ts`) call `hasRole` inside `operation`/`filter`/`item` access functions.

**Custom GraphQL** (`graphql/`): Keystone's generated schema is extended, not replaced.
- `graphql/extendedSchema.ts` merges custom typeDefs/resolvers onto the base schema via `mergeSchemas`.
- `graphql/customs/mutations/index.ts` aggregates every custom mutation module's `{ typeDefs, definition, resolver }` into one object consumed by `extendedSchema.ts`.
- Each custom mutation is its own file (e.g. `nearbyPetPlaces.ts`, `importPetPlace.ts`, `auth/customAuth.ts`) exporting `{ typeDefs, definition, resolver }`: `typeDefs` declares any new GraphQL types/inputs plus a `type Mutation { ... }` block (for local type-checking/documentation), `definition` is just the mutation signature line reused in the merged `Mutation` type, and `resolver` is the resolver map entry. New custom mutations must follow this shape and be added to `graphql/customs/mutations/index.ts`.
- Custom resolvers commonly use `context.sudo().query.<List>.findOne/findMany/createOne/updateOne` to bypass access control for privileged operations (e.g. deduping/creating `PetPlace` records from external API data).
- Keystone's `context.prisma` **returns** Prisma errors as a `GraphQLError` value instead of throwing them. A failed `prisma.x.create()` or raw query does not throw: check `result instanceof Error` when it matters (`unwrapPrisma` / `optionalRead` in `graphql/customs/queries/admin/shared.ts`).

**Seeding** (`utils/seed/`): `seed.ts` (root) boots a Keystone context via `getContext` and runs `utils/seed/index.ts`, which composes per-entity seed files (`user.ts`, `animal_types.ts`, `pet_place_types.ts`, `veterinary.ts`, `veterinary_services.ts`).

**Shared utils** (`utils/`): `utils/constants/constants.ts` holds cross-cutting constant lists (e.g. `TYPES_PET_SHELTER`, used by both seed data and custom mutations); `utils/access/presets.ts` holds the reusable access rules (plus `forceSessionUser` to stamp the session user on create); `utils/helpers/` holds small helpers (e.g. `unike_link.ts` for generating unique usernames/slugs).

**Admin UI customization** (`admin/`): `admin/config.ts` registers custom Admin UI React components (`admin/components/`) like `CustomNavigation` and `CustomLogo`, wired into `keystone.ts`'s `ui` config.

**Activity log** (`models/ActivityEvent/`, `utils/activity/`): `ActivityEvent` records who changed what (CRM, team, plans, Stripe lifecycle, admin views, browser events via `trackEvents`). Lists in `models/schema.ts` are wrapped with `withActivityHooks`, which logs changes made by people (non-sudo context only). Server-side writes done with `context.sudo()` in custom mutations must call `logActivity` explicitly (fire-and-forget, never throws). Never log passwords, tokens, prompts or message bodies. See `models/ActivityEvent/README.md`. Failed GraphQL requests from signed-in people are logged as `app.error` by `utils/activity/appErrorsPlugin.ts` (operation name and message only, never variables). Pipeline stage changes are recorded for every write (also sudo) in `TechLeadStageChange` by the `TechStatusBusinessLead` hook; see its README.

**IA / Cerebro Kadesh** (`docs/ai/`): capa de IA a nivel `SaasCompany`. Cifrado en `utils/helpers/encryption.ts`, adapters en `utils/ai/`, mutaciones en `graphql/customs/mutations/ai/`. La IA managed consume los **mismos** créditos del periodo mensual (tokens → créditos, ver `docs/ai/precio-tokens.md`). Cada llamada queda en `TechAiCallLog`.

## Rendimiento y costo

Las reglas generales están en `~/.claude/CLAUDE.md` ("Rendimiento y costo de infraestructura"). Aquí va solo lo concreto de este repo. Si cambias uno de estos valores, actualiza esta sección en el mismo cambio.

### Utilidades que ya existen (reutilízalas, no escribas otra)

- **Pool de conexiones**: `keystone.ts` (`db.url`) lee `DB_CONNECTION_LIMIT` y `DB_POOL_TIMEOUT`. No armes otra URL de base en el servidor ni crees otro `PrismaClient`: usa `context.prisma` / `context.sudo()`.
- **Scripts**: copia la cabecera de `scripts/backfillLeadSearchNames.ts` (`connection_limit=2`, `$disconnect` en `finally`, modo reporte por defecto y `--apply` para guardar, par de scripts `x` / `x:prod` en `package.json`).
- **Búsqueda sin acentos**: `normalizeSearchText` en `utils/helpers/normalizeSearchText.ts`. El front usa la misma función. Ejemplo completo: `TechBusinessLead.businessNameSearch`, que mantiene el `resolveInput` de `models/Saas/Tech/BusinessLead/TechBusinessLead.hooks.ts`, con backfill `pnpm leads:backfill-search-names`.
- **Límites y deduplicación en memoria**: `createRateLimiter` y `createDeduper` en `utils/security/rateLimit.ts` (se barren solos). No uses un `Map` de módulo sin tope.
- **Caché de un valor con vigencia**: el patrón de `graphql/customs/queries/landingStats.ts` (`CACHE_MS` + un solo valor guardado).
- **Tope de `take`**: `clampInt` en `graphql/customs/queries/admin/shared.ts`, o una constante `MAX_TAKE` como en `graphql/customs/queries/petEvents.ts`.
- **Autor o persona pública** (nombre con inicial, foto, nivel, enlace al perfil): `getPublicUserCards(userIds)` en `utils/pet/publicProfile.ts`, dos consultas para toda la lista.
- **Huellitas (recompensas de Kadesh Pet)**: `awardPaws` / `reversePaws` en `utils/pet/paws.ts` son la única escritura de `PawAccount` y `PawTransaction` (una sentencia SQL atómica por premio); los enganches van en `utils/pet/pawsTriggers.ts`. Para el nivel de muchas personas, `getPawLevels(userIds)` (una consulta). Ver `models/Pet/Paws/README.md`.
- **Pedidos recurrentes de la tienda**: el ciclo, el cobro off-session, los fallos y los avisos están solo en `utils/store/subscriptions.ts` (`runSubscriptionCycle`, `chargeSubscriptionOrder`, `recordSubscriptionChargeFailure`); crean un `StoreOrder` normal con `createStoreOrderRow` de `utils/store/orders.ts`. Ver «Pedidos recurrentes» en `models/Pet/Store/README.md`.
- **Tienda de Kadesh Pet**: la forma pública de un producto sale de `toCatalogItem` y las portadas de `loadStoreCovers` (una consulta para toda la página), en `utils/store/catalog.ts`. Las copias guardadas (precio, stock, estrellas) las escriben `recomputeStoreProductTotals` y `recomputeStoreProductRating`. Las lists `Store*` son solo admin en la API generada; lo público va por las consultas `storeCatalog*`. Lo que cuesta un carrito sale de `quoteCart` (`utils/store/pricing.ts`) y todo lo que le pasa a un pedido (apartar stock, pagar, cancelar, reembolsar, envíos) de `utils/store/orders.ts`. Un cupón se revisa y se aplica solo en `evaluateCoupon` (`utils/store/coupons.ts`, dentro de `quoteCart`); su uso se toma con `reserveCoupon` y se devuelve con `releaseStoreOrderCoupon`. Las huellitas de la tienda (compra entregada, reseña de lo comprado) son los disparadores `pawsOnStore*` de `utils/pet/pawsTriggers.ts`. Ver `models/Pet/Store/README.md`.
- **Donaciones «Dame una patita»** (no son huellitas): `startDonation` crea la donación y su PaymentIntent; solo el webhook (`webhooks/stripeDonation.ts`) la marca pagada. Lo público va por `donationWall`, `donorRanking` y `donationSummary`. Ver `models/Pet/Donation/README.md`.
- **Relaciones en lote**: `getLatestAnimalLogs` en `graphql/customs/queries/nearbyAnimals.ts` trae el último log de muchos animales en una consulta; es el modelo a seguir en vez de consultar por fila.
- **Descargas con tope de tamaño**: `downloadClickUpFile(url, maxBytes)` en `utils/intregrations/clickup.ts` corta el stream al pasar el límite.
- **URLs firmadas**: `getSignedStorageUrl` en `utils/intregrations/s3Storage.ts`.
- **Jobs programados**: un workflow de GitHub Actions que llama una mutación con `CRON_SECRET`, como `.github/workflows/send-pet-reminders.yml`. Nada de timers periódicos en el proceso.
- Los hooks del front (`useStableQuery`, pausa de polling con pestaña oculta) viven en kadesh-business, no aquí.
- **Kadesh POS** (`models/Pos/README.md`): la venta (`posCheckout`), la cancelación y los ajustes de inventario son una sola sentencia SQL con CTEs cada uno; la existencia solo cambia por `utils/pos/stock.ts` o esas sentencias. Quién actúa sale de `getPosActor` (`utils/pos/actor.ts`, una vez por petición) y si la app está activa de `assertPosWritable` (`utils/pos/app.ts`). El catálogo plano para listas es `posCatalog`, con dos consultas por página.

Dato de Keystone 6.5 que explica casi todos los N+1 de este repo: las relaciones **a-muchos** no se agrupan (un `findMany` por fila padre); las **a-uno** sí. Pedir `lista { relacionAMuchos { ... } }` sobre 500 filas son 500 consultas. Lo mismo un campo `virtual` que consulta la base.

### Valores vigentes

| Qué | Valor | Dónde |
|---|---|---|
| Pool de Prisma del servidor | 5 conexiones, espera 20 s (`connect_timeout=300`) | `keystone.ts`, variables `DB_CONNECTION_LIMIT` / `DB_POOL_TIMEOUT` |
| Pool de los scripts | 2 | `scripts/*.ts` |
| URLs firmadas de R2 | 1 h (3600 s) | `keystone.ts` (`s3Common.signed.expiry`) y `getSignedStorageUrl` |
| Sesión | 30 días; "entrar como" 1 h | `auth/auth.ts`, `auth/impersonation.ts` |
| Contraseñas (enlace y cambio desde el perfil) | enlace: vence en 1 h, un solo uso; 3 correos por cuenta por hora, 10 pedidos y 20 cambios por IP por hora. Perfil: 10 cambios por persona por hora y 5 contraseñas actuales equivocadas cada 15 min | `utils/auth/passwordReset.ts`, `graphql/customs/mutations/auth/passwordReset.ts`, `utils/security/constants.ts` |
| Caché de `landingStats` | 6 h | `graphql/customs/queries/landingStats.ts` |
| Caché de `petLandingStats` | 1 h | `graphql/customs/queries/petLandingStats.ts` |
| Lista de IPs bloqueadas | se relee cada 60 s | `utils/security/blockedIps.ts` |
| Búsquedas de área de Google | 180 días | `utils/helpers/nearby_petplaces.ts` |
| Sync de PetPlaces con Google | apagado con `ENVIROMENT=DEV`, encendido en el resto; `PET_PLACES_GOOGLE_SYNC=true/false` lo fuerza | `isPetPlacesGoogleSyncEnabled` en `utils/helpers/nearby_petplaces.ts` |
| Vistas de evento repetidas | 30 min | `models/Pet/PetEvent/constants.ts` |
| Vistas de producto de la tienda y de veterinaria | repetidas 30 min; al público solo desde 10 (dueño y admin siempre) | `models/Pet/Store/constants.ts` (`STORE_PRODUCT_VIEW*`), `models/Pet/PetPlace/const.ts` (`PET_PLACE_VIEW*`) |
| Anuncios de Kadesh Pet | `activeAds` en memoria 5 min (se limpia al guardar un anuncio), hasta 100; la web la guarda 5 min y la app 30 min; impresiones y clics repetidos 30 min, hasta 50 por llamada, 30 llamadas por IP cada 5 min; reporte de Operaciones 5 min | `models/Pet/Ad/constants.ts`, `utils/pet/ads.ts` |
| Perfil público (`publicUserProfile`) | unas 10 consultas por vista sin caché; el landing guarda la página 5 min por persona | `graphql/customs/queries/publicProfile.ts`, kadesh-landing `src/app/u/[username]/page.tsx` |
| Caché de `pawLeaderboard` | 10 min por periodo, o hasta que cambie un saldo (`pawsLedgerVersion`); el landing la pide cada 5 min | `models/Pet/Paws/constants.ts` (`LEADERBOARD_CACHE_MS`) |
| Huellitas | tope global 60 al día; tienda: 10 por línea de pedido entregada de $100 o más y 5 por reseñar lo comprado, tope de 3 al día cada una; topes por acción y niveles en el mismo archivo; apagado sin `PAWS_ENABLED=true` | `models/Pet/Paws/constants.ts`, `utils/pet/paws.ts` |
| Tienda | apagada sin `STORE_ENABLED=true` (un admin la ve igual); caché de `storeCatalogFacets` 10 min; `StoreSettings` en memoria 1 min | `utils/store/config.ts`, `utils/store/settings.ts`, `models/Pet/Store/constants.ts` |
| Donaciones «Dame una patita» | 1 patita = $25 MXN, de 1 a 400 por donación; 10 intentos por IP por hora; muro (20 por página), ranking (10) y resumen en memoria 10 min o hasta que se pague o reembolse una; apagado sin `DONATIONS_ENABLED=true` (un admin la prueba igual) | `models/Pet/Donation/constants.ts`, `utils/donations/config.ts`, `graphql/customs/queries/donations/index.ts` |
| Pedidos recurrentes de la tienda | apagados sin `STORE_SUBSCRIPTIONS_ENABLED=true`; aviso 3 días antes; descuento 0 % y envío gratis por defecto, tope de subida automática 10 % (los cuatro en `StoreSettings`); 3 cobros por ciclo, reintento a las 47 h; su pedido sigue abierto 7 días; hasta 20 planes por persona y 20 líneas por plan; hasta 100 avisos, 100 ciclos y 100 reintentos por corrida del cron | `models/Pet/Store/constants.ts` (`STORE_SUBSCRIPTION_*`), `StoreSettings`, `utils/store/subscriptions.ts` |
| Pedidos de la tienda | sin pagar se cancelan a los 60 min (tarjeta) o 48 h (transferencia), editable en `StoreSettings`; tras un comprobante rechazado, 24 h; carrito de hasta 50 líneas y 20 piezas por línea; comprobante de hasta 8 MB | `models/Pet/Store/constants.ts`, `StoreSettings` |
| Reporte de ventas de la tienda (`adminStoreSummary`) | caché 5 min por periodo (7, 30, 90 o 365 días); 8 consultas agregadas en dos rondas | `models/Pet/Store/constants.ts` (`STORE_SUMMARY_*`), `graphql/customs/queries/admin/adminStoreSummary.ts` |
| Cupones de la tienda | 20 códigos que no aplicaron cada 10 min por IP; el total con cupón no baja de $10; `StoreCoupon` y sus usos, hasta 100 filas por petición | `models/Pet/Store/constants.ts` (`STORE_COUPON_ATTEMPTS`, `STORE_MIN_ORDER_TOTAL_CENTS`), `utils/store/coupons.ts` |
| Feed de Meta (`/feeds/meta/kadesh-pet.csv`) | CSV en memoria 15 min (se rehace antes si cambia el catálogo), `max-age=900`; hasta 5000 productos, unas 7 consultas por armado; deja fuera fotos de menos de 500×500; fotos por `/media/store/<id>.jpg` (JPEG con 200, sin redirigir; se convierte una vez con sharp, lado mayor 2048 px, calidad 85, y la copia queda en R2 en `store/jpeg/`; original de hasta 25 MB; 2 conversiones a la vez; `max-age=86400` con ETag; una consulta por id); Basic Auth con `META_FEED_USER`/`META_FEED_PASSWORD` | `utils/store/metaFeed.ts`, `utils/store/feedImages.ts`, `feeds/metaCatalogFeed.ts` |
| Kadesh POS | monitor en vivo: `posLiveMonitor` cada 60 s con la pestaña visible (12 ventas, 20 turnos, 8 movimientos, 6 por resurtir); token de cajero 12 h; PIN equivocados: 5 por caja y 20 por empresa cada 5 min; estado de la app en memoria 1 min por empresa; `maxTake` 100 (200 en variantes, códigos, existencias, kárdex, partidas y pagos); venta hasta 100 partidas y 5 pagos; ajuste hasta 100 líneas; importación 500 filas por lote; búsqueda de la caja `take` 20 (también la de clientes); estado de cuenta 30 por página; saldo y límite de un cliente hasta $1,000,000; reporte hasta 92 días; prueba 14 días; tarjeta de lealtad de 3 a 30 sellos, un sello por día, inscripción pública 5 por IP cada 10 min y 200 por empresa al día, tarjeta pública en caché 60 s en el front; Kadesh IA: 40, 100 o 300 créditos al mes según el plan (Básico, Pro, Negocio) y 100 en toda la prueba, renovados cada mes desde el día en que empezó la prueba o el plan (no el día 1), 10 por foto, 40 fotos al día por negocio, foto de hasta 4 MB (no se guarda), 100 renglones por escaneo, 90 s para leerla; logo del negocio hasta 1 MB (el front lo reduce a 512 px) | `models/Pos/constants.ts` |
| Solicitudes de diagnóstico (página de servicios, `requestServiceDiagnosis`) | 5 por IP por hora; espacio del CRM en memoria (un valor) | `utils/security/constants.ts` (`services_diagnosis_ip`), `utils/services/diagnosisLead.ts` |
| Errores y vistas de admin repetidos | 10 min | `utils/activity/appErrorsPlugin.ts`, `graphql/customs/mutations/activity/trackEvents.ts` |
| Subida de archivos / cuerpo JSON | 200 MB / 15 MB | `keystone.ts` |
| Imágenes que descarga el back | 8 MB | `utils/pet/petCard.ts`, `utils/clickup/postImage.ts` |
| Tope de filas | eventos 48, aliados 300, mensajes de la bandeja 500, ranking de huellitas 50, historial de huellitas 50, catálogo de la tienda 48, reseñas de producto 20, lista de deseos 500, pedidos propios 20, pedidos recurrentes propios 20, productos y pedidos en Operaciones 100, anuncios en Operaciones 100 | `petEvents.ts`, `rescueAllies.ts`, `whatsapp/whatsappConversations.ts`, `pawLeaderboard.ts`, `myPaws.ts`, `models/Pet/Store/constants.ts` |
| Crons (GitHub Actions) | cada hora al minuto 5 (avisos de eventos, vencimiento de pedidos de la tienda, tope 200 por corrida, y fin de anuncios vencidos); diario 14:00 UTC (pedidos recurrentes); diario 15:00 UTC; diario 16:00 UTC | `.github/workflows/send-pet-event-notifications.yml`, `expire-store-orders.yml`, `run-store-subscriptions.yml`, `send-pet-reminders.yml`, `send-animal-follow-ups.yml` |
| Seguimiento de casos | recordatorios a 7 y 21 días; inactivo a 45 (sin dueño, 30); topes 200 / 500 por corrida | `models/Pet/Animal/Animal.followUp.ts`, `graphql/customs/mutations/pet/sendAnimalFollowUps.ts` |

La revalidación de caché de los fronts debe quedar por debajo de 1 h, que es lo que duran las URLs firmadas.

Polling de los fronts que pega a este back (se define en los otros repos; valores al 2026-11-12):

| Qué | Intervalo | Dónde |
|---|---|---|
| Bandeja de WhatsApp | 15 s | kadesh-business `src/components/profile/whatsapp/WhatsAppChatsTab.tsx` |
| Chat abierto / su estado | 10 s / 60 s | kadesh-business `src/components/profile/whatsapp/WhatsAppChatPanel.tsx` |
| Campana de notificaciones | 3 min | kadesh-business `src/components/notifications/constants.ts` |
| No leídas (Kadesh Pet) | 5 min | kadesh-landing `src/components/notifications/constants.ts` |
| Heartbeat de actividad | 5 min | `usePanelActivity.ts` (business), `usePetActivity.ts` (landing) |

Cada petición con sesión cuesta 3 consultas antes del resolver (`sessionData` en `auth/auth.ts`: usuario, roles, empresa). Un poll nuevo las paga cada vez.

### Pendientes conocidos (no los empeores)

- **`getNearbyAnimals`** (`graphql/customs/queries/nearbyAnimals.ts`): trae todos los animales sin `take`, filtra estado, ubicación y distancia en memoria y pagina al final. Crece con la tabla.
- **Bandeja de WhatsApp** (`graphql/customs/queries/whatsapp/whatsappConversations.ts`): 500 mensajes con `businessLead { salesPerson }` → hasta 500 consultas extra por poll. `petPlace` (invitaciones de Kadesh Pet) es a-uno: una consulta agrupada más.
- **Webhook de WhatsApp**: cada acuse (`delivered`/`read`/`failed`) es un `updateMany` por wamid, y cada mensaje entrante busca la veterinaria invitada de ese teléfono (`findInvitedPetPlaceId`, `endsWith` sobre teléfono, sin índice).
- **Invitación por WhatsApp a veterinarias**: el candado contra doble envío está en memoria (`utils/pet/petPlaceInvitation.ts`); con más de una réplica haría falta uno en la base.
- **`nextFollowUpDate`** (`models/Saas/Tech/StatusBusinessLead/TechStatusBusinessLead.ts`): campo virtual con una consulta por fila. No lo pidas en listas largas.
- **Solo las lists `Store*` y `Ad` tienen `graphql.maxTake`**: en las demás el front puede pedir miles de leads en una petición.
- **Índices que faltan**: `TechBusinessLead.createdAt` (es el orden de todas las listas de leads) y `source`; `TechWhatsAppMessage (companyId, createdAt)`.
- **`adminCompanyInsights`** (`graphql/customs/queries/admin/adminCompanyInsights.ts`): un `count` por vendedor en `Promise.all` y un `take: 5000`. Con el pool en 5 se encolan; si aparece `P2024`, es aquí.
- **`salesVelocity`** (`utils/analytics/salesVelocity.ts`): carga todos los status de la empresa con su lead.
- **`findByPhone`** (`utils/whatsapp/matchPhone.ts`): `contains` sobre teléfono, hasta dos pasadas por mensaje entrante.
- **Archivos completos en memoria**: `downloadWhatsAppMedia` (`utils/intregrations/whatsapp.ts`) sin tope, y `sendWhatsAppMediaMessage.ts` hasta 200 MB.
- **Recibos de push** (`utils/notifications/push.ts`): `setTimeout` de 15 min; se pierde si el contenedor se duerme (Serverless de Railway).
- **Ciudad, estado y país de los leads**: sin normalizar ("Michoacán" / "Michoacan"). Pendiente una clave canónica como `PetEvent.cityKey`.

### Cómo comprobar que una feature no agrega carga

En la pestaña Red del front:
- Una acción de pantalla dispara una sola petición a `/api/graphql`, no una por tarjeta o fila.
- Con la pestaña oculta no sale ninguna petición repetida; al volver, una sola.
- Las listas mandan `take` y la respuesta no pesa más de unos cientos de KB.
- Al escribir en un buscador hay una petición por pausa, no por tecla.

En el back, en local:
- Pon temporalmente `enableLogging: ["query"]` en `db` de `keystone.ts` y cuenta las consultas de una sola petición. Si el número crece con las filas de la lista, hay N+1. No lo dejes en el commit.
- `SELECT count(*) FROM pg_stat_activity WHERE datname = current_database();` debe dar 6 o menos (5 del pool más tu sesión).
- Busca `P2024` en la consola: es una consulta que esperó más de 20 s por una conexión.
- Antes y después de usar la feature: `SELECT seq_scan, idx_scan FROM pg_stat_user_tables WHERE relname = 'TuTabla';`. Un salto de miles por una sola acción es la señal.

En producción: `pg_stat_statements` ordenado por `calls`, la RAM de Postgres y del servicio en Railway, y los errores en Actividad → Errores (`app.error`).

## Adding a new list

1. Create `models/Pet/<Name>/<Name>.ts`, `models/Saas/<Name>/<Name>.ts`, or `models/<Name>/<Name>.ts` (shared) exporting `list({ access, fields })` from `@keystone-6/core`.
2. Add access rules (reuse a preset from `utils/access/presets.ts` or write a `<Name>.access.ts` using `hasRole`/`Role`). Never leave update/delete open to anyone.
3. Register the list in `models/schema.ts`.
4. Keep working: `pnpm dev` syncs the dev database on its next start. Never create files under `migrations/` or run migrate commands, and do not ask the human for `pnpm migrate` (they run it before the PR to prod).
