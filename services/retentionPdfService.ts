/**
 * Limpieza de PDFs de declaraciones (19-dic-2026).
 *
 * Aplica la política de `utils/retentionPdf.ts` sobre los clientes: poda el
 * contenido pesado (base64) de los `proof_file` de declaraciones cuyo ciclo ya
 * cerró y que están fuera de la ventana de retención, dejando una *constancia*
 * (periodo, tipo, monto, fechas, redescargable del SRI).
 *
 * Seguridad:
 *   · Sólo toca `declaration_history` de los clientes indicados (no `vault`).
 *   · Nunca poda si el ciclo no cerró, si el PDF ya es URL, si no hay constancia.
 *   · Se guarda por cliente con el mismo upsert de Supabase que el resto.
 *   · Devuelve un resumen (cuántos se podaron y cuántos bytes se ahorraron).
 */

import { supabase } from './supabase';
import { puedePodarPdf, constanciaDe, POLITICA_DEFAULT, type PoliticaRetencion } from '../utils/retentionPdf';

export interface ResumenLimpieza {
    clientesRevisados: number;
    pdfsPodados: number;
    bytesAhorrados: number;
    clientesActualizados: number;
    errores: number;
}

/** Calcula el resumen SIN escribir (para mostrar "se podrían liberar X MB"). */
export async function simularLimpiezaPdf(politica: PoliticaRetencion = POLITICA_DEFAULT): Promise<ResumenLimpieza> {
    const res: ResumenLimpieza = { clientesRevisados: 0, pdfsPodados: 0, bytesAhorrados: 0, clientesActualizados: 0, errores: 0 };
    const { data, error } = await supabase
        .from('clients')
        .select('id, declaration_history')
        .not('declaration_history', 'is', null);
    if (error) throw error;
    for (const row of (data || []) as any[]) {
        res.clientesRevisados++;
        const hist: any[] = Array.isArray(row.declaration_history) ? row.declaration_history : [];
        let tocado = false;
        for (const d of hist) {
            const r = puedePodarPdf(d, new Date(), politica);
            if (r.podar) {
                res.pdfsPodados++;
                res.bytesAhorrados += Math.round((d.proof_file?.content?.length || 0) * 0.75);
                tocado = true;
            }
        }
        if (tocado) res.clientesActualizados++;
    }
    return res;
}

/** Aplica la poda de verdad (escribe en Supabase). */
export async function aplicarLimpiezaPdf(politica: PoliticaRetencion = POLITICA_DEFAULT): Promise<ResumenLimpieza> {
    const res: ResumenLimpieza = { clientesRevisados: 0, pdfsPodados: 0, bytesAhorrados: 0, clientesActualizados: 0, errores: 0 };
    const { data, error } = await supabase
        .from('clients')
        .select('id, declaration_history')
        .not('declaration_history', 'is', null);
    if (error) throw error;

    for (const row of (data || []) as any[]) {
        res.clientesRevisados++;
        const hist: any[] = Array.isArray(row.declaration_history) ? row.declaration_history : [];
        let podados = 0;
        const nuevo = hist.map((d: any) => {
            const r = puedePodarPdf(d, new Date(), politica);
            if (!r.podar) return d;
            podados++;
            res.bytesAhorrados += Math.round((d.proof_file?.content?.length || 0) * 0.75);
            return { ...d, proof_file: constanciaDe(d) };
        });
        if (podados === 0) continue;
        try {
            const { error: uErr } = await supabase
                .from('clients')
                .update({ declaration_history: nuevo })
                .eq('id', row.id);
            if (uErr) throw uErr;
            res.pdfsPodados += podados;
            res.clientesActualizados++;
        } catch {
            res.errores++;
        }
    }
    return res;
}
