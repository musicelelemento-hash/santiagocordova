-- ============================================================================
-- Devolución de IVA (tercera edad y personas con discapacidad) — 19-dic-2026
-- ============================================================================
-- Menú propio para los beneficiarios de la devolución del IVA que llegan
-- cada 3-6 meses. NO se pide la clave del SRI: se registran con cédula/RUC
-- y datos del trámite. Complementa `clients` (pueden o no ser clientes).
--
-- Ejecutar UNA vez en Supabase → SQL Editor.
-- ============================================================================

create table if not exists public.devoluciones_iva (
    id              uuid primary key default gen_random_uuid(),
    documento       text not null,                 -- cédula (10) o RUC (13)
    nombre          text not null default '',
    tipo            text not null default 'adulto_mayor'
                    check (tipo in ('adulto_mayor', 'discapacidad')),
    porcentaje_discapacidad integer,               -- 0-100 (solo discapacidad)
    telefono        text,
    email           text,
    -- ciclo del trámite
    estado          text not null default 'activo'
                    check (estado in ('activo', 'inactivo')),
    ultimo_tramite  date,                          -- fecha del último trámite hecho
    proximo_tramite date,                          -- fecha sugerida para el siguiente
    estado_tramite  text not null default 'pendiente'
                    check (estado_tramite in ('pendiente', 'en_proceso', 'completado', 'rechazado')),
    monto_ultimo    numeric(10, 2),                -- valor devuelto/estimado
    -- comprobantes subidos (fotos/PDF de facturas de compras)
    comprobantes    jsonb not null default '[]'::jsonb,
    notas           text,
    historial       jsonb not null default '[]'::jsonb,
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now()
);

create index if not exists devoluciones_iva_doc_idx on public.devoluciones_iva (documento);
create index if not exists devoluciones_iva_prox_idx on public.devoluciones_iva (proximo_tramite);

alter table public.devoluciones_iva enable row level security;

drop policy if exists "devoluciones_iva_all_anon" on public.devoluciones_iva;
create policy "devoluciones_iva_all_anon" on public.devoluciones_iva
    for all to anon using (true) with check (true);

drop policy if exists "devoluciones_iva_all_authenticated" on public.devoluciones_iva;
create policy "devoluciones_iva_all_authenticated" on public.devoluciones_iva
    for all to authenticated using (true) with check (true);
