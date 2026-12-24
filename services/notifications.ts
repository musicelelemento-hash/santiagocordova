/**
 * Notificaciones: correo, WhatsApp y notas para el cliente.
 *
 * El envío real lo hace el bot (Gmail ya autorizado / WhatsApp). Esta capa
 * arma, encola y registra; si el servicio no está configurado, el mensaje
 * queda en `pendiente` y se ve en la bandeja — nunca se marca como enviado sin
 * que alguien lo haya enviado.
 */

import { supabase } from './supabase';
import type { Client } from '../types/client';
import { cargarPlantilla, aplicarPlaceholders } from './plantillasWhatsApp';

export type CanalNotificacion = 'email' | 'whatsapp' | 'nota';
export type TipoNotificacion = 'declaracion' | 'recordatorio' | 'pago' | 'cobro' | 'anulacion' | 'bienvenida' | 'libre';
export type EstadoNotificacion = 'pendiente' | 'programado' | 'enviado' | 'fallido' | 'cancelado';

export interface Notificacion {
    id: string;
    ruc: string;
    cliente_nombre: string | null;
    canal: CanalNotificacion;
    tipo: TipoNotificacion;
    destinatario: string;
    asunto: string;
    cuerpo: string;
    estado: EstadoNotificacion;
    programada_para: string | null;
    enviada_en: string | null;
    error: string | null;
    periodo: string | null;
    metadata: Record<string, unknown>;
    created_at: string;
}

export interface NuevaNotificacion {
    ruc: string;
    cliente_nombre?: string;
    canal: CanalNotificacion;
    tipo: TipoNotificacion;
    destinatario?: string;
    asunto?: string;
    cuerpo?: string;
    periodo?: string;
    programada_para?: string | null;
    /**
     * Datos extra de la fila. El bot lee `metadata.pdfUrl` para adjuntar el
     * comprobante y `metadata.pendienteAprobacion` para saber si espera que
     * alguien pulse «Aprobar» en la web antes de enviarla.
     */
    metadata?: Record<string, unknown>;
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export const nombrePeriodo = (periodo: string): string => {
    const [y, m] = String(periodo || '').split('-').map(Number);
    return y && m ? `${MESES[m - 1]} ${y}` : String(periodo || '');
};

/** Plantillas listas para editar. Devuelven asunto y cuerpo. */
/** Honorarios mensuales del cliente (null = no definido en la ficha). */
export function honorariosDeCliente(client: unknown): number | null {
    const c = client as {
        fee_structure?: { monthly?: number };
        customServiceFee?: number;
        custom_service_fee?: number;
    } | null;
    const crudo = c?.fee_structure?.monthly ?? c?.customServiceFee ?? c?.custom_service_fee ?? 0;
    const n = Number(crudo);
    return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * `honorarios` queda como dato opcional (no se usa en el cuerpo por defecto:
 * el aviso es corto y el valor/bancos se mandan sólo si el cliente pregunta).
 */
export function plantilla(
    tipo: TipoNotificacion,
    client: Pick<Client, 'name'>,
    periodo: string,
    _honorarios?: number | null,
): { asunto: string; cuerpo: string } {
    const nombre = client?.name || 'estimado/a cliente';
    const mes = nombrePeriodo(periodo);
    switch (tipo) {
        case 'declaracion':
            return {
                asunto: `Declaración de IVA de ${mes} presentada`,
                cuerpo: `Buen día ${nombre}, adjunto el comprobante de la declaración de ${mes}.\n\nCualquier consulta me avisás.\n\nSaludos cordiales,\nSC Tributario`,
            };
        case 'recordatorio':
            return {
                asunto: `Recordatorio: declaración de ${mes}`,
                cuerpo: `Estimado/a ${nombre}:\n\nLe recordamos que la declaración de IVA de ${mes} está pendiente de presentación.\n\nSi ya nos envió la información, por favor confírmelo respondiendo a este mensaje.\n\nSaludos cordiales,\nSC Tributario`,
            };
        case 'pago':
            return {
                asunto: `Valor a pagar de la declaración de ${mes}`,
                cuerpo: `Estimado/a ${nombre}:\n\nSu declaración de IVA de ${mes} quedó presentada con un valor a pagar.\n\nPor favor, revise el comprobante y confírmenos para coordinar el pago antes del vencimiento.\n\nSaludos cordiales,\nSC Tributario`,
            };
        case 'cobro':
            return {
                asunto: `Cobro de servicios contables · ${mes}`,
                cuerpo: `Estimado/a ${nombre}:\n\nAdjuntamos el detalle de los servicios contables de ${mes}.\n\nQuedamos atentos a cualquier consulta.\n\nSaludos cordiales,\nSC Tributario`,
            };
        case 'bienvenida':
            return {
                asunto: 'Bienvenido/a a SC TRIBUTARIO',
                cuerpo: `Estimado/a ${nombre}:\n\nLe damos la bienvenida. En breve le compartiremos el calendario de obligaciones y la lista de documentos que necesitamos cada mes.\n\nSaludos cordiales,\nSC Tributario`,
            };
        default:
            return { asunto: '', cuerpo: '' };
    }
}

/**
 * 23-dic-2026 · Cuerpo del aviso de declaración armado con la **plantilla A
 * editable** (WhatsApp → Ajustes → «Mensaje al enviar el comprobante»), la
 * misma que lee el bot. Así el texto que se guarda en la notificación y el que
 * sale por WhatsApp son el mismo; un solo lugar para editarlo.
 */
export async function cuerpoDeclaracionEditable(
    client: Pick<Client, 'name'>,
    periodo: string,
    obligaciones?: string[] | string,
): Promise<string> {
    const plantillaA = await cargarPlantilla('declaracion');
    const nombre = client?.name || '';
    const obls = Array.isArray(obligaciones)
        ? obligaciones.join(', ')
        : String(obligaciones || '');
    return aplicarPlaceholders(plantillaA, {
        nombre,
        periodo: nombrePeriodo(periodo),
        obligaciones: obls,
        honorarios: '',
    }).trim();
}

export async function listarNotificaciones(limite = 100): Promise<Notificacion[]> {
    const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(limite);
    if (error) throw error;
    return (data || []) as Notificacion[];
}

/**
 * Fila lista para insertar en `notifications`. El CHECK de `estado` de la base
 * sólo acepta pendiente / programado / enviado / fallido / cancelado: lo que
 * espera aprobación se guarda como `programado` sin fecha y con
 * `metadata.pendienteAprobacion = true` (ver `esPorAprobar`).
 */
function filaDeNotificacion(n: NuevaNotificacion): Record<string, unknown> {
    const estado: EstadoNotificacion = n.programada_para ? 'programado' : 'pendiente';
    return {
        ruc: n.ruc,
        cliente_nombre: n.cliente_nombre || null,
        canal: n.canal,
        tipo: n.tipo,
        destinatario: n.destinatario || '',
        asunto: n.asunto || '',
        cuerpo: n.cuerpo || '',
        periodo: n.periodo || null,
        programada_para: n.programada_para || null,
        estado,
        metadata: n.metadata || {},
    };
}

export async function crearNotificacion(n: NuevaNotificacion): Promise<Notificacion> {
    const { data, error } = await supabase
        .from('notifications')
        .insert(filaDeNotificacion(n))
        .select()
        .single();
    if (error) throw error;
    return data as Notificacion;
}

/**
 * Varias notificaciones con su propio contenido en un solo INSERT. Sirve para
 * encolar avisos personalizados (cada cliente lleva su nombre en el cuerpo) sin
 * hacer una petición por renglón.
 */
export async function crearNotificaciones(rows: NuevaNotificacion[]): Promise<number> {
    if (!rows.length) return 0;
    const { error } = await supabase.from('notifications').insert(rows.map(filaDeNotificacion));
    if (error) throw error;
    return rows.length;
}

export async function actualizarEstado(id: string, estado: EstadoNotificacion, detalle?: { error?: string }): Promise<void> {
    const parche: Record<string, unknown> = { estado };
    if (estado === 'enviado') parche.enviada_en = new Date().toISOString();
    if (detalle?.error) parche.error = detalle.error;
    const { error } = await supabase.from('notifications').update(parche).eq('id', id);
    if (error) throw error;
}

/**
 * «Por aprobar» no es un estado de la base: el CHECK sólo acepta pendiente,
 * programado, enviado, fallido y cancelado. Se representa como una fila
 * `programado`, sin fecha y con `metadata.pendienteAprobacion === true`.
 */
export function esPorAprobar(
    n: Pick<Notificacion, 'estado' | 'programada_para' | 'metadata'>,
): boolean {
    return n.estado === 'programado'
        && !n.programada_para
        && Boolean(n.metadata && (n.metadata as Record<string, unknown>).pendienteAprobacion === true);
}

/**
 * Programada cuya hora ya pasó (o que quedó sin fecha sin ser «por aprobar»):
 * el bot la levanta en su próxima vuelta, pero en la web se ve como «por enviar».
 */
export function esProgramadaPorEnviar(
    n: Pick<Notificacion, 'estado' | 'programada_para' | 'metadata'>,
): boolean {
    if (n.estado !== 'programado' || esPorAprobar(n)) return false;
    if (!n.programada_para) return true;
    const ts = new Date(n.programada_para).getTime();
    return Number.isNaN(ts) || ts <= Date.now();
}

/** Aprobar = soltar la fila a la cola: estado `pendiente` y sin fecha. */
export async function aprobarNotificacion(id: string): Promise<void> {
    const { data, error } = await supabase
        .from('notifications')
        .select('metadata')
        .eq('id', id)
        .maybeSingle();
    if (error) throw error;
    const metadataActual = (data?.metadata as Record<string, unknown> | null) || {};
    const { error: updateError } = await supabase
        .from('notifications')
        .update({
            estado: 'pendiente',
            programada_para: null,
            error: null,
            metadata: { ...metadataActual, pendienteAprobacion: false },
        })
        .eq('id', id);
    if (updateError) throw updateError;
}

/** Reintentar una fallida: vuelve a la cola y se limpia el error anterior. */
export async function reintentarNotificacion(id: string): Promise<void> {
    const { error } = await supabase
        .from('notifications')
        .update({ estado: 'pendiente', programada_para: null, error: null })
        .eq('id', id);
    if (error) throw error;
}

/**
 * Quién falta notificar: clientes con declaración en el período que no tienen
 * una notificación de tipo `declaracion` enviada.
 */
export function faltanPorNotificar(
    clientes: Client[],
    periodo: string,
    notificaciones: Notificacion[],
): Client[] {
    const notificados = new Set(
        notificaciones
            .filter((n) => n.tipo === 'declaracion' && n.periodo === periodo && n.estado === 'enviado')
            .map((n) => n.ruc),
    );
    return clientes.filter((c) => {
        const decl = (c.declarations || []).find((d) => d.period === periodo);
        return Boolean(decl && decl.proof_file) && !notificados.has(c.ruc);
    });
}

export function estadoColor(estado: EstadoNotificacion): string {
    switch (estado) {
        case 'enviado': return 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300';
        case 'programado': return 'border-sky-500/35 bg-sky-500/10 text-sky-300';
        case 'fallido': return 'border-rose-500/35 bg-rose-500/10 text-rose-300';
        case 'cancelado': return 'border-slate-500/35 bg-slate-500/10 text-slate-400';
        default: return 'border-amber-500/35 bg-amber-500/10 text-amber-300';
    }
}

/** Teléfono para WhatsApp: primero el de la ficha, después el del perfil. */
export function telefonoDe(c: Client): string {
    const lista = Array.isArray(c.phones) ? c.phones : [];
    const delPerfil = Array.isArray((c as any).taxProfile?.phones) ? (c as any).taxProfile.phones : [];
    const crudo = [...lista, ...delPerfil].map((p) => String(p || '').trim()).find(Boolean) || '';
    return crudo.replace(/[^\d+]/g, '');
}

/** Clientes con una marca de recordatorio pendiente (la que se pone en Declaraciones). */
export function clientesMarcadosParaRecordatorio(clientes: Client[], canal?: 'email' | 'whatsapp'): Client[] {
    const hoy = new Date();
    return clientes.filter((c) => {
        const rem: Array<{ date?: string; channel?: string; type?: string }> = Array.isArray((c as any).reminders) ? (c as any).reminders : [];
        if (!rem.length) return false;
        return rem.some((r: { date?: string; channel?: string; type?: string }) => {
            if (canal && r.channel && r.channel !== canal) return false;
            const fecha = r.date ? new Date(r.date) : null;
            return !fecha || fecha <= hoy;
        });
    });
}

/**
 * Un mensaje, muchos destinatarios: una fila por cliente, mismo asunto y
 * cuerpo. Es el caso “de un solo número a varios clientes”.
 */
export async function crearNotificacionesLote(
    destinatarios: Array<{ client: Client; canal: CanalNotificacion }>,
    base: { asunto?: string; cuerpo: string; tipo?: TipoNotificacion; periodo?: string; programada_para?: string | null },
): Promise<number> {
    if (!destinatarios.length) return 0;
    const filas = destinatarios.map(({ client, canal }) => ({
        ruc: client.ruc,
        cliente_nombre: client.name || null,
        canal,
        tipo: base.tipo || 'libre',
        destinatario: canal === 'email' ? String((client as any).email || '') : canal === 'whatsapp' ? telefonoDe(client) : '',
        asunto: base.asunto || '',
        cuerpo: base.cuerpo,
        periodo: base.periodo || null,
        programada_para: base.programada_para || null,
        estado: base.programada_para ? 'programado' : 'pendiente',
    }));
    const { error } = await supabase.from('notifications').insert(filas);
    if (error) throw error;
    return filas.length;
}

/** Marca al cliente como avisado por WhatsApp (lo que muestra la ficha). */
export async function marcarNotificadoWhatsApp(ruc: string): Promise<void> {
    const { error } = await supabase
        .from('clients')
        .update({ is_notified_whatsapp: true, notified_whatsapp_at: new Date().toISOString() })
        .eq('ruc', ruc);
    if (error) throw error;
}

/**
 * Envía inmediatamente una notificación de WhatsApp (con PDF si viene en metadata.pdfUrl)
 * a través del Cloudflare Worker conectado a Meta Cloud API y actualiza su estado.
 */
export async function enviarNotificacionWhatsAppAhora(
    notif: Pick<Notificacion, 'id' | 'ruc' | 'destinatario' | 'cuerpo' | 'periodo' | 'metadata'>,
    workerUrl = (import.meta as any)?.env?.VITE_R2_WORKER_URL || 'https://santiagocordova-r2-vault.workers.dev',
    workerAuthKey = (import.meta as any)?.env?.VITE_R2_AUTH_KEY || '',
): Promise<void> {
    const pdfUrl = typeof notif.metadata?.pdfUrl === 'string' ? notif.metadata.pdfUrl : '';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (workerAuthKey) headers['X-Custom-Auth'] = workerAuthKey;

    const res = await fetch(`${String(workerUrl).replace(/\/$/, '')}/whatsapp/send`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
            to: notif.destinatario,
            message: notif.cuerpo,
            pdfUrl: pdfUrl || undefined,
            filename: notif.periodo ? `Declaracion_IVA_${notif.ruc}_${notif.periodo}.pdf` : undefined,
        }),
    });
    if (!res.ok) {
        const errTxt = await res.text().catch(() => '');
        await actualizarEstado(notif.id, 'fallido', { error: errTxt.slice(0, 180) || `HTTP ${res.status}` });
        throw new Error(`No se pudo enviar por WhatsApp (${res.status}): ${errTxt.slice(0, 140)}`);
    }
    await actualizarEstado(notif.id, 'enviado');
    await marcarNotificadoWhatsApp(notif.ruc).catch(() => {});
}
