# Página de servicios (solicitudes de diagnóstico)

`kadesh.com.mx/servicios` (kadesh-business, `src/components/services/`) es la página donde Marco ofrece desarrollo de sistemas a la medida, apps y páginas web. Su formulario llama a la mutación pública `requestServiceDiagnosis` (`graphql/customs/mutations/services/requestServiceDiagnosis.ts`).

## Qué pasa con cada solicitud

1. **Validación** (`diagnosisRequest.ts`): las mismas reglas que el front (`src/components/services/validation.ts` en kadesh-business). Si cambias una, cambia la otra. WhatsApp: 10 dígitos de México (acepta `+52` y `521`) o `+`/`00` con lada de otro país (8 a 15 dígitos). Se guarda como `+<dígitos>`.
2. **Lead en el CRM de Kadesh** (`diagnosisLead.ts`), en la empresa `KADESH_SERVICES_COMPANY_ID`:
   - `TechBusinessLead` con origen `Página de servicios` (`LEAD_SOURCE.SERVICES_PAGE`), negocio, WhatsApp, correo y tipo de proyecto como categoría.
   - `TechStatusBusinessLead` en `01 - Detectado`, con todos los campos del formulario en `notes` y la oportunidad según el presupuesto (Alta desde $30,000, Baja con menos de $10,000, Media el resto).
   - Un `TechSalesActivity` en el espacio **«Servicios de desarrollo»**, que se crea si no existe. Un lead no tiene espacio propio: aparece en un espacio por sus actividades.
   - Si el mismo WhatsApp ya es un lead de esa empresa, no se duplica: solo se le agrega la actividad.
   - `KADESH_SERVICES_SALES_USER_ID` (opcional) asigna el lead y la actividad, y entra como miembro del espacio al crearlo.
3. **Respaldo**: sin `KADESH_SERVICES_COMPANY_ID`, o si el CRM falla, la solicitud se guarda en `ContactForm` para no perderla.
4. **Aviso** (sin esperar): correo a `contacto@kadesh.com.mx` (o `SERVICES_LEAD_NOTIFY_EMAILS`) con todos los datos y el enlace al lead, y campana de los admins de plataforma (`services.diagnosis_requested`), que también sale por WhatsApp con la plantilla `kadesh_admin_diagnostico_servicios` a los admins que tienen activos los avisos. Esa plantilla está **pendiente de alta en Meta** (texto en `models/Notification/README.md`).

La respuesta solo dice si salió bien y, si no, qué campo revisar. Nunca lleva ids ni datos internos.

## Contra spam

- Campo trampa `website`: va oculto en el formulario. Si llega lleno, se responde éxito sin guardar nada.
- Límite por IP: 5 solicitudes por hora (`services_diagnosis_ip` en `utils/security/constants.ts`).

## Costo

Por solicitud: unas 5 escrituras y 2 lecturas (el espacio se guarda en memoria después de la primera vez). La búsqueda del lead por teléfono no tiene índice, pero solo recorre los leads de la empresa de Kadesh y corre una vez por solicitud, con el tope de 5 por hora por IP.

## Decisiones

### 2026-12-21: Por qué una actividad y no un campo `workspace` en el lead

`TechBusinessLead` no tiene relación con `SaasWorkspace`; los espacios agrupan actividades, tareas y propuestas. Agregar el campo pedía una migración y tocar todas las listas de leads. Con una actividad, la solicitud aparece en el espacio sin cambiar el esquema.
