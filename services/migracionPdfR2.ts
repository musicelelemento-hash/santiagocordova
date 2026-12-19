/**
 * Migración de PDFs en base64 → Cloudflare R2 (19-dic-2026).
 *
 * Motivo (medido): `clients.declaration_history` guarda los PDFs de las
 * declaraciones como base64 dentro del JSON (5 MB en total), y `vault` otros
 * 4.9 MB. Eso infla el tamaño de la base y el EGRESS de Supabase (que se pasó
 * del plan Free: 7.5/5 GB). R2 no cobra egress y el repo ya lo usa para las
 * subidas nuevas (UnifiedStorageService lo prefiere).
 *
 * Qué hace:
 *   1. Recorre `clients.declaration_history` y `clients.vault`.
 *   2. Si un archivo tiene `content` base64 (no `__SPLIT__` y no `url`),
 *      lo sube a R2 (vía UnifiedStorageService, que intenta R2 primero) y
 *      deja `{ url, content: null, ...metadatos }` en la base.
 *   3. Nunca toca: los que ya tienen `url`, los `__SPLIT__`, los que no tienen
 *      content, ni `signature_file`/`ruc_pdf`/`ruc_certificate` (esos son
 *      archivos pequeños y se descargan desde la ficha).
 *
 * Es re-ejecutable: lo ya migrado (tiene url) se salta.
 */

import { supabase } from './supabase';
import { UnifiedStorageService } from './unifiedStorageService';
import { R2StorageService } from './r2StorageService';

export interface ResumenMigracion {
    clientesRevisados: number;
    archivosMigrados: number;
    bytesLiberados: number;
    fallidos: number;
    r2Disponible: boolean;
}

function esBase64Migrable(file: any): boolean {
    if (!file || typeof file !== 'object') return false;
    if (file.url) return false;                 // ya está en una URL
    const c = file.content;
    if (typeof c !== 'string' || c.length < 1000) return false; // nada pesado que ahorrar
    if (c.startsWith('__SPLIT__')) return false; // referencia a otra tabla
    return true;
}

/** Calcula cuánto se liberaría, sin escribir nada. */
export async function simularMigracionPdfR2(): Promise<ResumenMigracion> {
    const res: ResumenMigracion = {
        clientesRevisados: 0, archivosMigrados: 0, bytesLiberados: 0, fallidos: 0,
        r2Disponible: R2StorageService.isConfigured(),
    };
    const { data, error } = await supabase.from('clients').select('id, declaration_history, vault');
    if (error) throw error;
    for (const row of (data || []) as any[]) {
        res.clientesRevisados++;
        const hist: any[] = Array.isArray(row.declaration_history) ? row.declaration_history : [];
        const vault: any[] = Array.isArray(row.vault) ? row.vault : [];
        for (const d of hist) {
            if (esBase64Migrable(d?.proof_file)) {
                res.archivosMigrados++;
                res.bytesLiberados += Math.round((d.proof_file.content.length) * 0.75);
            }
        }
        for (const f of vault) {
            if (esBase64Migrable(f)) {
                res.archivosMigrados++;
                res.bytesLiberados += Math.round((f.content.length) * 0.75);
            }
        }
    }
    return res;
}

/** Sube un archivo base64 a R2 y devuelve el StoredFile con URL y content null. */
async function subirAR2(file: any, nombrePorDefecto: string, categoria: 'declaraciones' | 'documentos'): Promise<any | null> {
    const base64 = file.content;
    const nombre = file.name || nombrePorDefecto;
    const esDataUrl = base64.startsWith('data:');
    const payload = esDataUrl ? base64 : `data:${file.type === 'pdf' ? 'application/pdf' : 'application/octet-stream'};base64,${base64}`;
    try {
        const subido = await UnifiedStorageService.uploadFile(payload, nombre, categoria, file.metadata);
        if (!subido?.url) return null;
        return {
            ...file,
            url: subido.url,
            bucketPath: subido.bucketPath,
            content: null,                       // ← lo que se ahorra (el peso)
            metadata: { ...(file.metadata || {}), migradoR2En: new Date().toISOString() },
        };
    } catch (e) {
        console.warn('[migracionR2] no se pudo subir a R2:', e);
        return null;
    }
}

/** Aplica la migración: sube a R2 y actualiza Supabase. Re-ejecutable. */
export async function aplicarMigracionPdfR2(): Promise<ResumenMigracion> {
    const res: ResumenMigracion = {
        clientesRevisados: 0, archivosMigrados: 0, bytesLiberados: 0, fallidos: 0,
        r2Disponible: R2StorageService.isConfigured(),
    };
    if (!res.r2Disponible) {
        throw new Error('R2 no está configurado en esta instalación.');
    }
    const { data, error } = await supabase.from('clients').select('id, declaration_history, vault');
    if (error) throw error;

    for (const row of (data || []) as any[]) {
        res.clientesRevisados++;
        const hist: any[] = Array.isArray(row.declaration_history) ? row.declaration_history : [];
        const vault: any[] = Array.isArray(row.vault) ? row.vault : [];
        let cambios = 0;

        const nuevoHist: any[] = [];
        for (const d of hist) {
            if (esBase64Migrable(d?.proof_file)) {
                const subido = await subirAR2(d.proof_file, `declaracion_${d.type || 'IVA'}_${d.period || ''}.pdf`, 'declaraciones');
                if (subido) {
                    res.archivosMigrados++;
                    res.bytesLiberados += Math.round((d.proof_file.content.length) * 0.75);
                    cambios++;
                    nuevoHist.push({ ...d, proof_file: subido });
                    continue;
                }
                res.fallidos++;
            }
            nuevoHist.push(d);
        }

        const nuevoVault: any[] = [];
        for (const f of vault) {
            if (esBase64Migrable(f)) {
                const subido = await subirAR2(f, f.name || 'documento.pdf', 'documentos');
                if (subido) {
                    res.archivosMigrados++;
                    res.bytesLiberados += Math.round((f.content.length) * 0.75);
                    cambios++;
                    nuevoVault.push(subido);
                    continue;
                }
                res.fallidos++;
            }
            nuevoVault.push(f);
        }

        if (cambios > 0) {
            const { error: uErr } = await supabase
                .from('clients')
                .update({ declaration_history: nuevoHist, vault: nuevoVault })
                .eq('id', row.id);
            if (uErr) {
                console.error('[migracionR2] error guardando cliente', row.id, uErr.message);
                res.fallidos += cambios;
                res.archivosMigrados -= cambios;
            }
        }
    }
    return res;
}
