# Decisiones de implementación

Registro de desviaciones del plan de producto. El detalle operativo (cupos, env, access) vive junto al código: [`utils/ai/README.md`](../../utils/ai/README.md), [`graphql/customs/mutations/ai`](../../graphql/customs/mutations/ai/README.md), [`graphql/customs/ai`](../../graphql/customs/ai/README.md).

## 2026-09-10 — Una sola bolsa de créditos (corrige el plan original)

El plan original proponía `kind: leads | ai` y paquetes de IA. **No:** los mismos créditos (plan + recargas `SaasCredit`) pagan sync de leads e IA managed. El gasto de IA se distingue solo en el ledger (`CONSUME_AI`) y se cobra por **tokens**, no por tipo de feature.

Fórmula y anclas: [precio-tokens.md](./precio-tokens.md). **1 crédito = 1,000 tokens equivalentes** (`input + output×5`). Un digest típico = 4 créditos, para que el cupo de regalo del plan no se sienta ilimitado en IA.

Se revirtieron: `SaasCredit.kind`, periodos/ledger `kind`, `purchasedBonusAiCredits`, `monthlyAiCredits`, `planAiCreditLimit`.

## 2026-09-10 — 1,000 tokens equivalentes por crédito

4,000 eq/crédito hacía el cupo de regalo del plan demasiado barato en IA (Free ≈ 50 digests). Se bajó a **1,000** para que Free rinda ~12 digests y Starter cubra un digest al día. Ver [precio-tokens.md](./precio-tokens.md).

## 2026-09-10 — Arranque Fase 0/1

### `billingMode` entra en `updateCompanyAiSettings`

El plan listaba `{ companyId, provider, apiKey?, model? }`. El frontend de Fase 1 necesita persistir BYOK vs administrado en el mismo save.

**Decisión:** el input incluye `billingMode` opcional (`byok` | `managed`).

### Ping de conexión no cobra créditos

`testCompanyAiConnection` llama `callCompanyAi({ bill: false })`. En BYOK el gasto es del usuario; en managed el ping es tan chico que no vale 1 crédito.

### Modelos default (septiembre 2026)

Si `aiModel` / `PLATFORM_AI_MODEL` está vacío:

| Proveedor | Modelo |
| --- | --- |
| Anthropic | `claude-opus-5-5` |
| OpenAI | `gpt-4o` |
| Gemini | `gemini-3.5-flash-lite` (luego fallback managed, ver más abajo) |

### Fetch crudo, cero SDKs

Igual que Google Places (`utils/helpers/nearby_petplaces.ts`). Evita tres dependencias y deja la interfaz `AiProviderAdapter` estable si más adelante se migra un proveedor al SDK oficial.

### `Role.ADMIN` de plataforma puede configurar IA de cualquier empresa

`hasRole` ya otorga todo a `admin`. El chequeo `session.company.id === companyId` se salta solo para ese rol; `admin_company` sigue limitado a su tenant.

### Historial de llamadas a IA

Toda llamada (incluido ping y errores de saldo/proveedor) se guarda en `TechAiCallLog`. El persist no tira si falla el insert, para no romper la feature.

## 2026-09-11 — Digest diario: alcance admin vs vendedor

El plan decía “el vendedor abre Inicio”. En el dashboard, `admin_company` ve el pipeline de toda la empresa.

**Decisión:** el digest de un admin de empresa (o admin de plataforma) se guarda con `salesPerson: null` (insight de empresa). El de un vendedor, con su usuario. Misma mutación, distinta clave de caché.

Cualquier miembro de la empresa puede **generar** el digest; solo `admin_company` configura la API key / modalidad.

## 2026-09-11 — Fallback de modelos Gemini (cupo gratis, `managed`)

El nivel gratuito de Gemini es **por modelo** (RPM / TPM / RPD). Un solo modelo (p. ej. `gemini-3.5-flash-lite` 15/250K/500) se agota; otros siguen con cupo.

**Decisión:** solo con `aiBillingMode: managed` y `PLATFORM_AI_PROVIDER=gemini`. Se recorre `MANAGED_GEMINI_FALLBACK` empezando por `PLATFORM_AI_MODEL` / `aiModel` si está en la lista. Si el cupo local de un modelo está lleno o Gemini responde 429/404/503 (o quota), se intenta el siguiente. BYOK no encadena ni rate-limita. Anthropic/OpenAI managed siguen con un cupo único.

Default Gemini pasa a `gemini-3.5-flash-lite` (el mayor cupo del nivel gratis).

## 2026-09-12 — Feature `kadesh_ai` en todos los planes

Entra al catálogo (`plan_features.json`) e `included: true` en Free / Starter / Pro / Agencia. El límite de uso managed sigue siendo la bolsa de créditos, no el flag. Ver [`models/Saas/SaasPlan/README.md`](../../models/Saas/SaasPlan/README.md).


## 2026-12-15 — Créditos comprados: una sola vez, y lo que sobra pasa de mes

Antes, `SaasCompany.purchasedBonusCredits` (el total histórico comprado) se copiaba como `bonusAllowance` en cada mes nuevo: un paquete comprado una vez se volvía a regalar cada mes.

**Decisión:** una compra suma su cantidad al periodo actual una sola vez. Al abrir un mes nuevo, `bonusAllowance` = lo que sobró de lo comprado en el último periodo (`min(bonus, restante)`): el cupo del mes (plan de Negocios y Kadesh POS) se gasta primero y vence con el mes. `purchasedBonusCredits` queda como histórico; solo se usa si la empresa no tiene ningún periodo anterior. Quien había comprado conserva lo que le quede, pero deja de recibirlo gratis cada mes.

**Corrección (2026-12-17):** esta regla queda solo para los paquetes de Kadesh POS. Los créditos comprados en Negocios vuelven a sumarse completos cada mes, como antes (`purchasedBonusCredits`). Un paquete del POS se otorga con `recurring: false`: no entra a ese total y solo pasa de mes lo que sobró.

## 2026-12-15 — Kadesh IA en Kadesh POS

- **Créditos:** el POS (en prueba, activo o en gracia) incluye créditos al mes según su plan (`POS_TIER_LIMITS`: Básico 40, Pro 100, Negocio 300; antes 20, 50 y 150) en `SaasCompanyCreditPeriod.posAllowance`, aparte del plan de Negocios. Un negocio que solo tiene el POS ya tiene saldo sin suscripción de Negocios.
- **Cuándo se renuevan (2026-12-17):** no siguen el mes calendario. Cuentan desde el día en que empezó la prueba (`activatedAt`) o el plan pagado (`SaasCompanyApp.creditsAnchorAt`, primer cobro) y se renuevan cada mes ese día, también en planes anuales. La prueba da un solo lote de 100 (`POS_AI_TRIAL_CREDITS`); contratar durante la prueba no da otro hasta que empieza el plan. Al cambiar de mes solo pasa lo que quedaba (`posCycleStart` y `posCycleCredits` en el periodo). Reglas en `utils/pos/creditCycle.ts`. El cupo de Negocios sigue en el mes calendario.
- **Plan gratis de Negocios vencido:** no bloquea los créditos del POS (`getCompanyRemainingCredits` con `forPos`) ni suma su cupo en meses nuevos. La extracción de prospectos sigue bloqueada.
- **Paquetes:** `SaasCredit.app = pos` (`pnpm pos:seed-credit-packs`). Se compran desde el POS con `posBuyAiCredits` (PaymentIntent con `metadata.kind = pos_ai_credits`); el pago pendiente se guarda antes de cobrar y quien lo pasa a pagado (la mutación, la confirmación después de 3D Secure o el webhook) da los créditos una sola vez.
- **Fotos:** `callCompanyAi` acepta `images`, `timeoutMs`, `flatCredits` y `plainSystemPrompt`. Con `flatCredits` se cobra un precio fijo por foto (10 desde el 2026-12-17; antes 5) que se revisa antes y lo cobra quien llama solo si la lectura sirvió; una empresa sin API key propia usa la de Kadesh. La foto no se guarda: el log guarda solo el texto.
