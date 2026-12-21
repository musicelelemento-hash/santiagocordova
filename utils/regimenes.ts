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

/**
 * 21-dic-2026 · Pase a IVA mensual: un RIMPE Emprendedor semestral puede tener
 * en el portal del SRI la fecha desde la que declara **mensual** (ej. 13/08/2027).
 * Devuelve si ya llegó y en cuántos días; si no hay fecha → `null`.
 */
export interface CambioAMensual {
    desde: string;          // YYYY-MM-DD
    activo: boolean;        // ya llegó la fecha → hoy es mensual
    dias: number;           // días hasta la fecha (negativo = ya pasó)
}

export function cambioAMensual(
    client: { taxProfile?: { ivaCambioMensualDesde?: string | null } } | null | undefined,
    ahora: Date = new Date(),
): CambioAMensual | null {
    const desde = String(client?.taxProfile?.ivaCambioMensualDesde || '').trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(desde);
    if (!m) return null;
    const cambio = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const hoy = Date.UTC(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
    const dias = Math.round((cambio - hoy) / 86400000);
    return { desde, activo: dias <= 0, dias };
}

/** Frecuencia efectiva de IVA *según la fecha* (media en cuenta el pase a mensual). */
export function frecuenciaIvaEfectiva(
    client: { regime?: unknown; taxProfile?: { ivaFrequency?: string; ivaCambioMensualDesde?: string | null } } | null | undefined,
    ahora: Date = new Date(),
): 'Mensual' | 'Semestral' | 'Ninguno' {
    const c = cambioAMensual(client, ahora);
    if (c?.activo) return 'Mensual';
    return frecuenciaIva(client);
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

/** Catálogo de obligaciones que puede tener un cliente (20-dic-2026). */
export type ObligacionKey = 'IVA_MENSUAL' | 'IVA_SEMESTRAL' | 'RENTA' | 'ICE' | 'ANEXO_ICE' | 'ANEXO_PVP' | 'ANEXO_GASTOS' | 'DEVOLUCION_IVA' | 'ATS' | 'SCVS' | 'EEFF';

export interface ObligacionInfo {
    key: ObligacionKey;
    label: string;
    /** cómo se llama la frecuencia o período */
    periodo: string;
    /** por qué le toca (régimen o extra activado) */
    motivo: string;
}

export interface TaxProfileLite {
    ivaFrequency?: string;
    /** 21-dic-2026 · Fecha (YYYY-MM-DD) en que pasa a IVA mensual. */
    ivaCambioMensualDesde?: string;
    requiresAnnualRenta?: boolean;
    requiresIce?: boolean;
    requiresAnexoPvp?: boolean;
    requiresAnexosGastos?: boolean;
    hasActiveDevolucionIva?: boolean;
    hasActiveElderlyDevolucionIva?: boolean;
}

export interface ClienteParaObligaciones {
    regime?: unknown;
    ruc?: string;
    company?: unknown;
    taxProfile?: TaxProfileLite;
    requiresDeclarations?: boolean;
    clientType?: string;
}

/**
 * 20-dic-2026 · Qué obligaciones le tocan a un cliente **según su régimen**
 * (la pregunta que el usuario quiere resolver de un vistazo).
 *
 * Base por régimen (si el cliente declara):
 *   · RIMPE Negocio Popular → Renta Anual (no declara IVA)
 *   · RIMPE Emprendedor     → IVA Semestral + Renta Anual
 *   · Régimen General       → IVA Mensual (o Semestral si su ivaFrequency lo dice) + Renta Anual
 * Extras que se suman si están activos en su taxProfile: ICE (+anexo),
 * Anexo PVP, Anexo de Gastos Personales, Devolución de IVA, ATS (si es sociedad),
 * el paquete de compañía (SCVS + EEFF).
 *
 * No inventa: si el cliente NO declara (solo_plan / requiresDeclarations false),
 * devuelve sólo lo que tenga explícitamente activo.
 */
export function obligacionesSegunRegimen(client: ClienteParaObligaciones | null | undefined): ObligacionInfo[] {
    if (!client) return [];
    const out: ObligacionInfo[] = [];
    const declara = client.requiresDeclarations !== false && client.clientType !== 'solo_plan';
    const info = regimenDelCliente({ regime: client.regime });
    const tp = client.taxProfile || {};

    if (declara) {
        if (info.key === 'popular') {
            out.push({ key: 'RENTA', label: 'Renta anual', periodo: 'Anual (1 vez al año)', motivo: 'RIMPE Negocio Popular: solo Renta anual (no declara IVA).' });
        } else if (info.key === 'emprendedor') {
            // 21-dic-2026 · Si tiene fecha de pase a mensual: hasta la fecha es
            // semestral; desde la fecha pasa a IVA mensual automáticamente.
            const cambio = cambioAMensual({ taxProfile: tp });
            if (cambio?.activo) {
                out.push({ key: 'IVA_MENSUAL', label: 'IVA mensual', periodo: 'Cada mes', motivo: `RIMPE Emprendedor: pasó a IVA mensual el ${cambio.desde} (fecha del portal SRI).` });
            } else {
                out.push({ key: 'IVA_SEMESTRAL', label: 'IVA semestral', periodo: 'S1 (jul) · S2 (ene)', motivo: cambio ? `RIMPE Emprendedor: IVA semestral; pasa a mensual el ${cambio.desde}.` : 'RIMPE Emprendedor: IVA cada semestre.' });
            }
            out.push({ key: 'RENTA', label: 'Renta anual', periodo: 'Anual', motivo: 'RIMPE Emprendedor: Renta anual (cálculo propio).' });
        } else {
            const semestral = tp.ivaFrequency === 'Semestral';
            out.push(semestral
                ? { key: 'IVA_SEMESTRAL', label: 'IVA semestral', periodo: 'S1 (jul) · S2 (ene)', motivo: 'Régimen General sin IVA mensual: IVA semestral.' }
                : { key: 'IVA_MENSUAL', label: 'IVA mensual', periodo: 'Cada mes', motivo: 'Régimen General: IVA mensual (o semestral si no grava según actividad).' });
            out.push({ key: 'RENTA', label: 'Renta anual', periodo: 'Anual', motivo: 'Régimen General: Renta anual.' });
        }
    }

    // Extras (si están activos en el taxProfile)
    if (tp.requiresIce) {
        out.push({ key: 'ICE', label: 'ICE mensual', periodo: 'Mensual', motivo: 'El cliente tiene ICE activado.' });
        out.push({ key: 'ANEXO_ICE', label: 'Anexo ICE', periodo: 'Mensual', motivo: 'Anexo del ICE.' });
    }
    if (tp.requiresAnexoPvp) out.push({ key: 'ANEXO_PVP', label: 'Anexo PVP', periodo: 'Anual (enero)', motivo: 'Anexo PVP activado.' });
    if (tp.requiresAnexosGastos) out.push({ key: 'ANEXO_GASTOS', label: 'Anexo de gastos personales', periodo: 'Anual (febrero)', motivo: 'Gastos personales activado.' });
    if (tp.hasActiveDevolucionIva || tp.hasActiveElderlyDevolucionIva) {
        out.push({ key: 'DEVOLUCION_IVA', label: 'Devolución de IVA', periodo: 'Mensual (según caso)', motivo: 'Tiene devolución de IVA activada.' });
    }
    if (esCompania(client)) {
        out.push({ key: 'ATS', label: 'ATS', periodo: 'Mensual', motivo: 'Es compañía: Anexo Transaccional.' });
        out.push({ key: 'SCVS', label: 'Obligaciones SCVS', periodo: 'Anual', motivo: 'Compañía: Superintendencia de Compañías.' });
        out.push({ key: 'EEFF', label: 'Estados financieros (NIIF)', periodo: 'Anual', motivo: 'Compañía: estados financieros.' });
    }

    return out;
}

/** Resumen corto para chips: «IVA semestral · Renta anual · ATS…» */
export function resumenObligaciones(client: ClienteParaObligaciones | null | undefined): string {
    const obs = obligacionesSegunRegimen(client);
    if (obs.length === 0) return 'Sin obligaciones declaradas';
    return obs.map(o => o.label).join(' · ');
}

/**
 * 21-dic-2026 · Estimación de ventas anuales para un cliente (a partir de las
 * cifras que quedan en `proof_file.metadata` de sus declaraciones: ventas15 +
 * ventas0 = ventas con y sin IVA del período). Sirve para avisar cuando un
 * RIMPE Negocio Popular **supera los USD 20.000** al año (el SRI lo pasa a
 * RIMPE Emprendedor). Si no hay cifras, devuelve 0 (no se avisa).
 */
export interface DeclaracionConCifras {
    period?: string;
    type?: string;
    proof_file?: { metadata?: { ventas15?: number; ventas0?: number; [k: string]: unknown } } | null;
}

export function ventasAnualesEstimadas(client: { declarations?: DeclaracionConCifras[] } | null | undefined, anio?: number): number {
    const y = anio ?? new Date().getFullYear();
    let total = 0;
    for (const d of client?.declarations || []) {
        const per = String(d?.period || '');
        if (!per.startsWith(String(y))) continue;
        // Solo declaraciones de IVA (mensuales); la Renta anual viene aparte.
        const tipo = String(d?.type || '').toUpperCase();
        if (tipo && tipo !== 'IVA') continue;
        const meta = d?.proof_file?.metadata || {};
        const v15 = Number(meta.ventas15 ?? 0) || 0;
        const v0 = Number(meta.ventas0 ?? 0) || 0;
        total += v15 + v0;
    }
    return Math.round(total * 100) / 100;
}

/** Aviso: un Negocio Popular superó el tope de USD 20.000 en el año. */
export function avisoPopularSupera20k(client: { regime?: unknown; declarations?: DeclaracionConCifras[] } | null | undefined, anio?: number): { supera: boolean; ventas: number; mensaje: string } {
    const ventas = ventasAnualesEstimadas(client, anio);
    const supera = debePasarAEmprendedor(client || {}, ventas);
    return {
        supera,
        ventas,
        mensaje: supera
            ? `RIMPE Negocio Popular superó USD 20.000 en ventas ($${ventas.toLocaleString('es-EC')}): el SRI lo pasa a RIMPE Emprendedor (IVA semestral + Renta).`
            : '',
    };
}
