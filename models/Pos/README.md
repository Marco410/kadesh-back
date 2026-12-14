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
- El rol del dueño siempre conserva todos los permisos.

PIN (`utils/pos/pin.ts`): se guarda `HMAC(POS_PIN_SECRET o SESSION_SECRET, companyId:pin)`, único por empresa. Así se desbloquea solo con el PIN en una lectura con índice, y dos personas no comparten PIN. **Si cambia el secreto, todos los PIN dejan de servir.** Topes: 5 PIN equivocados por caja y 20 por empresa cada 5 min.

## Reglas de datos

- **Dinero en centavos y cantidades en milésimas** (1 pieza = 1000, 0.250 kg = 250). Impuestos en puntos base (1600 = 16 %). Los precios incluyen impuestos (`utils/pos/money.ts`).
- **Todo se vende por variante.** Un producto sin opciones tiene una variante con título vacío. Precio, costo, SKU, códigos y existencia cuelgan de la variante.
- **La existencia solo cambia por movimientos.** `PosStock.quantityMilli` no se escribe por la API. Ventas, cancelaciones, ajustes e importaciones escriben el movimiento (`PosStockMovement`, el kárdex) y la cantidad en la misma sentencia SQL.
- **Una venta es una sentencia** (`posCheckout`): con CTEs de escritura, toma el folio, inserta venta, partidas y pagos, mueve la existencia y escribe el kárdex. Postgres la aplica completa o no aplica nada, folio incluido. Por qué no se usa `$transaction`: ver `utils/store/orders.ts`.
- **Idempotencia**: `PosSale.clientUuid` es único y lo crea la caja una vez por venta. Un reintento regresa la misma venta.
- **Folio** por sucursal: `folioSeries-000123`, de `PosBranch.nextFolio`, que solo mueve la sentencia de la venta. Los folios salen consecutivos y sin huecos, incluso con ventas simultáneas.
- **Precios congelados**: la partida copia nombre, precio, costo e impuestos del momento.
- **Nada se borra**: ninguna lista acepta `delete` por la API. Las ventas se cancelan (solo mientras su turno sigue abierto; después es devolución, que llega en fase 2) y los productos se desactivan.
- **Días del negocio**: los reportes usan la zona horaria de la sucursal (`utils/pos/time.ts`).

## Inventario sin capturarlo

- **«Sin contar»**: mientras `PosStock.countedAt` está vacío (o no existe la fila), la caja vende sin revisar existencia y la cantidad puede quedar negativa. Un conteo (`posAdjustStock` con `mode: "set"`) o una importación con existencia lo marca como contado. Desde ese momento, vender más de lo que hay se rechaza, salvo que el producto tenga `sellWithoutStock`.
- **Alta rápida en la caja** (`posQuickAddProduct`): un código desconocido se da de alta con nombre y precio sin detener la venta. Puede hacerlo cualquiera que venda. El producto queda con `needsReview` hasta que el dueño lo guarde desde el panel.
- **Conteo por estante**: el front suma los escaneos de un estante y los manda como conteo (`set`). El kárdex guarda la diferencia real.
- Pendiente para fases siguientes: el catálogo compartido de Kadesh por código de barras, la precarga desde Open Food Facts y la lectura de notas de proveedor con Kadesh AI.

## Operaciones propias (`graphql/customs/{mutations,queries}/pos/`)

| Operación | Consultas |
|---|---|
| `posContext` (todo lo que el front necesita al abrir) | 2 + actor (el estado de la app sale del caché) |
| `posActivate` | ~6 escrituras, una vez por empresa |
| `posStaffUnlock` / `posSetStaffPin` | 2 |
| `posOpenShift` / `posCashMovement` / `posCloseShift` | 2 / 2 / 5 |
| `posShiftSummary` (corte X) | 4 (3 agrupadas) |
| `posCheckout` | 6, sin importar cuántas partidas lleve (tope 100) |
| `posCancelSale` | 4 |
| `posAdjustStock` | 4 (hasta 100 líneas) |
| `posCatalog` / `posFindByBarcode` / `posQuickAddProduct` | 3 / 2 / 3–4 |
| `posSaveProduct` | 4 + 1 por variante |
| `posImportProducts` | ~8 por lote de hasta 500 filas |
| `posSalesReport` (hasta 92 días) | 6 |
| `posLowStock` | 2 |

Las listas grandes no piden relaciones a-muchos por fila. El catálogo del panel usa `posCatalog` (filas planas), no `posProducts { variants }`.

## Pruebas y demo

`pnpm pos:seed-demo` crea en la base de dev una tienda con 201 productos y un usuario con PIN para cada rol. El script dice las credenciales y no corre con `KADESH_ENV=prod`.
