# Análisis de los menús restantes y cómo mejorarlos · 24-dic-2026

> Pedido: «ANALIZA LOS OTROS MENÚS Y CÓMO MEJORAR».
> Ya se ordenaron (dic 2026): Hoy (estado del mes), Declaraciones (regímenes +
> `estadoDelMes`), Cobranza (cabecera + pestañas), WhatsApp (5 pestañas),
> Facturación SC (correo Resend), Devolución IVA (menú nuevo), Firmas (v2),
> Notificaciones (embebida en WhatsApp), Baku (regímenes, devoluciones, pase a
> mensual) y la base (`estadoDelMes`, `notificaciones` como fuente única,
> plantillas A/B). Este documento cubre **lo que falta**.

---

## 0 · Mapa actual del menú

**Lo esencial (menú simple, 9):** Hoy · Bucle · Declaraciones · Clientes ·
Cobranza · WhatsApp · Tareas · Firmas · Más herramientas.
**Grupos en Más herramientas:**
- **Facturación SC (interna):** Facturación SC · Caja Chica
- **Ventas & Servicios:** Facturadores · Cotizaciones
- **Operaciones Tributarias:** Devolución IVA · Panel avanzado
- **Clientes nuevos:** CRM Embudo · Tienda (web orders)
- **Sistema & Auditoría:** Reportes IA · Conversor Excel · Auditoría · Ajustes · Servicios

---

## 1 · Diagnóstico por menú (lo que falta)

### 1.1 · Panel avanzado (`AdminDashboardScreen`, 3.446 líneas) — **duplica Hoy**
- Se llama **«CENTRO DE CONTROL TRIBUTARIO»**, con orbe 3D, semáforo de
  cumplimiento, 4 KPI («TELEMETRY STRIP»), «MESA DE DESPACHO INMEDIATO» y
  «RADAR EJECUTIVO & CALENDARIO SRI» (2 pestañas). Muestra los mismos números
  que Hoy (vencidos / por cobrar / clientes) con otra estética (`Stitch`).
- **Mejora:** dejarlo como **“Analítica”** (sólo lo que Hoy no tiene: serie
  histórica, comparativa por régimen, ranking de deuda). Quitarle los KPI
  repetidos y un enlace “Volver a Hoy”. Es el menú `home` → `case 'home'`.

### 1.2 · Facturación SC (`FacturacionSriScreen`, 5.513 líneas) — **muy densa**
- Tiene 6 tipos de comprobante (factura, retención, NC, ND, guía, liquidación)
  + historial + validador + configuración + firma = **11 pestañas**.
- **Mejora:** agrupar en 3 entradas: **Emitir** (factura/retención/NC/ND/guía/
  liquidación) · **Historial** (incluye validador) · **Configuración** (firma,
  emisor, API). La emisión ya está bien guiada.
- Ya tiene: correo por Resend (hecho 22-dic). Pendiente: **DNS de Resend**.

### 1.3 · Facturadores (`FacturadoresScreen`, 2.340 líneas) — **nombre confuso**
- 4 vistas: Centro de Llenado · Facturadores & Timbres · Expedientes KYC (3
  meses) · Análisis Financiero.
- **Mejora:** renombrar el menú a **“Clientes de facturación”** (es la cartera
  con plan/software, no la emisión) para no confundir con *Facturación SC*.
- “Expedientes KYC (3 Meses)” suena a banco; en el estudio se entiende como
  **“Expedientes y renovaciones”**.

### 1.4 · Cotizaciones (`CotizacionesScreen`, 587) — **ok, chica**
- **Mejora:** enlazarla al cliente (desde la ficha, botón “Cotizar”) y
  plantilla de PDF/WhatsApp.

### 1.5 · Caja Chica (`CajaChicaScreen`, 580) — **ok**
- **Mejora:** cerrar caja del día (cuadre automático) y exportar.

### 1.6 · Tareas (`TasksScreen`, 700) — **se pisa con Bucear/pendientes**
- Tiene 4 pestañas (`all/orders/pending/completed`) pero **Hoy** ya trae “Tus
  pendientes” y **Baku** crea pendientes por Telegram.
- **Mejora:** filtros por origen (WhatsApp, cobro, declaración), vencidas
  primero, y un solo botón “crear tarea”. No duplicar avisos.

### 1.7 · Reportes IA (`ReportsScreen`, 527) — **ok**
- **Mejora:** informe mensual por cliente/grupo (declarado, notificado, cobrado)
  reutilizando `estadoDelMes`.

### 1.8 · CRM Embudo (`CrmPipelineScreen`, 455) y Tienda (`WebOrdersScreen`)
- Buenos y chicos. **Mejora:** que un pedido web o un lead ganado cree la ficha
  de cliente con un clic (hoy es manual). Y enlazar cotización → lead.

### 1.9 · Ajustes (`SettingsScreen`, 1.488) — **tabs largos**
- Tabs: `all / flow / cloud / fees / reminders / combos / backup`.
- **Mejora:** “Resend / canales” quedó en Combos → mover a la pestaña
  **Reminders/Canales** o a una pestaña **“Correo”**; y “Respaldos” con botón
  de descarga local.

### 1.10 · Telegram / Baku (`TelegramBotScreen`, 1.075) — **ok**
- Ya mejorado 21-dic (obligaciones por régimen, `/devoluciones`, aviso pase a
  mensual). **Mejora:** mostrar en pantalla el mismo estado `telegram.estado`
  que ahora da `/estado` (para que se vea si está en línea).

### 1.11 · Servicios / Sitio público (`ServicesPage`, 871) — **ok**
- Es la página pública (pedidos). **Mejora:** que los pedidos caigan en CRM
  (hoy en `web_orders` y en `crm_pipeline` por separado).

### 1.12 · Conversor Excel (`AdaptadorConvert`) — **ok**
- Herramienta de importación puntual. Mejor dejar en Más herramientas con
  descripción clara.

### 1.13 · Auditoría / Migración (`AuditLog`, etc.) — **ok**

---

## 2 · Redundancias que quedan (de la lista del contexto)

| # | Lo que queda | Dónde | Propuesta |
|---|---|---|---|
| A | **Dos inicios**: Hoy y Panel avanzado | `HoyScreen` / `AdminDashboardScreen` | Panel avanzado → “Analítica” (sólo lo que Hoy no tiene) |
| B | **4 módulos de facturación** con nombres parecidos | Facturación SC · Facturadores · Cotizaciones · Caja Chica | Renombrar Facturadores a “Clientes de facturación”; agrupar pestañas de Facturación SC en 3 |
| C | **Pedidos web** en 2 lugares: Tienda y CRM | `WebOrdersScreen` / `CrmPipelineScreen` | Que el pedido cree lead/cliente con 1 clic |
| D | **Tareas / pendientes** duplicados | Tareas · Hoy · Baku | Filtros por origen y vencidas primero |
| E | **Resend** en Ajustes→Combos | `FacturadoresSettingsSection` | Pestaña “Correo” propia (canales) |
| F | **DNS de Resend** sin verificar | Namecheap/Resend | Registros DKIM/SPF (pendiente del usuario) |

---

## 3 · Mejoras transversales por orden de impacto (propuesta)

1. **Facturación SC → 3 pestañas** (Emitir · Historial · Configuración). Es la
   pantalla más grande y la más densa. 🔎 alto impacto.
2. **Panel avanzado → Analítica real** (quitar duplicados de Hoy). 🔎 alto.
3. **Facturadores → “Clientes de facturación”** y unificar “Expedientes KYC” a
   “Expedientes y renovaciones”. 🔎 medio.
4. **Pedido web / cotización → cliente** con 1 clic (CRM + Tienda + Cotizaciones). 🔎 medio.
5. **Ajustes → pestaña “Correo / Canales”** (Resend, plantillas A/B, remitente). 🔎 medio.
6. **Tareas**: filtros por origen + vencidas primero. 🔎 bajo-medio.
7. **Telegram**: mostrar `telegram.estado` en la pantalla. 🔎 bajo.
8. **Informe mensual por cliente/grupo** con `estadoDelMes` (Reportes IA). 🔎 bajo-medio.

---

## 4 · Cómo se verifica cada mejora (regla del equipo)
- `npx tsc --noEmit` · `npx vitest run` (hoy 158/158) · `npm run build` cuando
  se toca algo crítico (cálculos, cobros, facturación).
- Commit en `main`; Vercel despliega; Render (Baku) con su auto-deploy.
- Documentar en `STATE.md` (entrada fechada) y, si cambia una regla, en
  `.agents/AGENTS.md` / `CONTEXTO_PROYECTO.md`.
