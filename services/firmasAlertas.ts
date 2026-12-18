/**
 * Alertas automáticas de renovación de firmas — 18-dic-2026.
 *
 * Lee las fichas (`firmas_ficha`) con el check de WhatsApp y/o de correo
 * activado. Para cada firma que está por vencer (o ya venció) y a la que no se
 * le avisó en los últimos 7 días:
 *   · WhatsApp: encola una fila en `notifications` (canal whatsapp, tipo
 *     `recordatorio`) para que el bot/cola la envíe, igual que el resto de avisos.
 *   · Correo: envía con Resend (si hay API key configurada en Ajustes).
 * Después marca `ultimo_aviso` en la ficha para no repetir.
 *
 * Pensado para correr al abrir la pantalla de Firmas (silencioso) o desde un
 * botón «Revisar avisos». No manda nada si no hay contacto/destinatario.
 */

import { supabase } from './supabase';
import { crearNotificaciones, type NuevaNotificacion } from './notifications';
import { sendResendEmail } from './resendEmailService';
import { listarFichas, guardarFicha, type FirmaFicha } from './firmasFicha';
import { tocaAviso, diasHastaVencer, mensajeRenovacion } from '../utils/firmasControl';

export interface ResultadoAvisos {
    whatsapp: number;
    email: number;
    fallidos: number;
}

export async function revisarAvisosDeFirmas(opciones?: {
    resendApiKey?: string;
    resendFrom?: string;
    ahora?: Date;
    /** sólo cuenta, no envía (para mostrar "X avisos pendientes") */
    simular?: boolean;
}): Promise<ResultadoAvisos> {
    const ahora = opciones?.ahora || new Date();
    const fichas = await listarFichas();
    const resultado: ResultadoAvisos = { whatsapp: 0, email: 0, fallidos: 0 };

    const notisWhatsapp: NuevaNotificacion[] = [];
    const fichasAActualizar: FirmaFicha[] = [];

    for (const f of fichas) {
        if (!f.caducidad) continue;
        if (!f.alerta_whatsapp && !f.alerta_email) continue;
        const dias = f.alerta_dias || 30;
        if (!tocaAviso(f.caducidad, f.ultimo_aviso, dias, ahora)) continue;

        const vence = new Date(f.caducidad).toLocaleDateString('es-EC');
        const cuerpo = mensajeRenovacion(f.titular || 'cliente', vence);

        if (f.alerta_whatsapp && f.contacto_tel) {
            notisWhatsapp.push({
                ruc: f.ruc || '',
                cliente_nombre: f.titular || '',
                canal: 'whatsapp',
                tipo: 'recordatorio',
                destinatario: f.contacto_tel,
                asunto: 'Renovación de firma electrónica',
                cuerpo,
                metadata: { origen: 'firma_renovacion', clave: f.clave },
            });
        }

        if (f.alerta_email && f.contacto_email) {
            if (!opciones?.simular) {
                const res = await sendResendEmail({
                    to: f.contacto_email,
                    subject: 'Renovación de su firma electrónica (.p12)',
                    html: `<p>${cuerpo}</p>`,
                    apiKey: opciones?.resendApiKey,
                    from: opciones?.resendFrom || 'facturacion@santiagocordova.com',
                });
                if (res.success) resultado.email++;
                else resultado.fallidos++;
            } else {
                resultado.email++;
            }
        }

        if (!opciones?.simular) {
            f.ultimo_aviso = ahora.toISOString();
            fichasAActualizar.push(f);
        }
    }

    if (!opciones?.simular && notisWhatsapp.length > 0) {
        try {
            await crearNotificaciones(notisWhatsapp);
            resultado.whatsapp = notisWhatsapp.length;
        } catch {
            resultado.fallidos += notisWhatsapp.length;
        }
    } else if (opciones?.simular) {
        resultado.whatsapp = notisWhatsapp.length;
    }

    if (!opciones?.simular) {
        for (const f of fichasAActualizar) {
            await guardarFicha(f);
        }
    }

    return resultado;
}

/** Cuántas firmas tienen avisos automáticos configurados y están por vencer (para UI). */
export async function contarAvisosPendientes(ahora: Date = new Date()): Promise<number> {
    const fichas = await listarFichas();
    let n = 0;
    for (const f of fichas) {
        if (!f.caducidad) continue;
        if (!f.alerta_whatsapp && !f.alerta_email) continue;
        if (tocaAviso(f.caducidad, f.ultimo_aviso, f.alerta_dias || 30, ahora)) n++;
    }
    return n;
}

/** Exporta un resumen de la cartera de firmas en texto/markdown (en vez de Excel). */
export function resumenCarteraFirmas(entradas: Array<{
    titular: string; ruc?: string; caducidad?: string; origen?: string; contador?: string; contacto?: string; estado?: string;
}>): string {
    const hoy = new Date();
    const ordenadas = [...entradas].sort((a, b) => {
        const da = diasHastaVencer(a.caducidad, hoy);
        const db = diasHastaVencer(b.caducidad, hoy);
        return (da === null ? 1e9 : da) - (db === null ? 1e9 : db);
    });
    return [
        '# Cartera de firmas electrónicas',
        `Generado: ${hoy.toLocaleString('es-EC')}`,
        '',
        '| Titular | RUC | Caducidad | Días | Origen | Contador | Contacto |',
        '|---|---|---|---|---|---|---|',
        ...ordenadas.map(e => {
            const d = diasHastaVencer(e.caducidad, hoy);
            return `| ${e.titular} | ${e.ruc || ''} | ${e.caducidad || '—'} | ${d === null ? '' : d} | ${e.origen || 'desconocido'} | ${e.contador || ''} | ${e.contacto || ''} |`;
        }),
        '',
        `Total: ${entradas.length} firmas.`,
    ].join('\n');
}

// Evita warning de import sin uso si el que llama no usa supabase directo.
export const _supabaseRef = supabase;
