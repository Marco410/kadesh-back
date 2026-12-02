# Models

Lists de Keystone. El registro público sigue en `schema.ts`.

## Carpetas

- **`Pet/`** — app KadeshPet (adopción, directorio, tienda, anuncios, reseñas).
- **`Saas/`** — CRM, billing, workspaces e INEGI/IA (`Saas/Tech`).
- **Raíz** — compartidos entre las dos apps: `User`, `Role`, `ContactForm`, `TokenNotification`, `SystemRelease`, `Blog`.

Una list nueva va en `Pet/` o `Saas/` si es de un producto; en la raíz solo si la usan ambos.

## Decisiones

### 2026-09-17 — Pet / Saas / compartidos

Qué: se agruparon las lists en dos dominios. Tech quedó dentro de `Saas/Tech` (leads, tareas, INEGI, insights). User y Role se quedan afuera porque auth y permisos los usan los dos productos.

Qué no hacer: no volver a poner Animal, PetPlace o Store en la raíz; no subir Tech otra vez a `models/Tech`.

### 2026-09-21 — Blog compartido con discriminador `product`

Qué: `Blog/` (Post, Category, Tag, PostLike/Favorite/Comment/View, BlogSubscription) salió de `Pet/` porque ahora lo usan Pet y el SaaS. `Post`, `Category` y `BlogSubscription` tienen `product` (`pet | saas | all`; la suscripción solo `pet | saas`), con default `pet` para que lo existente siga siendo de Pet. Mismo patrón que `SystemRelease.product` (constantes en `utils/constants/product.ts`).

Reglas: cada front filtra por `product in [suyo, all]` en **todas** sus lecturas (si no, un post de un producto aparece en el otro). La categoría de un post debe ser del mismo producto. `BlogSubscription.email` ya no es único: la unicidad es `(email, product)` y se valida en `BlogSubscription.hooks.ts`. El correo de nuevo post sale solo a suscriptores de ese producto, con su URL (`PET_FRONTEND_URL` / `SAAS_FRONTEND_URL`) y marca.

Qué no hacer: no volver a meter el blog en `Pet/`; no reusar un valor de `POST_CATEGORIES` en los dos productos (`Category.name` es único).

### 2026-09-22 — Programar posts a futuro

Qué: `Post.publishedAt` ahora es editable desde la creación y programa la publicación: si al marcar `published` el editor no puso fecha, se usa "ahora" (`Post.hooks.ts` → `publishedAtHook`); si puso una fecha futura, se respeta y ya no se pisa en guardados posteriores. Los dos fronts filtran `publishedAt: { lte: now }` además de `published: true` en toda lectura pública (`components/blog/server.ts` de cada repo), así que el post queda invisible hasta esa fecha sin que nada del backend tenga que "despertar" — es lectura perezosa, coherente con `docs/ai/fase-2-digest-diario.md` ("sin cron").

El correo de nuevo post sale cuando el post ya llegó a su fecha y alguien lo guarda o se llama la mutación: `notifyNewPostIfDue` (extraída de `newPostEmailHook` en `Post.hooks.ts`) la llaman tanto el hook de create/update como la mutación `publishScheduledPosts` (`graphql/customs/mutations/publishScheduledPosts.ts`, autorizada con `CRON_SECRET`, no con sesión). Ya no hay cron que la llame: el de GitHub Actions (`publish-scheduled-posts.yml`) se quitó el 2026-11-12 porque GitHub lo corría cada ~7 h en vez de cada hora. Así que en un post programado en el que nadie vuelve a entrar al admin, el correo y Facebook no salen solos: hay que guardar el post después de su fecha o llamar `publishScheduledPosts` a mano. `publishedNotifiedAt` evita reenvíos en cualquiera de los dos caminos.

`NOTIFY_GRACE_MS` (3 días) evita que un post viejo —cualquiera publicado antes de que existiera `publishedNotifiedAt`, que nace en `null`— dispare un correo masivo si alguien lo edita o si el cron lo barre: solo se notifica si `publishedAt` venció hace menos de esa ventana. No hizo falta backfill de datos por esto.

Qué no hacer: no bajar `NOTIFY_GRACE_MS` sin pensar en el caso "el cron estuvo caído unos días"; no quitarle el chequeo de `CRON_SECRET` a `publishScheduledPosts` (no tiene otra autorización); si el repo de `kadesh-back` se vuelve privado, revisar la cuota de minutos gratis de GitHub Actions antes de mantener el cron cada hora.

### 2026-09-28 — BlogSubscription: email case-insensitive

Qué: el email de `BlogSubscription` se normaliza a minúsculas; unicidad, unsubscribe y pause en cascada usan match insensitive. Detalle en `Blog/BlogSubscription/README.md`.

Por qué: pausar una fila no bastaba si existía otra activa con el mismo correo en otro casing; el aviso de nuevo post seguía saliendo.

### 2026-09-22 — Publicar posts en Facebook

Qué: al publicarse un post (mismo trigger que el correo), también se publica en la Página de Facebook del producto (`pet`/`saas`; `all` publica en las dos). `publishedToFacebookAt` (nuevo campo, editable en el Admin UI) es el flag de "ya se intentó", con la misma ventana de gracia (`NOTIFY_GRACE_MS`) y el mismo trade-off que el correo: se marca _antes_ de intentar, así que un fallo (ej. token vencido) no reintenta solo — hay que vaciar el campo a mano para forzar un reintento. `postPublishSideEffectsHook` (antes `newPostEmailHook`) en `Post.hooks.ts` llama a `notifyNewPostIfDue` y a `publishPostToFacebookIfDue`; la mutación `publishScheduledPosts` llama a las dos por cada post pendiente de cualquiera de los dos flags.

`utils/intregrations/facebook.ts` es el wrapper crudo de la Graph API (mismo patrón que `utils/intregrations/smtpMail.ts`): no lanza si `FACEBOOK_{PET,SAAS}_PAGE_ID`/`_ACCESS_TOKEN` no están configurados (solo warnea), sí lanza si la llamada falla. El link publicado es la URL del post (`frontendUrlFor(product)` + `/blog/<url>`, ya existía para el correo) — Facebook scrapea el Open Graph solo, no hace falta mandarle imagen/título aparte.

**Detalle de correctitud:** con dos flags independientes (`publishedNotifiedAt`, `publishedToFacebookAt`) escribir la marca con `context.sudo().db.Post.updateOne(...)` es un bug — esa llamada vuelve a disparar `afterOperation` (Keystone corre el pipeline completo de hooks tanto para `db` como para `query`, solo `context.prisma` lo salta), y esa reentrada puede procesar el _otro_ flag con datos frescos justo antes de que el código externo lo vuelva a procesar con su copia vieja de `item` → duplicado. Por eso ambas funciones marcan con `context.sudo().prisma.post.update(...)` (mismo patrón ya usado en `utils/access/attachUserToCompany.ts` y `utils/ai/rateLimit.ts`), que no pasa por hooks.

Qué no hacer: no volver a marcar estos flags con `context.db`/`context.query` — solo `context.prisma`; no compartir un solo flag entre correo y Facebook (fallos de causas distintas: un token de Meta vencido no debe bloquear el correo).

### 2026-09-22 — WhatsApp Business por SaasCompany (BYOK completo, chat de ida y vuelta)

Qué: cada `SaasCompany` conecta su propio WhatsApp Business (Cloud API de Meta) con BYOK **completo** — cada empresa trae su propia App de Meta (no una sola App de Kadesh), porque la firma del webhook (`X-Hub-Signature-256`) se calcula con el App Secret de la App dueña del número. Por eso `SaasCompany` guarda cifrados el access token Y el app secret de cada empresa (`whatsappAccessTokenEncrypted`/`whatsappAppSecretEncrypted`, mismo patrón que `aiApiKeyEncrypted` — campo con `access: {read/create/update: () => false}`, solo tocable vía sudo). `whatsappPhoneNumberId` es único e indexado: es la clave para enrutar el webhook entrante a la empresa correcta.

Un solo endpoint de webhook (`/webhooks/whatsapp`, registrado en `keystone.ts` vía `server.extendExpressApp` — primer uso de este hook en el repo, no había ningún endpoint no-GraphQL antes) recibe los mensajes de **todas** las empresas conectadas: identifica la empresa por `phone_number_id` del payload, descifra SU app secret, y valida la firma con eso. El body debe leerse crudo (`express.raw`) antes de verificar la firma — `extendExpressApp` corre antes de que Keystone monte su propio `bodyParser.json` (que solo aplica al path de GraphQL), así que no hay conflicto.

Historial en `TechWhatsAppMessage` (nueva list, `models/Saas/Tech/WhatsAppMessage/`), acotado por lead con el mismo criterio que `TechStatusBusinessLead` (`whatsappMessageScopedWhere` en `utils/access/leadScopedFilter.ts`, envuelve `leadCompanyScopedWhere` bajo `businessLead:`). El matching de un mensaje entrante a un `TechBusinessLead` es una heurística sobre los últimos 10 dígitos (`utils/whatsapp/matchPhone.ts`, ver la entrada 2026-09-23 "Emparejar teléfonos") — no hay normalización real de teléfonos guardada en este repo.

Envío solo de texto libre, solo dentro de la ventana de 24h desde el último mensaje del lead (limitación de la Cloud API sin plantillas aprobadas — fuera de alcance por ahora).

Qué no hacer: no asumir una sola App de Meta compartida entre empresas (eso requeriría que Kadesh sea Tech Provider ante Meta, revisión de negocio incluida — decisión explícita de NO hacerlo); no mandar mensajes fuera de la ventana de 24h sin plantilla aprobada (Meta lo rechaza, error 131047); no montar esto en `kadesh-landing` — es una feature de Kadesh Negocios (B2B), no de Kadesh Pet; no hardcodear `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (ni la Callback URL) en el código del front — aunque no sea un secreto de alto riesgo, se sirve autenticado vía `companyWhatsappWebhookInfo` (`graphql/customs/queries/whatsapp/`), gateado por `canManageCompanyWhatsapp`, para que el front nunca lo traiga embebido en su bundle público.

### 2026-09-22 — Iniciar conversación sin fricción (plantilla automática) + media

Qué: se descartó explícitamente una librería no oficial de WhatsApp (Baileys/whatsapp-web.js) para evitar la plantilla obligatoria de Meta — el riesgo de que le baneen el número a un cliente sin aviso no es aceptable en un producto que se vende a terceros. Se resolvió con la API oficial, automatizando lo único que Meta exige: en `testCompanyWhatsappConnection.ts`, al conectar WhatsApp se crea sola (best-effort) una plantilla `MARKETING` fija (`utils/whatsapp/ensureOutreachTemplate.ts`) — nadie entra a Meta a crear nada a mano. El estatus de aprobación se sigue por el mismo webhook que ya recibía mensajes (`webhooks/whatsapp.ts`, evento `message_template_status_update`), enrutado por `whatsappBusinessAccountId` (ahora único e indexado, igual que `whatsappPhoneNumberId`) en vez de por número de teléfono — ese evento no trae `phone_number_id`.

Cuando el lead no ha escrito en 24h, el CRM ya no deja mandar texto libre (Meta lo rechaza): la query `businessLeadWhatsappStatus` le dice al front si puede responder libre o si debe usar la mutación `startWhatsAppConversation` (manda la plantilla con el nombre del lead y el de la empresa). Importante para quien pague esto: las plantillas `MARKETING` sí las cobra Meta por mensaje — la empresa necesita el método de pago que pide WhatsApp Manager para poder usarlas, aunque conteste gratis a mensajes entrantes.

Media (imágenes/documentos, ambas direcciones): **no se usan los campos `image`/`file` nativos de Keystone** — esos están pensados para una subida que pasa por el `createOne` de la propia list, y aquí el binario sale de la Media API de Meta (al mandar) o de un `id` de Meta en el webhook (al recibir), no de un usuario subiendo un archivo a un campo. Se armó `utils/intregrations/s3Storage.ts`, un cliente R2 propio con `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (ambas ya eran dependencias transitivas de Keystone, no hubo que agregar nada a `package.json` — mismo riesgo ya aceptado antes con `express` en `webhooks/whatsapp.ts`). `TechWhatsAppMessage.mediaKey` guarda la key en R2, nunca una URL fija (se vencería); `TechWhatsAppMessage.mediaUrl` es un campo calculado (`extend type` en `graphql/extendedSchema.ts`, mismo mecanismo que `PetPlace.slug`) que firma la URL al vuelo, 1h de vigencia, igual criterio que el resto del bucket.

Qué no hacer: no guardar una URL de R2 fija en la base — siempre `mediaKey` + firmar al leer; no reemplazar `ensureOutreachTemplate` por un flujo donde el usuario redacta su propia plantilla (se decidió explícitamente "cero fricción": una plantilla fija en código); no asumir que el front puede subir media directo a Meta — siempre pasa por el backend (`sendWhatsAppMediaMessage`), que sube a Meta Y guarda copia permanente en R2 en el mismo paso.

### 2026-09-23 — Chats internos con el equipo y visibilidad por asignación

Qué: la bandeja de WhatsApp ahora tiene dos tipos de conversación y reglas de quién ve qué.

`TechWhatsAppMessage` gana `teamMember` (conversación interna con alguien de la propia empresa, en vez de con un lead) e `internalInitiator` (quién abrió ese hilo). Un mensaje tiene `businessLead` **o** `teamMember`; si no tiene ninguno, es un número que no matcheó con nadie. El webhook, cuando el teléfono entrante no es de ningún lead, lo busca entre los usuarios de la empresa (misma heurística de últimos 10 dígitos) y hereda el `internalInitiator` del último mensaje de ese hilo, para que la respuesta caiga en la conversación correcta.

`whatsappMessageScopedWhere` deja de ser "el mismo filtro que el lead" y pasa a resolver los tres casos: chat con lead → criterio del lead (un vendedor solo ve los suyos); chat interno → solo el `teamMember` y el `internalInitiator`; sin matchear → solo admins (por eso ahora el filtro cuelga de `company` y no de `businessLead`: un filtro anidado sobre la relación nunca matchea las filas que la tienen vacía, así que antes ni los admins veían esos mensajes).

**Asignar un chat a un vendedor = asignarle el lead** (`TechBusinessLead.salesPerson`, vía `assignWhatsAppConversation`, solo admin de empresa). Se decidió explícitamente NO agregar un campo de asignación propio de WhatsApp: la visibilidad de los mensajes ya cuelga de esa asignación, y un segundo campo sería una segunda fuente de verdad con sus propias reglas de acceso que mantener en sync.

`whatsappConversations` dejó de usar `sudo()`: al consultar con el contexto del usuario, el filtro del list es el que acota la bandeja, sin duplicar las reglas en el resolver. `resolveWhatsAppTarget` (`mutations/whatsapp/target.ts`) centraliza "¿a quién le escribo y puedo?" para las cuatro operaciones (texto, media, plantilla, status): para un lead consulta **sin sudo**, así un vendedor tampoco puede escribirle a un lead que no tiene asignado.

Limitación conocida: si dos personas distintas le escriben al mismo compañero, el hilo interno queda con el `internalInitiator` de quien escribió primero, y cada quien ve solo los mensajes que le tocan — no hay una entidad "conversación" con lista de participantes. Si eso empieza a estorbar, ese es el refactor.

Qué no hacer: no volver a poner `sudo()` en `whatsappConversations` (ahí vive la regla de visibilidad); no agregar un campo "assignedTo" propio de WhatsApp sin quitar el que ya hay; no asumir que un mensaje siempre tiene lead.

### 2026-09-23 — Plantilla de inicio: ejemplos obligatorios y error visible

Qué: `createWhatsAppTemplate` ahora manda `example.body_text` con un valor por variable. Meta rechaza crear una plantilla con `{{1}}`/`{{2}}` si no lleva ejemplos, y como `ensureOutreachTemplate` es best-effort el fallo quedaba solo en un `console.error`: el usuario veía "No se pudo crear la plantilla" sin saber por qué. Ahora `ensureOutreachTemplate` **devuelve** el motivo (mensaje de Meta) y `testCompanyWhatsappConnection` lo expone en `templateError`; el front lo muestra. No se persiste (evita otro campo y otra migración): llega en la respuesta de cada prueba.

Además, crear plantillas exige que el access token tenga `whatsapp_business_management`, no solo `whatsapp_business_messaging`. Con solo el segundo la conexión prueba OK y los chats funcionan, pero la plantilla nunca se crea — es el fallo más fácil de confundir con un bug nuestro.

`parseGraphError` (`utils/intregrations/whatsapp.ts`) pliega `error_user_title`, `error_user_msg` y `error_subcode` al mensaje: Meta responde "Invalid parameter" a casi todo y el motivo real viaja en esos campos. No lo reduzcas otra vez a `error.message` — sin ellos un error de Meta no dice qué corregir.

Antes de crear la plantilla, `ensureOutreachTemplate` consulta a Meta qué cuenta es el `whatsappBusinessAccountId` guardado y si incluye el `whatsappPhoneNumberId` conectado (`fetchWhatsAppBusinessAccountInfo`). Copiar un ID equivocado es el error más común de BYOK y Meta lo contesta con un genérico "Invalid parameter" que no dice cuál ID estaba mal; con esta comprobación el mensaje lo dice, y los demás errores de la plantilla llevan el **nombre de la cuenta** (permite distinguir, p. ej., la cuenta de prueba de Meta de una real).

Qué no hacer: no volver a tragarse el error de la plantilla; no quitar los ejemplos (`OUTREACH_TEMPLATE_EXAMPLES`, uno por variable y en orden); no pedir en la guía del front solo el permiso de mensajería.

### 2026-09-23 — Emparejar teléfonos entrantes y URL del webhook

Qué: el webhook buscaba al remitente con `phone: { contains: <10 dígitos corridos> }`. Los teléfonos de los leads son texto libre y los que trae Google Maps llevan espacios, guiones o paréntesis (`55 1234 5678`, `(55) 1234-5678`), así que casi nunca coincidían y la respuesta de un cliente quedaba sin conversación. `findByPhone` (`utils/whatsapp/matchPhone.ts`) preselecciona con un fragmento corto que suele quedar corrido (últimos 4 dígitos; si no, los últimos 2, que sobreviven a `55-12-34-56-78`) y compara ya normalizado en memoria, exigiendo mínimo 8 dígitos. Aplica igual al buscar compañeros de equipo. Los leads que `addOwnLead` guarda "como se escribieron" ya no hay que normalizarlos.

Límite: la preselección trae hasta 100 (fragmento de 4) o 1000 (de 2) candidatos por mensaje. Si una empresa llega a decenas de miles de leads, la salida es un `phoneDigits` indexado en el lead, no subir esos topes.

`companyWhatsappWebhookInfo` ahora tolera que `WHATSAPP_WEBHOOK_BASE_URL` traiga ya `/webhooks/whatsapp`: la variable se llama "BASE" pero antes de ese cambio el valor natural era la URL completa, y al agregarle la ruta otra vez la guía mostraba `…/webhooks/whatsapp/webhooks/whatsapp` (con botón de copiar). Con esa URL Meta nunca verifica el webhook y no entra ningún mensaje.

Un mensaje de un número que no es lead ni compañero se guarda sin relaciones y deja un `console.warn` con solo los últimos 4 dígitos (útil para saber si el webhook está llegando; ver la entrada "Números nuevos en la bandeja"). Si en los logs no aparece **nada**, Meta no está llamando: casi siempre la App del cliente sigue en modo Desarrollo (solo entrega webhooks de prueba; hay que publicarla).

Qué no hacer: no volver a un `contains` con los 10 dígitos corridos; no loguear el teléfono completo de un tercero.

### 2026-09-23 — Números nuevos en la bandeja (solo admins)

Qué: un mensaje con ni `businessLead` ni `teamMember` (alguien que escribió sin estar en Clientes ni en el equipo) antes se guardaba y no se veía en ningún lado, o sea que el primer contacto de cualquier prospecto nuevo era invisible. Ahora `whatsappConversations` los agrupa por teléfono (`kind: "phone"`, `phoneKey` = últimos 10 dígitos) y salen como **Número nuevo**. No hizo falta migración ni campo nuevo: la visibilidad ya era "solo admins" por `whatsappMessageScopedWhere` (el filtro de un vendedor exige lead o compañero), así que basta con **no** usar `sudo()` en la lista y dejar que ese filtro haga el trabajo.

El nombre sale del **nombre de perfil de WhatsApp** (`contacts[].profile.name` del webhook), que se guarda en `senderLabel` — el mismo campo que en un .txt importado guarda el nombre del remitente; solo se muestra cuando la dirección es `unknown`, así que no choca. Sin nombre, se muestra el teléfono.

Responder a un número sin cliente pasa por `resolveWhatsAppTarget` en modo `phone`: solo admin de empresa (igual que quien lo ve) y siempre al `fromPhone` **exacto** del último mensaje entrante — Meta manda, p. ej., `521…` para celulares de México y normalizarlo a mano puede mandarlo a otro número. Los mensajes de esa conversación se buscan por `fromPhone`/`toPhone` terminado en `phoneKey`, porque no hay relación que filtrar.

`linkWhatsAppContactToLead` (admin) se llama al "Guardar como cliente": pasa de `businessLeadId: null` a ese lead todos los mensajes de la empresa de ese teléfono que no tengan ni lead ni compañero (`updateMany` de Prisma, sin hooks porque esa list no tiene). Idempotente, y nunca reasigna un chat que ya es de alguien. Los mensajes futuros ya caen en el lead solos por `findByPhone`.

Qué no hacer: no usar `sudo()` en `whatsappConversations` (ahí vive la regla de que un vendedor no vea números nuevos); no crear el lead automáticamente por cada número que escribe (es una decisión de producto —cuenta contra el plan y llena el CRM de contactos que no son prospectos— y hoy el admin decide con **Guardar como cliente**); no normalizar el teléfono al contestar.

### 2026-09-23 — WhatsApp: asistente guiado (descubrir en vez de pedir)

Qué: el usuario pega 3 cosas (App ID, App Secret, token permanente) y `discoverWhatsappAccount` averigua el resto: `debug_token` (token válido, de esa App, con **los dos** permisos `whatsapp_business_messaging` y `whatsapp_business_management`, WABAs autorizados), `/{waba}/phone_numbers` (un número se elige solo; si hay varios devuelve `needsSelection` y NO guarda nada), guarda todo cifrado, y —best-effort— `subscribed_apps` + `/{appId}/subscriptions` con `getWebhookConfig()`. Luego `ensureOutreachTemplate`. Los errores de Meta pasan por `friendlyWhatsappError` (mensaje en español + `detail` crudo); `parseGraphError` ahora entrega `graphSubcode` como dato estructurado.

Campos nuevos en `SaasCompany` (requieren `yarn migrate`, humano): `whatsappAppId`, `whatsappWebhookConfiguredAt` (Kadesh dejó el webhook por API), `whatsappLastWebhookAt` (llegó un mensaje REAL con firma válida; lo pone `webhooks/whatsapp.ts`). Son dos señales distintas a propósito.

Hallazgo clave: con la App de Meta en modo Desarrollo, Meta **no entrega mensajes reales** al webhook, así que "webhook configurado" ≠ "llegan mensajes". Publicar la App (Live) es un paso manual del panel de Meta; el asistente lo lista como paso 5 y el panel sugiere "¿Publicaste la App?" cuando hay webhook configurado pero `whatsappLastWebhookAt` es null. No se sabe si la API expone el modo de la App, así que no se promete detectarlo.

Sin verificar contra Meta real: `debug_token` y `/{appId}/subscriptions`. Si fallan, el front cae a "Configuración manual (avanzado)" (URL + Verify Token desde `companyWhatsappWebhookInfo`, nunca hardcodeados). Los conectados a mano siguen funcionando.

Qué no hacer: no escribir el Verify Token en instrucciones/copias del front; no dar por buena la conexión sin probar con una App publicada. Fase B: `docs/whatsapp/embedded-signup.md`.

### 2026-10-01 — Post programado desde ClickUp

Qué: `Post.clickupTaskId` (text, único, opcional, oculto al crear y solo lectura en el item) amarra el post a la tarea. Lo llena `POST /webhooks/clickup` al pasar la tarea a `aprobado`. Sin imagen jpg/png/webp (máx. 8 MB) no se crea el post. Detalle del flujo en `utils/clickup/README.md`.

Requiere `yarn migrate` (columna + índice único). No lo corre el agente.

### 2026-10-07 — Usuarios de empresa: Gerencia + permisos

Qué: rol `gerencia` y campo `User.permissions` (JSON array de llaves alineadas al front). Admin de empresa y Gerencia gestionan usuarios; Gerencia no toca admins. Access de leads (`clientes.ver_empresa`), archivos, espacios, IA y WhatsApp config usan `hasPermission` con fallback al rol legado. Detalle en `User/README.md` y `auth/permissionsCatalog.ts`.

Requiere migrate + seed del rol. No lo corre el agente.

### 2026-10-10 — Registro de actividad (`ActivityEvent`) y `withActivityHooks`

Qué: list nueva en la raíz, `ActivityEvent` (la usan Pet y SaaS), y `User/UserActivityDay`. `schema.ts` exporta las lists envueltas en `withActivityHooks` (`utils/activity/listActivityHooks.ts`), que agrega un `afterOperation` a las lists del CRM, equipo y planes para registrar lo que cambian las personas. Se compone con los hooks que ya tenía cada list; no los reemplaza.

Por qué: no había ningún registro genérico de quién cambia qué. Detalle, catálogo y reglas en `ActivityEvent/README.md`.

Requiere `yarn migrate`. No lo corre el agente.

### 2026-10-13 — Fechas de chats importados: DD/MM o MM/DD por archivo

Qué: `parseWhatsAppChatExport` decide el formato de fecha con todo el archivo (`detectDateOrder`): si algún primer número pasa de 12 es DD/MM, si algún segundo pasa de 12 es MM/DD, y si es ambiguo gana el orden sin fechas futuras y cronológico; empate → DD/MM.

Por qué: se asumía DD/MM por línea. Un chat exportado desde un teléfono en inglés de EE. UU. ("9/12/26" = 12 de septiembre) quedó como 9 de diciembre: fechas futuras que, al ordenar la Actividad de Operaciones por fecha, tapaban todo lo de hoy en "Todo". Además, `adminActivityFeed` ya no devuelve nada con fecha futura. Los ya importados se corrigen con `yarn whatsapp:fix-import-dates` (en la consola del back: usa la zona horaria con la que se importaron).

### 2026-11-30 — Plantillas de WhatsApp con encabezado de imagen (`TEMPLATE_CONFIGS`)

Qué: `servicios_software_presentacion` fallaba con #132012 ("Parameter format does not match format in the created template"). El envío (`sendWhatsAppTemplateMessage`, vía `startWhatsAppConversation`) solo armaba el componente `body`; la plantilla está aprobada con encabezado de imagen, y Meta exige mandar ese `header` en cada envío. Ahora el payload lo arma `buildTemplatePayload` (`utils/whatsapp/templatePayload.ts`) con un mapa por nombre, `TEMPLATE_CONFIGS`: idioma, encabezado (la imagen sale de `WHATSAPP_TEMPLATE_SERVICIOS_IMAGE_URL`; sin la variable usa la URL del CDN) y un valor de respaldo por cada variable del cuerpo ("buen día", "su negocio"). Las plantillas que no están en el mapa siguen igual: solo cuerpo, sin `components` si no tienen variables.

Por qué así: el catálogo de Meta dice que el encabezado es de imagen, pero no qué imagen mandar, así que eso va por configuración. Los botones de respuesta rápida con texto fijo ya vienen en la plantilla aprobada y no llevan componente; mandarlos también provoca un error de Meta.

Reglas: ningún parámetro de texto va con saltos de línea, tabulaciones o más de 4 espacios seguidos (`sanitizeTemplateParam` deja cualquier tramo de espacios en uno solo). Antes de llamar a Meta se valida:
- que la cantidad de parámetros coincida con la configuración;
- que la cantidad de variables en Meta coincida con la configuración;
- que la plantilla no tenga un encabezado multimedia sin configurar (`unsupportedHeaderReason`).

Si algo falla, no se llama a la API y queda un mensaje `failed` en el chat con el motivo. Si Meta rechaza el envío, el payload se escribe en el log sin el token, que viaja en el header, y con el teléfono reducido a sus últimos 4 dígitos. El mensaje que queda en el chat guarda la imagen del encabezado (`mediaType: "image"`, `mediaLink`) para que se vea lo que recibió el destinatario, y el `waMessageId` para que el webhook de estados actualice las palomitas; antes no se guardaba ninguno de los dos. Prueba: `pnpm run test:whatsapp-templates`.

Qué no hacer: no mandar los botones de respuesta rápida como componente. Para una plantilla nueva con imagen, documento o variables en botones, darla de alta en `TEMPLATE_CONFIGS` en lugar de armar `components` a mano en el resolver. La invitación a veterinarias (`utils/pet/petPlaceInvitation.ts`) arma los suyos por separado porque su botón URL lleva el slug; si se toca, pasarla a este mapa.

### 2026-12-01 — WhatsApp: el mensaje de inicio mueve el lead a Contactado, y la etapa llega a la bandeja

Qué: cuando `startWhatsAppConversation` manda una plantilla a un lead, `markLeadContacted` (`utils/whatsapp/leadContacted.ts`) mueve su fila de `TechStatusBusinessLead` a «03 - Contactado». Si el lead no tenía estatus en la empresa, la crea, y llena `firstContactDate` (día en México) si estaba vacío. Pasa por la API de la list y no por Prisma, para que `recordStageChange` escriba el historial de etapas. La respuesta de la mutación trae `statusId`, `pipelineStatus` y `firstContactDate`, y el front los escribe en su caché.

Por qué solo hacia adelante: solo avanza desde Detectado, desde Seleccionado o sin estatus (`contactedAction`). Un segundo mensaje de inicio a un lead que ya estaba en Interesado, Propuesta o Cerrado no lo puede regresar. «Sin respuesta» también se respeta. Si falla, el envío no se marca como error: el mensaje ya salió.

`companyWhatsappTemplates` agrega:
- `headerFormat`;
- `headerImageUrl`: la imagen de `TEMPLATE_CONFIGS`, o la de ejemplo de Meta, que es temporal y solo sirve para la vista previa;
- `buttonTexts`;
- `variableExamples`: los ejemplos que se registraron en Meta, que el front usa como pista de qué va en cada variable.

También deja fuera las plantillas con encabezado multimedia que no se pueden mandar (`unsupportedHeaderReason`).

`whatsappConversations` agrega `pipelineStatusId` y `pipelineStatus` en los chats de clientes. Salen de **una** consulta en lote (`businessLead.id in [...]` de la empresa), sin sudo, para que la etapa respete las mismas reglas de visibilidad que el estatus en el resto del CRM. La lista se sondea cada 15 s: no la cambies a una consulta por conversación.

Si Meta falla el envío después (2026-12-01): un `failed` que llega por el webhook (p. ej. 131049) regresa el lead a su etapa anterior. Al enviar, el mensaje guarda dos campos nuevos de `TechWhatsAppMessage`:
- `leadPreviousPipeline`: la etapa que tenía antes, o «01 - Detectado» si no tenía fila;
- `leadFirstContactSet`: si este envío llenó «Primer contacto».

El orden en `startWhatsAppConversation` es: primero se mueve el pipeline y luego se guarda el mensaje, para que el mensaje ya lleve esos campos. `revertFailedLeadContacts` (`webhooks/whatsapp.ts`) busca los mensajes fallidos por `waMessageId` y aplica `leadFailureUpdate`:
- la etapa solo se regresa si sigue en Contactado;
- «Primer contacto» solo se borra si lo puso este envío y sigue con esa fecha.

Así no se deshace lo que alguien movió a mano. Escribe por la API de la list, para que el historial de etapas muestre el paso atrás, y luego limpia los campos del mensaje: un webhook repetido ya no hace nada. Los campos nuevos no llevan migración en el repo: `pnpm dev` sincroniza la base de desarrollo y el humano corre `pnpm migrate` antes del PR a prod.

Caso que queda: si se mandan dos mensajes de inicio y el primero (el que movió la etapa) falla mientras el segundo sí llega, el lead regresa a la etapa anterior aunque el segundo se haya entregado.

### 2026-12-02 — Plantilla `invitacion_prueba_kadesh` (invitar a probar Kadesh)

Qué: segunda plantilla con encabezado de imagen en `TEMPLATE_CONFIGS`. Invita a un prospecto a la prueba de 7 días (70 créditos, sin tarjeta). La imagen sale de `WHATSAPP_TEMPLATE_TRIAL_IMAGE_URL`; sin la variable usa `https://cdn.kadesh.com.mx/estaticas/kadesh_business_presentation.png`.

Variables, en orden de lectura (Meta exige numerarlas así): {{1}} contacto o saludo («buen día» si va vacío), {{2}} quien envía («un asesor»), {{3}} nombre del negocio («su negocio»). Quien envía es variable para que cualquier vendedor la mande con su nombre; en el selector del front se llena con «Mi nombre». Mientras Meta no la apruebe, `companyWhatsappTemplates` no la lista y no se puede elegir.
