# Informe menú por menú · hacia una versión más limpia y funcional

> Revisión del estado actual de la web (menús, pantallas y flujos) con propuesta
> de limpieza **sin perder funciones**. Fecha: 09-dic-2026. Complementa a
> `PLAN_2026-12_SISTEMA.md` (visión general) y `PLAN_2026-12_SISTEMA.md#decisiones`.

---

## 0 · Resumen ejecutivo

- El sistema **funciona**, pero el menú creció por acumulación: hoy hay **dos
  paneles** (Hoy y Panel completo), **tres caminos para notificar** (matriz,
  Sala de envío, WhatsApp), **tres lugares para marcar pagos** (Cobranza,
  WhatsApp, Notificaciones) y **dos formas de marcar "notificado"**
  (`isNotifiedWhatsApp` en la declaración vs. la tabla `notifications`).
- La limpieza propuesta **no cambia la estructura** (decisión del usuario):
  mismo menú, mismas pantallas, pero **menos tarjetas, menos texto, lo
  secundario plegado** y una sola acción principal por pantalla.
- El orden de trabajo recomendado es: **(1) grupos de pago manuales**,
  **(2) limpieza visual**, **(3) mensajes unificados**, **(4) semestrales**.

---

## 1 · Inventario de menús

### Lo esencial (menú simple por defecto)

| Menú | Para qué sirve | Estado actual | Veredicto |
| :-- | :-- | :-- | :-- |
| **Hoy** | Resumen del día | Panel nuevo, convive con "Panel completo" | ✅ se queda como inicio |
| **Crecer** | Crecimiento / marketing | Pantalla aparte, poco usada | ➡️ mover a Más herramientas |
| **Declaraciones SRI** | Matriz de obligaciones y declaraciones | Muy potente, muy saturada, acciones duplicadas | ⚠️ limpiar |
| **Directorio Clientes** | Cartera y fichas | Completo; la ficha tiene 5 pestañas y muchos botones | ⚠️ limpiar |
| **Cobranza** | Cobros, facturación, deudas | Enorme (4.000+ líneas), hace de todo | ⚠️ dividir por pestañas |
| **Firmas Electrónicas** | Bóveda de firmas/claves | Correcta | ✅ |
| **Tareas** | Tareas y agenda | Correcta, se llena de tareas automáticas | ✅ con filtros |
| **Baku (Telegram)** | Bot de respaldo | Se solapa con WhatsApp | ➡️ ocultar si no se usa |
| **WhatsApp** | Envíos, pagos, conversaciones, configuración | Muy saturado: 8+ tarjetas en una página | ⚠️ pestañas |
| **Notificaciones** | Bandeja, período, pagos, teléfonos | Se solapa con WhatsApp | ⚠️ unificar con WhatsApp |
| **Más herramientas** | Acceso al resto | Correcto | ✅ |

### Menú completo (herramientas)

| Grupo | Pantallas | Observación |
| :-- | :-- | :-- |
| Operaciones Tributarias | Panel completo, Bucle Mensual, Facturadores & Llenado | Panel completo duplica "Hoy" |
| Facturación & Cobranza | Facturador (SRI), Cotizaciones, Caja Chica | Tres módulos de facturación: aclarar roles |
| Clientes nuevos | CRM Embudo, Tienda | Correcto, independiente |
| Sistema & Auditoría | Reportes IA, Conversor Excel, Auditoría, Ajustes, Servicios | Correcto |

---

## 2 · Análisis y propuesta por menú

### 2.1 Hoy (inicio)
**Hoy:** mezcla tarjetas de resumen con accesos. Convive con **Panel completo**
(AdminDashboard), que muestra otra versión del mismo resumen.
**Problema:** dos inicios distintos; el usuario no sabe cuál es "el bueno".
**Propuesta (sin cambiar estructura):**
- Dejar **Hoy** como único inicio. **Panel completo** pasa a "Más herramientas"
  con el cartel "vista avanzada".
- Cuatro números grandes: **Por declarar · PDFs sin avisar · Pagos por revisar ·
  Vencen esta semana**. Debajo, una lista de "clientes que necesitan algo hoy"
  con el motivo.
- Sin gráficos ni tarjetas decorativas.

### 2.2 Declaraciones SRI
**Hoy:** matriz `TaxComplianceMatrix` con selector de período, acciones masivas
(declarar pendientes, solo PDFs, notificar WhatsApp), celdas por cliente, modales
y "Marcar notificado" manual.
**Problemas:**
- **Tres formas de notificar** (matriz, Sala de envío, WhatsApp) y la marca
  `isNotifiedWhatsApp` no siempre refleja el envío real (se marca al abrir
  WhatsApp).
- Demasiados botones por celda y por barra; texto explicativo largo.
- "Marcar notificado" manual compite con la bandeja real de `notifications`.
**Propuesta:**
- **Una sola fuente de verdad**: la marca de aviso sale de `notifications`
  (enviado/entregado). El check manual queda como **nota** interna, no como
  "notificado".
- Acciones primarias: **Declarar pendientes** y **Recuperar PDFs**. "Notificar"
  se hace desde **WhatsApp** (un solo lugar).
- Colores de celda: 4 estados (sin declarar, declarada sin PDF, con PDF sin
  avisar, avisada) con leyenda compacta.
- Ficha lateral en vez de modal para el detalle de una celda.

### 2.3 Directorio Clientes y ficha
**Hoy:** lista + ficha con pestañas (Perfil, Historial, Compras, Bóveda,
Configuración), botón de WhatsApp, cobros, reportes, drawer de edición.
**Problemas:** muchos botones de WhatsApp repetidos (cobrar, enviar estado,
recordar) abren `wa.me` en vez de usar el bot; información financiera duplicada
con Cobranza.
**Propuesta:**
- **Una barra de acciones**: Cobrar · Enviar comprobante · Editar · WhatsApp
  (manual). Las variantes salen de un menú "⋯".
- Las pestañas quedan, pero los paneles financieros muestran el **mismo
  componente** que Cobranza (una sola lógica de deuda).
- Si el cliente tiene grupo de pago, mostrarlo en la ficha ("paga junto con").

### 2.4 Cobranza
**Hoy:** cobro por lote, periodos, deudas, facturación, anticipos, plantillas
WhatsApp manuales y ahora también pagos.
**Problemas:** pantalla gigante con varias "personalidades" (cobro, facturación,
recordatorios, anticipos). Los mensajes de cobro se copian a mano a WhatsApp.
**Propuesta:**
- Tres pestañas internas: **Por cobrar** (deudas y honorarios), **Registrar
  pago**, **Historial/Facturación**.
- Centralizar en el módulo **Cobros**: grupos de pago, pagos acoplados, pagos
  parciales y factura al cobrar.
- Los recordatorios salen por el **bot** (cuando se encienda), con plantilla
  editable; el `wa.me` manual queda como opción secundaria.

### 2.5 WhatsApp
**Hoy:** una sola página con: interruptores, avisos del período, conversaciones,
aprendizaje, plantilla, datos de pago, respuesta de pago, avisos de pago,
comprobantes.
**Problemas:** es la pantalla **más saturada**; 8+ tarjetas, mucho texto y
configuración mezclada con operación diaria.
**Propuesta:**
- Cuatro pestañas: **Comprobantes** · **Conversaciones** · **Pagos** ·
  **Ajustes**.
- "Avisos del período" (con barras) en Comprobantes; "Pagos" con grupos y
  acciones; "Ajustes" con plantillas, datos de pago, respuesta, modo escucha,
  clasificación.
- La tarjeta de aprendizaje queda dentro de Ajustes (o un resumen mínimo).

### 2.6 Notificaciones
**Hoy:** pestañas Bandeja, Por período, Pagos, Falta teléfono, Solo teléfono.
**Problemas:** se solapa con WhatsApp (bandeja, pagos) y con la matriz
(por período).
**Propuesta:**
- **Fusionar con WhatsApp**: la bandeja y los períodos pasan a
  "WhatsApp → Comprobantes"; "Falta teléfono / Solo teléfono" queda como
  **Ajustes → Teléfonos**.
- Si se prefiere no fusionar: dejar sólo **Bandeja** y **Teléfonos** en
  Notificaciones y quitar los duplicados.

### 2.7 Bucle Mensual
**Hoy:** cockpit con progreso, chips, búsqueda, bitácora, histórico y dossier;
bucle remoto. Está bien.
**Propuesta:**
- Agregar **selector Mensual / Semestral** (el semestral reutiliza el mismo
  flujo con período S1/S2).
- Tarjeta de bucle remoto: moverla a **Extensión** (allí pertenece).
- Una barra de progreso estándar; menos chips (Todos, Por declarar, Declarados,
  Revisión).

### 2.8 Panel completo (AdminDashboard)
**Hoy:** otro resumen con widgets, análisis de claves y acciones.
**Propuesta:** mantenerlo como "vista avanzada" dentro de Más herramientas;
quitar duplicados de "Hoy" y enlazar a las mismas acciones.

### 2.9 Facturadores & Llenado / Facturador SRI / Cotizaciones / Caja Chica
**Hoy:** cuatro módulos que tocan facturación y cobro.
**Problema:** el usuario no tiene claro cuál usar para qué.
**Propuesta:**
- Renombrar por tarea: **Facturación electrónica** (emitir), **Facturadores**
  (clientes con cupo de facturas/llenado), **Cotizaciones**, **Caja Chica**.
- En la ficha del cliente, un acceso "Facturar" y "Cupo de facturación".
- (Fase posterior) factura al cobrar desde Cobros.

### 2.10 Tareas
**Hoy:** lista de tareas; el bot ahora crea tareas de la escucha.
**Propuesta:** filtros por origen (WhatsApp, cobro, declaración), vencidas
primero, y un botón "crear tarea" único. No saturar con avisos automáticos.

### 2.11 Baku (Telegram)
**Hoy:** bot de respaldo/notificaciones.
**Propuesta:** si no se usa, ocultarlo del menú simple (queda en Más
herramientas). Si se usa como respaldo de WhatsApp, dejarlo con una tarjeta de
estado.

### 2.12 Firmas, Reportes, Auditoría, Ajustes, Servicios, CRM, Tienda, Crecer
- **Firmas:** ✅ ya potenciada el 18-dic-2026 (ver «Ideas para Firmas super pro» abajo):
  roles cliente/externo con-sin-RUC, orden y grupos por vigencia, checklist de
  requisitos por firma, enlace al facturador y buzón offline.
  **Ideas que quedan como siguientes pasos** (no hechas todavía):
  - **Alertas de renovación** (30/15/7 días) por WhatsApp/correo desde el mismo
    botón o una cola; hoy es `wa.me` manual.
  - **Expediente del cliente externo** (cédula, selfie, RUC, facturador) en una
    sola ficha imprimible; hoy vive en localStorage del navegador.
  - **Compartir el checklist entre computadoras** (pasarlo a Supabase).
  - **Histórico de firma** (qué .p12 se reemplazó por cuál) por renovación.
  - **Filtro por vencimiento en la bóveda** (ordenar ya funciona; un selector
    «vence en X días» sería el siguiente paso).
  - **Exportar a Excel** la cartera de firmas con vigencia y facturador.
- **Reportes IA:** útil; añadir informe mensual por grupo/cliente (fase 4).
- **Auditoría:** correcta.
- **Ajustes:** es donde deben vivir **plantillas de WhatsApp**, tarifas y
  canales (mover lo que hoy está en la pantalla de WhatsApp).
- **Servicios/Tienda/CRM/Crecer:** dejar en Más herramientas; no tocar en esta
  fase.

---

## 3 · Problemas transversales (afectan a todos los menús)

1. **Dos verdades para "notificado"**: `notifications` (real) y
   `isNotifiedWhatsApp` (manual). Unificar en `notifications`.
2. **Tres caminos para enviar un PDF**: bot (cola), `wa.me` manual (varios
   lugares) y Sala de envío. Dejar **bot** como principal y `wa.me` como
   "enviar a mano" secundario.
3. **Diseño**: demasiados bordes/sombras/colores; textos explicativos dentro de
   cada tarjeta. Regla: una tarjeta = un dato/acción; ayuda en tooltip.
4. **Estados duplicados** (declarado/notificado/pagado) calculados en cada
   pantalla. Centralizar en un selector (`estadoDelMes(cliente, periodo)`).
5. **Mensajes de WhatsApp** con tres orígenes de texto. Plantilla A (normal) y B
   (adicionales), editables.
6. **Pagos**: Cobranza, WhatsApp y Notificaciones marcan distinto. Un servicio
   `marcarPago()` con `estadoAlCobrar` y grupos acoplados.
7. **Datos**: `sri_declaraciones` es la fuente; `declaration_history` queda como
   espejo. Evitar lecturas cruzadas que se contradicen.

---

## 4 · Backlog priorizado (propuesta)

### Fase 1 — Grupos de pago manuales (1-2 días)
- Documento `files/grupos_pago` + editor en **Cobros → Grupos**.
- Sugerencia automática por teléfono compartido + alta manual (integrantes,
  monto fijo, teléfono).
- El modal de pago usa grupo (monto fijo, nombre) y marca todas las cuentas.
- Aceptación: Encalada $15 y Walter-Rita $10 se marcan con un clic; se pueden
  crear 3+ grupos nuevos sin tocar código.

### Fase 2 — Limpieza visual sin cambiar estructura (2-3 días)
- **WhatsApp** en 4 pestañas (Comprobantes/Conversaciones/Pagos/Ajustes).
- **Notificaciones** reducida a Bandeja y Teléfonos (o fusionada).
- **Declaraciones**: una acción primaria por bloque; ficha lateral.
- **Cobranza** en 3 pestañas.
- Sistema de tarjeta/botón/progreso único; textos largos a tooltips.
- Aceptación: cada pantalla entra en una sola vista sin scroll "infinito" en
  escritorio 1366×768.

### Fase 3 — Mensajes unificados (1 día)
- Plantilla A y B editables; el bot elimina textos ad hoc.
- Aviso de comprobantes adicionales lista sólo los PDFs incluidos.
- Aceptación: cualquier PDF enviado usa una de las dos plantillas; el mensaje
  corto se mantiene.

### Fase 4 — Semestral + informe (3-4 días)
- **Bucle → selector Mensual/Semestral** con períodos S1/S2.
- Informe mensual por cliente y por grupo (declarado, notificado, cobrado).
- Factura al cobrar.

---

## 5 · Criterios de aceptación de la "nueva versión"

- Un cliente se puede seguir de punta a punta **sin cambiar de menú**:
  ficha → declaración → PDF → aviso → pago.
- **Un solo lugar** para enviar (WhatsApp) y **uno** para cobrar (Cobros).
- Ninguna pantalla repite información de otra (o la repite como enlace).
- El bot **no se siente**: sólo envía PDFs y escucha; respuestas y pagos son
  manuales.
- Todo mensaje que sale usa una plantilla editable.
- Los grupos de pago se crean/editan sin intervención técnica.

---

## 6 · Riesgos

- **Refactor visual** puede romper selectores de la extensión si se tocan ids
  compartidos: la Fase 2 no toca motores ni bridge.
- **Unificar "notificado"** requiere migrar la marca manual: se conserva como
  nota y la fuente pasa a `notifications`.
- **Semestral**: no mezclar con el bucle mensual; `ivaFrequency` ya distingue.
- **Facturación**: no emitir nada sin backend conectado (la pantalla ya bloquea
  la simulación).
