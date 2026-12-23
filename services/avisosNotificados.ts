/**
 * «Notificado» con UNA sola verdad — 23-dic-2026.
 *
 * Antes había dos: la marca manual `isNotifiedWhatsApp` (en la declaración del
 * cliente) y la tabla `notifications` (lo que de verdad salió). El informe de
 * limpieza pide unificar en `notifications`: esta tabla es la fuente de verdad
 * de «ya se avisó».
 *
 * Cómo se usa (sin volver a hacer consultas en cada pantalla):
 *   · Al montar la pantalla que calcula estados (matriz, Hoy, ficha, WhatsApp)
 *     se llama `refrescarAvisosNotificados()` (una sola consulta ligera).
 *   · `estaAvisadoEnNotificaciones(ruc, periodo)` lee el resultado en memoria
 *     (síncrono) → `estadoDelMes` lo consulta.
 *   · Si la tabla aún no se cargó o falla, devuelve `false` y el sistema cae a
 *     la marca antigua (comportamiento previo; nunca rompe).
 */

import { supabase } from './supabase';

/** Clave `ruc|periodo` (periodo sin sufijos tipo `2026-11:ICE`). */
export function claveAviso(ruc: string, periodo: string): string {
    return `${String(ruc || '').replace(/\D/g, '')}|${String(periodo || '').split(':')[0].trim()}`;
}

let avisados = new Set<string>();
let cargadoEn = 0;
let cargando: Promise<void> | null = null;
const TTL_MS = 2 * 60 * 1000;

/** Lee de `notifications` las declaraciones de WhatsApp ya enviadas. */
export async function refrescarAvisosNotificados(forzar = false): Promise<void> {
    if (!forzar && Date.now() - cargadoEn < TTL_MS && avisados.size >= 0 && cargadoEn > 0) return;
    if (cargando) return cargando;
    cargando = (async () => {
        try {
            // Solo columnas mínimas; últimos 12 meses de avisos de declaración.
            const desde = new Date(Date.now() - 365 * 24 * 3600 * 1000).toISOString();
            const { data, error } = await supabase
                .from('notifications')
                .select('ruc,periodo,estado,canal,tipo')
                .eq('canal', 'whatsapp')
                .eq('tipo', 'declaracion')
                .eq('estado', 'enviado')
                .gte('created_at', desde)
                .limit(2000);
            if (error) throw error;
            const set = new Set<string>();
            for (const n of (data || []) as Array<{ ruc?: string; periodo?: string }>) {
                if (n.ruc && n.periodo) set.add(claveAviso(n.ruc, n.periodo));
            }
            avisados = set;
            cargadoEn = Date.now();
        } catch {
            // sin red/tabla: se mantiene lo que había; nunca rompe
            cargadoEn = Date.now();
        } finally {
            cargando = null;
        }
    })();
    return cargando;
}

/** ¿Ya se avisó por WhatsApp (según `notifications`)? Síncrono. */
export function estaAvisadoEnNotificaciones(ruc: string, periodo: string): boolean {
    if (!ruc || !periodo) return false;
    return avisados.has(claveAviso(ruc, periodo));
}

/** ¿La tabla ya se cargó alguna vez? (para no sobreescribir la marca vieja) */
export function avisosCargados(): boolean {
    return cargadoEn > 0;
}
