-- ============================================================================
-- Ficha extendida de firmas electrónicas (.p12) — 18-dic-2026
-- ============================================================================
-- Complementa (NO reemplaza) los campos de `clients`:
--   · `signatureFile`, `electronicSignaturePassword`, `signatureExpirationDate`,
--     `signatureProvider` siguen en `clients` para los clientes del directorio.
--   · Las firmas EXTERNAS (de otros contadores, facturadores, ventas sueltas)
--     viven en esta tabla `firmas_ficha`, porque no son clientes que declaramos
--     y no deben mezclarse con `clients`.
--
-- Guarda:
--   · quién vendió/refirió la firma (contador), con su contacto (teléfono/email)
--   · origen de la firma (¿comprada a nosotros, ya la tenía, otro lado?)
--   · checklist de requisitos (cédula, selfie, RUC) y expediente entregado
--   · alertas de renovación: automáticas (WhatsApp/email) o manuales
--   · bitácora de trámites (compra/renovación/entrega/aviso) en `metadata`
--
-- Ejecutar UNA vez en Supabase → SQL Editor. No borra nada.
-- ============================================================================

create table if not exists public.firmas_ficha (
    id              uuid primary key default gen_random_uuid(),
    -- clave lógica: 'ruc:<13d>' para clientes/ruc, 'bk:<id_local>' para respaldo
    clave           text not null unique,
    ruc             text not null default '',
    titular         text not null default '',
    tipo_origen     text not null default 'cliente'      -- cliente | externo_ruc | externo_sin_ruc
                    check (tipo_origen in ('cliente', 'externo_ruc', 'externo_sin_ruc')),
    origen_firma    text not null default 'desconocido'  -- nosotros | propia | otro
                    check (origen_firma in ('nosotros', 'propia', 'otro', 'desconocido')),
    origen_nota     text,
    -- Contador que la refirió / con quien se coordina (ej. Raúl Rubio)
    contador_nombre text,
    contador_ruc    text,
    contacto_tel    text,
    contacto_email  text,
    -- Requisitos y expediente
    requisitos      jsonb not null default '{}'::jsonb,  -- { cedula, reverso, selfie, ruc, claveSRI }
    expediente      jsonb not null default '{}'::jsonb,  -- { entregado, fecha, archivoUrl }
    -- Alertas de renovación
    alerta_whatsapp boolean not null default false,      -- automática (o manual)
    alerta_email    boolean not null default false,
    alerta_dias     integer not null default 30,
    ultimo_aviso    timestamptz,
    -- Bitácora de la firma (array de eventos { cuando, tipo, nota })
    bitacora        jsonb not null default '[]'::jsonb,
    -- Emisor del certificado y caducidad (duplicado cómodo para listar)
    emisor          text,
    caducidad       date,
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now()
);

create index if not exists firmas_ficha_ruc_idx on public.firmas_ficha (ruc);
create index if not exists firmas_ficha_tipo_idx on public.firmas_ficha (tipo_origen);

alter table public.firmas_ficha enable row level security;

-- Son datos de trabajo del contador (no secretos de clientes: la clave .p12
-- se sigue guardando en clients/ bóveda). Se abre a la sesión autenticada y
-- también a anon por la misma razón que `suggestions` mientras la web no tenga
-- sesión de Supabase en todas las pantallas. Si se cierra anon, hay que pasar
-- la pantalla a `scBearer` (ver docs/CIERRE_ANON_AUDITORIA.md).
drop policy if exists "firmas_ficha_all_anon" on public.firmas_ficha;
create policy "firmas_ficha_all_anon" on public.firmas_ficha
    for all to anon using (true) with check (true);

drop policy if exists "firmas_ficha_all_authenticated" on public.firmas_ficha;
create policy "firmas_ficha_all_authenticated" on public.firmas_ficha
    for all to authenticated using (true) with check (true);
