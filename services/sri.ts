
import { SRI_DUE_DATES, SRI_RENTA_GENERAL_MARCH, SRI_RENTA_RIMPE_MAY } from '../constants';
import { Client, TaxRegime, Declaration, DeclarationStatus } from '../types';
import { format, differenceInCalendarDays, subMonths, subYears, getYear, getMonth } from 'date-fns';
import { es } from 'date-fns/locale';
import { db } from './db';
import { signPublicStorageUrl } from './fileService';

interface ValidationResult {
    isValid: boolean;
    message?: string;
}

export interface SRIPublicData {
    name: string;
    activity?: string;
    status?: string;
    address?: string;
    phone?: string;
}

export const validateRuc = (ruc: string): ValidationResult => {
    if (!ruc || ruc.trim() === '') {
        return { isValid: false, message: 'El RUC es obligatorio.' };
    }
    if (!/^\d{13}$/.test(ruc)) {
        return { isValid: false, message: 'El RUC debe tener 13 dígitos numéricos.' };
    }
    if (!ruc.endsWith('001')) {
        return { isValid: false, message: 'El RUC debe terminar en "001".' };
    }
    return { isValid: true };
};

export interface SriPasswordStatusInfo {
    isUpdated: boolean;
    label: string;
    tooltip: string;
    dateStr?: string;
}

export const isSriPasswordUpdated = (client: Client): SriPasswordStatusInfo => {
    if (!client || (!client.sriPassword && !(client as any).sri_password)) {
        return { isUpdated: false, label: 'Sin Clave', tooltip: 'Sin clave SRI registrada' };
    }

    // 1. Telemetría de Auditoría Real por Nueva Luz 3.0 (Supabase)
    const sriCred = (client.taxProfile as any)?.sriCredencial;
    if (sriCred) {
        if (sriCred.estado === 'incorrecta') {
            return { isUpdated: false, label: 'Rechazada', tooltip: `🔴 Clave SRI Rechazada: ${sriCred.motivo || 'Incorrecta'}` };
        }
        if (sriCred.estado === 'bloqueada') {
            return { isUpdated: false, label: 'Bloqueada', tooltip: `⛔ Cuenta SRI Bloqueada por exceso de intentos` };
        }
        if (sriCred.estado === 'caducada') {
            return { isUpdated: false, label: 'Caducada', tooltip: `🟡 El SRI exige cambio de clave` };
        }
        if (sriCred.estado === 'ok' || sriCred.ultimo_ingreso) {
            const formattedDate = sriCred.ultimo_ingreso 
                ? new Date(sriCred.ultimo_ingreso).toLocaleDateString('es-EC', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
                : '';
            return {
                isUpdated: true,
                label: 'Operativa',
                tooltip: `🟢 Clave Verificada por Nueva Luz (Último acceso SRI: ${formattedDate || 'Confirmado'})`,
                dateStr: formattedDate
            };
        }
    }

    const pass = (client.sriPassword || (client as any).sri_password || '').trim();
    if (pass.endsWith('@')) {
        return { isUpdated: true, label: 'Clave @', tooltip: '🔑 Clave SRI Actualizada (termina en @)' };
    }

    if (client.sriPasswordUpdatedAt) {
        const updateDate = new Date(client.sriPasswordUpdatedAt);
        if (!isNaN(updateDate.getTime())) {
            const now = new Date();
            const isSameMonth = updateDate.getMonth() === now.getMonth() && updateDate.getFullYear() === now.getFullYear();
            const daysDiff = (now.getTime() - updateDate.getTime()) / (1000 * 60 * 60 * 24);

            if (isSameMonth || daysDiff <= 35) {
                const monthName = updateDate.toLocaleDateString('es-EC', { month: 'short' });
                const formattedDate = updateDate.toLocaleDateString('es-EC', { day: '2-digit', month: '2-digit', year: 'numeric' });
                return {
                    isUpdated: true,
                    label: `Clave ${monthName}`,
                    tooltip: `🔑 Clave SRI Actualizada el ${formattedDate} (${monthName})`,
                    dateStr: formattedDate
                };
            }
        }
    }

    return { isUpdated: false, label: 'Clave *', tooltip: '⚠️ Clave SRI Pendiente de cambio' };
};

export const validateIdentifier = (identifier: string): ValidationResult => {
    if (!identifier || identifier.trim() === '') {
        return { isValid: false, message: 'El identificador es obligatorio.' };
    }
    if (!/^\d+$/.test(identifier)) {
        return { isValid: false, message: 'El identificador debe contener solo dígitos.' };
    }
    if (identifier.length === 13) {
        return validateRuc(identifier);
    }
    if (identifier.length === 10) {
        // Basic cedula validation (length and numeric is already checked)
        return { isValid: true };
    }
    return { isValid: false, message: 'Debe ser un RUC de 13 dígitos o Cédula de 10 dígitos.' };
};

export const getIdentifierSortKey = (identifier: string | undefined): number => {
    if (!identifier || identifier.length < 9) {
        return 99; // Sort items without a valid identifier last
    }
    const digit = parseInt(identifier[8], 10);
    // SRI Calendar Logic: 1 (10th) -> ... -> 9 (26th) -> 0 (28th)
    // So '0' must be treated as 10 to sort at the end.
    return digit === 0 ? 10 : digit;
};

/**
 * Genera un link de WhatsApp manejando códigos internacionales y prefijos.
 * Si el número ya tiene +, lo deja como está (limpiando otros caracteres).
 * Si no tiene +, aplica lógica inteligente.
 */
export const getWhatsAppUrl = (phone: string, message?: string): string => {
    if (!phone) return '#';
    
    // Si ya tiene +, asumimos que el usuario sabe lo que hace
    if (phone.includes('+')) {
        const cleanPhone = phone.replace(/[^+0-9]/g, '');
        const baseUrl = `https://wa.me/${cleanPhone.replace('+', '')}`;
        return message ? `${baseUrl}?text=${encodeURIComponent(message)}` : baseUrl;
    }

    let cleanPhone = phone.replace(/\D/g, ''); 
    
    // Si empieza con 51, es Perú, no tocamos el prefijo
    if (cleanPhone.startsWith('51') && cleanPhone.length >= 11) {
        // Ya tiene el código de Perú
    } else if (cleanPhone.startsWith('593')) {
        // Ya tiene el código de Ecuador
    } else if (cleanPhone.startsWith('0')) {
        // Número local Ecuador (ej: 09...) -> 5939...
        cleanPhone = '593' + cleanPhone.substring(1);
    } else {
        // Default a Ecuador si no tiene nada claro
        cleanPhone = '593' + cleanPhone;
    }

    const baseUrl = `https://wa.me/${cleanPhone}`;
    return message ? `${baseUrl}?text=${encodeURIComponent(message)}` : baseUrl;
};

export const validateSriPassword = (password: string): { isValid: boolean, criteria: { length: boolean, uppercase: boolean, lowercase: boolean, number: boolean, special: boolean } } => {
    const criteria = {
        length: password.length >= 8,
        uppercase: /[A-Z]/.test(password),
        lowercase: /[a-z]/.test(password),
        number: /\d/.test(password),
        special: /[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(password),
    };
    const isValid = Object.values(criteria).every(Boolean);
    return { isValid, criteria };
};


/**
 * ¿El RUC es de una sociedad (persona jurídica)?
 * En Ecuador el 3.er dígito del RUC identifica la naturaleza:
 *   9 = persona jurídica / sociedad · 6 = entidad pública.
 */
export const esRucSociedad = (ruc: string | undefined | null): boolean => {
  const limpio = String(ruc || '').replace(/\D/g, '');
  if (limpio.length !== 13) return false;
  return limpio[2] === '9';
};

export const getNinthDigit = (ruc: string): number => {
    if (ruc.length < 9) return -1;
    return parseInt(ruc[8], 10);
};

/**
 * Determina la frecuencia efectiva de IVA de un cliente:
 * - 'Popular': RIMPE Negocio Popular o sin IVA (excluido de IVA por Art. 97.6 LRTI, solo Renta Anual en Mayo)
 * - 'Semestral': RIMPE Emprendedor (por defecto legal) o configurado explícitamente como 'Semestral'
 * - 'Mensual': Régimen General o cliente que optó explícitamente por IVA Mensual
 */
export function getClientIvaFrequency(client: Pick<Client, 'regime' | 'taxProfile'>, fecha: Date = new Date()): 'Mensual' | 'Semestral' | 'Popular' {
    if (client.regime === TaxRegime.RimpeNegocioPopular || client.taxProfile?.ivaFrequency === 'Ninguno') {
        return 'Popular';
    }
    // 21-dic-2026 · Cambio automático a mensual: si el cliente tiene fecha de
    // pase a IVA mensual (p. ej. un Emprendedor semestral que el SRI pasa a
    // mensual desde 13/08/2027) y ya llegó esa fecha, se trata como Mensual.
    if (esIvaMensualDesde(client.taxProfile?.ivaCambioMensualDesde, fecha)) {
        return 'Mensual';
    }
    if (client.taxProfile?.ivaFrequency === 'Semestral') {
        return 'Semestral';
    }
    if (client.taxProfile?.ivaFrequency === 'Mensual') {
        return 'Mensual';
    }
    if (client.regime === TaxRegime.RimpeEmprendedor) {
        return 'Semestral';
    }
    return 'Mensual';
}

/**
 * 21-dic-2026 · ¿La fecha de pase a IVA mensual ya llegó? (YYYY-MM-DD, UTC).
 * Si no hay fecha o es inválida → false (no cambia nada).
 */
export function esIvaMensualDesde(fechaCambio?: string | null, ahora: Date = new Date()): boolean {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(fechaCambio || ''));
    if (!m) return false;
    const cambio = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const hoy = Date.UTC(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
    return cambio <= hoy;
}

/**
 * Lógica Central de Periodos (Actualizada: Prioridad Mensual/Semestral vía TaxProfile y Régimen Legal)
 */
export const getPeriod = (client: Pick<Client, 'taxProfile' | 'regime' | 'declarations'>, date: Date, overrideFrequency?: 'Mensual' | 'Semestral' | 'Ninguno' | 'Anual' | 'all'): string => {
    const currentYear = getYear(date);
    const prevYearStr = (currentYear - 1).toString();
    const month = getMonth(date); // 0-11

    // 1. REGLA: Si es RIMPE Negocio Popular, Ninguno u override Anual, la obligación principal SIEMPRE es Anual.
    if (client.regime === TaxRegime.RimpeNegocioPopular || client.taxProfile?.ivaFrequency === 'Ninguno' || overrideFrequency === 'Anual' || overrideFrequency === 'Ninguno') {
        return prevYearStr;
    }

    // 2. REGLA: Determinar la frecuencia efectiva de IVA
    let effectiveFreq: 'Mensual' | 'Semestral';
    if (overrideFrequency === 'Semestral') {
        effectiveFreq = 'Semestral';
    } else if (overrideFrequency === 'Mensual') {
        effectiveFreq = 'Mensual';
    } else {
        const clientFreq = getClientIvaFrequency(client, date);
        effectiveFreq = clientFreq === 'Semestral' ? 'Semestral' : 'Mensual';
    }

    if (effectiveFreq === 'Semestral') {
        // Habilitar un mes antes del vencimiento oficial (Junio para S1, Diciembre para S2)
        if (month === 5) {
            return `${currentYear}-S1`;
        }
        if (month === 11) {
            return `${currentYear}-S2`;
        }
        if (month < 5) { // Ene-May
            return `${currentYear - 1}-S2`;
        } else { // Jul-Nov
            return `${currentYear}-S1`;
        }
    }

    if (effectiveFreq === 'Mensual') {
        const declarationMonth = subMonths(date, 1);
        return format(declarationMonth, 'yyyy-MM');
    }

    // Fallback por defecto a mensual para Devoluciones u otros casos no especificados
    const fallbackDate = subMonths(date, 1);
    return format(fallbackDate, 'yyyy-MM');
};

/**
 * Determina si el cliente requiere declaraciones de IVA (Mensual/Semestral).
 * Los Negocios Populares NO requieren IVA.
 */
export const requiresIva = (client: Pick<Client, 'regime' | 'taxProfile'>): boolean => {
    if (client.regime === TaxRegime.RimpeNegocioPopular) return false;
    if (client.taxProfile?.ivaFrequency === 'Ninguno') return false;
    return true;
};


export const getDueDate = (client: Pick<Client, 'ruc' | 'regime' | 'taxProfile'>, referenceDate: Date): Date | null => {
    const ninthDigit = getNinthDigit(client.ruc);
    if (ninthDigit === -1 || !(ninthDigit in SRI_DUE_DATES)) {
        return null;
    }
    const day = SRI_DUE_DATES[ninthDigit];

    return new Date(referenceDate.getFullYear(), referenceDate.getMonth(), day);
};

export const getAnnualIncomeTaxDueDate = (client: Pick<Client, 'ruc' | 'regime'>, declarationYear: number): Date | null => {
    const ninthDigit = getNinthDigit(client.ruc);
    if (ninthDigit === -1 || !(ninthDigit in SRI_DUE_DATES)) return null;
    const day = SRI_DUE_DATES[ninthDigit];

    // Personas naturales: Régimen General en marzo; TODO el RIMPE (Negocio
    // Popular y Emprendedor) en mayo. Fuente: SRI, Boletín 026-2026 «Personas
    // naturales del RIMPE deben declarar el impuesto a la renta de 2025» (mayo).
    // Las sociedades RIMPE declaran en abril (ver getIncomeTaxSociedadesDueDate).
    let month = SRI_RENTA_GENERAL_MARCH;

    if (client.regime === TaxRegime.RimpeNegocioPopular || client.regime === TaxRegime.RimpeEmprendedor) {
        month = SRI_RENTA_RIMPE_MAY;
    }

    return new Date(declarationYear + 1, month, day);
};

export const getAnexoDueDate = (declarationYear: number): Date => {
    return new Date(declarationYear + 1, 1, 28);
};


export const getDaysUntilDue = (dueDate: Date | null): number | null => {
    if (!dueDate) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(dueDate);
    target.setHours(0, 0, 0, 0);
    return differenceInCalendarDays(target, today);
}

/** Cuándo se presenta el período: mensual → mes siguiente; S1 → julio; S2 → enero del año siguiente. */
export const presentacionDePeriodo = (period: string): string => {
    const p = String(period || '').trim();
    const meses = [
        'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
        'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
    ];
    const mensual = p.match(/^(\d{4})-(\d{2})$/);
    if (mensual) {
        const y = Number(mensual[1]);
        const mes = Number(mensual[2]);
        if (mes >= 1 && mes <= 12) {
            const siguiente = new Date(y, mes, 1); // índice mes = mes siguiente
            return `${meses[siguiente.getMonth()]} ${siguiente.getFullYear()}`;
        }
    }
    const semestral = p.match(/^(\d{4})-S([12])$/i);
    if (semestral) {
        return semestral[2] === '1'
            ? `julio ${semestral[1]}`
            : `enero ${Number(semestral[1]) + 1}`;
    }
    return '';
};

export const formatPeriodForDisplay = (period: string): string => {
    if (!period) return 'N/A';
    // Normalizar formato semestral alternativo (2025-2S -> 2025-S2) para compatibilidad con datos históricos
    period = period.replace(/(20\d{2})-([12])S/i, '$1-S$2');
    if (period.length === 4) { // Annual
        return `Renta Anual ${period}`;
    }
    if (period.includes('-S')) { // Semestral
        const [year, semester] = period.split('-S');
        const semesterText = semester === '1' ? '1er Semestre (Ene - Jun)' : '2do Semestre (Jul - Dic)';
        return `IVA ${semesterText} ${year}`;
    }
    if (period.includes('-')) { // Monthly
        const [year, month] = period.split('-');
        const monthNum = parseInt(month, 10);
        const MESES_COMPLETOS = [
            'ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO',
            'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'
        ];
        const monthName = MESES_COMPLETOS[monthNum - 1] || (format(new Date(parseInt(year), monthNum - 1, 1), 'MMMM', { locale: es }) || '').toUpperCase();
        
        // Specifier for different forms if encoded in period or context
        if (period.includes(':ICE')) return `ICE ${monthName} ${year}`;
        if (period.includes(':ANEXO_ICE')) return `Anexo ICE ${monthName} ${year}`;
        
        return `${monthName} ${year}`;
    }
    if (period.includes(':PVP')) return `Anexo PVP ${period.split(':')[0]}`;
    return period;
};

/**
 * Detecta si un período fiscal corresponde a una fecha futura respecto al mes/año actual.
 * Soporta formatos mensuales (YYYY-MM), semestrales (YYYY-S1, YYYY-S2) y anuales (YYYY).
 */
export const isFuturePeriod = (p: string): boolean => {
    if (!p) return false;
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const cleanPeriod = p.split(':')[0];
    if (cleanPeriod.includes('-S')) {
        const [yStr, sStr] = cleanPeriod.split('-S');
        const y = parseInt(yStr, 10);
        const s = parseInt(sStr, 10);
        const currentS = currentMonth <= 6 ? 1 : 2;
        return y > currentYear || (y === currentYear && s > currentS);
    }
    if (cleanPeriod.length === 7 && cleanPeriod.includes('-')) {
        const [yStr, mStr] = cleanPeriod.split('-');
        const y = parseInt(yStr, 10);
        const m = parseInt(mStr, 10);
        return y > currentYear || (y === currentYear && m > currentMonth);
    }
    if (cleanPeriod.length === 4 && !isNaN(Number(cleanPeriod))) {
        const y = parseInt(cleanPeriod, 10);
        return y > currentYear;
    }
    return false;
};

/**
 * Formatea una fecha de manera segura evitando el error "Invalid time value"
 */
export const safeFormat = (dateInput: any, formatStr: string, options?: any): string => {
    try {
        if (!dateInput) return 'N/A';
        
        let date: Date;
        if (dateInput instanceof Date) {
            date = dateInput;
        } else if (typeof dateInput === 'string') {
            // Manejar fechas ISO y fechas simples YYYY-MM-DD
            if (dateInput.length === 10 && dateInput.includes('-')) {
                date = new Date(dateInput + 'T12:00:00');
            } else {
                date = new Date(dateInput);
            }
        } else {
            return 'N/A';
        }

        if (isNaN(date.getTime())) return 'N/A';
        
        return format(date, formatStr, { locale: es, ...options });
    } catch (e) {
        return 'N/A';
    }
};

export const getNextPeriod = (period: string): string => {
    if (!period) return '';
    // Normalizar formato semestral alternativo (2025-2S -> 2025-S2)
    period = period.replace(/(20\d{2})-([12])S/i, '$1-S$2');
    if (period.includes('-S')) {
        const [yearStr, semester] = period.split('-S');
        const year = parseInt(yearStr, 10);
        if (semester === '1') {
            return `${year}-S2`;
        } else {
            return `${year + 1}-S1`;
        }
    }
    if (period.length === 4) { // Annual
        const year = parseInt(period, 10);
        return `${year + 1}`;
    }
    if (period.includes('-')) { // Monthly
        const [yearStr, monthStr] = period.split('-');
        let year = parseInt(yearStr, 10);
        let month = parseInt(monthStr, 10);
        if (month === 12) {
            month = 1;
            year += 1;
        } else {
            month += 1;
        }
        return `${year}-${month.toString().padStart(2, '0')}`;
    }
    return period;
};

export const getDueDateForPeriod = (client: Client, period: string): Date | null => {
    if (!period) return null;
    
    // Normalizar formato semestral alternativo (2025-2S -> 2025-S2)
    period = period.replace(/(20\d{2})-([12])S/i, '$1-S$2');

    // Anexo PVP: Always Jan 1st - 5th
    if (period.includes(':PVP')) {
        const year = parseInt(period.split(':')[0], 10);
        return new Date(year, 0, 5); // January 5th
    }

    let referenceDate: Date;
    if (period.includes('-S')) {
        const [year, semester] = period.split('-S');
        if (semester === '1') {
            referenceDate = new Date(parseInt(year), 6, 1); // July 1st of same year
        } else {
            referenceDate = new Date(parseInt(year) + 1, 0, 1); // Jan 1st of next year
        }
        return getDueDate(client, referenceDate);
    } else if (period.length === 4) {
        return getAnnualIncomeTaxDueDate(client, parseInt(period, 10));
    } else if (period.includes('-')) {
        const cleanPeriod = period.split(':')[0]; // Remove :ICE etc
        const [year, month] = cleanPeriod.split('-');
        
        // Devolución IVA Tercera Edad handle - now via taxProfile
        if (client.taxProfile?.hasActiveDevolucionIva) {
            return new Date(parseInt(year), parseInt(month), 0);
        }
        
        referenceDate = new Date(parseInt(year), parseInt(month), 1);
        return getDueDate(client, referenceDate);
    }
    return null;
}

export const getPeriodEndDate = (period: string): Date | null => {
    // Normalizar formato semestral alternativo (2025-2S -> 2025-S2)
    period = period.replace(/(20\d{2})-([12])S/i, '$1-S$2');
    if (period.includes('-S')) {
        const [yearStr, semester] = period.split('-S');
        const year = parseInt(yearStr, 10);
        const month = semester === '1' ? 5 : 11;
        return new Date(year, month + 1, 0);
    }
    if (period.length === 4) {
        return new Date(parseInt(period, 10), 11, 31);
    }
    if (period.includes('-')) {
        const [yearStr, monthStr] = period.split('-');
        return new Date(parseInt(yearStr, 10), parseInt(monthStr, 10), 0);
    }
    return null;
};

export const isPeriodInThePast = (period: string, referenceDate: Date): boolean => {
    const periodEndDate = getPeriodEndDate(period);
    if (!periodEndDate) return false;
    const refDate = new Date(referenceDate);
    refDate.setHours(0, 0, 0, 0);
    return refDate > periodEndDate;
};

// ... (SRI Fetch Logic remains same)
export const fetchSRIPublicData = async (identifier: string): Promise<SRIPublicData | null> => {
    if (!identifier || (identifier.length !== 10 && identifier.length !== 13)) return null;
    const rucToQuery = identifier.length === 10 ? `${identifier}001` : identifier;

    const fetchWithTimeout = async (url: string, timeout = 8000) => {
        const controller = new AbortController();
        const id = setTimeout(() => controller.abort(), timeout);
        try {
            const response = await fetch(url, { signal: controller.signal });
            clearTimeout(id);
            return response;
        } catch (error) {
            clearTimeout(id);
            throw error;
        }
    };

    try {
        const targetUrl = `https://srienlinea.sri.gob.ec/movil-servicios/api/v1.0/contribuyente/${rucToQuery}`;

        // Rutas, en orden. La directa solo funciona donde no hay CORS —una
        // extensión sobre el propio portal, por ejemplo—; desde el navegador
        // hace falta un proxy.
        //
        // Primero el proxy propio del estudio: un Cloudflare Worker
        // (workers/sri-ruc-proxy) que sólo consulta el padrón público del SRI,
        // con CORS para santiagocordova.com, Vercel y localhost. Reemplaza a
        // corsproxy.io, que desde 2026 devuelve HTTP 403 `keyless_legacy_url`.
        // VITE_SRI_PROXY_URL permite apuntar a otro despliegue.
        const sriProxy = ((import.meta as any)?.env?.VITE_SRI_PROXY_URL || 'https://sri-ruc-proxy.santiagocordova.workers.dev').replace(/\/$/, '');
        const proxyKey = (import.meta as any)?.env?.VITE_CORS_PROXY_KEY;
        const rutas = [
            `${sriProxy}/ruc/${rucToQuery}`,
            targetUrl,
            proxyKey
                ? `https://corsproxy.io/?key=${proxyKey}&url=${encodeURIComponent(targetUrl)}`
                : null
        ].filter(Boolean) as string[];

        let response: Response | null = null;
        for (const url of rutas) {
            try {
                const r = await fetchWithTimeout(url);
                if (r.ok) { response = r; break; }
            } catch (e) { /* se prueba la siguiente */ }
        }

        if (!response) {
            console.warn(
                '[SRI] No se pudo consultar el padrón público. Desde el navegador hace falta un proxy: ' +
                'definí VITE_CORS_PROXY_KEY, o hacé la consulta desde la extensión, que corre en el propio portal.'
            );
            return null;
        }

        {
            // El WAF del SRI responde HTTP 200 con una página HTML de rechazo
            // («Request Rejected»), así que `response.ok` no alcanza para saber
            // si contestó de verdad.
            const cuerpo = await response.text();
            if (!cuerpo.trim().startsWith('{')) {
                console.warn('[SRI] El padrón devolvió algo que no es JSON (probablemente el WAF rechazó la consulta).');
                return null;
            }
            const data = JSON.parse(cuerpo);
            if (data && (data.razonSocial || data.nombreComercial)) {
                let activity = data.actividadEconomicaPrincipal;
                if (!activity && data.actividadesEconomicas && Array.isArray(data.actividadesEconomicas)) {
                    const mainActivity = data.actividadesEconomicas.find((a: any) => a.estado === 'A');
                    activity = mainActivity ? mainActivity.nombreActividad : data.actividadesEconomicas[0]?.nombreActividad;
                }
                let fullAddress = '';
                if (data.establecimientos && Array.isArray(data.establecimientos)) {
                    const matriz = data.establecimientos.find((e: any) => e.tipoEstablecimiento === 'MATRIZ' && e.estado === 'ABIERTO') || data.establecimientos[0];
                    if (matriz) {
                        const parts = [matriz.calle, matriz.numero, matriz.interseccion].filter(Boolean);
                        fullAddress = parts.join(' ').trim();
                    }
                }
                return {
                    name: data.razonSocial || data.nombreComercial || '',
                    status: data.estado || 'DESCONOCIDO',
                    activity: activity,
                    address: fullAddress
                };
            }
        }
    } catch (e) {
        console.log("SRI Movil API falló o timeout, intentando método alternativo...");
    }
    return null;
};

/**
 * Generates a localized, time-aware WhatsApp notification message for tax declarations.
 */
export const generateDeclarationWhatsAppMessage = (
    clientName: string,
    type: string,
    period: string,
    amount: number,
    isPaid: boolean
): string => {
    const now = new Date();
    const hour = now.getHours();
    let greeting = 'Buen día';
    if (hour >= 12 && hour < 19) greeting = 'Buenas tardes';
    else if (hour >= 19 || hour < 5) greeting = 'Buenas noches';

    const name = clientName.split(' ')[0];
    const formattedPeriod = formatPeriodForDisplay(period);
    
    // Identificar claramente si es semestral, mensual o renta anual
    const isSemestral = period.includes('-S');
    const isAnual = period.length === 4 || (type && type.toUpperCase().includes('RENTA'));
    
    let obligationLabel = 'Declaración Mensual de IVA';
    if (isSemestral) {
        obligationLabel = 'Declaración Semestral de IVA';
    } else if (isAnual) {
        obligationLabel = 'Declaración Anual de Impuesto a la Renta';
    } else if (type && type !== 'IVA') {
        obligationLabel = `Declaración de ${type}`;
    }

    let msg = `¡Hola ${name}! 👋 ${greeting}. Le saluda Santiago Córdova (SC TRIBUTARIO).\n\n` +
              `Le informo que su **${obligationLabel}** correspondiente al ciclo fiscal **${formattedPeriod}** ya fue procesada y presentada con éxito ante el Servicio de Rentas Internas (SRI). Adjunto su comprobante oficial.\n\n`;
    
    if (isPaid) {
        msg += `✅ El cobro de honorarios profesionales por este trámite se encuentra cancelado. ¡Muchas gracias por su puntualidad y confianza!`;
    } else if (amount > 0) {
        msg += `📌 El valor total de honorarios profesionales por este trámite es de **$${amount.toFixed(2)}**.\nPuede realizar el pago mediante transferencia o depósito bancario.\n\n¡Muchas gracias por su preferencia!`;
    } else {
        msg += `¡Muchas gracias por su preferencia y confianza!`;
    }
    
    return msg;
};

/**
 * Descarga de manera robusta un archivo guardado (PDF, imagen, etc.) 
 * Soportando Blob URLs, URLs externas (HTTP/HTTPS), Data URLs, Base64 y fragmentación en la nube (__SPLIT__:).
 */
export const downloadStoredFile = async (fileObj: any, defaultName: string = 'comprobante.pdf'): Promise<boolean> => {
    if (!fileObj) return false;

    try {
        let fileName = fileObj.name || defaultName;
        let content = fileObj.content || fileObj.url || (typeof fileObj === 'string' ? fileObj : null);

        // Si el archivo está dividido (__SPLIT__:) en la base de datos/nube, reensamblarlo
        if (content && (content.startsWith('__SPLIT__:') || content.startsWith('__SPLIT__Solid'))) {
            try {
                const resolved = await db.rejoinLargeFiles({ content, proof_file: fileObj });
                if (resolved) {
                    if (resolved.content && !resolved.content.startsWith('__SPLIT__:')) {
                        content = resolved.content;
                    } else if (resolved.proof_file?.content && !resolved.proof_file.content.startsWith('__SPLIT__:')) {
                        content = resolved.proof_file.content;
                    }
                }
            } catch (err) {
                console.error("Error al reensamblar archivo grande desde la nube:", err);
            }
        }

        if (!content || typeof content !== 'string' || content.startsWith('__SPLIT__:')) {
            console.error("Contenido de archivo no disponible o corrupto");
            return false;
        }

        // Buckets privados: firmar URLs públicas de Supabase antes de descargar
        if (content.startsWith('http') && content.includes('/storage/v1/object/public/')) {
            content = await signPublicStorageUrl(content);
        }

        // Caso 1: Es una URL HTTP, HTTPS o Blob directamente
        if (content.startsWith('http://') || content.startsWith('https://') || content.startsWith('blob:')) {
            try {
                // Descargar el blob real para forzar la descarga nativa del navegador con su nombre correcto
                const res = await fetch(content);
                if (res.ok) {
                    const blob = await res.blob();
                    const blobUrl = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = blobUrl;
                    a.download = fileName;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
                    return true;
                }
            } catch (fetchErr) {
                console.warn("Descarga directa vía fetch falló, abriendo en ventana:", fetchErr);
            }

            // Fallback: Abrir en pestaña nueva si el fetch directo fue bloqueado
            const a = document.createElement('a');
            a.href = content;
            a.download = fileName;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            return true;
        }

        // Caso 2: Es Data URL o Base64
        let base64Data = content;
        let mimeType = 'application/pdf';

        if (content.startsWith('data:')) {
            const parts = content.split(';');
            mimeType = parts[0].replace('data:', '') || 'application/pdf';
            base64Data = content.substring(content.indexOf(',') + 1);
        }

        // Limpiar espacios, saltos de línea y formateo inválido
        base64Data = base64Data.trim().replace(/[\r\n\s]/g, '');
        
        // Corregir relleno Base64 (padding '=') si faltara
        while (base64Data.length % 4 !== 0) {
            base64Data += '=';
        }

        // Decodificar binary string
        const binaryString = window.atob(base64Data);
        const len = binaryString.length;
        const bytes = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
            bytes[i] = binaryString.charCodeAt(i);
        }

        const blob = new Blob([bytes], { type: mimeType });
        const blobUrl = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
        return true;
    } catch (err) {
        console.error("Error al descargar archivo guardado:", err);
        return false;
    }
};

export interface SriClaveValidationResult {
    isValid: boolean;
    clave: string;
    fechaEmision?: string;
    tipoComprobante?: string;
    tipoComprobanteNombre?: string;
    rucEmisor?: string;
    ambiente?: 'Pruebas' | 'Producción';
    serie?: string;
    secuencial?: string;
    codigoNumerico?: string;
    digitoVerificadorCalculado?: string;
    digitoVerificadorReal?: string;
    errorReason?: string;
}

export const validateSriClaveAcceso = (clave: string): SriClaveValidationResult => {
    const clean = (clave || '').replace(/\D/g, '');
    if (clean.length !== 49) {
        return {
            isValid: false,
            clave: clean,
            errorReason: `Longitud incorrecta: posee ${clean.length} dígitos. La Clave de Acceso SRI debe contener exactamente 49 dígitos.`
        };
    }

    const clave48 = clean.substring(0, 48);
    const digitoReal = clean.substring(48, 49);

    let peso = 2;
    let suma = 0;
    for (let i = clave48.length - 1; i >= 0; i--) {
        suma += parseInt(clave48[i], 10) * peso;
        peso++;
        if (peso > 7) peso = 2;
    }
    const residuo = suma % 11;
    let digitoCalculado = 11 - residuo;
    if (digitoCalculado === 11) digitoCalculado = 0;
    if (digitoCalculado === 10) digitoCalculado = 1;

    const isValid = String(digitoCalculado) === digitoReal;

    const day = clean.substring(0, 2);
    const month = clean.substring(2, 4);
    const year = clean.substring(4, 8);
    const tipo = clean.substring(8, 10);
    const ruc = clean.substring(10, 23);
    const amb = clean.substring(23, 24);
    const estab = clean.substring(24, 27);
    const pto = clean.substring(27, 30);
    const sec = clean.substring(30, 39);
    const codNum = clean.substring(39, 47);

    const tiposMap: Record<string, string> = {
        '01': 'Factura Electrónica',
        '04': 'Nota de Crédito',
        '05': 'Nota de Débito',
        '06': 'Guía de Remisión',
        '07': 'Comprobante de Retención'
    };

    return {
        isValid,
        clave: clean,
        fechaEmision: `${day}/${month}/${year}`,
        tipoComprobante: tipo,
        tipoComprobanteNombre: tiposMap[tipo] || `Comprobante Tipo ${tipo}`,
        rucEmisor: ruc,
        ambiente: amb === '1' ? 'Pruebas' : 'Producción',
        serie: `${estab}-${pto}`,
        secuencial: sec,
        codigoNumerico: codNum,
        digitoVerificadorCalculado: String(digitoCalculado),
        digitoVerificadorReal: digitoReal,
        errorReason: isValid ? undefined : `El dígito verificador (${digitoReal}) no coincide con el calculado (${digitoCalculado}) por Módulo 11.`
    };
};

/** Día del mes según el 9.º dígito del RUC (10,12,…,28). */
const diaPorNovenoDigito = (ruc: string, base = 10): number => {
    const d = getNinthDigit(String(ruc || ''));
    if (d === 0) return base + 18;
    return base + (d - 1) * 2;
};

/**
 * REBEFICS: 10–28 de febrero según 9.º dígito. La excepción de «28 días desde
 * la constitución» aplica SOLO a la primera presentación; después vuelve al
 * calendario normal de febrero (la del año indicado).
 */
export const getRebeficsDueDate = (client: Pick<Client, 'ruc' | 'taxProfile'>, year: number): Date => {
    const hoy = new Date();
    const constitucion = client.taxProfile?.company?.constitutionDate;
    if (constitucion) {
        const primera = new Date(constitucion);
        primera.setDate(primera.getDate() + 28);
        if (primera.getTime() >= hoy.getTime()) return primera;
    }
    // Próximo febrero desde hoy (si ya pasó el de este año, el del próximo).
    const base = (hoy.getMonth() <= 1) ? hoy.getFullYear() : hoy.getFullYear() + 1;
    return new Date(base, 1, diaPorNovenoDigito(client.ruc));
};

/** Renta sociedades (1021): abril 10–28 (11 si es contribuyente especial). */
export const getIncomeTaxSociedadesDueDate = (client: Pick<Client, 'ruc' | 'taxProfile'>, year: number): Date => {
    const especial = (client.taxProfile as any)?.specialTaxpayer === true;
    return new Date(year, 3, especial ? 11 : diaPorNovenoDigito(client.ruc));
};

/** ADI (Anexo de Dividendos): mayo 10–28 según 9.º dígito. */
export const getAdiDueDate = (client: Pick<Client, 'ruc'>, year: number): Date =>
    new Date(year, 4, diaPorNovenoDigito(client.ruc));

/**
 * ATS: el plazo es el mes SUBSIGUIENTE al período (un mes más que el IVA).
 * Ej.: ATS de septiembre se presenta en noviembre, día del 9.º dígito.
 */
export const getAtsDueDate = (client: Pick<Client, 'ruc'>, referenceDate: Date = new Date()): Date => {
    const mesSubsiguiente = new Date(referenceDate.getFullYear(), referenceDate.getMonth() + 2, 1);
    return new Date(mesSubsiguiente.getFullYear(), mesSubsiguiente.getMonth(), diaPorNovenoDigito(client.ruc));
};

/**
 * ¿Este cliente presenta ATS mensual?
 *
 * La regla cambió de "toda sociedad" a un flag editable: hay clientes que
 * el RUC no obliga (o que el SRI se lo quitó) y el círculo mensual no debe
 * pedirles 5 pasos cuando son 2.
 */
export const clienteRequiereAts = (client: Pick<Client, 'ruc' | 'taxProfile'>): boolean => {
    const tp: any = (client as any)?.taxProfile || {};
    if (tp.requiresAts === true) return true;
    if (tp.requiresAts === false) return false;
    const ruc = String((client as any)?.ruc || '').replace(/\D/g, '');
    const esSociedad = ruc.length === 13 && ruc[2] === '9';
    return esSociedad || tp.company?.keepsAccounting === true || tp.obligadoContabilidad === true;
};
