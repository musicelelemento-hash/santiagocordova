/**
 * Ficha extendida de firmas (.p12) — 18-dic-2026.
 *
 * La web guarda aquí lo que `clients` no tiene: quién vendió/refirió la firma
 * (contador), contacto, origen (¿la compró a nosotros, ya la tenía, otro
 * lado?), checklist de requisitos, expediente entregado, alertas de renovación
 * y la bitácora de trámites.
 *
 * Fuente de verdad: Supabase (`public.firmas_ficha`, ver database/firmas_ficha.sql).
 * Si Supabase no está disponible, cae a localStorage para no perder lo tecleado
 * de la sesión — igual que el buzón de sugerencias.
 */

import { supabase } from './supabase';

export type TipoOrigen = 'cliente' | 'externo_ruc' | 'externo_sin_ruc';
export type OrigenFirma = 'nosotros' | 'propia' | 'otro' | 'desconocido';

export interface RequisitosFirma {
    cedula?: boolean;
    reverso?: boolean;
    selfie?: boolean;
    ruc?: boolean;
    claveSRI?: boolean;
}

export interface ExpedienteFirma {
    entregado?: boolean;
    fecha?: string;
}

export interface EventoBitacora {
    cuando: string;
    /** compra | renovacion | entrega | aviso | requisito | nota */
    tipo: string;
    nota?: string;
}

export interface FirmaFicha {
    id?: string;
    /** clave lógica: `ruc:<ruc>` o `bk:<id>` */
    clave: string;
    ruc?: string;
    titular?: string;
    tipo_origen?: TipoOrigen;
    origen_firma?: OrigenFirma;
    origen_nota?: string;
    contador_nombre?: string;
    contador_ruc?: string;
    contacto_tel?: string;
    contacto_email?: string;
    requisitos?: RequisitosFirma;
    expediente?: ExpedienteFirma;
    alerta_whatsapp?: boolean;
    alerta_email?: boolean;
    alerta_dias?: number;
    ultimo_aviso?: string | null;
    bitacora?: EventoBitacora[];
    emisor?: string;
    caducidad?: string | null;
}

const TABLA = 'firmas_ficha';
const LOCAL_KEY = 'sc_firmas_ficha_local';

export const claveDeRuc = (ruc?: string) => `ruc:${(ruc || '').trim()}`;
export const claveDeBackup = (id: string) => `bk:${id}`;

const leerLocal = (): Record<string, FirmaFicha> => {
    try {
        const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}');
        return raw && typeof raw === 'object' ? raw : {};
    } catch { return {}; }
};

const guardarLocal = (clave: string, ficha: FirmaFicha) => {
    try {
        const all = leerLocal();
        all[clave] = ficha;
        localStorage.setItem(LOCAL_KEY, JSON.stringify(all));
    } catch { /* sin cuota */ }
};

/** Todas las fichas: intenta la nube; si falla, lee lo local. */
export async function listarFichas(): Promise<FirmaFicha[]> {
    try {
        const { data, error } = await supabase.from(TABLA).select('*');
        if (error) throw error;
        const deNube = (data || []) as FirmaFicha[];
        // fusionar con lo local que no esté en la nube (pendiente de subir)
        const locales = leerLocal();
        const porClave = new Map<string, FirmaFicha>();
        deNube.forEach(f => porClave.set(f.clave, f));
        Object.values(locales).forEach(f => { if (!porClave.has(f.clave)) porClave.set(f.clave, f); });
        return Array.from(porClave.values());
    } catch {
        return Object.values(leerLocal());
    }
}

/** Upsert por `clave` (la tabla tiene unique en clave). */
export async function guardarFicha(ficha: FirmaFicha): Promise<{ ok: boolean; enNube: boolean }> {
    const payload: Record<string, unknown> = {
        clave: ficha.clave,
        ruc: ficha.ruc || '',
        titular: ficha.titular || '',
        tipo_origen: ficha.tipo_origen || 'cliente',
        origen_firma: ficha.origen_firma || 'desconocido',
        origen_nota: ficha.origen_nota || null,
        contador_nombre: ficha.contador_nombre || null,
        contador_ruc: ficha.contador_ruc || null,
        contacto_tel: ficha.contacto_tel || null,
        contacto_email: ficha.contacto_email || null,
        requisitos: ficha.requisitos || {},
        expediente: ficha.expediente || {},
        alerta_whatsapp: !!ficha.alerta_whatsapp,
        alerta_email: !!ficha.alerta_email,
        alerta_dias: ficha.alerta_dias || 30,
        bitacora: ficha.bitacora || [],
        emisor: ficha.emisor || null,
        caducidad: ficha.caducidad || null,
        updated_at: new Date().toISOString(),
    };
    try {
        const { error } = await supabase.from(TABLA).upsert(payload, { onConflict: 'clave' });
        if (error) throw error;
        guardarLocal(ficha.clave, ficha);
        return { ok: true, enNube: true };
    } catch {
        guardarLocal(ficha.clave, ficha);
        return { ok: true, enNube: false };
    }
}

/** Agrega un evento a la bitácora de la ficha (nos traemos la actual y upsert). */
export async function agregarEvento(clave: string, tipo: string, nota?: string): Promise<FirmaFicha | null> {
    const fichas = await listarFichas();
    const actual = fichas.find(f => f.clave === clave) || { clave };
    const bitacora: EventoBitacora[] = [...(actual.bitacora || []), { cuando: new Date().toISOString(), tipo, nota }];
    const nueva: FirmaFicha = { ...actual, bitacora };
    await guardarFicha(nueva);
    return nueva;
}
