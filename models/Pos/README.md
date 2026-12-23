# Kadesh POS

Punto de venta para negocios pequeños (abarrotes, papelerías, ferreterías, croqueterías). Comparte back, login y empresa con Kadesh Negocios. El front vive en `kadesh-pos` (`pos.kadesh.com.mx`).

## Quién es quién

- **El negocio es `SaasCompany`.** Toda lista `Pos*` lleva `company`, que pone el servidor (`forcePosCompany` en `utils/pos/access.ts`); el front nunca la manda.
- **`SaasCompanyApp`** dice qué apps tiene la empresa y en qué estado: `trial`, `active`, `grace`, `read_only` o `cancelled`. Una prueba o una gracia vencidas cuentan como `read_only` aunque nadie reescriba la fila (`effectiveCompanyAppStatus`). Cada mutación del POS llama `assertPosWritable`. El estado se guarda en memoria 1 min por empresa y el hook de la lista limpia esa entrada.
- **`PosStaff`** es la membresía en el POS: rol POS, PIN y `user` opcional. Hoy un cajero solo necesita PIN. Si después tiene su cuenta, se liga `user` y entra con correo sin cambiar nada más.
- **Actor** (`utils/pos/actor.ts`): el dispositivo siempre tiene la sesión (Bearer) de alguien de la empresa. Encima de eso, en orden:
  1. el header `x-pos-staff`, un token de 12 h que da `posStaffUnlock` al escribir el PIN;
  2. el `PosStaff` ligado al usuario de la sesión;
  3. si no hay ninguno, `admin_company` actúa como dueño y `gerencia` como gerente.

  El actor se calcula una vez por petición.

## Permisos

Las claves y los cuatro roles de fábrica (dueño, gerente, cajero, almacenista) están en `permissions.ts`. Todo se revisa en el back.

- Sin `sale.cancel`, `cash.move` o un descuento dentro de su tope, la acción necesita el PIN de un supervisor con ese permiso (`authorizeAction`). La fila guarda `authorizedBy`.
- Sin `cash.viewExpected`, el corte es a ciegas: ni el corte X ni el Z muestran lo esperado ni la diferencia.
- El rol del dueño siempre tiene todos los permisos, también los que se agregan después (`actorFromStaff`). Para gerente y cajero, una clave nueva llega a las empresas existentes con `pnpm pos:backfill-role-permissions`.
- Fiado: `sale.credit` vende a crédito dentro del límite del cliente; pasar el límite (o vender fiado sin el permiso) pide el PIN de alguien con `customers.edit`, que queda en `authorizedBy` del movimiento.

PIN (`utils/pos/pin.ts`): se guarda `HMAC(POS_PIN_SECRET o SESSION_SECRET, companyId:pin)`, único por empresa. Así se desbloquea solo con el PIN en una lectura con índice, y dos personas no comparten PIN. **Si cambia el secreto, todos los PIN dejan de servir.** Topes: 5 PIN equivocados por caja y 20 por empresa cada 5 min, y 100 por empresa al día (con PIN de 4 números, sin ese tope alguien podría probarlos todos en unos dos días).

**Corte y turno abierto:** venta, cancelación, entrada o salida de efectivo y abono toman el turno con `FOR SHARE` en su misma sentencia y solo escriben si sigue abierto. `posCloseShift` lo toma con `FOR UPDATE` en una transacción, calcula el corte y lo cierra: lo que estaba en curso entra al corte y lo que llega después se rechaza (`shift_closed`).

**API generada:** pagos, movimientos de efectivo, estados de cuenta, lecturas con IA y eventos de lealtad solo los ve el equipo de Kadesh (el POS los lee con consultas propias que aplican el rol). Turnos: `reports.view` o `shift.manageAny`, en sus sucursales; esperado, contado y diferencia piden `cash.viewExpected`. Kárdex: `stock.edit`, `catalog.edit` o `reports.view`, en sus sucursales. Los costos se leen y escriben solo con `cost.view`.

**Equipo de caja** (`utils/pos/registerDevice.ts`): al elegir su caja, el equipo cambia la sesión completa de la cuenta por una de caja (`posBindRegisterDevice`), que lleva `posRegister: { cid, rid }`. Esa sesión:
- solo corre operaciones del POS (`posRegisterDevicePlugin`): nada de la cuenta, la empresa ni la tienda; `posActivate` y `posBindRegisterDevice` tampoco;
- no tiene actor propio: sin `x-pos-staff` el actor sale `locked`, y el token debe ser de esa misma caja. `posContext` solo da esa caja, para la pantalla del PIN;
- el dueño entra con la contraseña de la cuenta (`posStaffUnlockWithPassword`) y la recupera completa con la contraseña (`posLeaveRegisterMode`), para cambiar de caja o abrir Plan y pago (en una caja, el pago se rechaza aunque el dueño haya puesto su PIN).

Contraseñas equivocadas: 5 por cuenta cada 5 min y 30 al día.

## Reglas de datos

- **Dinero en centavos y cantidades en milésimas** (1 pieza = 1000, 0.250 kg = 250). Impuestos en puntos base (1600 = 16 %). Los precios incluyen impuestos (`utils/pos/money.ts`).
- **Todo se vende por variante.** Un producto sin opciones tiene una variante con título vacío. Precio, costo, SKU, códigos y existencia cuelgan de la variante.
- **La existencia solo cambia por movimientos.** `PosStock.quantityMilli` no se escribe por la API. Ventas, cancelaciones, ajustes e importaciones escriben el movimiento (`PosStockMovement`, el kárdex) y la cantidad en la misma sentencia SQL.
- **Una venta es una sentencia** (`posCheckout`): con CTEs de escritura, toma el folio, inserta venta, partidas y pagos, mueve la existencia y escribe el kárdex. Postgres la aplica completa o no aplica nada, folio incluido. Por qué no se usa `$transaction`: ver `utils/store/orders.ts`.
- **Precio desactualizado**: la caja manda en cada partida el precio que mostró (`unitPriceCents`). Si ya cambió, la venta no se cobra: responde `price_changed` con los precios actuales en `extensions.prices` y la caja corrige el carrito. Un reintento de una venta ya guardada (`clientUuid`) se responde antes de esta revisión. Sin `unitPriceCents` (cajas con la versión anterior) se cobra el precio actual.
- **Idempotencia**: `PosSale.clientUuid` es único y lo crea la caja una vez por venta. Un reintento regresa la misma venta.
- **Folio** por sucursal: `folioSeries-000123`, de `PosBranch.nextFolio`, que solo mueve la sentencia de la venta. Los folios salen consecutivos y sin huecos, incluso con ventas simultáneas.
- **Utilidad**: el costo se captura con IVA, como viene en el ticket del proveedor, y la utilidad bruta del Resumen quita el IVA de la venta y del costo con la tasa de cada partida. El IEPS no se quita. Solo cuenta lo vendido con costo capturado.
- **Precios congelados**: la partida copia nombre, precio, costo e impuestos del momento.
- **Nada se borra**: ninguna lista acepta `delete` por la API. Las ventas se cancelan (solo mientras su turno sigue abierto; después es devolución, que llega en fase 2) y los productos se desactivan.
- **Días del negocio**: los reportes usan la zona horaria de la sucursal (`utils/pos/time.ts`).

## Clientes y fiado

- **`PosCustomer.balanceCents`** es lo que debe el cliente. Solo lo cambian las mutaciones y cada cambio deja un **`PosCustomerMovement`** (el estado de cuenta) con el saldo que quedó, en la misma sentencia SQL: venta a crédito (`sale`), abono (`payment`), cancelación (`cancellation`) y ajuste (`adjustment`). Solo queda negativo si se cancela una venta que ya estaba pagada: el negocio le debe al cliente.
- **Venta a crédito**: es un pago con método `credit` dentro de `posCheckout`. El cargo a la cuenta va en la misma sentencia que la venta y el folio solo avanza si el cargo cabe en el límite en ese instante (o si un gerente lo autorizó), así que dos cajas no pueden gastar el mismo crédito.
- **Abono** (`posCustomerPayment`): en la caja lleva el turno abierto y, si es en efectivo, suma al efectivo esperado del corte (`customerPayments` del corte, sin la línea de efectivo en el corte a ciegas). Desde el panel solo tarjeta o transferencia. Nunca pasa de lo que debe. Idempotente por `clientUuid`.
- **Cancelar** una venta fiada baja el saldo por lo que esa venta cargó.
- El estado de cuenta se manda por WhatsApp desde el front (`wa.me`), sin costo de servidor.

## Tarjeta de lealtad (sellos)

- **`PosLoyaltyProgram`**: uno por empresa (`key` = companyId). Meta de 3 a 30 sellos, compra mínima opcional y premio de tipo `product` (una pieza gratis de `rewardVariant`), `percent` o `amount`. `joinSlug` es el enlace del QR del mostrador (`/unirse/<slug>`); se puede regenerar.
- **`PosLoyaltyCard`**: una por cliente (`PosCustomer.loyaltyCard`). `serial` (`KL` + 10 caracteres) va en el código de barras y en el enlace público `/t/<serial>`. Cada cambio deja un **`PosLoyaltyEvent`** (`stamp`, `redeemed`, `void`, `adjustment`) con el resultado.
- **Sello**: automático en `posCheckout` cuando la venta lleva cliente con tarjeta, el programa está activo y el total llega a la compra mínima. Uno por día de negocio (zona de la sucursal, `lastStampDay`). Al llegar a la meta los sellos vuelven a 0 y sube `rewardsAvailable`. Va en la misma sentencia que la venta.
- **Canje** (`redeemReward`): el back calcula el descuento (`utils/pos/loyalty.ts`, `rewardDiscounts`) y no cuenta para el tope de descuento del cajero. La tarjeta se bloquea (`FOR UPDATE`) y el `gate` exige que el premio siga disponible: si otra caja ya lo canjeó, no se cobra y el folio no avanza. `PosSale.loyaltyRedeemed` lo marca.
- **Cancelar** revierte el sello y el canje de esa venta según sus eventos y escribe eventos `void`.
- **Públicas sin sesión**: `posPublicLoyaltyCard(serial)` y `posPublicLoyaltyProgram(joinSlug)` exponen solo el nombre de pila, el negocio, el logo, los sellos y el premio; nunca el teléfono ni el saldo. `posJoinLoyalty` tiene tope por IP y por empresa y rechaza un teléfono que ya tiene tarjeta (no entrega la tarjeta de otro).
- Google Wallet y Apple Wallet son etapas siguientes; hoy la tarjeta es la página web.

## Servicios y recargas (Red Nacional de Pagos)

- Red administrada: cada tienda deposita directo a RNP con su propia referencia. Kadesh nunca recibe el dinero de la tienda. Todas las llamadas salen del back.
- **Proveedor** (`utils/servicePayments/`): la interfaz `ServicePaymentProvider` (`getBalance`, `getCatalog`, `queryDebt`, `sell`, `getStatus`) tiene dos adaptadores, `MockProvider` y `RnpProvider`. Se elige con `SERVICE_PAYMENTS_PROVIDER=mock|rnp`; sin la variable es `mock` fuera de producción y apagado en producción. `RnpProvider` habla SOAP 1.2 (`rnpSoap.ts`) y arma el catálogo con el de RNP (`rnpCatalog.ts`): el precio y lo que se envía van separados, porque en algunos paquetes de Telcel RNP usa un código en lugar del precio; un producto sin precio claro se oculta y queda en el log. Los accesos digitales no se venden. Las tarjetas de regalo solo salen con `RNP_GIFT_CARDS=true`. `pnpm rnp:check` prueba la conexión de una cuenta sin vender nada.
- **`PosServiceAccount`**: una por empresa (`key` = companyId). Servicios viene **bloqueado** en todas hasta que Kadesh activa la tienda (`activatedAt`); `isActive` solo pausa una tienda ya activada. Sin fila se usan los valores por omisión y la fila se crea con la solicitud o al primer guardado. Alta de cada tienda: (1) Kadesh crea su punto de venta en el portal, que da usuario, contraseña y referencia bancaria; (2) avisa a RNP qué usuario es para que le habiliten la venta por WebService; (3) con la sesión de esa tienda genera su API Key en la sección de manuales; (4) captura todo en la pestaña Kadesh POS de la empresa en Negocios (`adminSavePosPortalAccess`, `adminSavePosServiceAccount`, solo admin de plataforma) y usa «Probar conexión» (`adminTestPosServiceConnection`), que consulta el saldo y no demuestra que la venta ya esté habilitada. La API Key se guarda cifrada (`apiKeyEnc`, AES-256-GCM con `AI_ENCRYPTION_KEY`): nunca la regresa la API, nunca se muestra ni se escribe en logs; solo se guardan sus últimos 4 caracteres (`apiKeyLast4`) y cuándo se cambió. Cada llamada a RNP lleva el usuario y la contraseña del portal y la API Key de la tienda; no hay credencial global de Kadesh. Si falta una de las tres la tienda no cobra con RNP (el mock no las necesita). Si la tienda cambia su contraseña en el portal, hay que capturarla de nuevo. Guarda la referencia, `isActive`, comisión de recargas (`rechargeCommissionBps`, menor a 7 %), cuota por pago de servicio (`billFeeCents`) y avisos de saldo bajo. Dueño o gerente (`services.manage`) cambian solo la cuota y los avisos con `posSaveServiceSettings`.
- **Solicitud y activación**: el dueño o un gerente (`services.manage`) la mandan desde Configuración → Servicios y recargas (`posRequestServices`): nombre completo y el correo de su cuenta, que pone el servidor. Mientras sigue abierta se puede corregir el nombre. `posServiceRequest` da el avance: `none`, `requested`, `in_review` (`adminStartPosServiceReview`, o al guardar el primer dato del portal), `active` y `paused`. Al guardar usuario, contraseña y referencia bancaria con `adminSavePosPortalAccess` la tienda se activa sola y le avisa en la campana del POS a quien la pidió y a quien administra servicios (`pos.services_activated`); si se quita uno, se bloquea otra vez. Las abiertas salen en «Requiere atención» de Operaciones (`adminOpsSummary`, motivo `services_request`, hasta 25) y cada solicitud nueva avisa en la campana a los admins de plataforma (`pos.services_requested`, con enlace a la pestaña Kadesh POS de la empresa); corregir el nombre no avisa otra vez. `canCharge` dice si la caja ya puede cobrar de verdad (activa, con proveedor y API Key). Para cobrar con RNP hace falta además la API Key.
- **Acceso al portal de recargas** (`portalUsername`, `portalPasswordEnc`, `portalPasswordSetAt`, `portalBankReference` en `PosServiceAccount`): el usuario, la contraseña y el concepto o referencia bancaria que da el portal al crear el punto de venta. Es un registro interno del equipo de Kadesh: solo un admin de plataforma lo lee o lo guarda (`adminSavePosPortalAccess`) y ninguna consulta del POS lo regresa. La contraseña va cifrada igual que la API Key, pero esta sí se puede volver a ver, porque sirve para entrar al portal: `adminRevealPosPortalPassword` la regresa de una en una y deja registro en la actividad (quién y cuándo, nunca el valor). El usuario y la contraseña son también los del WebService. La referencia bancaria es el concepto de los depósitos y no se envía a RNP en ninguna llamada; `storeReference` es un dato anterior que solo se usa si falta.
- **Cuentas para depositar**: cada saldo tiene su lista, vacía o de 2 a 10 cuentas, y la tienda transfiere a cualquiera de ellas (`rechargesDepositAccounts` y `servicesDepositAccounts`: banco, beneficiario y CLABE con dígito verificador; reglas en `utils/pos/depositAccounts.ts`). `depositRecharges*` y `depositServices*` guardan una copia de la primera, para los sitios publicados antes de las listas. Las captura Kadesh por tienda en Negocios (`adminSavePosDepositAccounts`) y la tienda las ve en su POS con el concepto de sus depósitos (`portalBankReference`, o la referencia de la tienda si falta) por `posServiceSettings`. Si la API Key llega después de activar la tienda, al guardarla se le avisa en la campana que ya puede cobrar.
- **`PosServicePayment`**: una operación, no es venta (sin stock ni kárdex). Estados `pending`, `approved`, `rejected`, `unconfirmed` (por confirmar). Guarda la petición y la respuesta del proveedor (`providerRequest`, `providerResponse`, `providerLog`), en centavos enteros. Idempotente por `(companyId, clientUuid)`; `externalId` (UUID) es nuestra referencia ante RNP.
- **Cobro** (`posServicePay`, `utils/servicePayments/core.ts`): revisa el saldo que corresponde (recargas y paquetes usan el de recargas; pagos de servicio y tarjetas, el de servicios; un recibo cuesta su monto más $7), rechaza el mismo número si el negocio lo operó en los últimos 5 min (RNP también lo bloquea, por tienda), guarda `pending` antes de llamar y nunca reintenta solo. La caja espera 12 s y sigue vendiendo; la llamada continúa hasta 90 s y ella misma escribe el resultado. El correo del recibo es el del cliente o, si no lo da, el de quien pidió el servicio.
- **Sin respuesta**: RNP no tiene consulta de estado (`supportsStatusQuery = false`), así que la operación pasa a revisión (`needsManualReview`) en ese momento, con el saldo de antes y el de después. Una `pending` de más de 120 s se da por interrumpida y también pasa. El dueño o un gerente (`services.manage`) la confirma una sola vez en Servicios con `posResolveServicePayment`, después de verla en el reporte de ventas del portal; queda en la actividad. Aprobada, cuenta en el corte de su turno; si el turno ya cerró, ese corte no cambia (`resolvedAfterClose`).
- **Proveedor con consulta de estado** (el mock; RNP cuando la publique): la que no contesta queda `unconfirmed` y se pregunta con `getStatus`: una vez dentro de la misma petición, luego la caja que lo cobró a los 30, 30, 60, 120 y 180 s (solo con la pestaña visible; el back respeta el calendario) y después cada vez que alguien abre la caja, el corte o el reporte (`reconcileOnRead`; no hay job programado). Al cerrar el turno se pregunta por todas las de ese turno, y una que siga sin respuesta impide cerrarlo. A los 30 min pasa a revisión. Si el proveedor dice que no existe, queda rechazada y se puede volver a cobrar. Una aprobada no se cancela desde el POS.
- **Corte**: sección aparte (`services` en el resumen del turno): operaciones, efectivo cobrado (monto + cuota) y cuotas. No se cierra el turno con operaciones por confirmar; las que están en revisión sí dejan cerrarlo y se muestran con su importe (`reviewCents`), fuera del efectivo esperado. La utilidad cuenta solo la cuota y la comisión, menos el costo de RNP. La comisión de recargas se abona sobre el depósito, no sobre la recarga: con 5.5 %, $100 de recarga dejan $5.21 (`commissionOf`). La cuota por recibo debe ser mayor a los $7 que cuesta cada pago.
- **Reporte**: `posServiceOperations` (50 por página) y `posServiceOperationsExport` (hasta 5,000 filas, `reports.view`), por fecha, estado y cajero.

## Impuestos (IVA e IEPS)

- Los precios **siempre** incluyen impuestos (lo que dice el anaquel es lo que paga el cliente). Cada línea calcula al revés lo que trae: el IEPS sobre la base y el IVA sobre base + IEPS (`utils/pos/money.ts`, `splitIncludedTax`). La venta y sus líneas guardan `taxCents` (IVA + IEPS) e `iepsCents` aparte; el IVA es la diferencia.
- **Por negocio** (`PosBusinessSettings`, `posSaveTaxSettings`, `settings.manage`): `vatMode` = `itemized` (cobra IVA y el ticket lo desglosa), `included` (cobra IVA, el ticket solo dice «Precios con IVA incluido») o `none` (no cobra IVA: cada línea se vende al 0 %, el IEPS sigue); `defaultVatBps` = 1600 u 800, la tasa de los productos nuevos e importados.
- **Por producto**: `taxBps` (16, 8 o 0 %) y `vatExempt` (exento, distinto de tasa 0 para el SAT; con exento `taxBps` es 0). `posApplyVatRate` pone una tasa a todos los productos o a una categoría (un `updateMany`). Cambiar la tasa no toca ventas pasadas.
- **Reporte**: `posVatReport(from, to)` (`reports.view`, hasta 366 días): ventas pagadas por mes y tasa con base, IEPS, IVA y total; lo devuelto sale en la proporción de su línea. Una sola consulta agregada.

## Métodos de pago

- **`posSavePaymentMethods`** (`settings.manage`) guarda en `PosBusinessSettings` qué ofrece la caja: `payCash`, `payCard` (tarjeta en otra terminal, a mano), `payCardTerminal` (terminal Mercado Pago, donde la caja tenga una) y `payTransfer`. Todos activos por defecto; siempre queda al menos efectivo, tarjeta o transferencia. El fiado no va aquí: depende del límite del cliente.
- `posCheckout`, `posStartCardCharge` y el abono desde la caja rechazan un método apagado (`method_off`); un cobro que ya estaba en la terminal termina igual. Los abonos desde el panel, las devoluciones y el pago de servicios no cambian.
- **Cuenta para transferencias**: `transferHolder`, `transferBank`, `transferClabe` (18 dígitos con dígito verificador) y `transferCard` (Luhn). Con `payTransfer` activo son obligatorios el titular, el banco y al menos una de las dos cuentas (se revisa al guardar; un negocio que nunca ha guardado esta pantalla sigue con transferencia activa y sin cuenta, y la caja la oculta hasta que la guarde; el back no la rechaza). Viajan en `posContext` (`business`) para que el cajero las muestre. La actividad guarda quién las cambió y solo los últimos 4 dígitos.

## Monitor en vivo

- **Campana del panel** (`posUnreadNotices`, `posNotices`, `posMarkNoticesRead`): los avisos con `product: "pos"` de la persona que está en la pantalla (el actor, no la sesión), así una caja compartida nunca muestra los del dueño. Sin polling: un `count` al abrir el panel y al volver a la pestaña; la lista (máx. 20) al abrir la campana.
- **`posLiveMonitor(branchId)`** (`reports.view`): lo de hoy en una sucursal en una sola petición. Son 8 consultas acotadas en paralelo más una para el efectivo de todos los turnos abiertos (`expectedCashByShift`, la misma suma que `computeShiftNumbers`: si cambia una, cambia la otra). Unas 180 filas en el peor caso.
- La utilidad y el costo piden `cost.view`; el efectivo del cajón y sus movimientos, `cash.viewExpected`, para no romper el corte a ciegas.
- Es el único polling del panel: cada 60 s con la pestaña visible, y una vez al volver a ella.

## Cobro con terminal Mercado Pago Point

- Cada negocio conecta **su** cuenta de Mercado Pago por OAuth (`/integrations/mercadopago/callback`, PKCE). El dinero llega directo a esa cuenta; Kadesh nunca lo recibe. Todas las llamadas a Mercado Pago salen del back.
- **Proveedor** (`utils/cardPayments/`): la interfaz `CardProvider` tiene `MercadoPagoProvider` (Orders API, `type: point`) y `MockCardProvider`. Se elige con `CARD_PAYMENTS_PROVIDER=mercadopago|mock`; sin la variable es `mock` fuera de producción y `mercadopago` en producción solo si hay `MP_CLIENT_ID`.
- **`PosCardProviderAccount`**: una por empresa (`key` = companyId). Tokens cifrados con `AI_ENCRYPTION_KEY`; se renuevan solos cuando faltan menos de 15 días (`tokenVersion` evita dos renovaciones a la vez). Si Mercado Pago rechaza el token (`invalid_grant`) la cuenta queda desconectada con `lastError` y el panel pide reconectar. Una cuenta de Mercado Pago solo puede estar en un negocio.
- **`PosRegister.cardTerminalId`**: la terminal (modo integrado/PDV) de esa caja. Se elige en Configuración → Cobro con tarjeta (`settings.manage`).
- **`PosCardCharge`**: un intento de cobro en la terminal. Se guarda antes de llamar a Mercado Pago; `external_reference` = su id y la llave de idempotencia es la del intento (`attemptKey`), así que un doble clic o una respuesta perdida nunca crea una segunda orden. Estados: `pending → waiting → approved → paid`, o `rejected`, `canceled`, `expired` (la orden vence a los 2 min), `error`, `review`. Una caja tiene a lo más un cobro abierto.
- **La venta se guarda solo al aprobar**: `posStartCardCharge` valida el carrito con `prepareCheckout` (no escribe) y guarda el checkout en el cobro; al aprobar, `commitCheckout` lo guarda con `force` (folio, stock, fiado y sellos en la misma sentencia) y llena los campos del proveedor en `PosPayment`. Rechazado o cancelado: no hay venta y la caja conserva el carrito. Si guardar falla 5 veces el cobro pasa a `review` (cobrado sin venta: lo revisa soporte).
- **Cómo se entera**: webhook `POST /webhooks/mercadopago` (firma HMAC `x-signature`, siempre se vuelve a leer la orden con GET) y, como respaldo, la caja pregunta cada 3 s solo mientras «Cobra en la terminal» está abierto y la pestaña visible; el back responde de la base y solo le pregunta a Mercado Pago si pasaron 10 s sin webhook (una vez cada 10 s por cobro). El corte y el cierre también revisan los cobros abiertos del turno. No hay job programado.
- **Corte**: la tarjeta se separa por proveedor (Mercado Pago u otra terminal); el corte ciego no muestra montos. No se cierra el turno con un cobro en la terminal.
- **Reporte**: `posCardChargesReport` (50 por página, hasta 5,000 para Excel; `reports.view`) por fecha, caja y estado, con totales.

## Devoluciones

- `posReturnSale` (`sale.create`; sin `sale.cancel` pide PIN): devuelve parte o todo de una venta pagada. Por línea: cantidad y si regresa al inventario (movimiento `return` en el kárdex). El monto lo calcula el back con los descuentos de la venta (`utils/pos/returnAmounts.ts`) y `returnedMilli`/`returnedCents` impiden devolver más de lo vendido, aun con dos cajas a la vez.
- Cómo sale el dinero: `cash` (resta del efectivo esperado del turno abierto), `card` (reembolso de Mercado Pago a esa tarjeta, hasta 90 días; se manda después de guardar con el id de la devolución como llave; si Mercado Pago lo rechaza la devolución se deshace y queda `failed`), `credit` (baja el saldo de fiado) u `other` (solo se registra).
- `PosSaleReturn` guarda líneas, motivo, quién autorizó y el estado del reembolso. Una venta cobrada en la terminal o con devoluciones no se cancela: se devuelve.

## Negocio y ticket (Configuración): logo, color y ticket

- **`PosBusinessSettings`**: uno por empresa (`key` = companyId), escrito solo por `posSaveBusinessSettings` (`settings.manage`). `brandColor` pinta la app y el ticket en pantalla (null = carmín de Kadesh; el front oscurece un color demasiado claro para letra blanca). Razón social y RFC, y qué lleva el ticket: logo, razón social y RFC, dirección y teléfono de la sucursal, y un QR al pie (la tarjeta de lealtad del cliente si la venta lleva una; si no, una liga del negocio).
- **`posSetBusinessLogo(image)`**: pone, cambia o quita `SaasCompany.logo` (el mismo que muestra Negocios). Tope de 1 MB, JPG, PNG o WebP.
- Se lee con `posContext` (campo `business`, 2 consultas en paralelo con las demás); si falla, la app sigue con el aspecto de Kadesh. Encabezado y pie del ticket siguen en cada sucursal.

## Icono y color sin foto

Categorías, marcas y productos llevan `icon` (clave de la tabla del front, p. ej. `soft-drink`) y `color` (`#RRGGBB`), los dos opcionales. `PosCatalogItem.icon` y `.color` salen ya resueltos, cada uno por su lado: el del producto, si no el de su categoría, si no el de su marca (`utils/pos/visual.ts`). Aquí solo se valida el formato; una clave que el front no conoce se ve con el icono neutro. La foto siempre gana.

## Accesos rápidos de la caja

Bajo el buscador, la caja muestra hasta 24 productos: primero los que la sucursal fijó (`PosBranch.quickKeys`, ids en orden, solo los escribe `posSaveQuickKeys` con `catalog.edit`) y luego los más vendidos de la sucursal en 30 días. `posQuickKeys` se pide una vez al abrir la caja: 4 consultas, y los más vendidos se guardan 10 min en memoria por sucursal. Los ids de productos borrados o desactivados se saltan al leer.

## Actividad y dispositivos

`PosActivity` es la bitácora del dueño: quién hizo qué, en qué dispositivo, sucursal y caja. Se escribe con `logPosActivity` (`utils/pos/activity.ts`, sin esperar y sin romper la operación) desde las mutaciones del POS y con `posChangeLogHook` en personal, roles, sucursales y cajas. Registra accesos (contraseña y PIN, correctos y fallidos), turnos, efectivo, cancelaciones, descuentos y fiado autorizados, altas y precios de productos, inventario, clientes, lealtad, «Mi negocio» y plan. Las ventas normales no se copian: ya están en `PosSale`.

`PosDevice`: el navegador inventa su id (`x-pos-device`, localStorage). Se registra al iniciar sesión, al entrar con PIN y al abrir la app (cuando más, cada 10 min). No hay límite de dispositivos en ningún plan.

**Cerrar sesión de un dispositivo** (`posSignOutDevice`): marca `revokedAt`, y desde ahí toda petición del POS con esa llave se rechaza (`device_revoked`, también el PIN) y la app regresa al login. Las llaves cerradas se leen una vez por minuto por negocio y viven en memoria. Volver a entrar con contraseña en ese dispositivo lo limpia. Con `allSessions`, el dueño también sube `User.sessionVersion` de la cuenta que se usó ahí: se cierran sus sesiones en todos lados (contraseña robada). Si alguien borra los datos del navegador, su dispositivo aparece como nuevo en la lista; por eso existe `allSessions`.

Se leen con `posActivityLog` (50 por página, filtros por persona, tipo, dispositivo y días) y `posDeviceList`, con `settings.manage`. Se guarda 180 días: `pnpm pos:prune-activity --apply` desde un disparador externo.

## Kadesh IA: fotos de estante y de tickets de compra

- **`posAiScanPhoto(branchId, kind, image)`**: `shelf` (qué productos hay y cuántos) o `receipt` (qué entró, con costo, proveedor y folio). La foto se lee en memoria (tope 4 MB, el front la reduce a 1600 px) y no se guarda. Cuesta `POS_AI_SCAN_CREDITS` (10), cobrados solo si la IA encontró al menos un renglón. 40 fotos por negocio al día. Deja un **`PosAiScan`** con los renglones ya buscados en el catálogo (código de barras y luego nombre, en 2–3 consultas para toda la foto).
- **`posApplyAiScan(scanId, lines)`**: lo que el dueño dejó después de revisar. Crea los productos nuevos (con `needsReview`) y escribe la existencia en una sentencia: un estante **cuenta** (`set`, las filas quedan contadas); un ticket **suma** como movimiento `purchase` y puede guardar el costo pagado. El escaneo se toma (`review` → `applied`) antes de escribir, así que no se aplica dos veces; si algo falla vuelve a `review`.
- Créditos y paquetes: ver `docs/ai/decisiones.md` (2026-12-15). Saldo con `posAiCredits`; compra con `posBuyAiCredits` / `posConfirmAiCredits`.

## Inventario sin capturarlo

- **«Sin contar»**: mientras `PosStock.countedAt` está vacío (o no existe la fila), la caja vende sin revisar existencia y la cantidad puede quedar negativa. Un conteo (`posAdjustStock` con `mode: "set"`) o una importación con existencia lo marca como contado. Desde ese momento, vender más de lo que hay se rechaza, salvo que el producto tenga `sellWithoutStock`.
- **Ajustes** (`posAdjustStock`): los motivos `found`, `purchase` e `initial` solo suman. `initial` (inventario inicial) marca el producto como contado, igual que un conteo; con los demás motivos sigue «sin contar» y se puede vender aunque la existencia quede negativa, hasta que alguien lo cuente.
- **PIN de autorización**: cada rechazo queda en Actividad (`auth.supervisor_denied`) con lo que se quería autorizar. Para un descuento, el tope de quien autoriza también cuenta.
- **Alta rápida en la caja** (`posQuickAddProduct`): un código desconocido se da de alta con nombre y precio sin detener la venta. Sin `catalog.quickAdd` o `catalog.edit` pide el PIN de alguien con `catalog.edit` (si no, un producto de $1 se saltaría el tope de descuento); el gerente trae el permiso y el cajero no. Un código que ya existe se devuelve sin pedir PIN. El producto queda con `needsReview` hasta que el dueño lo guarde desde el panel.
- **Conteo por estante**: el front suma los escaneos de un estante y los manda como conteo (`set`). El kárdex guarda la diferencia real.
- Pendiente para fases siguientes: el catálogo compartido de Kadesh por código de barras, la precarga desde Open Food Facts y la lectura de notas de proveedor con Kadesh AI.

## Operaciones propias (`graphql/customs/{mutations,queries}/pos/`)

| Operación | Consultas |
|---|---|
| `posContext` (todo lo que el front necesita al abrir) | 2 + actor (el estado de la app sale del caché) |
| `posActivate` | ~6 escrituras, una vez por empresa |
| `posStaffUnlock` / `posSetStaffPin` | 2 |
| `posOpenShift` / `posCashMovement` / `posCloseShift` | 2 / 2 / 5 |
| `posShiftSummary` (corte X) | 5 (4 agrupadas) |
| `posCheckout` | 6 (7 con cliente o tarjeta), sin importar cuántas partidas lleve (tope 100) |
| `posCancelSale` | 4 |
| `posSaveCustomer` / `posCustomerPayment` / `posAdjustCustomerBalance` | 2–3 / 4–5 / 3 |
| `posQuickCreateCustomer` (caja, `sale.create`: nombre y teléfono, sin crédito; un teléfono que ya existe devuelve a ese cliente) | 2–3 |
| `posSearchCustomers` / `posCustomerSummary` / `posCustomerStatement` | 2 / 2 agregados / 3 |
| `posSaveLoyaltyProgram` / `posEnrollLoyalty` / `posAdjustLoyaltyCard` | 2–3 / 3–4 / 3 |
| `posLoyaltySetup` / `posFindLoyaltyCard` / `posSearchLoyaltyCards` / `posLoyaltyCardEvents` | 1 / 1 / 3 / 2 |
| `posPublicLoyaltyCard` / `posPublicLoyaltyProgram` / `posJoinLoyalty` (públicas) | 2 / 2 / 4–5 |
| `posAiCredits` / `posAiCreditMovements` / `posBuyAiCredits` | 2–3 / 2 / 4 + Stripe |
| `posAiScanPhoto` / `posApplyAiScan` / `posAiScanHistory` / `posAiScanReview` | ~8 + la IA / ~6 (hasta 100 renglones) / 2 / 1 |
| `posAdjustStock` | 4 (hasta 100 líneas) |
| `posCatalog` / `posFindByBarcode` / `posQuickAddProduct` | 3 / 2 / 3–4 |
| `posSaveProduct` | 4 + 1 por variante |
| `posImportProducts` | ~8 por lote de hasta 500 filas, en una transacción (30 s máximo): el lote entra completo o no entra. Con `importKey`, los ids salen de empresa, sucursal, clave y fila, así que reenviar un lote actualiza en vez de duplicar |
| `posSalesReport` (hasta 92 días) | 7 |
| `posLowStock` | 2 |

Las listas grandes no piden relaciones a-muchos por fila. El catálogo del panel usa `posCatalog` (filas planas), no `posProducts { variants }`.

## Pruebas y demo

`pnpm db:seed` agrega los planes, los paquetes de créditos y la tienda demo (ver `utils/seed/README.md`). `pnpm pos:seed-demo` crea solo la tienda demo en la base de dev: 201 productos y un PIN por rol en la empresa de la cuenta admin del seed. El script dice los PIN y no corre con `KADESH_ENV=prod`.
