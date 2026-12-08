-- ============================================================================
-- Notificaciones: estados aceptados por la tabla.
-- Correr UNA vez en el editor SQL de Supabase (Dashboard -> SQL Editor).
-- Es ADITIVO: no borra filas ni toca datos existentes.
-- ============================================================================
--
-- Situación verificada el 08-dic-2026: la tabla `notifications` sólo aceptaba
--   pendiente · programado · enviado · fallido · cancelado
-- y la extensión (01_utilidades_y_pdf.js) y screens/WhatsAppScreen.tsx intentaban
-- usar 'por_aprobar' => HTTP 400 con código 23514
-- ("new row ... violates check constraint notifications_estado_check").
--
-- Por eso NADA quedaba en la cola. El arreglo del 08-dic-2026 NO depende de
-- este archivo: el bot encola con
--   - 'pendiente'                         cuando autoEnviarDesdeExtension = true
--   - 'programado' + metadata.pendienteAprobacion = true
--                                         cuando hay que aprobar a mano
-- así que la cola funciona con el CHECK actual.
--
-- Correr este archivo SÓLO si además se quiere aceptar literalmente el estado
-- 'por_aprobar' (pantallas/extensiones viejas). Después de correrlo, la fila
-- 'por_aprobar' queda permitida pero el despachador del bot NO la toma: hay que
-- aprobarla desde la web (la pasa a 'pendiente'), igual que 'programado'.

alter table public.notifications
  drop constraint if exists notifications_estado_check;

alter table public.notifications
  add constraint notifications_estado_check
  check (estado in ('pendiente', 'programado', 'enviado', 'fallido', 'cancelado', 'por_aprobar'));

-- ============================================================================
-- Lo que este archivo NO hace, a propósito
-- ============================================================================
-- 1) NO da permiso a `anon`. La llave anónima viaja en el bundle de la
--    extensión: si `anon` pudiera insertar en `notifications`, cualquiera con
--    esa llave podría encolar mensajes que salen desde el WhatsApp del estudio.
--    El encolado lo hace el bot con la service key, leyendo
--    `clients.declaration_history` (reconciliador con marca de agua).
--
-- 2) NO crea `clients.is_notified_whatsapp` ni `notified_whatsapp_at`. Hoy la
--    pantalla de Notificaciones deriva "avisado" de `notifications`
--    (canal + estado 'enviado' + enviada_en), no de la ficha. Si se quieren
--    esas columnas para otras pantallas, descomentar:
--
--    alter table public.clients
--      add column if not exists is_notified_whatsapp boolean not null default false;
--    alter table public.clients
--      add column if not exists notified_whatsapp_at timestamptz;
