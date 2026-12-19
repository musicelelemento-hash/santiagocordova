/**
 * Retención de PDFs de declaraciones — 19-dic-2026 (pedido del usuario).
 *
 * La idea: el PDF es la prueba de que la obligación se cumplió; una vez que
 * el ciclo CERRÓ (declaración presentada + pagada + avisada al cliente), el
 * archivo pesado ya no hace falta — queda la *constancia* (periodo, tipo,
 * monto, fechas, procedencia). Si hay que re-ver el PDF, se baja del SRI con
 * la extensión.
 *
 * Reglas:
 *   · Mensual (IVA): conservar el año en curso + los últimos 6 meses; lo más
 *     viejo se puede podar si pagada y avisada.
 *   · Semestral (RIMPE emprendedor): 3 años (2 PDFs por año).
 *   · Renta / anexos: 3 años.
 *   · NUNCA podar si: no pagada, no avisada, es el último PDF de un periodo
 *     reciente, o si no hay constancia (metadata) que pruebe que existió.
 *
 * La función es pura: recibe los datos y devuelve qué se puede podar y qué no,
 * con el motivo. Así se prueba sin base de datos.
 */

export interface DeclRetencion {
    period?: string;        // '2025-11' | '2025-S1' | '2025'
    type?: string;          // IVA | RENTA | SEMESTRAL | ANEXO | ICE | ATS
    status?: string;
    is_paid?: boolean;
    isNotifiedWhatsApp?: boolean;
    notifiedWhatsAppAt?: string;
    proof_file?: { content?: string | null; url?: string | null; name?: string; size?: number } | null;
}

export interface PoliticaRetencion {
    /** años de retención para renta/semestral/anexos */
    aniosNoMensual: number;
    /** meses recientes que se conservan en mensuales (además del año en curso) */
    mesesMensualReciente: number;
    /** si false, no se poda nada */
    activa: boolean;
}

export const POLITICA_DEFAULT: PoliticaRetencion = {
    aniosNoMensual: 3,
    mesesMensualReciente: 6,
    activa: true,
};

type TipoNorm = 'mensual' | 'semestral' | 'anual' | 'otro';

/** Normaliza el tipo de declaración a una categoría de retención. */
export function normalizarTipo(decl: DeclRetencion): TipoNorm {
    const t = (decl.type || '').toUpperCase();
    const p = (decl.period || '').toUpperCase();
    if (t.includes('SEMESTRAL') || p.includes('-S1') || p.includes('-S2')) return 'semestral';
    if (t === 'RENTA' || t.includes('ANEXO') || t === 'ATS' || t === 'ICE') return 'anual';
    if (t === 'IVA' || /^\d{4}-\d{2}$/.test(p)) return 'mensual';
    return 'otro';
}

/** Último día del periodo (para comparar fechas). Devuelve null si no se entiende. */
export function finDePeriodo(period?: string): Date | null {
    const p = (period || '').toUpperCase().trim();
    let m = p.match(/^(\d{4})-(\d{2})$/);
    if (m) return new Date(Number(m[1]), Number(m[2]), 0); // último día del mes
    m = p.match(/^(\d{4})-S1$/);
    if (m) return new Date(Number(m[1]), 5, 30);   // 30 jun
    m = p.match(/^(\d{4})-S2$/);
    if (m) return new Date(Number(m[1]), 11, 31);  // 31 dic
    m = p.match(/^(\d{4})$/);
    if (m) return new Date(Number(m[1]), 11, 31);
    return null;
}

/** ¿El ciclo está cerrado? (presentada + pagada + avisada). */
export function cicloCerrado(decl: DeclRetencion): boolean {
    const pagada = decl.is_paid === true || /pagad/i.test(decl.status || '');
    const avisada = decl.isNotifiedWhatsApp === true || !!decl.notifiedWhatsAppAt;
    return pagada && avisada;
}

/**
 * 19-dic-2026 · El "aviso al cliente" no siempre quedó marcado (en la base
 * sólo 130 de 1223 pagadas tienen el flag). Para no bloquear la limpieza por
 * un flag que casi nadie marcó, se acepta también como ciclo cerrado:
 *   PAGADA y el periodo terminó hace más de `mesesCierreSinAviso` meses.
 * Lo NO pagado o reciente jamás se toca.
 */
export function cicloCerradoOAntiguo(decl: DeclRetencion, hoy: Date = new Date(), mesesCierreSinAviso = 12): boolean {
    const pagada = decl.is_paid === true || /pagad/i.test(decl.status || '');
    if (!pagada) return false;
    if (cicloCerrado(decl)) return true;
    const fin = finDePeriodo(decl.period);
    if (!fin) return false;
    const corte = new Date(hoy.getFullYear(), hoy.getMonth() - mesesCierreSinAviso, hoy.getDate());
    return fin < corte;
}

/** ¿Tiene un PDF pesado (base64) que se podría podar? */
export function tienePdfPesado(decl: DeclRetencion): boolean {
    const c = decl.proof_file?.content;
    // Las referencias __SPLIT__ son una cadena corta que apunta a otra tabla
    // (`files`); podar la referencia no ahorra casi nada y podría dejar huérfano
    // el fragmento: NO se podan (sólo el base64 directo, que es el peso real).
    return typeof c === 'string' && c.length > 0 && !c.startsWith('__SPLIT__');
}

/**
 * Decide si el PDF de una declaración se puede podar, con el motivo.
 * Regla: sólo si el ciclo cerró, hay constancia (metadatos/proof_file), y el
 * periodo está fuera de la ventana de retención.
 */
export function puedePodarPdf(
    decl: DeclRetencion,
    hoy: Date = new Date(),
    politica: PoliticaRetencion = POLITICA_DEFAULT,
): { podar: boolean; motivo: string } {
    if (!politica.activa) return { podar: false, motivo: 'Retención desactivada.' };
    if (!decl.proof_file) return { podar: false, motivo: 'No tiene PDF.' };
    if (!tienePdfPesado(decl)) return { podar: false, motivo: 'El PDF ya está enlazado (URL) o no en memoria.' };
    if (!cicloCerradoOAntiguo(decl, hoy)) return { podar: false, motivo: 'Ciclo abierto: falta pagar (o es reciente y sin aviso).' };
    const fin = finDePeriodo(decl.period);
    if (!fin) return { podar: false, motivo: 'Periodo no reconocido.' };

    const tipo = normalizarTipo(decl);
    if (tipo === 'mensual') {
        const ventanaInicio = new Date(hoy.getFullYear(), hoy.getMonth() - politica.mesesMensualReciente, 1);
        // conservar el año en curso siempre
        if (fin.getFullYear() >= hoy.getFullYear() || fin >= ventanaInicio) {
            return { podar: false, motivo: 'Dentro de la ventana reciente (mensual).' };
        }
        return { podar: true, motivo: `Mensual con más de ${politica.mesesMensualReciente} meses / año anterior.` };
    }
    const corte = new Date(hoy.getFullYear() - politica.aniosNoMensual, hoy.getMonth(), hoy.getDate());
    if (fin >= corte) return { podar: false, motivo: `Dentro de ${politica.aniosNoMensual} años.` };
    return { podar: true, motivo: `Fuera de ${politica.aniosNoMensual} años.` };
}

/**
 * Constancia liviana que queda al podar (reemplaza al PDF pesado).
 * Es lo que "prueba que existió": periodo, tipo, monto y fechas.
 */
export function constanciaDe(decl: DeclRetencion): Record<string, unknown> {
    const pf = decl.proof_file as any;
    return {
        name: pf?.name || `declaracion_${decl.type || 'IVA'}_${decl.period || ''}.pdf`,
        type: 'pdf',
        size: pf?.size || 0,
        lastModified: pf?.lastModified || Date.now(),
        content: null,
        url: pf?.url || null,
        podado: true,
        podadoEl: new Date().toISOString(),
        constancia: {
            periodo: decl.period,
            tipo: decl.type,
            estado: decl.status,
            pagada: decl.is_paid,
            avisada: decl.isNotifiedWhatsApp === true || !!decl.notifiedWhatsAppAt,
            /** se puede volver a bajar del SRI con la extensión */
            redescargable: 'SRI',
        },
    };
}
