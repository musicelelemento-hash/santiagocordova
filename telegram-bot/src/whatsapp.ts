/**
 * Canal conversacional de WhatsApp (Meta Cloud API).
 *
 * Mismo cerebro que Baku en Telegram (`processChatWithAgentLoop`), por un
 * segundo canal: Santiago le escribe a su número de WhatsApp Business y el
 * mismo agente de IA le contesta — y puede mandarle PDFs ahí mismo.
 *
 * No reemplaza el envío masivo a clientes de `dispatcher.ts` (eso sigue
 * siendo "de a uno o con un toque de Santiago", regla #1 de AGENTS.md). Esto
 * es sólo el chat 1:1 de Santiago con el bot, igual que Baku en Telegram
 * ("Baku sólo le escribe a Santiago").
 */

const WA_TOKEN = String(process.env.WHATSAPP_TOKEN || '').trim();
const WA_PHONE_ID = String(process.env.WHATSAPP_PHONE_ID || '').trim();
const WA_VERIFY_TOKEN = String(process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
const WA_GRAPH_VERSION = 'v22.0';

// Mismo patrón que TELEGRAM_ALLOWED_USER_IDS: lista separada por comas, sólo dígitos.
const ALLOWED_NUMBERS = (process.env.WHATSAPP_ALLOWED_NUMBERS || '')
    .split(',')
    .map((n) => n.replace(/\D/g, ''))
    .filter((n) => n.length > 0);

export function whatsappConfigurado(): boolean {
    return Boolean(WA_TOKEN && WA_PHONE_ID);
}

/** Sólo Santiago (o quien esté en la lista blanca) puede conversar con el bot. */
export function esNumeroAutorizado(numero: string): boolean {
    const limpio = String(numero || '').replace(/\D/g, '');
    if (!limpio) return false;
    if (ALLOWED_NUMBERS.length === 0) {
        console.warn('⚠️ [WHATSAPP] WHATSAPP_ALLOWED_NUMBERS vacío: por seguridad, no se autoriza a nadie.');
        return false;
    }
    return ALLOWED_NUMBERS.includes(limpio);
}

/** El "hub challenge" que Meta pide al dar de alta el webhook (una sola vez). */
export function verificarWebhookWhatsApp(query: Record<string, any>): string | null {
    const modo = query['hub.mode'];
    const token = query['hub.verify_token'];
    const challenge = query['hub.challenge'];
    if (modo === 'subscribe' && WA_VERIFY_TOKEN && token === WA_VERIFY_TOKEN) {
        return String(challenge);
    }
    return null;
}

export type MensajeEntrante = { from: string; texto: string; tipo: 'texto' | 'otro' };

/** Saca el primer mensaje de texto del payload del webhook de Meta, si lo hay. */
export function extraerMensajeEntrante(body: any): MensajeEntrante | null {
    try {
        const cambios = body?.entry?.[0]?.changes?.[0]?.value;
        const mensaje = cambios?.messages?.[0];
        if (!mensaje) return null;
        const from = String(mensaje.from || '');
        if (!from) return null;
        if (mensaje.type === 'text' && mensaje.text?.body) {
            return { from, texto: String(mensaje.text.body), tipo: 'texto' };
        }
        // Audio/imagen/documento/botón: por ahora se avisa que sólo se entiende texto.
        return { from, texto: '', tipo: 'otro' };
    } catch (e) {
        return null;
    }
}

async function graphFetch(path: string, init: RequestInit): Promise<any> {
    if (!whatsappConfigurado()) throw new Error('WhatsApp no configurado (WHATSAPP_TOKEN / WHATSAPP_PHONE_ID)');
    const res = await fetch(`https://graph.facebook.com/${WA_GRAPH_VERSION}/${path}`, init);
    if (!res.ok) {
        const detalle = await res.text().catch(() => '');
        throw new Error(`Meta respondió ${res.status}: ${detalle.slice(0, 200)}`);
    }
    return res.json();
}

export async function enviarTextoWhatsApp(destino: string, texto: string): Promise<void> {
    await graphFetch(`${WA_PHONE_ID}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${WA_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: destino.replace(/^\+/, ''),
            type: 'text',
            text: { body: texto.slice(0, 4096) },
        }),
    });
}

/** Sube el PDF como media y lo manda como documento, con el mismo número como remitente. */
export async function enviarDocumentoWhatsApp(destino: string, buffer: Buffer, filename: string, caption?: string): Promise<void> {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('file', new Blob([new Uint8Array(buffer)], { type: 'application/pdf' }), filename);

    const subida = await graphFetch(`${WA_PHONE_ID}/media`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${WA_TOKEN}` },
        body: form,
    });
    const mediaId = subida?.id;
    if (!mediaId) throw new Error('Meta no devolvió un media id al subir el PDF.');

    await graphFetch(`${WA_PHONE_ID}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${WA_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: destino.replace(/^\+/, ''),
            type: 'document',
            document: { id: mediaId, filename, caption: caption || undefined },
        }),
    });
}
