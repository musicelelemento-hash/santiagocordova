/**
 * Lógica pura de control de firmas (18-dic-2026): origen de la firma,
 * lista de clientes sin firma activa, y decisión de a quién avisar.
 *
 * Sin React ni Supabase: se prueba en tests/firmasControl.test.ts.
 */

export type OrigenFirma = 'nosotros' | 'propia' | 'otro' | 'desconocido';

export interface ClienteControl {
    ruc?: string;
    name?: string;
    signatureFile?: unknown;
    signatureExpirationDate?: string;
    requiresDeclarations?: boolean;
    clientType?: 'completo' | 'solo_plan';
}

export type EstadoFirma = 'activa' | 'por_vencer' | 'vencida' | 'sin_firma';

/**
 * Días que faltan para vencer (negativo = caducada). null si no hay fecha.
 * 19-dic-2026: por fecha de calendario (UTC) — no depende de la zona horaria,
 * para que dé lo mismo en Ecuador (UTC-5) que en el build (UTC).
 */
export function diasHastaVencer(expiration?: string, ahora: Date = new Date()): number | null {
    if (!expiration) return null;
    const m = String(expiration).match(/^(\d{4})-(\d{2})-(\d{2})/);
    let expDia: number;
    if (m) {
        expDia = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    } else {
        const exp = new Date(expiration);
        if (isNaN(exp.getTime())) return null;
        expDia = Date.UTC(exp.getFullYear(), exp.getMonth(), exp.getDate());
    }
    const hoyDia = Date.UTC(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
    return Math.round((expDia - hoyDia) / 86400000);
}

/** Estado de la firma de un cliente, para listar quién está sin firma activa. */
export function estadoDeFirma(cliente: ClienteControl, ahora: Date = new Date()): EstadoFirma {
    if (!cliente.signatureFile) return 'sin_firma';
    const dias = diasHastaVencer(cliente.signatureExpirationDate, ahora);
    if (dias === null) return 'activa';
    if (dias < 0) return 'vencida';
    if (dias <= 30) return 'por_vencer';
    return 'activa';
}

/**
 * Clientes QUE DECLARAMOS (IVA/Renta) sin firma activa: sin archivo o
 * caducada. Los externos (solo_plan / sin declaraciones) quedan fuera.
 */
export function clientesDeclarantesSinFirmaActiva<T extends ClienteControl>(clientes: T[], ahora: Date = new Date()): T[] {
    return clientes.filter(c => {
        const declara = c.requiresDeclarations !== false && c.clientType !== 'solo_plan';
        if (!declara) return false;
        const estado = estadoDeFirma(c, ahora);
        return estado === 'sin_firma' || estado === 'vencida';
    });
}

/**
 * ¿Toca avisar hoy? Sí cuando la firma vence dentro de `diasAviso` días (o ya
 * venció) y no se avisó en los últimos 7 días.
 */
export function tocaAviso(
    caducidad: string | undefined,
    ultimoAviso: string | null | undefined,
    diasAviso = 30,
    ahora: Date = new Date(),
): boolean {
    const dias = diasHastaVencer(caducidad, ahora);
    if (dias === null) return false;
    if (dias > diasAviso) return false;
    if (ultimoAviso) {
        const ultimo = new Date(ultimoAviso).getTime();
        if (!isNaN(ultimo) && ahora.getTime() - ultimo < 7 * 86400000) return false;
    }
    return true;
}

/** Texto del aviso de renovación, listo para WhatsApp o email. */
export function mensajeRenovacion(nombre: string, caducidad: string | undefined): string {
    const fecha = caducidad || 'la fecha de vencimiento';
    return `Estimado(a) ${nombre}, le saludamos de SantiagoCórdova.com. Le recordamos que su Firma Electrónica (.p12) vence el ${fecha}. Por favor comuníquese para renovar su certificado a tiempo.`;
}

/** Etiqueta legible del origen de una firma. */
export function etiquetaOrigen(origen?: OrigenFirma): string {
    switch (origen) {
        case 'nosotros': return 'Comprada con nosotros';
        case 'propia': return 'Ya la tenía';
        case 'otro': return 'La compró en otro lado';
        default: return 'Origen desconocido';
    }
}
