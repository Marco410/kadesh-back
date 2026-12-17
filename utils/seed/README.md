# Seed

Datos iniciales al correr `yarn db:seed` (`seed.ts` → `index.ts`). Cada helper es idempotente: no duplica filas que ya existen.

## Tienda de Kadesh Pet (`store.ts`)

Datos de prueba para ver la tienda funcionando en local. Todo es falso: fotos de picsum.photos, cuenta bancaria y personas inventadas (correos `@tienda-seed.kadesh.local`, sin contraseña: no inician sesión).

- **Ajustes**: envío de $99, gratis desde $799, tarjeta y transferencia con datos bancarios de prueba. Solo si no hay ajustes.
- **Catálogo** (solo si no hay ninguna categoría): 10 categorías en dos niveles, 3 marcas y 12 productos: propios con stock, con poco stock, agotados y sobre pedido; 3 de Dropi; 2 de Mercado Libre; 1 en borrador.
- **Cupones** (se agregan los que falten): `BIENVENIDA10`, `ENVIOGRATIS`, `FIJO50`, `JUGUETES20` y `VENCIDO`.
- **Reseñas y pedidos**: 7 reseñas y 13 pedidos de los últimos 30 días en todos los estatus (entregados, en camino, por surtir, comprobante por revisar, esperando transferencia, cancelado y reembolsado), para Pedidos y Resumen en Operaciones. Son historia: no mueven stock, cupones ni huellitas, ni mandan correos.
- La tienda se ve con `STORE_ENABLED=true` en el back y `NEXT_PUBLIC_STORE_ENABLED=true` en el landing.

## Kadesh POS (`pos_plans.ts`, `pos_demo.ts`)

- **Planes y paquetes de créditos** (siempre): Básico, Pro y Negocio, mensual y anual, con sus renglones, y 2 paquetes de Kadesh IA. Solo agrega lo que falta: un plan que ya existe no se toca (Operaciones lo edita), salvo que le falte el precio de Stripe o la lista de renglones. Para sobrescribir con los valores del código: `pos:seed-plans`, `pos:sync-plan-features` y `pos:seed-credit-packs` con `--apply`.
- **Stripe**: busca los precios que ya existen (`metadata.app = pos`), así que reiniciar la base no los duplica. En modo de prueba crea los que falten. Con llave live no crea nada: el plan sin precio se omite y el aviso dice correr `pnpm pos:seed-plans:prod --apply`.
- **Tienda demo** (nunca en producción): en la empresa de la cuenta admin del seed (`user.ts`): 201 productos con existencia y un PIN por rol: dueño 4321, gerente 9999, cajero 1111, almacén 5555. No crea ventas. Si esa empresa ya tiene el POS activo, no la toca.

## Invariantes

- El admin se busca **por email** (`marco_pascual410@hotmail.com`). Si no está, se crea. Otros usuarios en la DB no saltan este seed.
- Si ese user no tiene company, se crea **Kadesh** con `provisionSignupCompany` (igual que `registerUser`: workspace Ventas + plan free). Los planes se seedean **antes** del user para que el hook encuentre `cost = 0`.
- Roles, tipos y planes se upsertan o se saltan si ya hay filas (ver cada archivo).

## Decisiones

### 2026-09-21 — Admin seed por email

Qué: `createUserAdmin` deja de abortar si existe _cualquier_ User.

Por qué: un registro público o un seed parcial dejaba la DB sin el admin de Marco.

Qué no hacer: no usar `findMany()` sin filtro de email para decidir si crear al admin.

### 2026-09-21 — Company del admin como registro

Qué: `createUserAdmin` llama `provisionSignupCompany` si el user no tiene empresa. Roles: `admin` + `admin_company` + `vendedor`.

Por qué: sin company el seed dejaba un admin que no podía usar el CRM.

Qué no hacer: no crear la company antes de `createSaasPlan`; el hook de `SaasCompany` busca el plan free.

### 2026-09-28 — Roles de admin siempre al re-seed

Qué: `ensureAdminRoles` conecta `admin` + `admin_company` + `vendedor` en cada seed, aunque el user y la company ya existan.

Por qué: si el user ya tenía company, el early-return saltaba la asignación y el admin de plataforma no entraba a Operaciones.

Qué no hacer: no asumir que “user existe” implica que ya tiene `Role.ADMIN`.

### 2026-10-07 — Hook de User ya no quita admin en seed

Qué: el seed sigue pidiendo los tres roles; el fix está en `User.hooks` (no sanitizar roles sin sesión). Ver `models/User/README.md`.

Por qué: re-seed dejaba solo `vendedor` aunque `ADMIN_ROLE_NAMES` estuviera bien.

