# Veterinarias (PetPlace)

Directorio de clínicas. La ficha pública se reclama; un admin la verifica antes de que el dueño edite.

## Contacto público

Teléfono, WhatsApp, sitio y correo van en `PetPlace`. Estacionamiento y cita previa también (`parking`, `appointmentRequired`), junto a `emergencies`.

Las redes **no** son columnas de la clínica. Viven en `SocialMedia` (`pet_place_social_media`: Facebook, Instagram, X, LinkedIn, TikTok). El dueño las reemplaza juntas desde `updateMyPetPlace.socialMedia`. Tipos (`types`, al menos uno; valores de `TYPES_PET_SHELTER`). Si el dueño marca uno que aún no existe en `PetPlaceType` (el seed se saltaba tipos nuevos si ya había alguno), `updateMyPetPlace` lo crea. Servicios del catálogo (`serviceIds`) y horario semanal (`schedules` → `pet_place_schedules`) salen por la misma mutación. Pacientes (`patients` → `User.clinic_patients_of`): los da de alta el dueño verificado con `createPetPlacePatient` (crea un `User` o liga uno existente por correo).

## URL

La ficha pública vive en `/veterinarias/{slug}`. El slug es `nombre-municipio` (si hay colisión, `-2`, `-3`). Se genera al crear y **no cambia** si el dueño edita el nombre. Si una ficha vieja no tiene slug, se escribe al leerla (ficha o directorio). Los CUID viejos siguen resolviendo y el front redirige al slug. Backfill masivo: `pnpm tsx utils/seed/backfill_pet_place_slugs.ts`.

## Reclamo

Ver [`graphql/customs/mutations/pet/veterinary/README.md`](../../../graphql/customs/mutations/pet/veterinary/README.md). En Keystone: columnas `claimStatus` y `verified`. Marcar `verified` sincroniza el estado a verificada.

## Invitación por WhatsApp

Desde Operaciones → Kadesh Pet → Veterinarias un admin le manda a la clínica la plantilla `invitacion_reclamar_veterinaria` (imagen, nombre de la clínica y botón con su link `https://pet.kadesh.com.mx/veterinarias/{slug}`; el índice 0 es la respuesta rápida «No me interesa» y el 1 el link). Lógica y reglas: `utils/pet/petPlaceInvitation.ts` (pruebas: `pnpm test:pet-place-invitation`). Conexión con Keystone, Prisma y Meta: `graphql/customs/mutations/pet/veterinary/petPlaceWhatsAppInvitation.ts`.

- `sendPetPlaceWhatsAppInvitation(petPlaceId)` (solo admin de plataforma) y `petPlaceWhatsAppInvitationPreview(petPlaceId)` (lo que verá en el modal: teléfono +52, link y texto de la plantilla).
- **Credenciales**: las del WhatsApp Business de la empresa del admin (las mismas de la pestaña Chats, cifradas en `SaasCompany`), no variables de entorno. Así la conversación cae en esa bandeja. El número de los avisos de Kadesh (`WHATSAPP_*` en el entorno) es otro y no se usa aquí.
- **No se envía** si no tiene teléfono, si el teléfono no es de México (10 dígitos), si la ficha está en revisión o verificada, si ya se le envió (`whatsappInvitationSentAt`) o si respondió «No me interesa» (`whatsappInvitationDeclinedAt`), o si la plantilla no está aprobada en Meta. Para reenviar, un admin vacía esos campos en Keystone.
- **Doble clic**: un segundo envío a la misma ficha mientras el primero sigue en curso se rechaza (candado en memoria; con varias réplicas haría falta uno en la base).
- **Si Meta lo acepta**, en una sola transacción: el mensaje saliente en `TechWhatsAppMessage` (texto ya llenado, imagen por `mediaLink`, wamid, enviado, autor, `senderLabel` «Clínica · Kadesh Pet», ligado a la ficha por `petPlace` y al lead si su teléfono ya es un lead de la empresa), pipeline a «03 - Contactado», fecha y wamid de la invitación, y un `ActivityEvent` `pet.place_whatsapp_invited` («Invitación WhatsApp enviada»). Si Meta responde error no se escribe nada. Si Meta lo aceptó pero la transacción falla, se avisa que sí se envió y no se reintenta solo.
- **Webhook**: los acuses (`delivered`, `read`, `failed`) actualizan el estado del mensaje por wamid, solo hacia adelante. Una respuesta del mismo teléfono hereda la ficha del último mensaje ligado a ella. Si responde «No me interesa» se llena `whatsappInvitationDeclinedAt` (etiqueta «No le interesa» en la tabla y en Chats) y queda `pet.place_whatsapp_declined`.
- **Fallo avisado después por el webhook** (Meta lo aceptó y luego no lo entregó, p. ej. 131026 o 131049 asíncronos): el mensaje queda «no enviado» en Chats con el motivo y, en una transacción, el pipeline pasa a «02 - Seleccionado» (2026-12-01; antes volvía al que tenía antes del envío: ya se eligió para contactarla, así que queda en fila para reintentar), se vacían la fecha y el wamid de la invitación (el botón vuelve a funcionar) y queda `pet.place_whatsapp_failed` con el motivo. Si un admin ya movió el pipeline a otra etapa, esa se respeta. La ficha se busca por `whatsappInvitationWamid` (indexado).
- La vista previa muestra los textos de los botones tal como están aprobados en Meta (`buttons`).

## Agenda

Citas/reservas: ver [`PetPlaceAppointment/README.md`](./PetPlaceAppointment/README.md). El dueño verificado también agenda para un paciente de su lista (`createClinicAppointment`). No confundir con `Schedule` (horario semanal de apertura, campo `pet_place_schedules`).

## Acceso

`PetPlace.access.ts`:
- Leer: público (directorio, ficha y SEO).
- Crear: con sesión. `petPlaceResolveInput` (`PetPlace.hooks.ts`) la deja a nombre de quien la crea, `claimStatus: pending` y `claimedAt` ahora.
- Editar y borrar: solo admin. El dueño edita con `updateMyPetPlace` y reclama con `claimPetPlace` (sudo).
- Campos del reclamo (`claimPhone`, `claimNotes`, `claimRole`, `claimedAt`): los leen el dueño o el admin; solo el admin filtra u ordena por ellos.
- `pipelineStatus` y los campos de la invitación por WhatsApp (`whatsappInvitationSentAt`, `whatsappInvitationWamid`, `whatsappInvitationDeclinedAt`): solo admin.
- Verificación, slug, `views`, campos de Google y relaciones (`services`, `patients`, `pet_place_*`): solo el admin los manda al crear.

## Vistas

`views` cuenta quién abre la página de la ficha. La suma `recordPetPlaceView` (sudo, SQL directo), que el landing llama una vez al abrirla:

- Una por persona (o IP + navegador sin sesión) y ficha cada 30 min (`PET_PLACE_VIEW_DEDUPE_MS` en `const.ts`).
- No cuentan el dueño de la ficha, los admins ni los bots conocidos.
- Al público el número se le devuelve solo desde 10 vistas (`PET_PLACE_VIEWS_PUBLIC_MIN`); al dueño y al admin siempre.
- Empezó a contar el 2026-11-23: las fichas viejas tienen `views` vacío o en 0.
- En Operaciones → Kadesh Pet → Resumen → Veterinarias: «Más vistas» (`adminPetSummary.places.topViewed` y `places.views`), de siempre.

## Qué no va aquí

Importación masiva desde Places (`executeImportPetPlace`). El catálogo de servicios es [`PetPlaceService/README.md`](./PetPlaceService/README.md).
