/**
 * Limpieza automática/programada de PDFs (19-dic-2026).
 *
 * El contador no siempre se acuerda de entrar a Ajustes → Limpieza de PDFs.
 * Esto lo resuelve:
 *
 *   · Modo `avisar` (por defecto): al abrir la app, si hay trabajo (PDFs que
 *     se pueden podar o migrar a R2), se muestra un aviso arriba con los
 *     números y un botón. Nada se borra sin confirmación.
 *   · Modo `auto`: al abrir la app, si hay trabajo y pasó la ventana (una vez
 *     al día), lo aplica solo: migra base64→R2 y poda lo que la política permite
 *     (siempre se respeta la política: pagado + ventana, constancia).
 *   · Modo `off`: no se hace nada.
 *
 * La revisión se hace una vez cada `VENTANA_MS` (24 h) y se guarda el sello
 * en localStorage. También se puede forzar desde el botón «Revisar ahora».
 */

import { simularLimpiezaPdf, aplicarLimpiezaPdf, type ResumenLimpieza } from './retentionPdfService';
import { simularMigracionPdfR2, aplicarMigracionPdfR2, type ResumenMigracion } from './migracionPdfR2';

export type ModoLimpieza = 'off' | 'avisar' | 'auto';

export const LIMPIEZA_MODO_KEY = 'sc_limpieza_modo';
export const LIMPIEZA_ULTIMO_CHEQUEO_KEY = 'sc_limpieza_ultimo_chequeo';
export const LIMPIEZA_VENTANA_MS = 24 * 60 * 60 * 1000; // una vez al día

export function leerModo(): ModoLimpieza {
    try {
        const v = localStorage.getItem(LIMPIEZA_MODO_KEY);
        if (v === 'auto' || v === 'avisar' || v === 'off') return v;
    } catch { /* sin storage */ }
    return 'avisar';
}

export function guardarModo(modo: ModoLimpieza): void {
    try { localStorage.setItem(LIMPIEZA_MODO_KEY, modo); } catch { /* sin storage */ }
}

export interface EstadoLimpieza {
    /** hay PDFs que se pueden podar o migrar */
    hayTrabajo: boolean;
    limpieza: ResumenLimpieza;
    migracion: ResumenMigracion;
    /** true si aplicó algo (modo auto) */
    aplicado: boolean;
    resultadoLimpieza?: ResumenLimpieza;
    resultadoMigracion?: ResumenMigracion;
}

/** ¿Toca revisar? (pasó la ventana de 24 h o no hay sello) */
export function tocaRevisar(ahora: number = Date.now()): boolean {
    try {
        const raw = localStorage.getItem(LIMPIEZA_ULTIMO_CHEQUEO_KEY);
        if (!raw) return true;                       // nunca se revisó
        const ultimo = parseInt(raw, 10) || 0;
        if (ultimo <= 0) return true;
        return ahora - ultimo >= LIMPIEZA_VENTANA_MS;
    } catch { return true; }
}

export function marcarRevisado(ahora: number = Date.now()): void {
    try { localStorage.setItem(LIMPIEZA_ULTIMO_CHEQUEO_KEY, String(ahora)); } catch { /* sin storage */ }
}

/**
 * Revisa (simula) y, si el modo es `auto`, aplica. Devuelve el estado para que
 * la UI decida si muestra el aviso.
 */
export async function revisarLimpieza(opciones?: { forzar?: boolean; modo?: ModoLimpieza }): Promise<EstadoLimpieza> {
    const modo = opciones?.modo ?? leerModo();
    const vacio: EstadoLimpieza = {
        hayTrabajo: false,
        limpieza: { clientesRevisados: 0, pdfsPodados: 0, bytesAhorrados: 0, clientesActualizados: 0, errores: 0 },
        migracion: { clientesRevisados: 0, archivosMigrados: 0, bytesLiberados: 0, fallidos: 0, r2Disponible: false },
        aplicado: false,
    };
    if (modo === 'off') return vacio;
    if (!opciones?.forzar && !tocaRevisar()) return vacio;

    const [limpieza, migracion] = await Promise.all([
        simularLimpiezaPdf().catch(() => vacio.limpieza),
        simularMigracionPdfR2().catch(() => vacio.migracion),
    ]);
    const hayTrabajo = (limpieza.pdfsPodados || 0) > 0 || (migracion.archivosMigrados || 0) > 0;

    const estado: EstadoLimpieza = { hayTrabajo, limpieza, migracion, aplicado: false };

    if (modo === 'auto' && hayTrabajo) {
        try {
            if (migracion.archivosMigrados > 0 && migracion.r2Disponible) {
                estado.resultadoMigracion = await aplicarMigracionPdfR2();
            }
            if (limpieza.pdfsPodados > 0) {
                estado.resultadoLimpieza = await aplicarLimpiezaPdf();
            }
            estado.aplicado = true;
        } catch {
            // si falla, queda el aviso para hacerlo a mano
        }
    }
    marcarRevisado();
    return estado;
}
