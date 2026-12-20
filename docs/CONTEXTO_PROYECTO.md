# Contexto y objetivo del proyecto — SC Tributario (web interna)

> Escrito 20-dic-2026 (a pedido del usuario: «tener claro todo el contexto y
> objetivo, incluso darle mejoras, quitar redundancias»).
> Es el **resumen de arranque** para que cualquier sesión nueva entienda qué
> es esto y por dónde seguir. Si algo se contradice, manda la evidencia (un
> log, una respuesta HTTP, una captura).

---

## 1 · Qué es y para qué existe

**Web interna de SC Estrategias Fiscales / Santiago Córdova** (SaaS del
estudio contable, Pasaje, El Oro, Ecuador). No es una app para el público: es
el panel con el que Santiago y su equipo **llevan la contabilidad y las
declaraciones SRI de su cartera**.

Meta de negocio declarada: **pasar de ~145 a 3.000 clientes de IVA**. Todo lo
que se haga tiene que poder crecer a esa escala sin rehacer el sistema.

**Qué hace un día normal en la web** (el flujo que manda):
1. **Declarar** los clientes del período (IVA mensual/semestral/Renta) —
   la extensión Nueva Luz entra al SRI y baja comprobantes; la web orquesta.
2. **Avisar** al cliente que su comprobante está — WhatsApp (oficial).
3. **Cobrar** el honorario — el cobro se marca aparte de lo declarado
   (`estadoAlCobrar`, regla sagrada: *cobrar no es declarar*).
4. **Cerrar el mes** y seguir con lo demás: firmas .p12, devolución de IVA,
   facturadores, etc.
5. Todo sobre **Supabase** (base `afssvsxlxiwqgtcgvqxp`), **R2** (archivos,
   sin egress) y **Vercel** (deploy). La extensión y el bot (Baku/WhatsApp)
   son otros procesos que comparten la misma base.

---

## 2 · Piezas del ecosistema (quién hace qué)

| Pieza | Dónde | Responsabilidad |
|---|---|---|
| **Web (este repo)** | `santiagocordova-main/` | Panel interno: clientes, matriz SRI, Bucle, cobranza, envíos, firmas, facturación |
| **Extensión Nueva Luz** | `extenciones web/01_Nueva_Luz_3.0/` | Entra al SRI, declara, baja PDF, herramientas del portal |
| **Baku (Telegram)** | `santiagocordova-main/telegram-bot/` | Bot de respaldo/avisos a Santiago; parte diario |
| **Bot WhatsApp** | `whatsapp-bot/` (Baileys) + Worker Meta (Cloud API) | Envía PDFs, lee comprobantes de pago; *Baileys: decisión del usuario, riesgo de baneo* |
| **Base** | Supabase | Fuente de verdad: `clients`, `sri_declaraciones`, `notifications`, `firmas_ficha`, `devoluciones_iva`… |
| **Archivos** | Cloudflare R2 | 0 egress; los PDFs nuevos van aquí (no a Supabase Storage) |

---

## 3 · Reglas que no se rompen (resumen de AGENTS/HISTORIAL)

1. **Nada se envía solo a clientes** (WhatsApp/correo): de a uno o con un toque.
   Baku solo le escribe a Santiago. *(Excepción diseñada: alertas automáticas
   de firmas que el usuario activa con un check.)*
2. **Cobrar no es declarar**: `estadoAlCobrar()`; `is_paid` + `paid_at`.
3. **Probar claves del SRI**: de a una y a mano (el SRI bloquea cuentas).
4. **No** Baileys/whatsapp-web para masivo (uso aprobado por el usuario como
   bot general; el flujo oficial es Cloud API de Meta).
5. Datos SRI solo **verificados** (fuente oficial).
6. **La base**: `client_type`/`requires_declarations` viven en `tax_profile`;
   el comprobante puede estar en `sri_declaraciones.proof_file` **o** en
   `clients.declaration_history`; `select *` de `clients` pesa ~12-16 MB →
   siempre **columnas justas** (carga liviana ya implementada).
7. **EGRESS/Supabase**: Free = 5 GB/mes. Se pasó una vez (7.51/5) y tiró el
   login. **No volver**: carga liviana + R2 para PDFs + poda con constancia +
   limpieza automática. El refresco de la nube está cacheado 6 min.
8. Paleta: Obsidian/Azure/Violet/Emerald; Manrope + JetBrains Mono.
9. Datos de clientes **no** se suben al repo.

---

## 4 · Los menús y su propósito real (ordenar el sistema)

### Lo esencial (menú simple)
| Menú | Pregunta que responde | Estado |
|---|---|---|
| **Hoy** | «¿Qué me toca hacer hoy?» | Inicio; debe ser el único inicio |
| **Bucle Mensual** | «¿Cómo voy con el lote del mes?» | Cockpit + lanzar el bucle |
| **Declaraciones SRI** | «¿Qué falta declarar/avisar/pagar?» | Matriz; ya con chip de régimen y filtro |
| **Directorio Clientes** | «¿Quiénes son y qué tiene cada uno?» | Ficha + bóveda |
| **Cobranza** | «¿Quién me debe y qué le facturo?» | 5.000 líneas: hace de todo |
| **WhatsApp** | «¿Qué se envió y qué llegó?» | Muy saturada (pagos, plantillas, escucha) |
| **Notificaciones** | «¿Qué avisos hay pendientes?» | **Se solapa con WhatsApp** |
| **Tareas** | «¿Qué tengo pendiente?» | Lista + agenda |
| **Firmas Electrónicas** | «¿Qué .p12 tengo, cuándo vencen, a quién son?» | ✅ *versión final 18-19-dic* |

### Otros (Más herramientas)
- **Devolución IVA (3ª edad/discapacidad)** — *nuevo 19-dic*: beneficiarios por cédula, trámite 3-6 meses.
- **Facturación SC (interno)** / **Facturadores & Llenado** / **Cotizaciones** / **Caja Chica** — 4 módulos que tocan plata; hay confusión de «cuál uso para qué».
- **Panel avanzado (AdminDashboard)** — duplica «Hoy».
- **Baku (respaldo)**, **WhatsApp**, **CRM Embudo**, **Tienda**, **Servicios**, **Reportes IA**, **Auditoría**, **Ajustes**, **Conversor Excel**, **Sitio Público**.

### 3 regímenes (clasificación central, `utils/regimenes.ts`)
- **RIMPE Negocio Popular** → declara 1 vez/año (Renta); >USD 20.000/año → Emprendedor.
- **RIMPE Emprendedor** → IVA semestral (S1 jul, S2 ene) + Renta anual.
- **Régimen General** → IVA mensual (o semestral si no grava) + Renta; **compañías** van aquí con más obligaciones (chip «Compañía»).
- La **devolución de IVA** (3ª edad/discapacidad) no depende del régimen.

---

## 5 · Redundancias reales detectadas (lo que hay que quitar/fusionar)

| # | Redundancia | Dónde | Propuesta |
|---|---|---|---|
| 1 | **Dos inicios**: «Hoy» y «Panel avanzado» muestran lo mismo | `HoyScreen` vs `AdminDashboardScreen` | Dejar Hoy como único inicio; Panel avanzado → « Más herramientas» como vista avanzada |
| 2 | **Dos bandejas de avisos**: WhatsApp tiene pestañas y Notificaciones otras (bandeja, período, pagos, teléfonos) | `WhatsAppScreen` vs `NotificacionesScreen` | Fusionar: WhatsApp = Comprobantes · Conversaciones · Pagos · Ajustes; Notificaciones queda solo «Bandeja» + «Teléfonos» (o desaparece del menú esencial) |
| 3 | **Tres formas de notificar** (matriz, Sala de envío, WhatsApp) | `TaxComplianceMatrix`, `SalaDeEnvio`, `WhatsAppScreen` | Avisar por un solo camino (WhatsApp → Comprobantes); Sala de envío como «enviar a mano» secundario |
| 4 | **Tres lugares para marcar pagos** (Cobranza, WhatsApp, Notificaciones) | ídem | Un servicio `marcarPago()` con `estadoAlCobrar`; un solo botón |
| 5 | **«Notificado» con dos verdades**: `notifications` y `isNotifiedWhatsApp` | `notifications`, declarations | Fuente = `notifications`; la marca manual queda como nota |
| 6 | **Dos documentos de estado**: `sri_declaraciones` (fuente) y `declaration_history` (espejo) | base | Leer siempre la fuente; el espejo para compatibilidad |
| 7 | **Cobranza gigante** (5.069 líneas; cobro+facturación+recordatorios+anticipos) | `CobranzaScreen` | 3 pestañas internas: Por cobrar · Registrar pago · Historial/Facturación |
| 8 | **4 módulos de facturación** con nombres parecidos | Facturación SC / Facturadores / Cotizaciones / Caja Chica | Renombrar por tarea y aclarar en una línea cada uno |
| 9 | **Panel de WhatsApp saturado** (8+ tarjetas, plantillas, datos de pago, escucha) | `WhatsAppScreen` | Pestañas + Ajustes dentro |
| 10 | **Grupos de pago** (parejas/familias) no existe como concepto | `docs/PLAN_2026-12_SISTEMA.md` | Editor de grupos + pago en un clic (Fase 1 del plan) |

> Regla de oro: **una pantalla = una pregunta; una acción primaria por
> pantalla; un dato vive en un lugar y en otro se enlaza**.

---

## 6 · Mejoras transversales sugeridas (para crecer a 3.000)

1. **Un solo `estadoDelMes(cliente, periodo)`** → declarado · con PDF · avisado · pagado, usado en Hoy, Declaraciones, Cobranza y Ficha (hoy se calcula en cada pantalla).
2. **Un motor de pago** (`marcarPago`) + **grupos de pago** (Encalada, Walter-Rita…) para no marcar cuenta por cuenta.
3. **Plantillas A/B** de WhatsApp editables en un solo lugar (normal / comprobantes adicionales).
4. **Un componente de tarjeta, botón y progreso** (menos bordes/colores) — la limpieza visual que pide el informe.
5. **Cachear/lecturas justas** (ya iniciado: carga liviana, refresco 6 min) — la base está en 202/500 MB; no bajar guard.
6. **Aviso de «Negocio Popular > $20.000»** (función lista en `utils/regimenes.ts`: `debePasarAEmprendedor`).
7. **Extensión para la devolución de IVA** (hoy la extensión es solo SRI; el trámite de devolución va por el portal).
8. **Comprobantes de devolución** (subir facturas de compra por beneficiario) — campo `comprobantes` ya existe.
9. **Recordatorio automático** de trámite de devolución (3-6 meses) como las alertas de firmas.
10. **Documentar decisiones en `STATE.md`** (ya se hace) y no dejar el plan viejo contradiciendo al nuevo: **este documento manda para el «qué»**, `PLAN_2026-12_SISTEMA.md` para el plan detallado de limpieza.

---

## 7 · Dónde está documentado lo demás

- **Reglas y mapa corto**: `.agents/AGENTS.md` · historia: `.agents/HISTORIAL.md`
- **Plan de limpieza**: `docs/PLAN_2026-12_SISTEMA.md` · **informe menú a menú**: `docs/INFORME_MENU_A_MENU_2026-12.md`
- **Parte del día**: `STATE.md` (raíz del workspace)
- **Seguridad/anon**: `docs/CIERRE_ANON_AUDITORIA.md`, `docs/MIGRACION_CERRAR_ANON.sql`

---

## 8 · Decisiones recientes que condicionan lo que sigue

- **18-19-dic-2026**: Firmas quedó «super pro» (roles cliente/externo, origen, alertas, expediente, bitácora en nube, rediseño). No rehacer.
- **19-dic**: Egress (carga liviana + R2 + poda con constancia + limpieza auto), clasificación de regímenes central, menú Devolución IVA.
- **No** se pide clave del SRI para la devolución (solo cédula/RUC).
- **No** se añade tabla de renta RIMPE popular por ahora.
- **Baileys**: se mantiene (decisión del usuario) con red de seguridad; no migrar sin que lo pida.
