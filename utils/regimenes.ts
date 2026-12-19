/**
 * Clasificación central de los regímenes tributarios de Ecuador (19-dic-2026).
 *
 * Tres regímenes (sin contar a las compañías, que van como General con más
 * obligaciones):
 *   · RIMPE Negocio Popular  → declara 1 vez al año (Renta anual). Si supera
 *     los USD 20.000 al año, el SRI lo pasa a RIMPE Emprendedor.
 *   · RIMPE Emprendedor      → IVA semestral + Renta anual (otro cálculo).
 *   · Régimen General        → IVA mensual si grava IVA (o semestral si no
 *     grava, según actividad); Renta anual.
 *
 * Este módulo centraliza:
 *   - la etiqueta corta y larga de cada régimen,
 *   - el color/tono para las etiquetas en la UI,
 *   - la frecuencia esperada de IVA,
 *   - si lleva Renta anual,
 *   - la detección tolerante del régimen desde texto (para datos viejos).
 */

import { TaxRegime } from '../types/client';

export type RegimenKey = 'popular' | 'emprendedor' | 'general';

export interface RegimenInfo {
    key: RegimenKey;
    /** etiqueta corta para chips: «Popular», «Emprendedor», «General» */
    corta: string;
    /** etiqueta completa: «RIMPE Negocio Popular», etc. */
    larga: string;
    /** valor del enum (para selectores) */
    valor: TaxRegime;
    /** frecuencias de IVA esperadas ('Ninguno' = no declara IVA) */
    iva: 'Mensual' | 'Semestral' | 'Ninguno';
    /** ¿lleva declaración de Renta anual? */
    renta: boolean;
    /** explica en una línea qué declara */
    descripcion: string;
    /** clases Tailwind para chip en claro/oscuro (texto + borde + fondo) */
    chip: string;
    /** color hex para gráficos */
    color: string;
}

export const REGIMENES: Record<RegimenKey, RegimenInfo> = {
    popular: {
        key: 'popular',
        corta: 'Popular',
        larga: 'RIMPE Negocio Popular',
        valor: TaxRegime.RimpeNegocioPopular,
        iva: 'Ninguno',
        renta: true,
        descripcion: 'Declara 1 vez al año (Renta). Si pasa de USD 20.000 al año pasa a Emprendedor.',
        chip: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
        color: '#C9A96E',
    },
    emprendedor: {
        key: 'emprendedor',
        corta: 'Emprendedor',
        larga: 'RIMPE Emprendedor',
        valor: TaxRegime.RimpeEmprendedor,
        iva: 'Semestral',
        renta: true,
        descripcion: 'Declara IVA semestral (S1 en julio, S2 en enero) y Renta anual.',
        chip: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
        color: '#04B17B',
    },
    general: {
        key: 'general',
        corta: 'General',
        larga: 'Régimen General',
        valor: TaxRegime.General,
        iva: 'Mensual',
        renta: true,
        descripcion: 'Declara IVA mensual (o semestral si no grava IVA, según actividad) y Renta anual.',
        chip: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
        color: '#2B6AFF',
    },
};

/**
 * Detecta el régimen de un cliente (tolerante a datos viejos: enum, texto
 * «RIMPE - EMPRENDEDOR», «POPULAR», etc.).
 */
export function regimenDelCliente(client: { regime?: unknown } | null | undefined): RegimenInfo {
    const raw = String((client as any)?.regime || '').toUpperCase();
    if (raw.includes('POPULAR')) return REGIMENES.popular;
    if (raw.includes('EMPRENDEDOR') || raw.includes('RIMPE')) {
        // «RIMPE» a secas u «EMP» se trata como Emprendedor (el RIMPE general
        // antiguo que siguió declarando semestral).
        if (raw.includes('POPULAR')) return REGIMENES.popular;
        if (raw.includes('EMPRENDEDOR') || raw === 'RIMPE') return REGIMENES.emprendedor;
    }
    return REGIMENES.general;
}

/** Etiqueta corta a partir de un valor de régimen (texto o enum). */
export function etiquetaRegimenCorta(regime?: unknown): string {
    return regimenDelCliente({ regime }).corta;
}

/** Etiqueta larga a partir de un valor de régimen. */
export function etiquetaRegimenLarga(regime?: unknown): string {
    return regimenDelCliente({ regime }).larga;
}

/** ¿El cliente tiene IVA que declarar? (todos menos Popular). */
export function tieneIva(client: { regime?: unknown; taxProfile?: { ivaFrequency?: string } } | null | undefined): boolean {
    const info = regimenDelCliente(client);
    if (info.key === 'popular') return false;
    if (client?.taxProfile?.ivaFrequency === 'Ninguno') return false;
    return true;
}

/** Frecuencia de IVA esperada del cliente (respeta taxProfile.ivaFrequency si está). */
export function frecuenciaIva(client: { regime?: unknown; taxProfile?: { ivaFrequency?: string } } | null | undefined): 'Mensual' | 'Semestral' | 'Ninguno' {
    const override = client?.taxProfile?.ivaFrequency as 'Mensual' | 'Semestral' | 'Ninguno' | undefined;
    if (override) return override;
    return regimenDelCliente(client).iva;
}

/** ¿El cliente supera el tope de USD 20.000 de Negocio Popular y debería subir? */
export function debePasarAEmprendedor(client: { regime?: unknown }, ingresosAnuales: number): boolean {
    return regimenDelCliente(client).key === 'popular' && ingresosAnuales > 20000;
}

/**
 * ¿Es una COMPAÑÍA? (las compañías no son un régimen aparte: van como
 * Régimen General pero con más obligaciones — SCVS, NIIF, etc.). Se detecta
 * por el perfil de compañía (`company`) o por la 3ª cifra del RUC (9 = sociedad).
 */
export function esCompania(client: { company?: unknown; ruc?: string } | null | undefined): boolean {
    if (!client) return false;
    if (client.company) return true;
    const ruc = String(client.ruc || '').replace(/\D/g, '');
    return ruc.length >= 3 && ruc.charAt(2) === '9';
}
