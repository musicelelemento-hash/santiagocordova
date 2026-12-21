/**
 * Grupos de pago (parejas / familias) — 20-dic-2026.
 *
 * Casos reales: Familia Encalada ($15/mes, 3 cuentas, un teléfono), Walter y
 * Rita ($10/mes, 2 cuentas). Una sola persona paga por varias cuentas; hoy hay
 * que marcar cuenta por cuenta y es fácil olvidarse.
 *
 * Se guarda como `grupos_pago` (db.get/set → nube `files` + local).
 * El modelo:
 *   { id, nombre, telefono, miembros: [ruc...], montoMensual, activo }
 *
 * Funciones:
 *   · listarGrupos() / guardarGrupos() / guardarGrupo() / borrarGrupo()
 *   · sugerirGruposPorTelefono(clientes): propone grupos por teléfono compartido
 *   · grupoDeCliente(grupos, ruc): a qué grupo pertenece
 *   · marcarPagoDeGrupo(clientes, grupo, periodo, fecha): marca
 *     `is_paid=true` + `estadoAlCobrar` en la declaración del período de cada
 *     miembro (misma regla que Cobranza: cobrar no es declarar).
 */

import { db } from './db';
import { estadoAlCobrar } from './complianceEngine';
import { DeclarationStatus, type Client } from '../types/client';

const CLAVE = 'grupos_pago';

export interface GrupoPago {
    id: string;
    nombre: string;
    telefono?: string;
    /** RUC o id de los integrantes */
    miembros: string[];
    /** monto fijo mensual del grupo (si no, se suma de los honorarios) */
    montoMensual?: number;
    activo: boolean;
    notas?: string;
}

let cache: GrupoPago[] | null = null;

export async function listarGrupos(): Promise<GrupoPago[]> {
    if (cache) return cache;
    try {
        const data = await db.get<GrupoPago[]>(CLAVE);
        cache = Array.isArray(data) ? data : [];
    } catch { cache = []; }
    return cache;
}

export async function guardarGrupos(grupos: GrupoPago[]): Promise<void> {
    cache = grupos;
    try { await db.set(CLAVE, grupos); } catch { /* queda en local */ }
}

export async function guardarGrupo(g: GrupoPago): Promise<GrupoPago[]> {
    const actuales = await listarGrupos();
    const i = actuales.findIndex(x => x.id === g.id);
    const nueva = i >= 0 ? actuales.map(x => x.id === g.id ? g : x) : [...actuales, g];
    await guardarGrupos(nueva);
    return nueva;
}

export async function borrarGrupo(id: string): Promise<GrupoPago[]> {
    const actuales = (await listarGrupos()).filter(g => g.id !== id);
    await guardarGrupos(actuales);
    return actuales;
}

/** Propone grupos por teléfono compartido (sugerencia, no guarda). */
export function sugerirGruposPorTelefono(clientes: Client[]): Array<{ telefono: string; miembros: string[]; nombres: string[] }> {
    const porTel = new Map<string, string[]>();
    for (const c of clientes || []) {
        if (!c || c.isDeleted || !c.isActive) continue;
        for (const p of (c.phones || [])) {
            const tel = (typeof p === 'string' ? p : (p as any)?.number || '').replace(/\D/g, '');
            if (tel.length < 7) continue;
            const arr = porTel.get(tel) || [];
            if (!arr.includes(c.ruc)) arr.push(c.ruc);
            porTel.set(tel, arr);
        }
    }
    const salida: Array<{ telefono: string; miembros: string[]; nombres: string[] }> = [];
    porTel.forEach((miembros, telefono) => {
        if (miembros.length >= 2) {
            salida.push({
                telefono,
                miembros,
                nombres: miembros.map(r => (clientes.find(c => c.ruc === r)?.name) || r),
            });
        }
    });
    return salida;
}

/** El grupo al que pertenece un cliente (por RUC). */
export function grupoDeCliente(grupos: GrupoPago[], ruc: string): GrupoPago | undefined {
    return grupos.find(g => g.activo && g.miembros.includes(ruc));
}

/**
 * Marca pagado un período para TODOS los miembros del grupo, en un solo paso.
 * Devuelve los clientes actualizados (lista nueva) — el que llama debe guardarlos.
 */
export function marcarPagoDeGrupo(
    clientes: Client[],
    grupo: GrupoPago,
    periodo: string,
    fecha = new Date().toISOString(),
    monto?: number,
    transactionId?: string,
): Client[] {
    const miembros = new Set(grupo.miembros);
    return clientes.map(c => {
        if (!c || c.isDeleted || !miembros.has(c.ruc)) return c;
        const decls = [...(c.declarations || [])];
        const idx = decls.findIndex(d => d && String(d.period).toUpperCase() === String(periodo).toUpperCase());
        const existing = idx >= 0 ? decls[idx] : undefined;
        // Cobrar NO es declarar: el estado sale de estadoAlCobrar(existing)
        const entry: any = {
            ...(existing || {}),
            period: periodo,
            status: estadoAlCobrar(existing),
            is_paid: true,
            paidAt: fecha,
            transactionId: transactionId || `GRUPO-${grupo.id}-${fecha.slice(0, 10)}`,
            ...(monto !== undefined ? { amount: monto } : {}),
            updatedAt: fecha,
        };
        if (idx >= 0) decls[idx] = entry; else decls.push(entry);
        return { ...c, declarations: decls, updatedAt: fecha };
    });
}

/** Suma del honorario mensual de los miembros (para mostrar "$15 entre 3"). */
export function montoGrupo(grupo: GrupoPago): number {
    return grupo.montoMensual ?? 0;
}
