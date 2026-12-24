/**
 * Plantillas de WhatsApp en UN solo lugar — 23-dic-2026.
 *
 * Había textos ad hoc repartidos (la pantalla de WhatsApp, notifications.ts, el
 * bot). Ahora las dos plantillas editables viven acá:
 *
 *   · A · DECLARACION  → el aviso del comprobante de la declaración
 *       doc en `files`: `whatsapp_plantilla_declaracion`
 *   · B · ADICIONAL    → los comprobantes que llegaron después (ICE, anexo, ATS)
 *       doc en `files`: `whatsapp_plantilla_adicional`
 *
 * La web las muestra/edita en WhatsApp → Ajustes (pestaña). El bot lee los
 * mismos documentos (`whatsapp-bot/src/index.ts`), así que un solo editor.
 *
 * Marcadores: {nombre} {periodo} {obligaciones} {honorarios}
 */
import { supabase } from './supabase';

export type ClavePlantilla = 'declaracion' | 'adicional';

export const DOC_PLANTILLA: Record<ClavePlantilla, string> = {
    declaracion: 'whatsapp_plantilla_declaracion',
    adicional: 'whatsapp_plantilla_adicional',
};

export const PLANTILLA_DECLARACION_DEFAULT =
    'Buen día {nombre}, adjunto el comprobante de la declaración de {periodo}.\n\nCualquier consulta me avisás.\n\nSaludos cordiales, SC Tributario';

export const PLANTILLA_ADICIONAL_DEFAULT =
    'Buen día {nombre}, te paso también los comprobantes de {obligaciones} del período {periodo}.\n\nCualquier consulta me avisás.\n\nSaludos cordiales, SC Tributario';

export const PLANTILLA_DEFAULT_POR_CLAVE: Record<ClavePlantilla, string> = {
    declaracion: PLANTILLA_DECLARACION_DEFAULT,
    adicional: PLANTILLA_ADICIONAL_DEFAULT,
};

export interface VarsPlantilla {
    nombre?: string;
    periodo?: string;
    obligaciones?: string;
    honorarios?: string;
}

/** Reemplaza {nombre} {periodo} {obligaciones} {honorarios} (insensible a mayúsculas). */
export function aplicarPlaceholders(plantilla: string, vars: VarsPlantilla): string {
    return String(plantilla || '').replace(
        /\{(nombre|periodo|obligaciones|honorarios)\}/gi,
        (_m, clave: string) => (vars[clave.toLowerCase() as keyof VarsPlantilla] ?? '') as string,
    );
}

/** Lee un documento JSON de config (`files`) y devuelve su texto (cuerpo/texto/contenido). */
function textoDeDoc(content: unknown): string {
    if (!content) return '';
    let parsed: any = content;
    if (typeof content === 'string') {
        try { parsed = JSON.parse(content); } catch { return String(content).trim(); }
    }
    return String(parsed?.cuerpo || parsed?.texto || parsed?.contenido || '').trim();
}

/** Lee una plantilla editable (o devuelve el default). Para el editor de la web. */
export async function cargarPlantilla(clave: ClavePlantilla): Promise<string> {
    try {
        const { data, error } = await supabase
            .from('files')
            .select('content')
            .eq('id', DOC_PLANTILLA[clave])
            .maybeSingle();
        if (error) throw error;
        const t = textoDeDoc(data?.content);
        return t || PLANTILLA_DEFAULT_POR_CLAVE[clave];
    } catch {
        return PLANTILLA_DEFAULT_POR_CLAVE[clave];
    }
}

/** Guarda una plantilla editable en `files` (mismo formato que lee el bot: {cuerpo}). */
export async function guardarPlantilla(clave: ClavePlantilla, texto: string): Promise<void> {
    const cuerpo = (texto || '').trim() || PLANTILLA_DEFAULT_POR_CLAVE[clave];
    const { error } = await supabase
        .from('files')
        .upsert({ id: DOC_PLANTILLA[clave], content: JSON.stringify({ cuerpo }) }, { onConflict: 'id' });
    if (error) throw error;
}

/** Las dos plantillas + datos de pago de una vez (para la pantalla de WhatsApp). */
export async function cargarPlantillasEditables(): Promise<{
    declaracion: string;
    adicional: string;
}> {
    const [declaracion, adicional] = await Promise.all([
        cargarPlantilla('declaracion'),
        cargarPlantilla('adicional'),
    ]);
    return { declaracion, adicional };
}

/**
 * Cuerpo del mensaje de una notificación tipo `declaracion`, armado con la
 * plantilla A. Si la notificación trae `metadata.bodyCustom`, el llamador ya
 * decidió el texto (p. ej. plantilla B) y no se toca.
 */
export function cuerpoDeclaracionConPlantilla(
    plantilla: string,
    vars: VarsPlantilla,
    cuerpoDeRespaldo = '',
): string {
    const armado = aplicarPlaceholders(plantilla, vars).trim();
    return armado || cuerpoDeRespaldo;
}
