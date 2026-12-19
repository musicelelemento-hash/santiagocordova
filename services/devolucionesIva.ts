/**
 * Devolución de IVA — tercera edad y personas con discapacidad (19-dic-2026).
 *
 * Los beneficiarios llegan cada 3 a 6 meses a hacer el trámite. Se registran
 * con cédula/RUC (NO se pide la clave del SRI) y se controla:
 *   · tipo: adulto_mayor | discapacidad
 *   · fecha del último trámite y del próximo (sugerido +6 meses)
 *   · estado del trámite (pendiente / en_proceso / completado / rechazado)
 *   · comprobantes (fotos/PDF de las facturas de compras)
 *   · historial de trámites
 *
 * Fuente de verdad: Supabase `public.devoluciones_iva` (ver database/devoluciones_iva.sql).
 * Fallback local (localStorage) si la nube no está disponible.
 */

import { supabase } from './supabase';

export type TipoBeneficiario = 'adulto_mayor' | 'discapacidad';
export type EstadoTramite = 'pendiente' | 'en_proceso' | 'completado' | 'rechazado';
export type EstadoBeneficiario = 'activo' | 'inactivo';

export interface ComprobanteDevolucion {
    id?: string;
    nombre?: string;
    url?: string;
    contenido?: string;
    subidoEl?: string;
}

export interface EventoHistorial {
    cuando: string;
    tipo: string;
    nota?: string;
}

export interface BeneficiarioDevolucion {
    id?: string;
    documento: string;             // cédula o RUC
    nombre: string;
    tipo: TipoBeneficiario;
    porcentaje_discapacidad?: number;
    telefono?: string;
    email?: string;
    estado: EstadoBeneficiario;
    ultimo_tramite?: string | null;   // YYYY-MM-DD
    proximo_tramite?: string | null;  // YYYY-MM-DD
    estado_tramite: EstadoTramite;
    monto_ultimo?: number | null;
    comprobantes?: ComprobanteDevolucion[];
    notas?: string;
    historial?: EventoHistorial[];
    created_at?: string;
    updated_at?: string;
}

const TABLA = 'devoluciones_iva';
const LOCAL_KEY = 'sc_devoluciones_iva_local';

const leerLocal = (): BeneficiarioDevolucion[] => {
    try {
        const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) || '[]');
        return Array.isArray(raw) ? raw : [];
    } catch { return []; }
};
const guardarLocal = (lista: BeneficiarioDevolucion[]) => {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify(lista)); } catch { /* sin cuota */ }
};

export async function listarBeneficiarios(): Promise<BeneficiarioDevolucion[]> {
    try {
        const { data, error } = await supabase.from(TABLA).select('*').order('proximo_tramite', { ascending: true, nullsFirst: false });
        if (error) throw error;
        return (data || []) as BeneficiarioDevolucion[];
    } catch {
        return leerLocal();
    }
}

export async function guardarBeneficiario(b: BeneficiarioDevolucion): Promise<{ ok: boolean; enNube: boolean }> {
    const payload: Record<string, unknown> = {
        documento: b.documento.trim(),
        nombre: b.nombre.trim(),
        tipo: b.tipo,
        porcentaje_discapacidad: b.porcentaje_discapacidad ?? null,
        telefono: b.telefono || null,
        email: b.email || null,
        estado: b.estado || 'activo',
        ultimo_tramite: b.ultimo_tramite || null,
        proximo_tramite: b.proximo_tramite || null,
        estado_tramite: b.estado_tramite || 'pendiente',
        monto_ultimo: b.monto_ultimo ?? null,
        comprobantes: b.comprobantes || [],
        notas: b.notas || null,
        historial: b.historial || [],
        updated_at: new Date().toISOString(),
    };
    try {
        let res;
        if (b.id) {
            res = await supabase.from(TABLA).update(payload).eq('id', b.id).select().single();
        } else {
            res = await supabase.from(TABLA).insert(payload).select().single();
        }
        if (res.error) throw res.error;
        const lista = leerLocal().filter(x => x.id !== (res.data as any)?.id && x.documento !== b.documento);
        lista.push(res.data as BeneficiarioDevolucion);
        guardarLocal(lista);
        return { ok: true, enNube: true };
    } catch {
        const local = leerLocal();
        const idx = b.id ? local.findIndex(x => x.id === b.id) : local.findIndex(x => x.documento === b.documento);
        const conId = b.id ? b : { ...b, id: `local-${b.documento}` };
        if (idx >= 0) local[idx] = conId; else local.push(conId);
        guardarLocal(local);
        return { ok: true, enNube: false };
    }
}

export async function borrarBeneficiario(id: string): Promise<boolean> {
    try {
        const { error } = await supabase.from(TABLA).delete().eq('id', id);
        if (error) throw error;
    } catch { /* sigue local */ }
    guardarLocal(leerLocal().filter(x => x.id !== id));
    return true;
}

/** Suma N meses a una fecha YYYY-MM-DD (para el próximo trámite). */
export function sumarMeses(fecha: string | null | undefined, meses = 6): string | null {
    if (!fecha) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(fecha);
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1 + meses, Number(m[3]));
    const y = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${y}-${mm}-${dd}`;
}

/** Días que faltan para el próximo trámite (negativo = vencido). */
export function diasParaTramite(proximo?: string | null, ahora: Date = new Date()): number | null {
    if (!proximo) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(proximo);
    if (!m) return null;
    const tramo = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const hoy = Date.UTC(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
    return Math.round((tramo - hoy) / 86400000);
}

/**
 * Marca un trámite como hecho: guarda fecha, monto y mueve el próximo
 * (por defecto +6 meses). Deja un evento en el historial.
 */
export function registrarTramite(b: BeneficiarioDevolucion, fecha: string, monto?: number, nota?: string, mesesSiguiente = 6): BeneficiarioDevolucion {
    const proximo = sumarMeses(fecha, mesesSiguiente);
    return {
        ...b,
        ultimo_tramite: fecha,
        proximo_tramite: proximo,
        estado_tramite: 'completado',
        monto_ultimo: monto ?? b.monto_ultimo,
        historial: [...(b.historial || []), { cuando: new Date().toISOString(), tipo: 'tramite', nota: nota || `Trámite registrado ${fecha}` }],
    };
}
