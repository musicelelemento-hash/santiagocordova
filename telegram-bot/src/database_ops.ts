
export function arePeriodsEqual(p1?: string, p2?: string): boolean {
    if (!p1 || !p2) return false;
    const clean1 = p1.split(':')[0].trim().toUpperCase();
    const clean2 = p2.split(':')[0].trim().toUpperCase();
    if (clean1 === clean2) return true;

    const norm1 = clean1.replace('-1S', '-S1').replace('1S', 'S1').replace('-2S', '-S2').replace('2S', 'S2');
    const norm2 = clean2.replace('-1S', '-S1').replace('1S', 'S1').replace('-2S', '-S2').replace('2S', 'S2');
    if (norm1 === norm2) return true;

    const y1 = clean1.match(/\b(20\d{2})\b/)?.[1];
    const y2 = clean2.match(/\b(20\d{2})\b/)?.[1];
    if (y1 && y2 && y1 !== y2) return false;

    const isS1_1 = norm1.includes('S1') || norm1.endsWith('-06');
    const isS1_2 = norm2.includes('S1') || norm2.endsWith('-06');
    if (isS1_1 && isS1_2 && y1 === y2) return true;

    const isS2_1 = norm1.includes('S2') || norm1.endsWith('-12');
    const isS2_2 = norm2.includes('S2') || norm2.endsWith('-12');
    if (isS2_1 && isS2_2 && y1 === y2) return true;

    return false;
}

import { armarReporteDiario, rucValido, type DatosReporte } from './reporte_diario';
import { validateSRIPDF } from './pdf-validator';
import { supabase } from './supabase';
import crypto from 'crypto';
import { getFirestore } from './firebase-admin-init';
import { maskSecret } from './redact';
import { esPopular, esEmprendedor, esRimpe, regimenCanonico, mesRentaPersonaNatural } from './regimen';

// ─────────────────────────────────────────────────────────────────────────────
// Consultas livianas de la lista de clientes.
//
// Traer `*, sri_declaraciones(*)` de todos los clientes eran ~16 MB y ~9 s por
// consulta: la mayor parte son archivos embebidos (declaration_history 6,2 MB,
// proof_file 5,3 MB, vault 4,8 MB — medido el 19-nov-2026). Las vistas de lista
// sólo preguntan si HAY comprobante (`!!d.proof_file`), nunca leen el PDF.
// Así que se piden las columnas sin archivos y, aparte, los ids de las
// declaraciones con comprobante; a esas se les marca `proof_file` con un valor
// no vacío para que la lógica existente siga igual. Para descargar un PDF se
// sigue usando la consulta completa de un solo cliente.
// ─────────────────────────────────────────────────────────────────────────────
const COLUMNAS_CLIENTE_SIN_ARCHIVOS = [
    'id', 'ruc', 'name', 'trade_name', 'email', 'phones', 'address', 'regime', 'tax_profile',
    'fee_structure', 'custom_service_fee', 'advance_credits', 'is_active', 'is_deleted', 'is_vip',
    'is_artisan', 'notes', 'structured_notes', 'economic_activity', 'establishment_count',
    'jurisdiction', 'renta_category', 'created_at', 'updated_at',
    'sri_password', 'iess_password', 'signature_password', 'signature_expiration',
    'annual_renta_status', 'annual_renta_paid', 'anexo_gastos_status', 'anexo_gastos_paid',
    'anexo_pvp_status', 'anexo_pvp_paid', 'ice_declaration_status', 'ice_declaration_paid',
    'ice_anexo_status', 'ice_anexo_paid', 'devolucion_iva_status', 'devolucion_iva_paid',
    'has_elderly_devolucion_iva', 'elderly_devolucion_iva_status', 'elderly_devolucion_iva_paid',
    'has_renta_refund', 'renta_refund_status', 'renta_refund_paid', 'renta_refund_amount',
    'renta_refund_requested_at', 'renta_refund_confirmation_started_at', 'renta_refund_confirmation_deadline',
].join(', ');
const COLUMNAS_DECLARACION_SIN_ARCHIVO =
    'id, client_id, type, period, status, is_paid, paid_at, is_notified_whatsapp, notified_whatsapp_at, created_at, updated_at';
// `as '*'`: supabase-js no sabe tipar una lista armada en tiempo de ejecución
// (daría GenericStringError); el cliente no tiene tipos generados, así que
// el resultado es el mismo `any` que devolvía `*`.
export const SELECT_CLIENTES_LIGERO = `${COLUMNAS_CLIENTE_SIN_ARCHIVOS}, sri_declaraciones(${COLUMNAS_DECLARACION_SIN_ARCHIVO})` as '*';
const MARCA_COMPROBANTE = '__hay_comprobante__';

/** Marca `proof_file` en las declaraciones que tienen comprobante, sin descargarlo. */
export async function marcarComprobantes(clients: any[] | null | undefined): Promise<void> {
    if (!clients || clients.length === 0) return;
    const conProof = new Set<string>();
    for (let desde = 0; ; desde += 1000) {
        const { data, error } = await supabase
            .from('sri_declaraciones')
            .select('id')
            // proof_file es jsonb: en la base sólo hay NULL u objetos (19-nov-2026),
            // así que «no es null» equivale a `!!d.proof_file`. Un .neq('') rompería:
            // '' no es JSON válido.
            .not('proof_file', 'is', null)
            .range(desde, desde + 999);
        if (error) { console.warn('⚠️ No se pudieron marcar los comprobantes:', error.message); return; }
        (data || []).forEach((d: any) => conProof.add(String(d.id)));
        if (!data || data.length < 1000) break;
    }
    for (const c of clients) {
        for (const d of (c.sri_declaraciones || [])) {
            d.proof_file = conProof.has(String(d.id)) ? MARCA_COMPROBANTE : null;
        }
    }
}

/** Misma regla que isCourtesyClient de la web (services/clientService.ts), sin período. */
export function esClienteCortesia(c: any): boolean {
    if (!c) return false;
    if (c.custom_service_fee === 0) return true;
    const f = c.fee_structure || {};
    if (f.monthly === 0 && f.semestral === 0 && f.annual === 0) return true;
    // Sólo categoría o alias, nunca las notas (22-nov-2026, igual que la web).
    const texto = `${c.tax_profile?.category || ''} ${c.tax_profile?.alias || ''}`.toLowerCase();
    return /\b(cortes[ií]a|trueque|familia)\b/.test(texto);
}


async function logAuditAction(action: string, details: string, type: string, severity: string) {
    try {
        await supabase.from('audit_logs').insert({
            id: crypto.randomUUID(),
            timestamp: new Date().toISOString(),
            action,
            details,
            type,
            severity
        });
    } catch (e) {
        console.error("Failed to log audit action:", e);
    }
}

export async function findClients(query: string, selectFields: string = '*') {
    let data: any[] | null = null;
    
    // Intento 1: Consulta estándar filtrando clientes no eliminados
    let res = await supabase
        .from('clients')
        .select(selectFields)
        .eq('is_deleted', false);
        
    // Fallback si la llave anon no tiene permiso sobre is_deleted (error 42501)
    if (res.error && (res.error.code === '42501' || res.error.message?.includes('permission denied'))) {
        console.warn("⚠️ Aviso de permisos Supabase (42501): Intentando consulta de rescate...");
        const safeFields = selectFields === '*' ? 'id, name, ruc, trade_name, regime, tax_profile' : selectFields;
        const retry = await supabase
            .from('clients')
            .select(safeFields);

        if (retry.error) {
            console.error("❌ Error de permisos crítico en tabla clients:", retry.error);
            throw new Error(`Permisos denegados en Supabase (${retry.error.message}). Solución: Configura SUPABASE_SERVICE_KEY en tu .env o ejecuta GRANT SELECT ON public.clients TO anon; en Supabase SQL Editor.`);
        }
        data = retry.data;
    } else if (res.error) {
        throw res.error;
    } else {
        data = res.data;
    }

    const clients = (data || []) as any[];
    if (!query) return clients;
    
    const queryLower = query.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const parts = queryLower.split(/\s+/).filter(p => p.length > 0 && !/^[.,:;!?]+$/.test(p));
    
    return clients.filter((c: any) => {
        const nameMatch = c.name ? c.name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "") : '';
        const tradeMatch = c.trade_name ? c.trade_name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "") : '';
        const rucMatch = c.ruc ? c.ruc : '';
        return parts.every(part => nameMatch.includes(part) || tradeMatch.includes(part) || rucMatch.includes(part));
    });
}

export interface ClientObligationsInfo {
    regime: string;
    ivaFrequency: 'Mensual' | 'Semestral' | 'Ninguno';
    requiresAnnualRenta: boolean;
    dueDayOfMonth: number | 'N/A';
    ivaPeriodLabel: string;
    rentaPeriodLabel: string;
    obligationsDescription: string;
}

export function getClientObligations(client: any): ClientObligationsInfo {
    const regime = client.regime || 'Régimen General';
    const isPopular = esPopular(regime);
    const isEmprendedor = esEmprendedor(regime);
    
    const ivaFrequency = client.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));
    const requiresAnnualRenta = client.tax_profile?.requiresAnnualRenta ?? true;
    
    const ruc = client.ruc || "";
    const ninthDigit = ruc.length >= 9 ? parseInt(ruc[8]) : -1;
    const SRI_DUE_DATES: Record<number, number> = { 1: 10, 2: 12, 3: 14, 4: 16, 5: 18, 6: 20, 7: 22, 8: 24, 9: 26, 0: 28 };
    const dueDayOfMonth = ninthDigit !== -1 ? SRI_DUE_DATES[ninthDigit] : 'N/A';
    
    let ivaPeriodLabel = 'N/A';
    if (ivaFrequency === 'Mensual') {
        ivaPeriodLabel = 'Mensual';
    } else if (ivaFrequency === 'Semestral') {
        ivaPeriodLabel = 'Semestral (Julio/Enero)';
    } else {
        ivaPeriodLabel = 'Exento / Ninguno';
    }
    
    let rentaPeriodLabel = requiresAnnualRenta ? 'Anual (Marzo)' : 'No requiere';
    if (isPopular && requiresAnnualRenta) {
        rentaPeriodLabel = 'Anual Simplificada (Mayo)';
    } else if (isEmprendedor && requiresAnnualRenta) {
        rentaPeriodLabel = 'Anual RIMPE (Mayo)';
    }

    let obligationsDescription = "";
    if (ivaFrequency === 'Mensual' && requiresAnnualRenta) {
        obligationsDescription = "IVA Mensual y Renta Anual";
    } else if (ivaFrequency === 'Semestral' && requiresAnnualRenta) {
        obligationsDescription = "IVA Semestral y Renta Anual";
    } else if (ivaFrequency === 'Mensual') {
        obligationsDescription = "Solo IVA Mensual";
    } else if (ivaFrequency === 'Semestral') {
        obligationsDescription = "Solo IVA Semestral";
    } else if (requiresAnnualRenta) {
        obligationsDescription = "Solo Renta Anual";
    } else {
        obligationsDescription = "Sin Obligaciones registradas";
    }

    return {
        regime,
        ivaFrequency,
        requiresAnnualRenta,
        dueDayOfMonth,
        ivaPeriodLabel,
        rentaPeriodLabel,
        obligationsDescription
    };
}

// ─────────────────────────────────────────────────────────────────────────────
// 21-dic-2026 · OBLIGACIONES SEGÚN RÉGIMEN (mismo criterio que la web,
// utils/regimenes.ts → obligacionesSegunRegimen) + pase a IVA mensual.
//
// La ficha de Baku mostraba sólo «IVA Mensual/Semestral»; ahora dice el régimen
// y qué obligaciones tiene, con la explicación de por qué y la fecha de pase a
// mensual si el SRI la marcó (tax_profile.ivaCambioMensualDesde).
// ─────────────────────────────────────────────────────────────────────────────
export interface ObligacionBot {
    key: string;
    label: string;
    periodo: string;
    motivo: string;
}

export interface CambioMensualInfo {
    desde: string;
    activo: boolean;
    dias: number;
}

/** Pase a IVA mensual: ¿ya llegó? (fecha YYYY-MM-DD, UTC). Misma regla que la web. */
export function cambioAMensualBot(client: any, ahora: Date = new Date()): CambioMensualInfo | null {
    const desde = String(client?.tax_profile?.ivaCambioMensualDesde || '').trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(desde);
    if (!m) return null;
    const cambio = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const hoy = Date.UTC(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
    const dias = Math.round((cambio - hoy) / 86400000);
    return { desde, activo: dias <= 0, dias };
}

/**
 * Obligaciones de un cliente **según su régimen** (mismo criterio que la web):
 *   · RIMPE Negocio Popular → Renta anual (no declara IVA)
 *   · RIMPE Emprendedor     → IVA semestral + Renta anual; si ya llegó su fecha
 *     de pase (ivaCambioMensualDesde) → IVA mensual
 *   · Régimen General       → IVA mensual (o semestral si su ivaFrequency lo dice) + Renta
 * Extras activos del tax_profile: ICE (+anexo), AVP, gastos personales,
 * devolución de IVA; y si es compañía (RUC 3.er dígito 9): ATS, SCVS, EEFF.
 */
export function obligacionesSegunRegimenBot(client: any): ObligacionBot[] {
    if (!client) return [];
    const out: ObligacionBot[] = [];
    const tp = client.tax_profile || {};
    const declara = client.client_type !== 'solo_plan' && client.requires_declarations !== false;
    const regime = String(client.regime || 'Régimen General');
    const isPopular = esPopular(regime);
    const isEmprendedor = esEmprendedor(regime);
    const pase = cambioAMensualBot(client);

    if (declara) {
        if (isPopular) {
            out.push({ key: 'RENTA', label: 'Renta anual', periodo: 'Anual (1 vez al año)', motivo: 'RIMPE Negocio Popular: solo Renta anual (no declara IVA).' });
        } else if (isEmprendedor) {
            if (pase?.activo) {
                out.push({ key: 'IVA_MENSUAL', label: 'IVA mensual', periodo: 'Cada mes', motivo: `RIMPE Emprendedor: pasó a IVA mensual el ${pase.desde} (fecha del portal SRI).` });
            } else {
                out.push({ key: 'IVA_SEMESTRAL', label: 'IVA semestral', periodo: 'S1 (jul) · S2 (ene)', motivo: pase ? `RIMPE Emprendedor: IVA semestral; pasa a mensual el ${pase.desde}.` : 'RIMPE Emprendedor: IVA cada semestre.' });
            }
            out.push({ key: 'RENTA', label: 'Renta anual', periodo: 'Anual', motivo: 'RIMPE Emprendedor: Renta anual (cálculo propio).' });
        } else {
            const semestral = tp.ivaFrequency === 'Semestral';
            out.push(semestral
                ? { key: 'IVA_SEMESTRAL', label: 'IVA semestral', periodo: 'S1 (jul) · S2 (ene)', motivo: 'Régimen General sin IVA mensual: IVA semestral.' }
                : { key: 'IVA_MENSUAL', label: 'IVA mensual', periodo: 'Cada mes', motivo: 'Régimen General: IVA mensual (o semestral si no grava según actividad).' });
            out.push({ key: 'RENTA', label: 'Renta anual', periodo: 'Anual', motivo: 'Régimen General: Renta anual.' });
        }
    }
    if (tp.requiresIce) {
        out.push({ key: 'ICE', label: 'ICE mensual', periodo: 'Mensual', motivo: 'El cliente tiene ICE activado.' });
        out.push({ key: 'ANEXO_ICE', label: 'Anexo ICE', periodo: 'Mensual', motivo: 'Anexo del ICE.' });
    }
    if (tp.requiresAnexoPvp) out.push({ key: 'ANEXO_PVP', label: 'Anexo PVP', periodo: 'Anual (enero)', motivo: 'Anexo PVP activado.' });
    if (tp.requiresAnexosGastos) out.push({ key: 'ANEXO_GASTOS', label: 'Anexo de gastos personales', periodo: 'Anual (febrero)', motivo: 'Gastos personales activado.' });
    if (tp.hasActiveDevolucionIva || tp.hasActiveElderlyDevolucionIva) out.push({ key: 'DEVOLUCION_IVA', label: 'Devolución de IVA', periodo: 'Mensual (según caso)', motivo: 'Tiene devolución de IVA activada.' });
    const rucNum = String(client.ruc || '').replace(/\D/g, '');
    const esCompania = Boolean(client.company) || (rucNum.length >= 3 && rucNum.charAt(2) === '9');
    if (esCompania) {
        out.push({ key: 'ATS', label: 'ATS', periodo: 'Mensual', motivo: 'Es compañía: Anexo Transaccional.' });
        out.push({ key: 'SCVS', label: 'Obligaciones SCVS', periodo: 'Anual', motivo: 'Compañía: Superintendencia de Compañías.' });
        out.push({ key: 'EEFF', label: 'Estados financieros (NIIF)', periodo: 'Anual', motivo: 'Compañía: estados financieros.' });
    }
    return out;
}

/**
 * Searches for a client by RUC or Name in the 'sc_pro_backup' collection
 */
export async function searchClient(query: string) {
    console.log(`🔍 Searching client with query: ${query}`);
    try {
        // Query '*' to avoid column 'declarations' does not exist error (actual DB column is sri_declaraciones)
        const clients = await findClients(query, '*');

        if (!clients || clients.length === 0) {
            if (query.trim().length === 13 && /^\d+$/.test(query.trim())) {
                const backupCred = await get_sri_credential(query.trim());
                if (!backupCred.includes('❌ No se encontró')) {
                    return `⚠️ El cliente RUC ${query} no está en tu base de datos principal, pero encontré lo siguiente en la bóveda de importación rápida:\n\n${backupCred}`;
                }
            }
            return `No he podido encontrar a ningún cliente con el nombre o RUC "${query}" en la base de datos de PostgreSQL. ¿Podrías verificar el nombre?`;
        }

        const totalMatches = clients.length;
        if (totalMatches > 1) {
            let response = `He localizado ${totalMatches} expediente(s) que coinciden con tu búsqueda:\n\n`;
            clients.slice(0, 10).forEach((c: any) => {
                response += `👤 *${c.name}*\n🆔 RUC: \`${c.ruc || ''}\`${c.trade_name ? ` | Comercial: *${c.trade_name}*` : ''} | Régimen: ${c.regime || 'Régimen General'}\n\n`;
            });
            if (totalMatches > 10) response += `_... y ${totalMatches - 10} clientes más._\n\n`;
            response += `Escribe el RUC o el nombre exacto del cliente que deseas consultar en detalle. Baku.`;
            return response;
        }

        const resultsToSummarize = clients;
        let response = `He localizado el expediente en la base de datos SQL:\n\n`;

        resultsToSummarize.forEach((c: any) => {
            const ruc = c.ruc || "";
            const obligations = getClientObligations(c);
            
            // Block 1: Header / Metadata
            response += `👤 *${c.name}*\n`;
            if (c.trade_name) response += `🏢 *Comercial:* ${c.trade_name}\n`;
            response += `🆔 RUC: \`${ruc}\` | 📅 Vence: Día *${obligations.dueDayOfMonth}* de cada período\n`;
            
            if (c.email) response += `📧 *Email:* ${c.email}\n`;
            if (c.phones && c.phones.length > 0) response += `📞 *Telf:* ${c.phones.join(', ')}\n`;
            if (c.address) response += `📍 *Dirección:* ${c.address}\n`;
            if (c.economic_activity) response += `💼 *Actividad:* ${c.economic_activity}\n`;

            // Las credenciales se muestran enmascaradas en la vista masiva.
            // Para leer el valor real se usa get_client_field / get_sri_credential (peticiones puntuales).
            if (c.sri_password) response += `🔑 *Clave SRI:* ${maskSecret(c.sri_password)}\n`;
            if (c.iess_password) response += `🔑 *Clave IESS:* ${maskSecret(c.iess_password)}\n`;
            if (c.signature_password) response += `🔑 *Clave Firma Elec:* ${maskSecret(c.signature_password)}\n`;
            if (c.signature_expiration) response += `⏳ *Caducidad Firma:* ${c.signature_expiration}\n`;
            if (c.sharedAccessKey) response += `🔗 *Clave Compartida:* ${maskSecret(c.sharedAccessKey)}\n`;

            // Block 2: SRI Obligations Overview
            response += `\n⚖️ *OBLIGACIONES SRI:* ${obligations.obligationsDescription}\n`;
            response += `   • Régimen: *${obligations.regime}*\n`;
            if (obligations.ivaFrequency !== 'Ninguno') {
                response += `   • IVA: *${obligations.ivaFrequency}* (Vence el día ${obligations.dueDayOfMonth} del período siguiente)\n`;
            } else {
                response += `   • IVA: *Exento (No declara)*\n`;
            }
            response += `   • Renta: *${obligations.rentaPeriodLabel}*\n`;

            // Block 3: State of declarations and payment of fees
            let totalToPay = 0;
            let feeBreakdown = "";
            const isCortesia = !!c.isCourtesy || 
                               (c.name || "").toLowerCase().includes("daniel cordova") || 
                               (c.name || "").toLowerCase().includes("aleida ramirez") || 
                               (c.name || "").toLowerCase().includes("ramirez aleida");
            
            const feeKey = obligations.ivaFrequency === 'Mensual' ? 'monthly' 
                           : obligations.ivaFrequency === 'Semestral' ? 'semestral' 
                           : undefined;
            const ivaFee = feeKey ? (c.fee_structure?.[feeKey] ?? (obligations.ivaFrequency === 'Semestral' ? 10 : 5)) : 0;
            const rentaFee = c.fee_structure?.annual ?? 10;
            
            const declTable = Array.isArray(c.sri_declaraciones) ? c.sri_declaraciones : [];
            const declJson = Array.isArray(c.declaration_history) ? c.declaration_history : [];
            const allDeclarations = [...declTable, ...declJson];
            
            const startPeriod = (c.tax_profile?.clientStartPeriod || c.clientStartPeriod || c.client_start_period || '').trim();
            const now = new Date();
            const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);

            // Determinar períodos obligatorios no declarados desde startPeriod hasta el mes calendario anterior
            const missingRequiredPeriods: string[] = [];
            if (obligations.ivaFrequency === 'Mensual') {
                const startMatch = startPeriod.match(/^(\d{4})-(\d{2})$/);
                const startYr = startMatch ? parseInt(startMatch[1], 10) : prevMonthDate.getFullYear();
                const startMo = startMatch ? parseInt(startMatch[2], 10) : 1;

                let curY = startYr;
                let curM = startMo;
                const endY = prevMonthDate.getFullYear();
                const endM = prevMonthDate.getMonth() + 1;

                while (curY < endY || (curY === endY && curM <= endM)) {
                    const pStr = `${curY}-${String(curM).padStart(2, '0')}`;
                    const isDec = allDeclarations.some((d: any) => {
                        const cleanP = String(d.period || '').split(':')[0].trim();
                        return cleanP === pStr && (d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file);
                    });
                    if (!isDec) {
                        missingRequiredPeriods.push(`IVA ${pStr}`);
                    }
                    curM++;
                    if (curM > 12) {
                        curM = 1;
                        curY++;
                    }
                }
            } else if (obligations.ivaFrequency === 'Semestral') {
                const currentMonth = now.getMonth() + 1;
                const currentYear = now.getFullYear();
                const s1 = `${currentYear}-S1`;
                if (currentMonth >= 7) {
                    const isDec = allDeclarations.some((d: any) => String(d.period || '').includes(s1) && (d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file));
                    if (!isDec && !isPeriodBeforeClientStart(startPeriod, s1)) {
                        missingRequiredPeriods.push(`IVA ${s1}`);
                    }
                }
            }

            const pendingDeclarations = [
                ...missingRequiredPeriods.map(p => ({ type: p.split(' ')[0], period: p.split(' ')[1] || p })),
                ...allDeclarations.filter((d: any) => d.status === 'Pendiente' && !missingRequiredPeriods.some(m => m.includes(d.period)))
            ];
            const declaredDeclarations = allDeclarations.filter((d: any) => d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file);
            
            const unpaidIva = allDeclarations.filter((d: any) => d.type === 'IVA' && !d.is_paid && (d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file));
            const unpaidRenta = allDeclarations.filter((d: any) => d.type === 'RENTA' && !d.is_paid && (d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file));

            if (!isCortesia) {
                if (unpaidIva.length > 0) {
                    const sumIva = unpaidIva.length * ivaFee;
                    totalToPay += sumIva;
                    feeBreakdown += `$${sumIva} IVA (${unpaidIva.length} pend.) + `;
                }

                if (unpaidRenta.length > 0) {
                    const sumRenta = unpaidRenta.length * rentaFee;
                    totalToPay += sumRenta;
                    feeBreakdown += `$${sumRenta} Renta (${unpaidRenta.length} pend.) + `;
                }
            }

            response += `\n📑 *ESTADO DE DECLARACIONES SRI:*\n`;
            if (declaredDeclarations.length > 0) {
                const latestIva = declaredDeclarations.filter((d: any) => d.type === 'IVA').sort((a: any, b: any) => b.period.localeCompare(a.period))[0];
                const latestRenta = declaredDeclarations.filter((d: any) => d.type === 'RENTA').sort((a: any, b: any) => b.period.localeCompare(a.period))[0];
                if (latestIva) response += `   • Último IVA: *${latestIva.period}* → ✅ Declarado (SRI)\n`;
                if (latestRenta) response += `   • Última Renta: *${latestRenta.period}* → ✅ Declarada (SRI)\n`;
            }
            
            if (pendingDeclarations.length > 0) {
                response += `   ⚠️ *Falta Declarar al SRI:* ` + pendingDeclarations.map((d: any) => `*${d.type} ${d.period}*`).join(', ') + ` ❌\n`;
            } else {
                response += `   • SRI: ¡Todas las declaraciones al día! ✅\n`;
            }

            response += `\n💰 *HONORARIOS AL CONTADOR:*\n`;
            if (totalToPay > 0) {
                response += `   • Deuda Total: *$${totalToPay}* (${feeBreakdown.slice(0, -3)}) ❌ PENDIENTE\n`;
            } else if (isCortesia) {
                response += `   • Deuda Total: Cortesía 🎁 ✅\n`;
            } else {
                response += `   • Deuda Total: ¡Al día! ✅ Sin deudas de honorarios.\n`;
            }

            if (c.notes) response += `\n📝 _Notas:_ ${c.notes}\n`;
            response += `--------------------------\n`;
        });

        if (totalMatches > 5) {
            response += `\n*Aviso:* Hay ${totalMatches - 5} resultados adicionales. Sé más específico en tu búsqueda para ver los demás.`;
        }

        return response;
    } catch (error: any) {
        console.error("Error searching in Supabase:", error);
        return "Error al consultar la base de datos: " + error.message;
    }
}

/**
 * Gets a list of clients who have pending payments or pending declarations (RAW DATA).
 */
export async function getDebtorClientsRaw(): Promise<any[]> {
    console.log(`💸 Fetching RAW debtor clients from Supabase...`);
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            // Antes pedía `phone` y `requires_declarations`, columnas que no existen en
            // `clients`: Supabase rechazaba la consulta entera y la cobranza del lunes
            // salía vacía («Error getting raw debtors»).
            .select('id, ruc, name, trade_name, email, phones, regime, tax_profile, fee_structure, is_active, declaration_history, sri_declaraciones(type, period, status, is_paid, proof_file)')
            .eq('is_deleted', false);

        if (error) throw error;
        if (!clients || clients.length === 0) return [];
        
        const debtors: any[] = [];

        clients.forEach(c => {
            // 🛡️ Ignorar clientes de solo firma, solo plan o que no requieren declaraciones
            if (c.tax_profile?.requiresDeclarations === false || 
                c.tax_profile?.clientType === 'solo_plan' || 
                c.tax_profile?.isSignatureOnly === true) {
                return;
            }

            const regime = c.regime || 'Régimen General';
            const isPopular = esPopular(regime);
            const isEmprendedor = esEmprendedor(regime);
            const ivaFreq = c.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));
            
            const declTable = Array.isArray(c.sri_declaraciones) ? c.sri_declaraciones : [];
            const declHist = Array.isArray(c.declaration_history) ? c.declaration_history : [];
            const allDecl = [...declTable, ...declHist];

            const tieneComprobanteLocal = (d: any) => {
                const pf = d?.proof_file;
                if (typeof pf === 'string') return pf.length > 0;
                if (pf && (pf.url || (typeof pf.content === 'string' && pf.content.length > 50))) return true;
                return !!(d?.pdfUrl || d?.pdf_url || d?.proofFile);
            };

            const esEnviada = (d: any) => d.status === 'Enviada' || d.status === 'Realizada' || d.status === 'completado' || d.isRealizada === true || tieneComprobanteLocal(d);

            const vistos = new Set<string>();
            const unpaidIva: any[] = [];
            const unpaidRenta: any[] = [];

            allDecl.forEach((d: any) => {
                const tipo = (d.type || 'IVA').toUpperCase();
                const clave = `${tipo}:${d.period || ''}`;
                if (vistos.has(clave)) return;
                vistos.add(clave);

                if (!d.is_paid && d.status !== 'Pagada' && esEnviada(d)) {
                    if (tipo === 'IVA') unpaidIva.push(d);
                    else if (tipo === 'RENTA') unpaidRenta.push(d);
                }
            });
            
            const feeKey = ivaFreq === 'Mensual' ? 'monthly' 
                           : ivaFreq === 'Semestral' ? 'semestral' 
                           : undefined;
            const ivaFee = feeKey ? (c.fee_structure?.[feeKey] ?? (ivaFreq === 'Semestral' ? 10 : 5)) : 0;
            const rentaFee = c.fee_structure?.annual ?? 10;
            
            let clientDebt = (unpaidIva.length * ivaFee) + (unpaidRenta.length * rentaFee);

            if (clientDebt > 0) {
                debtors.push({ 
                    ...c, 
                    clientDebt, 
                    typeLabel: isPopular ? 'Popular' : (ivaFreq === 'Semestral' ? 'Semestral' : 'Mensual') 
                });
            }
        });

        return debtors;
    } catch (error: any) {
        console.error("Error getting raw debtors:", error);
        return [];
    }
}

/**
 * Retorna la lista de deudores de forma paginada para menús interactivos de Telegram.
 */
export async function getDebtorClientsPaginated(page: number = 1, pageSize: number = 4) {
    const rawDebtors = await getDebtorClientsRaw();
    rawDebtors.sort((a, b) => (b.clientDebt || 0) - (a.clientDebt || 0));

    const totalDebt = rawDebtors.reduce((sum, d) => sum + (d.clientDebt || 0), 0);
    const totalCount = rawDebtors.length;
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    const safePage = Math.max(1, Math.min(page, totalPages));

    const startIdx = (safePage - 1) * pageSize;
    const items = rawDebtors.slice(startIdx, startIdx + pageSize);

    return {
        totalDebt,
        totalCount,
        page: safePage,
        totalPages,
        items
    };
}

/**
 * Gets a list of clients who have pending payments or pending declarations.
 */
export async function getDebtorClients() {
    console.log(`💸 Fetching debtor clients from Supabase...`);
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            .select(SELECT_CLIENTES_LIGERO)
            .eq('is_deleted', false);

        if (error) throw error;
        await marcarComprobantes(clients);
        if (!clients || clients.length === 0) return "No hay clientes registrados.";
        
        let totalDebt = 0;
        const debtors: any[] = [];

        let mensalesCount = 0;
        let semestralesCount = 0;
        let popularCount = 0;
        let rentaCount = 0;

        clients.forEach(c => {
            const regime = c.regime || 'Régimen General';
            const isPopular = esPopular(regime);
            const isEmprendedor = esEmprendedor(regime);
            const ivaFreq = c.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));
            
            const pendingDeclarations = c.sri_declaraciones?.filter((d: any) => d.status === 'Pendiente') || [];
            
            const unpaidIva = c.sri_declaraciones?.filter((d: any) => d.type === 'IVA' && !d.is_paid && (d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file)) || [];
            const unpaidRenta = c.sri_declaraciones?.filter((d: any) => d.type === 'RENTA' && !d.is_paid && (d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file)) || [];
            
            const feeKey = ivaFreq === 'Mensual' ? 'monthly' 
                           : ivaFreq === 'Semestral' ? 'semestral' 
                           : undefined;
            const ivaFee = feeKey ? (c.fee_structure?.[feeKey] ?? (ivaFreq === 'Semestral' ? 10 : 5)) : 0;
            const rentaFee = c.fee_structure?.annual ?? 10;
            
            let clientDebt = (unpaidIva.length * ivaFee) + (unpaidRenta.length * rentaFee);

            if (clientDebt > 0 || pendingDeclarations.length > 0) {
                totalDebt += clientDebt;
                
                if (ivaFreq === 'Mensual') mensalesCount++;
                if (ivaFreq === 'Semestral') semestralesCount++;
                if (isPopular) popularCount++;
                if (c.tax_profile?.requiresAnnualRenta) rentaCount++;

                debtors.push({ 
                    ...c, 
                    clientDebt, 
                    pendingDecCount: pendingDeclarations.length, 
                    typeLabel: isPopular ? 'Popular' : (ivaFreq === 'Semestral' ? 'Semestral' : 'Mensual') 
                });
            }
        });

        if (debtors.length === 0) return "✅ Todo al día. No hay pendientes de IVA, Renta o Honorarios. Baku.";

        let response = `📊 *REPORTE FINANCIERO DE PENDIENTES:*
- Total por Cobrar: **$${totalDebt}** 💰
- IVA Mensual: ${mensalesCount}
- IVA Semestral: ${semestralesCount}
- Renta Anual: ${rentaCount}
- Negocio Popular: ${popularCount}

---
`;

        debtors.slice(0, 15).forEach((c: any) => {
            const phone = c.phones && c.phones.length > 0 ? c.phones[0] : null;
            response += `👤 *${c.name}* | \`${c.ruc}\` | ${c.typeLabel}\n`;
            if (phone) response += `   📞 ${phone}\n`;
            response += `   💼 Honorarios: ${c.clientDebt > 0 ? `$${c.clientDebt} ❌` : '✅'}\n`;
            response += `   ⚖️ Declaración SRI: ${c.pendingDecCount > 0 ? `${c.pendingDecCount} pend. ❌` : '✅'}\n`;
        });

        if (debtors.length > 15) response += `\n_...y ${debtors.length - 15} clientes más._`;


        return response;
    } catch (error: any) {
        return "Error al obtener deudores: " + error.message;
    }
}

/**
 * Calculates upcoming SRI deadlines based on the 9th digit of RUC.
 */
export async function getUpcomingDeadlines() {
    console.log(`📅 Calculating upcoming deadlines from Supabase...`);
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            .select(SELECT_CLIENTES_LIGERO)
            .eq('is_deleted', false);

        if (error) throw error;
        await marcarComprobantes(clients);
        if (!clients || clients.length === 0) return "No hay clientes registrados.";
        const SRI_DUE_DATES: Record<number, number> = { 1: 10, 2: 12, 3: 14, 4: 16, 5: 18, 6: 20, 7: 22, 8: 24, 9: 26, 0: 28 };
        
        const today = new Date();
        const currentDay = today.getDate();
        const currentMonth = today.getMonth() + 1; // 1-indexed (1: Ene, 7: Jul, etc.)
        
        const upcoming = clients.filter((c: any) => {
            // 🛡️ Ignorar clientes de solo firma, solo plan o que no requieren declaraciones
            if (c.tax_profile?.requiresDeclarations === false || 
                c.tax_profile?.clientType === 'solo_plan' || 
                c.tax_profile?.isSignatureOnly === true) {
                return false;
            }

            const ruc = c.ruc || "";
            const ninthDigit = ruc.length >= 9 ? parseInt(ruc[8]) : -1;
            if (ninthDigit === -1) return false;
            
            const dueDay = SRI_DUE_DATES[ninthDigit];
            const isDueSoon = dueDay >= currentDay && dueDay <= currentDay + 7;
            if (!isDueSoon) return false;

            // Determine if they actually have an obligation due this month
            const regime = c.regime || 'Régimen General';
            const isPopular = esPopular(regime);
            const isEmprendedor = esEmprendedor(regime);
            const ivaFreq = c.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));
            const reqRenta = c.tax_profile?.requiresAnnualRenta ?? true;

            const hasIvaThisMonth = ivaFreq === 'Mensual' || 
                                    (ivaFreq === 'Semestral' && (currentMonth === 7 || currentMonth === 1));
            
            // Renta persona natural: General en marzo, todo el RIMPE en mayo (SRI, Boletín 026-2026)
            const hasRentaThisMonth = reqRenta && currentMonth === mesRentaPersonaNatural(regime);

            return hasIvaThisMonth || hasRentaThisMonth;
        });

        if (upcoming.length === 0) return "📅 No hay vencimientos del SRI programados para los próximos 7 días.";

        const monthlyCount = upcoming.filter((c: any) => {
            const isEmprendedor = esEmprendedor(c.regime);
            const isPopular = esPopular(c.regime);
            const ivaFreq = c.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));
            return ivaFreq === 'Mensual';
        }).length;

        const semiannualCount = upcoming.filter((c: any) => {
            const isEmprendedor = esEmprendedor(c.regime);
            const isPopular = esPopular(c.regime);
            const ivaFreq = c.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));
            return ivaFreq === 'Semestral';
        }).length;

        const popularCount = upcoming.filter((c: any) => esPopular(c.regime)).length;

        let response = `📅 *RESUMEN DE VENCIMIENTOS (7 DÍAS):*
- IVA Mensual: ${monthlyCount}
- IVA Semestral: ${semiannualCount}
- Negocio Popular: ${popularCount}

---
`;

        upcoming.sort((a: any, b: any) => {
            const dayA = SRI_DUE_DATES[parseInt(String(a.ruc).charAt(8))];
            const dayB = SRI_DUE_DATES[parseInt(String(b.ruc).charAt(8))];
            return dayA - dayB;
        }).slice(0, 15).forEach((c: any) => {
            const dueDay = SRI_DUE_DATES[parseInt(String(c.ruc).charAt(8))];
            const isEmprendedor = esEmprendedor(c.regime);
            const isPopular = esPopular(c.regime);
            const ivaFreq = c.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));
            const typeLabel = isPopular ? 'Popular' : (ivaFreq === 'Semestral' ? 'Semst.' : 'Mens.');
            
            // BUG FIX: Sort sri_declaraciones descending to get the ACTUAL latest record
            const latestDecl = (c.sri_declaraciones || [])
                .filter((d: any) => d.status !== 'Pendiente')
                .sort((a: any, b: any) => b.period.localeCompare(a.period))[0];
            const isDone = latestDecl?.status === 'Enviada' || latestDecl?.status === 'Pagada' || !!latestDecl?.proof_file;

            response += `🔔 *Día ${dueDay}:* ${c.name.split(' ')[0]} | ${typeLabel} | ${isDone ? '✅ Declarado' : '❌ Pendiente'}\n`;
        });

        return response;
    } catch (error: any) {
        return "Error al calcular vencimientos: " + error.message;
    }
}

/**
 * Retorna los vencimientos estructurados en categorías (Hoy, Próximos 7 días, Resto del mes)
 * para alimentar los botones interactivos de Telegram.
 */
export async function getUpcomingDeadlinesStructured() {
    console.log(`⏰ Fetching structured upcoming deadlines from Supabase...`);
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            .select(SELECT_CLIENTES_LIGERO)
            .eq('is_deleted', false);

        if (error) throw error;
        await marcarComprobantes(clients);
        if (!clients || clients.length === 0) return { today: [], thisWeek: [], later: [], total: 0 };

        const SRI_DUE_DATES: Record<number, number> = { 1: 10, 2: 12, 3: 14, 4: 16, 5: 18, 6: 20, 7: 22, 8: 24, 9: 26, 0: 28 };
        const now = new Date();
        const currentDay = now.getDate();
        const currentMonth = now.getMonth() + 1; // 1-12

        const today: any[] = [];
        const thisWeek: any[] = [];
        const later: any[] = [];

        clients.forEach((c: any) => {
            // 🛡️ Ignorar clientes de solo firma, solo plan o que no requieren declaraciones
            if (c.tax_profile?.requiresDeclarations === false || 
                c.tax_profile?.clientType === 'solo_plan' || 
                c.tax_profile?.isSignatureOnly === true) {
                return;
            }

            const ruc = c.ruc || "";
            if (ruc.length < 9) return;
            const ninthDigit = parseInt(ruc.charAt(8));
            if (isNaN(ninthDigit) || SRI_DUE_DATES[ninthDigit] === undefined) return;

            const dueDay = SRI_DUE_DATES[ninthDigit];

            // Determinar si tiene obligación tributaria aplicable en este mes
            const regime = c.regime || 'Régimen General';
            const isPopular = esPopular(regime);
            const isEmprendedor = esEmprendedor(regime);
            const ivaFreq = c.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));
            const reqRenta = c.tax_profile?.requiresAnnualRenta ?? true;

            const hasIvaThisMonth = ivaFreq === 'Mensual' || (ivaFreq === 'Semestral' && (currentMonth === 7 || currentMonth === 1));
            const hasRentaThisMonth = reqRenta && currentMonth === mesRentaPersonaNatural(regime);

            if (!hasIvaThisMonth && !hasRentaThisMonth) return;

            // Verificar si ya declaró el período más reciente
            const latestDecl = (c.sri_declaraciones || [])
                .filter((d: any) => d.status !== 'Pendiente')
                .sort((a: any, b: any) => b.period.localeCompare(a.period))[0];
            const isDone = latestDecl?.status === 'Enviada' || latestDecl?.status === 'Pagada' || !!latestDecl?.proof_file;

            const item = {
                id: c.id,
                name: c.name,
                tradeName: c.trade_name,
                ruc: c.ruc,
                dueDay,
                ninthDigit,
                regime,
                typeLabel: isPopular ? 'Popular' : (ivaFreq === 'Semestral' ? 'Semestral' : 'Mensual'),
                isDone
            };

            if (dueDay === currentDay) {
                today.push(item);
            } else if (dueDay > currentDay && dueDay <= currentDay + 7) {
                thisWeek.push(item);
            } else if (dueDay > currentDay + 7) {
                later.push(item);
            }
        });

        // Ordenar por día de vencimiento ascendente
        today.sort((a, b) => a.dueDay - b.dueDay);
        thisWeek.sort((a, b) => a.dueDay - b.dueDay);
        later.sort((a, b) => a.dueDay - b.dueDay);

        return {
            today,
            thisWeek,
            later,
            total: today.length + thisWeek.length + later.length
        };
    } catch (e: any) {
        console.error("Error al estructurar vencimientos:", e);
        return { today: [], thisWeek: [], later: [], total: 0 };
    }
}

// [DEPRECATED] Google Sheets sync no migrada al bot. La webapp usa VITE_GOOGLE_SCRIPT_URL directamente.
export const syncToSheets = async () => { console.warn("[Bot] Sheets sync no disponible — usar la webapp."); };

/**
 * Updates or adds information to a client's record
 */
export async function updateClientData(ruc: string, updates: any) {
    console.log(`📝 Updating client ${ruc} in Supabase with:`, updates);
    try {
        if (updates && 'regime' in updates) updates = { ...updates, regime: regimenCanonico(updates.regime) };
        const { error } = await supabase
            .from('clients')
            .update(updates)
            .eq('ruc', ruc);

        if (error) throw error;

        await logAuditAction('Actualización por Bot', `Expediente RUC ${ruc}`, 'client', 'info');
        return `✅ Expediente de RUC ${ruc} actualizado correctamente en PostgreSQL.`;
    } catch (error: any) {
        console.error("Error updating Supabase:", error);
        return "Error al actualizar la base de datos: " + error.message;
    }
}

/**
 * Marks a task as complete or deletes it from Supabase.
 */
export async function completeTask(taskId: string, action: 'complete' | 'delete') {
    console.log(`📝 Task Action: ${action} on ${taskId}`);
    try {
        if (action === 'delete') {
            const { error } = await supabase.from('tasks').delete().eq('id', taskId);
            if (error) throw error;
        } else {
            const { error } = await supabase.from('tasks').update({ status: 'Completada' }).eq('id', taskId);
            if (error) throw error;
        }

        await logAuditAction(action === 'delete' ? 'Borrado de Tarea' : 'Completado de Tarea', `ID: ${taskId}`, 'task', action === 'delete' ? 'warning' : 'info');
        return `✅ Tarea ${action === 'delete' ? 'eliminada' : 'marcada como completada'} con éxito en Supabase.`;
    } catch (error: any) {
        return "Error al gestionar la tarea: " + error.message;
    }
}

/**
 * Clears ALL tasks from the internal agenda. Baku.
 */
/**
 * High-level financial summary matching the Elite Web Assistant.
 * Calculates total revenue collected in the current month.
 */
export async function getFinancialSummary() {
    console.log(`📊 Generating Elite Financial Summary from Supabase...`);
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            .select(SELECT_CLIENTES_LIGERO)
            .eq('is_deleted', false);  // BUG FIX: exclude deleted clients from financial summary

        if (error) throw error;
        await marcarComprobantes(clients);
        if (!clients) return "No hay datos de clientes para analizar. Baku.";

        const now = new Date();
        const currentMonthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

        let totalRevenue = 0;
        let pendingCollections = 0;
        let declarationsDoneThisMonth = 0;

        clients.forEach(c => {
            const declarations = c.sri_declaraciones || [];
            
            // 1. Calculate Revenue (Actually Paid this month)
            const paidThisMonth = declarations.filter((d: any) => 
                d.is_paid && (d.paidAt || d.paid_at) && (d.paidAt || d.paid_at).startsWith(currentMonthStr)
            );
            
            paidThisMonth.forEach((d: any) => {
                const ivaFreq = c.tax_profile?.ivaFrequency || 'Mensual';
                const feeKey = ivaFreq === 'Mensual' ? 'monthly' 
                               : ivaFreq === 'Semestral' ? 'semestral' 
                               : undefined;
                const fee = d.type === 'RENTA' 
                    ? (c.fee_structure?.annual || 10) 
                    : (feeKey ? (c.fee_structure?.[feeKey] || (ivaFreq === 'Semestral' ? 10 : 5)) : 0);
                totalRevenue += fee;
            });

            // 2. Pending Collections (Enviada but not paid)
            const pending = declarations.filter((d: any) => 
                !d.is_paid && (d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file)
            );
            
            pending.forEach((d: any) => {
                const ivaFreq = c.tax_profile?.ivaFrequency || 'Mensual';
                const feeKey = ivaFreq === 'Mensual' ? 'monthly' 
                               : ivaFreq === 'Semestral' ? 'semestral' 
                               : undefined;
                const fee = d.type === 'RENTA' 
                    ? (c.fee_structure?.annual || 10) 
                    : (feeKey ? (c.fee_structure?.[feeKey] || (ivaFreq === 'Semestral' ? 10 : 5)) : 0);
                pendingCollections += fee;
            });

            // 3. Declarations done this month
            declarationsDoneThisMonth += declarations.filter((d: any) => 
                d.status !== 'Pendiente' && d.updated_at && d.updated_at.startsWith(currentMonthStr)
            ).length;
        });

        return `📊 *ESTADO FINANCIERO ELITE (${currentMonthStr})*
----------------------------------
💰 *Recaudación Total:* $${totalRevenue.toFixed(2)}
⏳ *Por Cobrar:* $${pendingCollections.toFixed(2)}
📑 *Gestiones Completadas:* ${declarationsDoneThisMonth}

Santiago, el flujo de caja operativo está en $${totalRevenue.toFixed(2)}. Tienes $${pendingCollections.toFixed(2)} en honorarios listos para ser reclamados. Baku.`;

    } catch (err: any) {
        console.error("Error in getFinancialSummary:", err);
        return `Error al generar el reporte financiero: ${err.message}. Baku.`;
    }
}

export async function getDatabaseSummary() {
    console.log(`📊 Generating global database summary from Supabase...`);
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            .select(SELECT_CLIENTES_LIGERO)
            .eq('is_deleted', false);

        if (error) throw error;
        await marcarComprobantes(clients);
        if (!clients || clients.length === 0) return "La base de datos está vacía.";

        const total = clients.length;
        const rimpePopular = clients.filter(c => esPopular(c.regime)).length;
        const rimpeEmprendedor = clients.filter(c => esEmprendedor(c.regime)).length;
        const general = total - rimpePopular - rimpeEmprendedor;

        let pendingIvaPayments = 0;
        let pendingDeclarations = 0;
        let eliteCount = 0;
        let totalFeesAmount = 0;

        clients.forEach(c => {
            const ivaFreq = c.tax_profile?.ivaFrequency || 'Mensual';
            const needsIva = !esPopular(c.regime) && ivaFreq !== 'Ninguno';
            
            const declarations = c.sri_declaraciones || [];
            const lastIva = declarations.filter((d: any) => d.type === 'IVA').sort((a: any, b: any) => b.period.localeCompare(a.period))[0];
            
            const isIvaDeclared = !needsIva || (lastIva?.status === 'Enviada' || lastIva?.status === 'Pagada' || !!lastIva?.proof_file);
            const isIvaPaid = !needsIva || (lastIva?.is_paid || lastIva?.status === 'Pagada');

            // BUG FIX: requiresAnnualRenta defaults to true for ALL regimes, not just Popular/Emprendedor
            const needsRenta = c.tax_profile?.requiresAnnualRenta ?? true;
            // Check for RENTA type declaration
            const lastRenta = declarations.filter((d: any) => d.type === 'RENTA').sort((a: any, b: any) => b.period.localeCompare(a.period))[0];
            const isRentaDeclared = !needsRenta || (lastRenta?.status === 'Enviada' || lastRenta?.status === 'Pagada');
            const isRentaPaid = !needsRenta || lastRenta?.is_paid;

            if (needsIva) {
                if (!isIvaDeclared) pendingDeclarations++;
                if (isIvaDeclared && !isIvaPaid) {
                    pendingIvaPayments++;
                    const feeKey = ivaFreq === 'Mensual' ? 'monthly' 
                                   : ivaFreq === 'Semestral' ? 'semestral' 
                                   : undefined;
                    const ivaFee = feeKey ? (c.fee_structure?.[feeKey] || (ivaFreq === 'Semestral' ? 10 : 5)) : 0;
                    totalFeesAmount += ivaFee;
                }
            }

            if (needsRenta && !isRentaPaid) {
                const rentaFee = c.fee_structure?.annual || 10;
                totalFeesAmount += rentaFee;
            }

            if (isIvaDeclared && isIvaPaid && isRentaDeclared && isRentaPaid) {
                eliteCount++;
            }
        });

        const pendingRentaCount = clients.filter(c => {
            const needsRenta = c.tax_profile?.requiresAnnualRenta ?? (esPopular(c.regime) || esEmprendedor(c.regime));
            const lastRenta = (c.sri_declaraciones || []).filter((d: any) => d.type === 'RENTA')[0];
            return needsRenta && !lastRenta?.is_paid;
        }).length;

        const compliancePercent = Math.round((eliteCount / total) * 100);

        // Identificar frentes de acción inmediatos
        const urgentlyPending = clients.filter(c => {
            const ivaFreq = c.tax_profile?.ivaFrequency || 'Mensual';
            const lastIva = (c.sri_declaraciones || []).filter((d: any) => d.type === 'IVA').sort((a: any, b: any) => b.period.localeCompare(a.period))[0];
            return (ivaFreq !== 'Ninguno' && (!lastIva || (lastIva.status !== 'Enviada' && lastIva.status !== 'Pagada' && !lastIva.proof_file)));
        }).slice(0, 5).map(c => c.name.split(' ')[0]).join(', ');

        return `📊 *ESTADO ESTRATÉGICO DE CARTERA:*
----------------------------------
📈 *Health Score Global:* ${compliancePercent}%
👥 *Universo:* ${total} Clientes Activos

🛡️ *DESGLOSE OPERATIVO:*
- General: ${general}
- Emprendedor: ${rimpeEmprendedor}
- Popular: ${rimpePopular}

🚧 *FRENTES CRÍTICOS:*
- 📑 Declaraciones Pendientes: ${pendingDeclarations}
- 💰 Cartera por Cobrar: $${totalFeesAmount} USD
- 🚨 Foco Inmediato: ${urgentlyPending}${total > 5 ? '...' : ''}

Santiago, el sistema reporta un ${compliancePercent}% de eficacia operativa. Tenemos **$${totalFeesAmount}** líquidos por recuperar. ¿Procedemos con los recordatorios masivos? Baku.`;

    } catch (error: any) {
        return "Error al generar resumen: " + error.message;
    }
}


/**
 * Creates a new client in the database. Baku.
 */
export async function createClient(data: {
    ruc: string;
    name: string;
    regime: string;
    sriPassword: string;
    email?: string;
    phones?: string[];
}) {
    console.log(`🆕 Creating new client in Supabase: ${data.name} (${data.ruc})`);
    // Nunca un placeholder "SRI · RUC": esa clave vive en la bóveda de contactos.
    if (/^SRI\s*[-·–]\s*\d{13}$/i.test(String(data.name || '').trim())) {
        return '❌ Ese nombre es un placeholder de la bóveda de contactos (SRI · RUC), no un cliente. Guardá la clave en sri_contacts.';
    }
    try {
        const { data: existing } = await supabase.from('clients').select('id').eq('ruc', data.ruc).single();
        if (existing) return `⚠️ El RUC ${data.ruc} ya está registrado.`;

        const newClient = {
            ruc: data.ruc,
            name: data.name,
            sri_password: data.sriPassword,
            regime: regimenCanonico(data.regime),
            email: data.email || "",
            phones: data.phones || [],
            is_active: true,
            tax_profile: {
                ivaFrequency: esPopular(data.regime) ? 'Ninguno' : esEmprendedor(data.regime) ? 'Semestral' : 'Mensual',
                requiresAnnualRenta: true
            }
        };

        const { error } = await supabase.from('clients').insert(newClient);
        if (error) throw error;

        await logAuditAction('Nuevo Cliente (Bot)', `${data.name} - RUC: ${data.ruc}`, 'client', 'info');
        return `✅ Cliente **${data.name}** creado exitosamente en Supabase. Baku.`;
    } catch (error: any) {
        console.error("Error creating client:", error);
        return "Error al crear cliente: " + error.message;
    }
}

/**
 * Marks a specific payment as paid. Baku.
 */
export async function markPaymentAsPaid(identifier: string, type: 'IVA' | 'RENTA' | 'HONORARIOS', period?: string): Promise<string> {
    console.log(`💰 Marking ${type} ${period || ''} as paid in Supabase for client ${identifier}`);
    try {
        const matches = await findClients(identifier, '*');
        if (!matches || matches.length === 0) return `❌ No encontré ningún cliente con "${identifier}". Baku.`;
        if (matches.length > 1) {
            const list = matches.map((c: any) => `• ${c.name} (\`${c.ruc}\`)`).join('\n');
            return `Encontré ${matches.length} clientes. ¿Cuál quieres marcar como pagado?\n${list}`;
        }

        const client = matches[0];

        if (type === 'RENTA') {
            const periodToMark = period || new Date().getFullYear().toString();
            let history = [...(client.sri_declaraciones || [])];
            let targetIdx = history.findIndex((d: any) => d.type === 'RENTA' && d.period === periodToMark);
            
            if (targetIdx === -1) {
                history.push({
                    client_id: client.id,
                    type: 'RENTA',
                    period: periodToMark,
                    is_paid: true,
                    paidAt: new Date().toISOString(),
                    paid_at: new Date().toISOString(),
                    status: 'Pendiente'
                });
                targetIdx = history.length - 1;
            } else {
                const actual = history[targetIdx];
                actual.is_paid = true;
                actual.paidAt = new Date().toISOString();
                actual.paid_at = actual.paidAt;
                const estaDeclarada = actual.status === 'Enviada' || actual.status === 'Realizada' || actual.status === 'completado' || actual.status === 'Pagada' || !!actual.proof_file;
                if (estaDeclarada) {
                    actual.status = 'Pagada';
                }
            }
            
            const { error: updErr } = await supabase.from('sri_declaraciones').upsert(history.map((d: any) => ({ ...d, client_id: client.id })), { onConflict: 'client_id,type,period' });
            if (updErr) throw updErr;
            await logAuditAction('Cobro Registrado (Bot)', `Renta ${periodToMark} - RUC: ${client.ruc}`, 'finance', 'info');
            return `✅ Cobro de **Renta Anual (${periodToMark})** para ${client.name} marcado como pagado en Supabase. Baku.`;
        }

        if (type === 'IVA' || type === 'HONORARIOS') {
            let history = [...(client.sri_declaraciones || [])];
            
            if (period === 'todos') {
                const unpaid = history.filter(d => (d.type === type || (type === 'HONORARIOS' && d.type === 'IVA')) && !d.is_paid);
                if (unpaid.length === 0) return `No hay pagos pendientes de ${type} para ${client.name}.`;
                
                unpaid.forEach(d => {
                    d.is_paid = true;
                    d.paidAt = new Date().toISOString();
                    d.paid_at = d.paidAt;
                    const estaDeclarada = d.status === 'Enviada' || d.status === 'Realizada' || d.status === 'completado' || d.status === 'Pagada' || !!d.proof_file;
                    if (estaDeclarada) {
                        d.status = 'Pagada';
                    }
                });
                
                const { error: updErr } = await supabase.from('sri_declaraciones').upsert(history.map((d: any) => ({ ...d, client_id: client.id })), { onConflict: 'client_id,type,period' });
                if (updErr) throw updErr;
                await logAuditAction('Cobro Múltiple Registrado (Bot)', `${type} TODOS (${unpaid.length} meses) - RUC: ${client.ruc}`, 'finance', 'info');
                return `✅ Se han marcado como pagados **TODOS** los ${unpaid.length} meses pendientes de **${type}** para ${client.name} en Supabase. Baku.`;
            }

            let targetIdx = -1;
            
            if (period) {
                targetIdx = history.findIndex(d => (d.type === type || (type === 'HONORARIOS' && d.type === 'IVA')) && (d.period === period || arePeriodsEqual(d.period, period)));
                if (targetIdx === -1) {
                    const histList = Array.isArray(client.declaration_history) ? client.declaration_history : [];
                    const inHist = histList.find((d: any) => (d.type === type || d.type === 'IVA' || !d.type) && (d.period === period || arePeriodsEqual(d.period, period)));
                    const yaDeclarado = inHist && (inHist.status === 'Enviada' || inHist.status === 'Realizada' || inHist.status === 'completado' || inHist.proof_file || inHist.pdfUrl);

                    history.push({
                        client_id: client.id,
                        type: type === 'HONORARIOS' ? 'IVA' : type,
                        period: period,
                        is_paid: true,
                        paidAt: new Date().toISOString(),
                        paid_at: new Date().toISOString(),
                        status: yaDeclarado ? 'Pagada' : 'Pendiente',
                        proof_file: inHist?.proof_file || (inHist?.pdfUrl ? { url: inHist.pdfUrl } : null)
                    });
                    targetIdx = history.length - 1;
                }
            } else {
                // Mark oldest unpaid
                const oldest = history
                    .filter((d: any) => (d.type === type || (type === 'HONORARIOS' && d.type === 'IVA')) && !d.is_paid)
                    .sort((a: any, b: any) => a.period.localeCompare(b.period))[0];
                if (oldest) {
                    targetIdx = history.indexOf(oldest);
                }
            }
            
            if (targetIdx === -1) return `No hay pagos pendientes de ${type} para ${client.name}.`;
            
            const actual = history[targetIdx];
            actual.is_paid = true;
            actual.paidAt = new Date().toISOString();
            actual.paid_at = actual.paidAt;
            const estaDeclarada = actual.status === 'Enviada' || actual.status === 'Realizada' || actual.status === 'completado' || actual.status === 'Pagada' || !!actual.proof_file;
            if (estaDeclarada) {
                actual.status = 'Pagada';
            }
            
            const { error: updErr } = await supabase.from('sri_declaraciones').upsert(history.map((d: any) => ({ ...d, client_id: client.id })), { onConflict: 'client_id,type,period' });
            if (updErr) throw updErr;
            await logAuditAction('Cobro Registrado (Bot)', `${type} ${history[targetIdx].period} - RUC: ${client.ruc}`, 'finance', 'info');
            return `✅ Cobro de **${type}** (${history[targetIdx].period}) para ${client.name} actualizado en Supabase. Baku.`;
        }

        return "Tipo de pago no reconocido. Baku.";
    } catch (error: any) {
        console.error("Error marking payment:", error);
        return "Error al actualizar pago: " + error.message;
    }
}

/**
 * Reverts a payment status to unpaid. Baku.
 */
export async function markPaymentAsUnpaid(ruc: string, type: 'IVA' | 'RENTA' | 'HONORARIOS', period?: string): Promise<string> {
    console.log(`⏪ Reverting ${type} ${period || ''} to unpaid in Supabase for ${ruc}`);
    try {
        const { data: clients, error } = await supabase.from('clients').select('*, sri_declaraciones(*)').eq('ruc', ruc);
        if (error) throw error;
        if (!clients || clients.length === 0) return `No se encontró al cliente RUC ${ruc}.`;

        const client = clients[0];
        let history = [...(client.sri_declaraciones || [])];
        let found = false;
        
        for (let d of history) {
            let match = false;
            if (type === 'RENTA' && d.type === 'RENTA') {
                if (!period || d.period === period) match = true;
            } else if (d.type === type && d.period === period) {
                match = true;
            }
            
            if (match) {
                d.is_paid = false;
                d.paidAt = undefined;
                d.paid_at = null;
                const estaDeclarada = d.status === 'Realizada' || d.status === 'completado' || !!d.proof_file;
                d.status = estaDeclarada ? 'Enviada' : 'Pendiente';
                found = true;
            }
        }
        
        if (!found) return `No se encontraron pagos de ${type} para revertir en el periodo especificado.`;
        
        const { error: updErr } = await supabase.from('sri_declaraciones').upsert(history.map((d: any) => ({ ...d, client_id: client.id })), { onConflict: 'client_id,type,period' });
        if (updErr) throw updErr;

        await logAuditAction('Reversión de Cobro (Bot)', `${type} ${period || 'antiguo'} - RUC: ${ruc}`, 'finance', 'warning');
        return `✅ Cobro de **${type}** para ${client.name} revertido a PENDIENTE en Supabase. Baku.`;
    } catch (error: any) {
        console.error("Error reverting payment:", error);
        return "Error al revertir pago: " + error.message;
    }
}
/**
 * Scans the database for SRI credential health. Baku.
 */
export async function getCredentialStatus() {
    console.log(`🔍 Scanning SRI credentials in Supabase...`);
    try {
        const { data: clients, error } = await supabase.from('clients').select(SELECT_CLIENTES_LIGERO).eq('is_deleted', false);
        if (error) throw error;
        await marcarComprobantes(clients);
        if (!clients || clients.length === 0) return "No hay clientes registrados.";

        const weakPasswords = ["123456", "sri123", "contraseña", "password", "sri2024", "sri2025"];
        
        const issues = clients.map((c: any) => {
            const problems: string[] = [];
            const pass = (c.sri_password || "").trim();
            
            if (!pass) {
                problems.push("❌ CLAVE FALTANTE");
            } else if (pass.length < 6) {
                problems.push("⚠️ CLAVE MUY CORTA");
            } else if (weakPasswords.includes(pass.toLowerCase())) {
                problems.push("⚠️ CLAVE GENÉRICA/DÉBIL");
            }

            if (c.signature_expiration) {
                const expDate = new Date(c.signature_expiration);
                const diffDays = Math.ceil((expDate.getTime() - new Date().getTime()) / (1000 * 60 * 60 * 24));
                if (diffDays < 0) problems.push("🚫 FIRMA CADUCADA");
                else if (diffDays < 30) problems.push(`⏳ FIRMA POR CADUCAR (${diffDays} días)`);
            }

            return { name: c.name, ruc: c.ruc, problems };
        }).filter((item: any) => item.problems.length > 0);

        if (issues.length === 0) return "✅ Credenciales SRI OK. Baku.";

        let response = `🦅 *REPORTE DE SRI HUNTER (CREDENCIALES):*\n\n`;
        issues.slice(0, 15).forEach(issue => {
            response += `👤 *${issue.name}* (\`${issue.ruc}\`)\n`;
            issue.problems.forEach(p => response += `   ${p}\n`);
            response += `\n`;
        });

        if (issues.length > 15) response += `_...y ${issues.length - 15} clientes más con observaciones._`;

        return response;
    } catch (error: any) {
        console.error("Error scanning credentials:", error);
        return "Error al escanear credenciales: " + error.message;
    }
}



/**
 * Analyzes the database for inconsistencies and risks (Escudo Fiscal). Baku.
 */
export async function detectTaxInconsistencies() {
    console.log(`🛡️ Running Escudo Fiscal analysis in Supabase...`);
    try {
        const { data: clients, error } = await supabase.from('clients').select(SELECT_CLIENTES_LIGERO).eq('is_deleted', false);
        if (error) throw error;
        await marcarComprobantes(clients);
        if (!clients || clients.length === 0) return "La base de datos está vacía.";
        
        const insights: string[] = [];

        clients.forEach((c: any) => {
            const problems: string[] = [];
            
            // 1. Missing SRI Password
            if (!c.sri_password) problems.push("Falta clave SRI");
            
            // 2. Missing Contact Info
            if (!c.email && (!c.phones || c.phones.length === 0)) problems.push("Sin datos de contacto");
            
            // 3. Regime/Frequency Mismatch or Missing Regime
            const regime = c.regime || "";
            const freq = c.tax_profile?.ivaFrequency || "";
            if (!regime) problems.push("⚠️ Régimen no definido");
            if (regime === 'Régimen General' && freq === 'Semestral') problems.push("⚠️ General con frecuencia Semestral");
            if (esRimpe(regime) && freq === 'Mensual') problems.push("⚠️ Rimpe con frecuencia Mensual");

            // 4. RUC Validation (Emergency check)
            if (c.ruc && c.ruc.length !== 13) problems.push("❌ RUC inválido (no tiene 13 dígitos)");

            // 5. Critical Pending (SRI)
            const pendingDecs = c.sri_declaraciones?.filter((d: any) => d.status === 'Pendiente').length || 0;
            if (pendingDecs > 6) problems.push(`🔥 ${pendingDecs} declaraciones pendientes`);

            if (problems.length > 0) {
                insights.push(`👤 *${c.name.split(' ')[0]}* (${c.ruc}): ${problems.join(', ')}`);
            }
        });

        if (insights.length === 0) return "✅ Escudo Fiscal: No se detectaron inconsistencias críticas en la base de datos. Baku.";

        let response = `🛡️ *REPORTE DE ESCUDO FISCAL:*
He detectado ${insights.length} expedientes con inconsistencias o riesgos potenciales:

${insights.slice(0, 12).join('\n')}

${insights.length > 12 ? `_...y ${insights.length - 12} más._` : ''}

Santiago, ¿quieres que te ayude a proponer correcciones para estos clientes? Baku.`;

        return response;
    } catch (error: any) {
        return "Error en Escudo Fiscal: " + error.message;
    }
}

/**
 * Deletes a client from the database. REQUIRES EXPLICIT CONFIRMATION. Baku.
 */
export async function deleteClient(ruc: string, confirmed: boolean) {
    console.log(`🛑 Attempting to delete client ${ruc} from Supabase...`);
    if (!confirmed) return `⚠️ **SEGURIDAD:** Santiago debe confirmar explícitamente el borrado de RUC ${ruc}.`;

    try {
        const { error } = await supabase.from('clients').update({ is_deleted: true, updated_at: new Date().toISOString() }).eq('ruc', ruc);
        if (error) throw error;
        await logAuditAction('Borrado de Cliente (Bot)', `RUC: ${ruc}`, 'client', 'warning');
        return `✅ **BORRADO EXITOSO:** RUC ${ruc} marcado como eliminado en Supabase. Baku.`;
    } catch (error: any) {
        return "Error al eliminar cliente: " + error.message;
    }
}

/**
 * Creates a new task in the global tasks list. Baku.
 */
export async function createTask(title: string, description: string, dueDate: string) {
    console.log(`📝 Creating task in Supabase: ${title}`);
    try {
        const newTask = {
            title,
            description,
            due_date: dueDate,
            status: 'Pendiente'
        };

        const { error } = await supabase.from('tasks').insert(newTask);
        if (error) throw error;

        return `✅ Tarea "**${title}**" creada para el **${dueDate}** en Supabase. Baku.`;
    } catch (error: any) {
        console.error("Error creating task:", error);
        return "Error al crear la tarea: " + error.message;
    }
}

export async function clearTasks() {
    console.log(`🗑️ Clearing all tasks in Supabase...`);
    try {
        const { error } = await supabase.from('tasks').delete().neq('id', '00000000-0000-0000-0000-000000000000');
        if (error) throw error;
        return "✅ **PODER DE LIMPIEZA:** Todas las tareas eliminadas de Supabase. Baku.";
    } catch (error: any) {
        return "Error al vaciar tareas: " + error.message;
    }
}

/**
 * Generates a detailed status report of active clients:
 * - Who is monthly (IVA frequency)
 * - Who is semiannual (IVA frequency)
 * - Who is already declared
 * - Who is missing declarations
 */
export async function getClientsStatusReport() {
    console.log(`📊 Generating detailed clients status report from Supabase...`);
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            .select(SELECT_CLIENTES_LIGERO)
            .eq('is_deleted', false);

        if (error) throw error;
        await marcarComprobantes(clients);
        if (!clients || clients.length === 0) return "No hay clientes registrados en la base de datos.";

        const mensuales: string[] = [];
        const semestrales: string[] = [];
        const populares: string[] = [];
        const alDia: string[] = [];
        const faltaDeclarar: string[] = [];

        clients.forEach((c: any) => {
            const regime = c.regime || 'Régimen General';
            const isPopular = esPopular(regime);
            const isEmprendedor = esEmprendedor(regime);
            const ivaFreq = c.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));

            // Classify by frequency
            if (ivaFreq === 'Mensual') {
                mensuales.push(c.name);
            } else if (ivaFreq === 'Semestral') {
                semestrales.push(c.name);
            } else {
                populares.push(c.name);
            }

            // Classify by declaration status (latest IVA period)
            const declarations = c.sri_declaraciones || [];
            const needsIva = !esPopular(regime) && ivaFreq !== 'Ninguno';
            
            // Get latest IVA declaration
            const lastIva = declarations
                .filter((d: any) => d.type === 'IVA')
                .sort((a: any, b: any) => b.period.localeCompare(a.period))[0];
            
            const isIvaDeclared = !needsIva || (lastIva?.status === 'Enviada' || lastIva?.status === 'Pagada' || !!lastIva?.proof_file);

            // Get latest Renta declaration (if required)
            const needsRenta = c.tax_profile?.requiresAnnualRenta ?? (isPopular || isEmprendedor);
            const lastRenta = declarations
                .filter((d: any) => d.type === 'RENTA')
                .sort((a: any, b: any) => b.period.localeCompare(a.period))[0];
            const isRentaDeclared = !needsRenta || (lastRenta?.status === 'Enviada' || lastRenta?.status === 'Pagada');

            const isFullyUpToDate = isIvaDeclared && isRentaDeclared;
            const periodStr = lastIva ? ` (${lastIva.period})` : '';

            if (isFullyUpToDate) {
                alDia.push(`${c.name}${periodStr}`);
            } else {
                const pendingDetails: string[] = [];
                if (!isIvaDeclared) pendingDetails.push("IVA");
                if (!isRentaDeclared) pendingDetails.push("Renta");
                faltaDeclarar.push(`${c.name} [Falta: ${pendingDetails.join(', ')}]`);
            }
        });

        const formatList = (arr: string[], max = 15) => {
            if (arr.length === 0) return 'Ninguno';
            let res = arr.slice(0, max).map(n => `- ${n}`).join('\n');
            if (arr.length > max) res += `\n_...y ${arr.length - max} más._`;
            return res;
        };

        let report = `📊 *REPORTE OPERATIVO DE CLIENTES (SRI):*\n`;
        report += `------------------------------------\n\n`;
        
        report += `📅 *FRECUENCIA DE IVA:*\n`;
        report += `🗓️ *Mensuales (${mensuales.length}):*\n${formatList(mensuales)}\n\n`;
        report += `🗓️ *Semestrales (${semestrales.length}):*\n${formatList(semestrales)}\n\n`;
        report += `🗓️ *Exentos/Popular (${populares.length}):*\n${formatList(populares)}\n\n`;
        
        report += `------------------------------------\n\n`;
        report += `🛡️ *ESTADO DE CUMPLIMIENTO (ÚLTIMO PERIODO):*\n`;
        report += `✅ *Al Día / Declarados (${alDia.length}):*\n${formatList(alDia)}\n\n`;
        report += `🚨 *Faltan por Declarar (${faltaDeclarar.length}):*\n${formatList(faltaDeclarar, 25)}\n\n`;

        return report;
    } catch (error: any) {
        console.error("Error in getClientsStatusReport:", error);
        return `Error al generar el reporte operativo: ${error.message}`;
    }
}

// ─────────────────────────────────────────────
// LIGHTWEIGHT SINGLE-FIELD READ — minimal tokens
// ─────────────────────────────────────────────
export const FIELD_LABELS: Record<string, string> = {
    sri_password:                 'Clave SRI',
    sriPassword:                  'Clave SRI',
    clave:                        'Clave SRI',
    clave_sri:                    'Clave SRI',
    claveSri:                     'Clave SRI',
    email:                        'Email',
    correo:                       'Email',
    phones:                       'Teléfonos',
    telefono:                     'Teléfonos',
    telefonos:                    'Teléfonos',
    phone:                        'Teléfonos',
    address:                      'Dirección',
    direccion:                    'Dirección',
    regime:                       'Régimen',
    regimen:                      'Régimen',
    ruc:                          'RUC',
    name:                         'Nombre',
    nombre:                       'Nombre',
    trade_name:                   'Nombre Comercial',
    tradeName:                    'Nombre Comercial',
    nombre_comercial:             'Nombre Comercial',
    nombreComercial:              'Nombre Comercial',
    iessPassword:                 'Clave IESS',
    iess_password:                'Clave IESS',
    clave_iess:                   'Clave IESS',
    claveIess:                    'Clave IESS',
    iess:                         'Clave IESS',
    electronicSignaturePassword:  'Clave Firma Electrónica',
    electronic_signature_password: 'Clave Firma Electrónica',
    signature_password:           'Clave Firma Electrónica',
    signaturePassword:            'Clave Firma Electrónica',
    clave_firma:                  'Clave Firma Electrónica',
    claveFirma:                   'Clave Firma Electrónica',
    firma:                        'Clave Firma Electrónica',
    signatureExpirationDate:      'Caducidad Firma',
    signature_expiration:         'Caducidad Firma',
    signatureExpiration:          'Caducidad Firma',
    caducidad_firma:              'Caducidad Firma',
    caducidadFirma:               'Caducidad Firma',
    notes:                        'Notas',
    notas:                        'Notas',
    economicActivity:             'Actividad Económica',
    economic_activity:            'Actividad Económica',
    actividad_economica:          'Actividad Económica',
    actividadEconomica:           'Actividad Económica',
    actividad:                    'Actividad Económica',
    sharedAccessKey:              'Clave Compartida',
    shared_access_key:            'Clave Compartida',
    billing_system:               'Sistema de Facturación',
    facturador:                   'Sistema de Facturación',
    sistema_facturacion:          'Sistema de Facturación',
    sistemaFacturacion:           'Sistema de Facturación',
    billing_user:                 'Usuario de Facturación',
    usuario_facturador:           'Usuario de Facturación',
    usuarioFacturador:            'Usuario de Facturación',
    billing_password:             'Clave de Facturación',
    clave_facturador:             'Clave de Facturación',
    claveFacturador:              'Clave de Facturación',
    contrasena_facturador:        'Clave de Facturación',
    billing_price:                'Precio del Facturador',
    precio_facturador:            'Precio del Facturador',
    precioFacturador:             'Precio del Facturador',
    costo_facturador:             'Precio del Facturador',
    billing_expiration:           'Vencimiento del Facturador',
    vigencia_facturador:          'Vencimiento del Facturador',
    vigenciaFacturador:           'Vencimiento del Facturador',
    caducidad_facturador:         'Vencimiento del Facturador',
    clientStartPeriod:            'Inicio de Obligaciones',
    client_start_period:          'Inicio de Obligaciones',
    inicio_obligaciones:          'Inicio de Obligaciones',
    ivaFrequency:                 'Frecuencia IVA',
    frecuencia_iva:               'Frecuencia IVA',
};

export const FIELD_DB_MAPPING: Record<string, string> = {
    clientStartPeriod:            'client_start_period',
    client_start_period:          'client_start_period',
    inicio_obligaciones:          'client_start_period',
    ivaFrequency:                 'iva_frequency',
    frecuencia_iva:               'iva_frequency',
    sri_password:                 'sri_password',
    sriPassword:                  'sri_password',
    clave:                        'sri_password',
    clave_sri:                    'sri_password',
    claveSri:                     'sri_password',
    email:                        'email',
    correo:                       'email',
    phones:                       'phones',
    telefono:                     'phones',
    telefonos:                    'phones',
    phone:                        'phones',
    address:                      'address',
    direccion:                    'address',
    regime:                       'regime',
    regimen:                      'regime',
    ruc:                          'ruc',
    name:                         'name',
    nombre:                       'name',
    trade_name:                   'trade_name',
    tradeName:                    'trade_name',
    nombre_comercial:             'trade_name',
    nombreComercial:              'trade_name',
    iessPassword:                 'iess_password',
    iess_password:                'iess_password',
    clave_iess:                   'iess_password',
    claveIess:                    'iess_password',
    iess:                         'iess_password',
    electronicSignaturePassword:  'signature_password',
    electronic_signature_password: 'signature_password',
    signature_password:           'signature_password',
    signaturePassword:            'signature_password',
    clave_firma:                  'signature_password',
    claveFirma:                   'signature_password',
    firma:                        'signature_password',
    signatureExpirationDate:      'signature_expiration',
    signature_expiration:         'signature_expiration',
    signatureExpiration:          'signature_expiration',
    expiration_date:              'signature_expiration',
    caducidad_firma:              'signature_expiration',
    caducidadFirma:               'signature_expiration',
    notes:                        'notes',
    notas:                        'notes',
    economicActivity:             'economic_activity',
    economic_activity:            'economic_activity',
    actividad_economica:          'economic_activity',
    actividadEconomica:           'economic_activity',
    actividad:                    'economic_activity',
    sharedAccessKey:              'shared_access_key',
    shared_access_key:            'shared_access_key',
    billing_system:               'billing_system',
    facturador:                   'billing_system',
    sistema_facturacion:          'billing_system',
    sistemaFacturacion:           'billing_system',
    billing_user:                 'billing_user',
    usuario_facturador:           'billing_user',
    usuarioFacturador:            'billing_user',
    billing_password:             'billing_password',
    clave_facturador:             'billing_password',
    claveFacturador:              'billing_password',
    contrasena_facturador:        'billing_password',
    billing_price:                'billing_price',
    precio_facturador:            'billing_price',
    precioFacturador:             'billing_price',
    costo_facturador:             'billing_price',
    billing_expiration:           'billing_expiration',
    vigencia_facturador:          'billing_expiration',
    vigenciaFacturador:           'billing_expiration',
    caducidad_facturador:         'billing_expiration',
};

export async function getClientField(identifier: string, field: string): Promise<string> {
    console.log(`🔍 [Lightweight] getClientField: "${identifier}" → field "${field}"`);
    try {
        const dbField = FIELD_DB_MAPPING[field] || field;
        const clients = await findClients(identifier, `id, name, ruc, trade_name, ${dbField}`);
        if (!clients || clients.length === 0) {
            if (field === 'sri_password' && identifier.trim().length === 13 && /^\d+$/.test(identifier.trim())) {
                const backupCred = await get_sri_credential(identifier.trim());
                if (!backupCred.includes('❌ No se encontró')) {
                    return `⚠️ El cliente RUC ${identifier} no está registrado en tu base principal, pero encontré esto en la bóveda:\n\n${backupCred}`;
                }
            }
            return `❌ No encontré ningún cliente con "${identifier}". Baku.`;
        }

        if (clients.length > 1) {
            const list = clients.map((c: any) => `• ${c.name} (RUC: \`${c.ruc}\`${c.trade_name ? ` | Comercial: *${c.trade_name}*` : ''})`).join('\n');
            return `Encontré ${clients.length} clientes. ¿Cuál necesitas?\n${list}`;
        }

        const c = clients[0];
        const value = (c as any)[dbField];
        const label = FIELD_LABELS[field] || field;

        if (value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
            const shortLabel = label.toLowerCase();
            return `📋 *${c.name}* — ${label}: _(vacío)_\n\n💡 _Tip: Puedes agregarla escribiendo: "edita ${shortLabel} de ${c.name} a [nuevo valor]"_ Baku.`;
        }

        const displayValue = Array.isArray(value) ? value.join(', ') : String(value);
        return `📋 *${c.name}* — ${label}: \`${displayValue}\``;
    } catch (err: any) {
        return `Error al leer campo: ${err.message}. Baku.`;
    }
}

export async function quickUpdateClient(identifier: string, field: string, value: any): Promise<string> {
    console.log(`✏️ [Lightweight] quickUpdateClient: "${identifier}" → ${field} = "${value}"`);
    try {
        const clients = await findClients(identifier, 'id, name, ruc, trade_name');
        if (!clients || clients.length === 0)
            return `❌ No encontré "${identifier}" en la base de datos. Baku.`;

        if (clients.length > 1) {
            const list = clients.map((c: any) => `• ${c.name} (RUC: \`${c.ruc}\`${c.trade_name ? ` | Comercial: *${c.trade_name}*` : ''})`).join('\n');
            return `Encontré ${clients.length} coincidencias. ¿Cuál edito?\n${list}\nResponde con el nombre exacto o RUC. Baku.`;
        }

        const client = clients[0];

        const dbField = FIELD_DB_MAPPING[field] || field;
        // Parse value: phones should be an array
        let parsedValue = value;
        if (dbField === 'phones') {
            parsedValue = Array.isArray(value) ? value : [String(value)];
        }
        if (dbField === 'regime') parsedValue = regimenCanonico(value);

        let updateErr;
        if (dbField === 'client_start_period' || dbField === 'iva_frequency') {
            const { data: freshClient, error: getErr } = await supabase
                .from('clients')
                .select('tax_profile')
                .eq('id', client.id)
                .single();
            if (getErr) throw getErr;

            const subField = dbField === 'client_start_period' ? 'clientStartPeriod' : 'ivaFrequency';
            const updatedProfile = {
                ...(freshClient?.tax_profile || {}),
                [subField]: parsedValue
            };

            const { error } = await supabase
                .from('clients')
                .update({ tax_profile: updatedProfile, updated_at: new Date().toISOString() })
                .eq('id', client.id);
            updateErr = error;
        } else {
            const { error } = await supabase
                .from('clients')
                .update({ [dbField]: parsedValue, updated_at: new Date().toISOString() })
                .eq('id', client.id);
            updateErr = error;
        }

        if (updateErr) throw updateErr;

        const label = FIELD_LABELS[field] || field;
        await logAuditAction(
            'Edición Rápida (Bot)',
            `${client.name} — ${label}: "${parsedValue}"`,
            'client', 'info'
        );
        return `✅ *${client.name}* — ${label} actualizado a: \`${parsedValue}\`. Baku.`;
    } catch (err: any) {
        return `Error al actualizar: ${err.message}. Baku.`;
    }
}

export async function markPaymentsList(
    identifier: string,
    type: 'IVA' | 'RENTA' | 'HONORARIOS',
    periods: string[]
): Promise<string> {
    console.log(`💰 Marking payments ${type} for periods [${periods.join(', ')}] as paid for client ${identifier}`);
    try {
        const matches = await findClients(identifier, '*');
        if (!matches || matches.length === 0) return `❌ No encontré ningún cliente con "${identifier}". Baku.`;
        if (matches.length > 1) {
            const list = matches.map((c: any) => `• ${c.name} (\`${c.ruc}\`)`).join('\n');
            return `Encontré ${matches.length} clientes. ¿Cuál deseas actualizar?\n${list}`;
        }

        const client = matches[0];
        let history = [...(client.sri_declaraciones || [])];
        const nowStr = new Date().toISOString();
        const updatedPeriods: string[] = [];

        // For monthly/semiannual fees, the type is usually stored as 'IVA' or 'RENTA' in sri_declaraciones.
        // If type is 'HONORARIOS', we default to 'IVA' in the records as monthly fees are bound to IVA periods.
        const dbType = type === 'HONORARIOS' ? 'IVA' : type;

        for (const period of periods) {
            let entry = history.find(d => d.type === dbType && d.period === period);
            if (entry) {
                entry.is_paid = true;
                entry.paidAt = nowStr;
                entry.paid_at = nowStr;
                entry.updatedAt = nowStr;
                // If it was already sent/declared, update its status to Pagada
                if (entry.status === 'Enviada') {
                    entry.status = 'Pagada';
                }
            } else {
                // If it doesn't exist, create a new one as 'Pendiente' but prepaid
                history.push({
                    type: dbType,
                    period,
                    status: 'Pendiente',
                    is_paid: true,
                    paidAt: nowStr,
                    paid_at: nowStr,
                    declaredAt: null,
                    updatedAt: nowStr,
                    proof_file: null,
                    amount: 0
                });
            }
            updatedPeriods.push(period);
        }

        // Sort history by period for sanity
        history.sort((a: any, b: any) => a.period.localeCompare(b.period));

        const { error: updErr } = await supabase.from('sri_declaraciones').upsert(history.map((d: any) => ({ ...d, client_id: client.id })), { onConflict: 'client_id,type,period' });
        if (updErr) throw updErr;

        await logAuditAction('Cobro Registrado (Bot)', `${type} [${updatedPeriods.join(', ')}] - RUC: ${client.ruc}`, 'finance', 'info');
        return `✅ Pago de **${type}** para los periodos **${updatedPeriods.join(', ')}** del cliente **${client.name}** registrado como PAGADO en Supabase. Baku.`;
    } catch (error: any) {
        console.error("Error marking payments list:", error);
        return "Error al registrar pagos: " + error.message;
    }
}

export async function markDeclaration(
    identifier: string,
    type: 'IVA' | 'RENTA',
    period: string,
    method: 'pdf' | 'click'
): Promise<string> {
    console.log(`📑 Marking declaration ${type} for period ${period} using ${method} for client ${identifier}`);
    try {
        const matches = await findClients(identifier, '*');
        if (!matches || matches.length === 0) return `❌ No encontré ningún cliente con "${identifier}". Baku.`;
        if (matches.length > 1) {
            const list = matches.map((c: any) => `• ${c.name} (\`${c.ruc}\`)`).join('\n');
            return `Encontré ${matches.length} clientes. ¿Cuál deseas actualizar?\n${list}`;
        }

        const client = matches[0];
        let history = [...(client.sri_declaraciones || [])];
        const nowStr = new Date().toISOString();
        
        const proof_file = method === 'pdf' ? {
            name: 'manual_upload.pdf',
            metadata: {
                formType: type,
                uploadedAt: nowStr
            }
        } : null;

        // Try to find if an entry for this period and type already exists
        let entryIdx = history.findIndex(d => d.type === type && d.period === period);

        if (entryIdx !== -1) {
            // Update existing entry
            history[entryIdx].status = history[entryIdx].is_paid ? 'Pagada' : 'Enviada';
            history[entryIdx].declaredAt = nowStr;
            history[entryIdx].updatedAt = nowStr;
            history[entryIdx].proof_file = proof_file;
        } else {
            // Create a new entry
            history.push({
                type,
                period,
                status: 'Enviada',
                is_paid: false,
                declaredAt: nowStr,
                updatedAt: nowStr,
                proof_file,
                amount: 0
            });
        }

        // Sort history by period for sanity
        history.sort((a: any, b: any) => a.period.localeCompare(b.period));

        const { error: updErr } = await supabase.from('sri_declaraciones').upsert(
            history.map((d: any) => ({ ...d, client_id: client.id, updated_at: new Date().toISOString() })),
            { onConflict: 'client_id,type,period' }
        );
        if (updErr) throw updErr;

        await logAuditAction('Declaración Registrada (Bot)', `${type} ${period} (${method}) - RUC: ${client.ruc}`, 'sri', 'info');
        return `✅ Declaración de **${type}** (${period}) para ${client.name} registrada como **Enviada** (vía ${method === 'pdf' ? 'PDF' : 'clic'}) en Supabase. Baku.`;
    } catch (error: any) {
        console.error("Error marking declaration:", error);
        return "Error al registrar declaración: " + error.message;
    }
}

/**
 * Retreives an SRI credential directly from the synchronized Firebase store,
 * bypassing the need to query the entire client database.
 */
export async function get_sri_credential(ruc: string): Promise<string> {
    console.log(`🔑 Fetching SRI credential for RUC ${ruc} from Firebase...`);
    try {
        const firestore = getFirestore();
        const docRef = firestore.collection("sc_pro_backup").doc("sriCredentials");
        const docSnap = await docRef.get();
        if (docSnap.exists) {
            const data = docSnap.data()?.data || {};
            // Look up the exact RUC key
            const password = data[ruc];
            if (password) {
                return `🔑 Clave SRI para RUC ${ruc}:\n\`${password}\`\n\n_Obtenido de la bóveda sincronizada de contraseñas. Baku._`;
            }
        }
        // Respaldo: bóveda de contactos en Supabase (claves que no son clientes).
        try {
            const { data } = await supabase.from('sri_contacts').select('sri_password').eq('ruc', ruc).maybeSingle();
            if (data && data.sri_password) {
                return `🔑 Clave SRI para RUC ${ruc}:\n\`${data.sri_password}\`\n\n_Obtenido de la bóveda de contactos. Baku._`;
            }
        } catch (e) { /* si la tabla no existe, sigue el mensaje de abajo */ }
        return `❌ No se encontró la clave SRI para el RUC ${ruc} en la bóveda de contraseñas.`;
    } catch (error: any) {
        console.error("Error fetching SRI credential from Firebase:", error);
        return `Error al consultar la bóveda de contraseñas: ${error.message}`;
    }
}

export async function saveDeclarationPdf(
    ruc: string,
    type: 'IVA' | 'RENTA',
    period: string,
    fileName: string,
    fileSize: number,
    base64Content: string,
    amount: number = 0
): Promise<string> {
    console.log(`📑 Saving declaration PDF for ${ruc} - Period ${period} - Type ${type}`);
    try {
        const { data: rawClients, error } = await supabase
            .from('clients')
            .select('*, sri_declaraciones(*)')
            .eq('ruc', ruc)
            .eq('is_deleted', false);
            
        if (error) throw error;
        if (!rawClients || rawClients.length === 0) {
            return `❌ No encontré ningún cliente con el RUC ${ruc} en la base de datos.`;
        }
        
        const client = rawClients[0];
        let history = [...(client.sri_declaraciones || [])];
        const nowStr = new Date().toISOString();
        
        const contentUri = `data:application/pdf;base64,${base64Content}`;
        
        const proof_file = {
            name: fileName,
            type: 'pdf',
            size: fileSize,
            lastModified: Date.now(),
            content: contentUri,
            metadata: {
                amount: amount,
                period: period,
                formType: type,
                uploadedAt: nowStr
            }
        };
        
        let entryIdx = history.findIndex(d => d.type === type && d.period === period);
        if (entryIdx !== -1) {
            history[entryIdx].status = history[entryIdx].is_paid ? 'Pagada' : 'Enviada';
            history[entryIdx].declaredAt = nowStr;
            history[entryIdx].updatedAt = nowStr;
            history[entryIdx].proof_file = proof_file;
            history[entryIdx].amount = amount;
        } else {
            history.push({
                type,
                period,
                status: 'Enviada',
                is_paid: false,
                declaredAt: nowStr,
                updatedAt: nowStr,
                proof_file,
                amount
            });
        }
        
        history.sort((a: any, b: any) => a.period.localeCompare(b.period));
        
        const { error: updErr } = await supabase.from('sri_declaraciones').upsert(history.map((d: any) => ({ ...d, client_id: client.id })), { onConflict: 'client_id,type,period' });
            
        if (updErr) throw updErr;
        
        await logAuditAction('PDF Cargado (Bot)', `${type} ${period} - RUC: ${ruc}`, 'sri', 'info');
        return `✅ Base de datos actualizada con PDF.`;
    } catch (e: any) {
        console.error("Error saving declaration PDF:", e);
        return `❌ Error al guardar en base de datos: ${e.message}`;
    }
}

export async function getClientDeclarationProofsList(ruc: string): Promise<string> {
    try {
        const { data: rawClients, error } = await supabase.from('clients').select('*, sri_declaraciones(*)').eq('ruc', ruc).eq('is_deleted', false);
        if (error) throw error;
        if (!rawClients || rawClients.length === 0) return `❌ No se encontró cliente RUC ${ruc}.`;
        
        const client = rawClients[0];
        const declarations = (client.sri_declaraciones || []).filter((d: any) => d.proof_file && (d.proof_file.content || d.proof_file.url));
        
        if (declarations.length === 0) {
            return `📋 *${client.name}* no tiene comprobantes de declaración guardados en su historial de Supabase.`;
        }
        
        let response = `📄 *COMPROBANTES DISPONIBLES PARA ${client.name.toUpperCase()}:*\n\n`;
        declarations.forEach((d: any, idx: number) => {
            response += `${idx + 1}. *${d.type}* - Periodo: \`${d.period}\` (Archivo: _${d.proof_file.name}_)\n`;
        });
        response += `\n💡 _Para descargar alguno, pídeme: "Descarga comprobante de ${client.name} periodo [periodo]" y te mandaré el archivo PDF de inmediato._`;
        return response;
    } catch (e: any) {
        return `❌ Error al listar comprobantes: ${e.message}`;
    }
}

/** Firma una URL pública de Supabase Storage (bucket privado) usando el cliente del bot. */
async function signStorageUrl(url: string): Promise<string> {
    if (!url || !url.includes('/storage/v1/object/public/')) return url;
    const m = url.match(/\/storage\/v1\/object\/public\/([^/?]+)\/(.+)$/);
    if (!m) return url;
    try {
        const { data, error } = await supabase.storage.from(m[1]).createSignedUrl(m[2], 3600);
        if (error) return url;
        return data?.signedUrl || url;
    } catch {
        return url;
    }
}

export async function downloadClientProofFile(
    ruc: string, 
    period: string, 
    type?: 'IVA' | 'RENTA'
): Promise<{ fileName: string; contentBase64: string; error?: string } | null> {
    try {
        const { data: rawClients, error } = await supabase.from('clients').select('*, sri_declaraciones(*)').eq('ruc', ruc).eq('is_deleted', false);
        if (error) throw error;
        if (!rawClients || rawClients.length === 0) return { fileName: '', contentBase64: '', error: 'Cliente no encontrado' };
        
        const client = rawClients[0];
        const declarations = client.sri_declaraciones || [];
        const entry = declarations.find((d: any) => 
            arePeriodsEqual(d.period, period) && 
            (!type || d.type === type) && 
            d.proof_file && 
            (d.proof_file.content || d.proof_file.url)
        );
        
        if (!entry) {
            return { fileName: '', contentBase64: '', error: `No encontré ningún comprobante de declaración para el periodo ${period}.` };
        }
        
        let base64 = entry.proof_file.content;
        
        if (base64 && base64.startsWith('__SPLIT__:STORAGE:')) {
            const url = await signStorageUrl(base64.replace('__SPLIT__:STORAGE:', ''));
            const res = await fetch(url);
            const arrayBuffer = await res.arrayBuffer();
            base64 = Buffer.from(arrayBuffer).toString('base64');
        } else if (!base64 && entry.proof_file.url) {
            const url = await signStorageUrl(entry.proof_file.url);
            const res = await fetch(url);
            const arrayBuffer = await res.arrayBuffer();
            base64 = Buffer.from(arrayBuffer).toString('base64');
        } else if (base64 && base64.includes(';base64,')) {
            base64 = base64.split(';base64,')[1];
        }
        
        return {
            fileName: entry.proof_file.name || `declaracion_${period}.pdf`,
            contentBase64: base64
        };
    } catch (e: any) {
        return { fileName: '', contentBase64: '', error: `Error de base de datos: ${e.message}` };
    }
}

/** Junta cliente + comprobante y arma los datos listos para mandar por Gmail. No envía nada: eso lo hace agent.ts con sendEmailWithAttachment. */
export async function prepareProofEmailForClient(
    ruc: string,
    period: string,
    type?: 'IVA' | 'RENTA'
): Promise<{ to: string; subject: string; body: string; fileName: string; contentBase64: string; clientName: string; error?: string }> {
    try {
        const { data: rawClients, error } = await supabase.from('clients').select('*, sri_declaraciones(*)').eq('ruc', ruc).eq('is_deleted', false);
        if (error) throw error;
        if (!rawClients || rawClients.length === 0) {
            return { to: '', subject: '', body: '', fileName: '', contentBase64: '', clientName: '', error: `No encontré cliente con RUC ${ruc}.` };
        }

        const client = rawClients[0];
        if (!client.email) {
            return { to: '', subject: '', body: '', fileName: '', contentBase64: '', clientName: client.name, error: `${client.name} no tiene un email registrado. Agregalo antes de reintentar.` };
        }

        const proof = await downloadClientProofFile(ruc, period, type);
        if (!proof || proof.error || !proof.contentBase64) {
            return { to: '', subject: '', body: '', fileName: '', contentBase64: '', clientName: client.name, error: proof?.error || 'No encontré el comprobante para ese período.' };
        }

        const subject = `Comprobante de declaración ${type || ''} - Periodo ${period} - ${client.name}`.replace(/\s+/g, ' ').trim();
        const body = `Estimado/a ${client.name},\n\nAdjunto el comprobante oficial de su declaración${type ? ' de ' + type : ''} correspondiente al período ${period}, presentada ante el SRI.\n\nSaludos cordiales,\nSC Tributario`;

        return {
            to: client.email,
            subject,
            body,
            fileName: proof.fileName,
            contentBase64: proof.contentBase64,
            clientName: client.name
        };
    } catch (e: any) {
        return { to: '', subject: '', body: '', fileName: '', contentBase64: '', clientName: '', error: `Error preparando el email: ${e.message}` };
    }
}

/**

 * Sets a specific phone number as the PRIMARY (first in the list) for a client.
 * If the phone doesn't exist, it's added to the front.
 */
export async function setPrimaryPhone(identifier: string, phone: string): Promise<string> {
    console.log(`📞 setPrimaryPhone: "${identifier}" → ${phone}`);
    try {
        const clients = await findClients(identifier, 'id, name, ruc, phones');
        if (!clients || clients.length === 0)
            return `❌ No encontré "${identifier}" en la base de datos. Baku.`;
        if (clients.length > 1) {
            const list = clients.map((c: any) => `• ${c.name} (RUC: \`${c.ruc}\`)`).join('\n');
            return `Encontré ${clients.length} clientes. ¿Cuál es?\n${list}`;
        }
        const client = clients[0];
        const existingPhones: string[] = client.phones || [];
        const clean = phone.replace(/\D/g, '');
        // Remove the phone if it already exists, then put it first
        const filtered = existingPhones.filter((p: string) => p.replace(/\D/g, '') !== clean);
        const newPhones = [clean, ...filtered];

        const { error } = await supabase
            .from('clients')
            .update({ phones: newPhones, updated_at: new Date().toISOString() })
            .eq('id', client.id);
        if (error) throw error;

        await logAuditAction('Teléfono Principal (Bot)', `${client.name} → ${clean}`, 'client', 'info');
        return `✅ *${client.name}* — Teléfono principal actualizado a: \`${clean}\`.\nLista actual: ${newPhones.join(', ')}. Baku.`;
    } catch (err: any) {
        return `Error: ${err.message}. Baku.`;
    }
}

/**
 * Updates electronic signature info (password, expiration date) for a client.
 */
export async function setSignatureInfo(
    identifier: string,
    signaturePassword?: string,
    expirationDate?: string
): Promise<string> {
    console.log(`🔐 setSignatureInfo: "${identifier}"`);
    try {
        const clients = await findClients(identifier, 'id, name, ruc');
        if (!clients || clients.length === 0)
            return `❌ No encontré "${identifier}". Baku.`;
        if (clients.length > 1) {
            const list = clients.map((c: any) => `• ${c.name} (\`${c.ruc}\`)`).join('\n');
            return `Encontré ${clients.length} clientes. ¿Cuál es?\n${list}`;
        }
        const client = clients[0];
        const updates: any = { updated_at: new Date().toISOString() };
        const parts: string[] = [];

        if (signaturePassword) {
            updates.signature_password = signaturePassword;
            parts.push(`Clave Firma → \`${signaturePassword}\``);
        }
        if (expirationDate) {
            updates.signature_expiration = expirationDate;
            parts.push(`Caducidad → \`${expirationDate}\``);
        }
        if (parts.length === 0)
            return `❌ No enviaste ni clave ni fecha de caducidad. Baku.`;

        const { error } = await supabase.from('clients').update(updates).eq('id', client.id);
        if (error) throw error;

        await logAuditAction('Firma Electrónica (Bot)', `${client.name} → ${parts.join(' | ')}`, 'client', 'info');
        return `✅ *${client.name}* — Firma electrónica actualizada:\n${parts.join('\n')}. Baku.`;
    } catch (err: any) {
        return `Error: ${err.message}. Baku.`;
    }
}

/**
 * Generates a full collection report for the current month:
 * - Total collected vs. pending
 * - List of debtors with amounts
 */
export async function getMonthlyCollectionReport(): Promise<string> {
    console.log(`💰 getMonthlyCollectionReport`);
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            .select(`name, ruc, regime, fee_structure, custom_service_fee, notes, tax_profile, sri_declaraciones(${COLUMNAS_DECLARACION_SIN_ARCHIVO})` as '*')
            .eq('is_deleted', false)
            .eq('is_active', true);
        if (error) throw error;
        await marcarComprobantes(clients);
        if (!clients || clients.length === 0) return '❌ No hay clientes activos. Baku.';

        const now = new Date();
        const year = now.getFullYear();
        const month = now.getMonth() + 1;
        const currentMonthPeriod = `${year}-${month < 10 ? '0' + month : month}`;
        // Also check last month
        const lastMonthDate = new Date(year, month - 2, 1);
        const lastMonthPeriod = `${lastMonthDate.getFullYear()}-${String(lastMonthDate.getMonth() + 1).padStart(2, '0')}`;

        let totalCollected = 0;
        let totalPending = 0;
        const debtors: { name: string; ruc: string; amount: number; periods: string[] }[] = [];
        const collectors: string[] = [];

        for (const c of clients as any[]) {
            if (esClienteCortesia(c)) continue; // antes leía is_courtesy, columna que no existe: la consulta fallaba entera
            const obligations = getClientObligations(c);
            const ivaFee = obligations.ivaFrequency === 'Mensual' ? (c.fee_structure?.monthly ?? 5)
                         : obligations.ivaFrequency === 'Semestral' ? (c.fee_structure?.semestral ?? 10)
                         : 0;

            const isSemestral = obligations.ivaFrequency === 'Semestral';
            const history = c.sri_declaraciones || [];
            const relevantDecls = history.filter((d: any) => {
                if (d.status !== 'Enviada' && d.status !== 'Pagada' && !d.proof_file) return false;
                if (isSemestral) {
                    return typeof d.period === 'string' && d.period.includes('-S');
                }
                return d.period === currentMonthPeriod || d.period === lastMonthPeriod;
            });

            const paidDecls = relevantDecls.filter((d: any) => d.is_paid);
            const unpaidDecls = relevantDecls.filter((d: any) => !d.is_paid);

            if (paidDecls.length > 0) {
                const amount = paidDecls.length * ivaFee;
                totalCollected += amount;
                collectors.push(`✅ ${c.name}: $${amount.toFixed(2)}`);
            }
            if (unpaidDecls.length > 0 && ivaFee > 0) {
                const amount = unpaidDecls.length * ivaFee;
                totalPending += amount;
                debtors.push({ name: c.name, ruc: c.ruc, amount, periods: unpaidDecls.map((d: any) => d.period) });
            }
        }

        debtors.sort((a, b) => b.amount - a.amount);

        let report = `📊 *REPORTE DE COBRANZA — ${now.toLocaleString('es-EC', { month: 'long', year: 'numeric' }).toUpperCase()}*\n\n`;
        report += `💚 *Recaudado:* $${totalCollected.toFixed(2)}\n`;
        report += `🔴 *Pendiente:* $${totalPending.toFixed(2)}\n`;
        report += `📈 *Eficiencia:* ${totalCollected + totalPending > 0 ? Math.round(totalCollected / (totalCollected + totalPending) * 100) : 0}%\n\n`;

        if (debtors.length > 0) {
            report += `⚠️ *DEUDORES ACTIVOS (${debtors.length}):*\n`;
            debtors.slice(0, 15).forEach(d => {
                report += `• ${d.name}: *$${d.amount.toFixed(2)}* (${d.periods.join(', ')})\n`;
            });
            if (debtors.length > 15) report += `_... y ${debtors.length - 15} más._\n`;
        } else {
            report += `🎉 ¡Sin deudores pendientes este mes!\n`;
        }

        report += `\nBaku.`;
        return report;
    } catch (err: any) {
        return `Error al generar reporte: ${err.message}. Baku.`;
    }
}

export function convertMarkdownToTelegramHtml(markdown: string): string {
    if (!markdown) return '';

    // 1. Escape HTML characters first to prevent parsing errors
    let html = markdown
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    // 2. Convert headers (e.g. ### Header -> <b>Header</b>)
    html = html.replace(/^###?\s+(.+)$/gm, '<b>$1</b>');

    // 3. Convert bold (**text** or __text__)
    html = html.replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');
    html = html.replace(/__(.*?)__/g, '<b>$1</b>');

    // 4. Convert italic (*text* or _text_)
    // Underscores: match if not surrounded by word characters
    html = html.replace(/(?<!\w)_(.*?)_(?!\w)/g, '<i>$1</i>');
    // Asterisks: only match if * is not followed by space (bullet points)
    html = html.replace(/(?<!\w|\*)\*(?!\s)(.*?)(?<!\s)\*(?!\w|\*)/g, '<i>$1</i>');

    // 5. Convert code blocks ```code``` to <pre>code</pre>
    html = html.replace(/```([\s\S]*?)```/g, '<pre>$1</pre>');

    // 6. Convert inline code `code` to <code>code</code>
    html = html.replace(/`(.*?)`/g, '<code>$1</code>');

    return html;
}

export async function getDeclarationYears(ruc: string, type?: 'IVA' | 'RENTA'): Promise<string[]> {
    try {
        const { data: rawClients } = await supabase.from('clients').select('sri_declaraciones(*)').eq('ruc', ruc).eq('is_deleted', false);
        if (!rawClients || rawClients.length === 0) return [];
        const declarations = (rawClients[0].sri_declaraciones || [])
            .filter((d: any) => d.proof_file && (d.proof_file.content || d.proof_file.url) && (!type || d.type === type));
        
        const years = new Set<string>();
        declarations.forEach((d: any) => {
            if (d.period) {
                const yearMatch = d.period.match(/\b(20\d{2})\b/);
                if (yearMatch) years.add(yearMatch[1]);
            }
        });
        return Array.from(years).sort().reverse();
    } catch (e) {
        console.error("Error getting declaration years:", e);
        return [];
    }
}

export async function getDeclarationProofsByYear(ruc: string, type: 'IVA' | 'RENTA', year: string): Promise<Array<{ period: string; fileName: string; type: string }>> {
    try {
        const { data: rawClients } = await supabase.from('clients').select('sri_declaraciones(*)').eq('ruc', ruc).eq('is_deleted', false);
        if (!rawClients || rawClients.length === 0) return [];
        const declarations = (rawClients[0].sri_declaraciones || [])
            .filter((d: any) => d.proof_file && (d.proof_file.content || d.proof_file.url) && d.type === type && d.period && d.period.includes(year));
        
        return declarations.map((d: any) => ({
            period: d.period,
            fileName: d.proof_file.name || 'declaracion.pdf',
            type: d.type
        }));
    } catch (e) {
        console.error("Error getting proofs by year:", e);
        return [];
    }
}

export async function saveClientSignatureP12(ruc: string, base64Content: string, fileName: string, password?: string): Promise<string> {
    try {
        const { data: rawClients } = await supabase.from('clients').select('*, sri_declaraciones(*)').eq('ruc', ruc).eq('is_deleted', false);
        if (!rawClients || rawClients.length === 0) return `❌ No se encontró el cliente con RUC ${ruc}.`;
        
        const client = rawClients[0];
        const updatePayload: any = {
            signature_file: {
                name: fileName,
                content: base64Content,
                uploadedAt: new Date().toISOString()
            },
            updated_at: new Date().toISOString()
        };
        
        if (password) {
            updatePayload.signature_password = password;
        }

        const { error } = await supabase.from('clients').update(updatePayload).eq('id', client.id);
        if (error) throw error;

        return `✅ **Firma Electrónica (.p12)** guardada correctamente en el expediente de **${client.name}**.`;
    } catch (e: any) {
        console.error("Error saving P12 signature:", e);
        return `❌ Error al guardar firma electrónica: ${e.message}`;
    }
}

export interface StandaloneVaultInput {
    name: string;
    ruc?: string;
    phone?: string;
    base64Content: string;
    fileName: string;
    password?: string;
    expirationDate?: string;
    notes?: string;
}

/**
 * Guarda una firma electrónica en la Bóveda de Respaldo INDEPENDIENTE de la cartera de declaraciones.
 * Garantiza que tax_profile tenga requiresDeclarations: false y clientType: 'solo_plan'.
 */
export async function saveStandaloneSignatureVault(input: StandaloneVaultInput): Promise<{ ok: boolean; message: string; client?: any }> {
    try {
        const cleanName = (input.name || 'Titular de Firma').trim();
        const cleanRuc = (input.ruc || '').trim();
        const nowIso = new Date().toISOString();

        // Si se especificó RUC, verificar si ya existe un registro previo
        let existingId: string | null = null;
        if (cleanRuc && cleanRuc.length >= 10) {
            const { data: existing } = await supabase
                .from('clients')
                .select('id, name, tax_profile')
                .eq('ruc', cleanRuc)
                .eq('is_deleted', false)
                .limit(1);
            if (existing && existing.length > 0) {
                existingId = existing[0].id;
            }
        }

        const signatureFileObj = {
            name: input.fileName,
            content: input.base64Content,
            uploadedAt: nowIso
        };

        const taxProfileObj = {
            ivaFrequency: 'Ninguno',
            requiresAnnualRenta: false,
            requiresDeclarations: false,
            clientType: 'solo_plan',
            isSignatureOnly: true,
            requiresAnexosGastos: false,
            hasActiveDevolucionIva: false,
            hasActiveElderlyDevolucionIva: false,
            requiresIce: false,
            requiresAnexoPvp: false
        };

        if (existingId) {
            // Actualizar existente preservando firma y marcándolo como protegido
            const updatePayload: any = {
                signature_file: signatureFileObj,
                tax_profile: taxProfileObj,
                updated_at: nowIso
            };
            if (input.password) updatePayload.signature_password = input.password;
            if (input.expirationDate) updatePayload.signature_expiration = input.expirationDate;

            const { data: updated, error } = await supabase
                .from('clients')
                .update(updatePayload)
                .eq('id', existingId)
                .select('*')
                .single();

            if (error) throw error;
            return {
                ok: true,
                message: `✅ **Firma Electrónica (.p12)** respaldada en la bóveda para **${updated.name}** (RUC: \`${updated.ruc}\`).\n\n🛡️ *No generará declaraciones SRI ni cobros.*`,
                client: updated
            };
        }

        // Crear nuevo registro independiente en Bóveda
        const finalRuc = cleanRuc || `FIRMA_${Date.now().toString().slice(-8)}`;
        const insertPayload: any = {
            id: crypto.randomUUID(),
            name: cleanName,
            ruc: finalRuc,
            phones: input.phone ? [input.phone] : [],
            signature_file: signatureFileObj,
            signature_password: input.password || '',
            signature_expiration: input.expirationDate || null,
            regime: 'Régimen General',
            tax_profile: taxProfileObj,
            notes: input.notes || '🔐 Solo Respaldo de Firma .p12 (Bóveda sin declaraciones SRI)',
            is_active: true,
            is_deleted: false,
            created_at: nowIso,
            updated_at: nowIso
        };

        const { data: inserted, error } = await supabase
            .from('clients')
            .insert([insertPayload])
            .select('*')
            .single();

        if (error) throw error;
        return {
            ok: true,
            message: `✅ **Firma Electrónica (.p12)** guardada en la Bóveda de Respaldo para **${inserted.name}**.\n\n🛡️ *Este registro está blindado: no generará declaraciones SRI, ni alertas de IVA/Renta, ni cobros contables.*`,
            client: inserted
        };
    } catch (e: any) {
        console.error("Error saving standalone signature vault:", e);
        return { ok: false, message: `❌ Error al guardar firma en bóveda: ${e.message}` };
    }
}

/**
 * Obtiene todas las firmas respaldadas en el sistema con su semáforo de vigencia y clave.
 */
export async function getSignaturesVaultList(): Promise<any[]> {
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            .select('id, name, ruc, phones, signature_file, signature_password, signature_expiration, tax_profile, notes, updated_at')
            .not('signature_file', 'is', null)
            .eq('is_deleted', false)
            .order('name', { ascending: true });

        if (error) throw error;
        if (!clients || clients.length === 0) return [];

        const now = new Date();

        return clients.map(c => {
            const sigFile = c.signature_file || {};
            const fileName = sigFile.name || 'firma.p12';
            const expDateStr = c.signature_expiration || null;
            let daysRemaining: number | null = null;
            let status: 'vigente' | 'por_vencer' | 'caducada' | 'desconocido' = 'desconocido';

            if (expDateStr) {
                const expDate = new Date(expDateStr);
                if (!isNaN(expDate.getTime())) {
                    const diffMs = expDate.getTime() - now.getTime();
                    daysRemaining = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
                    if (daysRemaining <= 0) {
                        status = 'caducada';
                    } else if (daysRemaining <= 30) {
                        status = 'por_vencer';
                    } else {
                        status = 'vigente';
                    }
                }
            }

            const tp = c.tax_profile || {};
            const isStandalone = tp.requiresDeclarations === false || tp.clientType === 'solo_plan' || tp.isSignatureOnly === true;

            return {
                id: c.id,
                name: c.name,
                ruc: c.ruc,
                phone: (c.phones && c.phones[0]) || '',
                fileName,
                password: c.signature_password || '',
                expirationDate: expDateStr,
                daysRemaining,
                status,
                isStandalone,
                notes: c.notes || ''
            };
        });
    } catch (e: any) {
        console.error("Error fetching signatures vault list:", e);
        return [];
    }
}

/**
 * Descarga y extrae el buffer binario de una firma .p12 para reenviarla por Telegram o exportarla.
 */
export async function downloadSignatureFileBuffer(clientIdOrRuc: string): Promise<{ ok: boolean; fileName?: string; buffer?: Buffer; password?: string; clientName?: string; error?: string }> {
    try {
        let query = supabase.from('clients').select('id, name, ruc, signature_file, signature_password').eq('is_deleted', false);
        if (clientIdOrRuc.length === 36 && clientIdOrRuc.includes('-')) {
            query = query.eq('id', clientIdOrRuc);
        } else {
            query = query.eq('ruc', clientIdOrRuc);
        }

        const { data, error } = await query.limit(1);
        if (error) throw error;
        if (!data || data.length === 0) return { ok: false, error: 'Cliente no encontrado' };

        const client = data[0];
        const sig = client.signature_file;
        if (!sig || !sig.content) {
            return { ok: false, error: `El expediente de ${client.name} no contiene el archivo .p12 en base64` };
        }

        const buffer = Buffer.from(sig.content, 'base64');
        return {
            ok: true,
            fileName: sig.name || `firma_${client.ruc}.p12`,
            buffer,
            password: client.signature_password || '',
            clientName: client.name
        };
    } catch (e: any) {
        console.error("Error downloading signature file buffer:", e);
        return { ok: false, error: e.message };
    }
}


export async function getRecentSriInvoices(limit = 10, rucFilter?: string): Promise<any[]> {
    try {
        let query = supabase.from('sri_comprobantes').select('*').order('created_at', { ascending: false }).limit(limit);
        if (rucFilter) {
            query = query.eq('ruc_receptor', rucFilter);
        }
        const { data, error } = await query;
        if (error) throw error;
        return data || [];
    } catch (e) {
        console.error("Error fetching recent invoices:", e);
        return [];
    }
}



export async function processAndSaveDeclarationPdf(buffer: Buffer, originalFileName: string): Promise<string> {
    try {
        const validated = await validateSRIPDF(buffer);
        if (!validated.isValid || validated.ruc === 'No encontrado') {
            return '❌ El archivo PDF enviado no pudo ser identificado como un comprobante de declaración del SRI válido (no se detectó RUC o Tipo de Impuesto).';
        }

        const ruc = validated.ruc;
        const { data: rawClients } = await supabase.from('clients').select('*, sri_declaraciones(*)').eq('ruc', ruc).eq('is_deleted', false);
        if (!rawClients || rawClients.length === 0) {
            return `❌ Se identificó el RUC **${ruc}** (${validated.type} - ${validated.period}), pero ese cliente no está registrado en la base de datos.`;
        }

        const client = rawClients[0];
        const history: any[] = client.sri_declaraciones || [];
        
        const type = validated.type as 'IVA' | 'RENTA';
        const period = validated.period;

        const existingIdx = history.findIndex((h: any) => h.type === type && arePeriodsEqual(h.period, period));
        const newEntry = {
            period,
            type,
            isRealizada: true,
            method: 'pdf',
            amount: validated.amount,
            updatedAt: new Date().toISOString(),
            proof_file: {
                name: originalFileName,
                content: buffer.toString('base64'),
                uploadedAt: new Date().toISOString()
            }
        };

        if (existingIdx >= 0) {
            history[existingIdx] = { ...history[existingIdx], ...newEntry };
        } else {
            history.push(newEntry);
        }

        const { error } = await supabase.from('sri_declaraciones').upsert(history.map((d: any) => ({ ...d, client_id: client.id })), { onConflict: 'client_id,type,period' });

        if (error) throw error;

        return `✅ **Comprobante de Declaración Registrado**\n\n` +
               `👤 **Cliente:** ${client.name}\n` +
               `🆔 **RUC:** <code>${ruc}</code>\n` +
               `📊 **Impuesto:** ${type}\n` +
               `📅 **Periodo:** ${period}\n` +
               `💵 **Monto a Pagar:** $${validated.amount}\n\n` +
               `📁 *Guardado exitosamente en el expediente del cliente en Supabase.*`;
    } catch (e: any) {
        console.error("Error processing declaration PDF:", e);
        return `❌ Error al procesar comprobante de declaración: ${e.message}`;
    }
}

// ─────────────────────────────────────────────────────────
// HERRAMIENTAS TRIBUTARIAS & MULTAS SRI (Baku 3.0)
// ─────────────────────────────────────────────────────────

export function calculateSriPenaltyText(months: number, type: 'sin_ventas' | 'con_ventas', sales: number = 0): string {
    const multaPorMes = type === 'sin_ventas' ? 30 : 45;
    const totalMultaBase = months * multaPorMes;
    const interesEstimado = type === 'con_ventas' ? Math.round(sales * 0.15 * 0.012 * months) : 0;
    const totalRiesgo = totalMultaBase + interesEstimado;
    const ahorroConNosotros = Math.round(totalRiesgo * 0.6);

    let res = `🧮 <b>ESTIMACIÓN DE SANCIONES & MULTAS SRI</b>\n\n`;
    res += `⏱️ <b>Meses de Atraso:</b> ${months} mes(es)\n`;
    res += `📊 <b>Tipo de Declaración:</b> ${type === 'sin_ventas' ? 'Sin Ventas / En Cero' : 'Con Ventas'}\n`;
    if (type === 'con_ventas') {
        res += `💵 <b>Ventas Declaradas:</b> $${sales.toFixed(2)}\n`;
        res += `📈 <b>Interés Fiscal Estimado:</b> ~$${interesEstimado.toFixed(2)}\n`;
    }
    res += `⚠️ <b>Multa Base SRI:</b> $${totalMultaBase.toFixed(2)} ($${multaPorMes}/mes)\n`;
    res += `🔥 <b>TOTAL RIESGO ESTIMADO:</b> <b>$${totalRiesgo.toFixed(2)}</b>\n\n`;
    res += `💡 <i>Regularizando voluntariamente con asesoría contable antes de que el SRI emita coactiva o notificación formal, el ahorro de recargos estimado es de hasta <b>$${ahorroConNosotros.toFixed(2)}</b>.</i>`;
    return res;
}

export interface CajaChicaSession {
    id: string;
    fechaApertura: string;
    montoInicial: number;
    montoEfectivoCalculado: number;
    montoTransferenciasCalculado: number;
    montoTarjetasCalculado: number;
    montoEgresosCalculado: number;
    estado: 'abierta' | 'cerrada';
    movimientos: Array<{
        id: string;
        tipo: 'ingreso' | 'egreso';
        concepto: string;
        monto: number;
        formaPago: string;
        categoria: string;
        nombreCliente?: string;
        fechaHora: string;
    }>;
}

export async function getCajaChicaSummary(): Promise<{ ok: boolean; session: CajaChicaSession; error?: string }> {
    try {
        const { data, error } = await supabase
            .from('files')
            .select('content')
            .eq('id', 'sc_caja_chica_current')
            .single();

        if (error && error.code !== 'PGRST116') {
            console.warn("Aviso al leer caja chica de files:", error);
        }

        if (data?.content) {
            try {
                const parsed = JSON.parse(data.content);
                return { ok: true, session: parsed };
            } catch (e) {}
        }

        // Si no existe, crear sesión por defecto
        const todayStr = new Date().toISOString().split('T')[0];
        const defaultSession: CajaChicaSession = {
            id: `CAJA-${todayStr}`,
            fechaApertura: `${todayStr} 08:30:00`,
            montoInicial: 50.00,
            montoEfectivoCalculado: 0.00,
            montoTransferenciasCalculado: 0.00,
            montoTarjetasCalculado: 0.00,
            montoEgresosCalculado: 0.00,
            estado: 'abierta',
            movimientos: []
        };

        // Guardar la sesión inicial
        await supabase
            .from('files')
            .upsert({ id: 'sc_caja_chica_current', content: JSON.stringify(defaultSession), updated_at: new Date().toISOString() });

        return { ok: true, session: defaultSession };
    } catch (e: any) {
        console.error("Error obteniendo caja chica:", e);
        return { 
            ok: false, 
            error: e.message, 
            session: {
                id: 'FALLBACK',
                fechaApertura: new Date().toISOString(),
                montoInicial: 0,
                montoEfectivoCalculado: 0,
                montoTransferenciasCalculado: 0,
                montoTarjetasCalculado: 0,
                montoEgresosCalculado: 0,
                estado: 'abierta',
                movimientos: []
            } 
        };
    }
}

export async function recordCajaChicaMovement(params: {
    tipo: 'ingreso' | 'egreso';
    concepto: string;
    monto: number;
    formaPago?: 'efectivo' | 'transferencia' | 'tarjeta' | 'deposito';
    categoria?: string;
    nombreCliente?: string;
}): Promise<{ ok: boolean; message: string; session?: CajaChicaSession }> {
    try {
        const { session } = await getCajaChicaSummary();
        const forma = params.formaPago || 'efectivo';
        const now = new Date();
        const horaStr = now.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' });
        const fechaStr = now.toISOString().split('T')[0];

        const newMov = {
            id: crypto.randomUUID(),
            tipo: params.tipo,
            concepto: params.concepto.trim(),
            monto: Math.abs(params.monto),
            formaPago: forma,
            categoria: params.categoria || (params.tipo === 'ingreso' ? 'Honorarios' : 'Suministros Oficina'),
            nombreCliente: params.nombreCliente,
            fechaHora: `${fechaStr} ${horaStr}`
        };

        session.movimientos = [newMov, ...(session.movimientos || [])];

        if (params.tipo === 'ingreso') {
            if (forma === 'efectivo') {
                session.montoEfectivoCalculado = (session.montoEfectivoCalculado || 0) + newMov.monto;
            } else if (forma === 'transferencia' || forma === 'deposito') {
                session.montoTransferenciasCalculado = (session.montoTransferenciasCalculado || 0) + newMov.monto;
            } else if (forma === 'tarjeta') {
                session.montoTarjetasCalculado = (session.montoTarjetasCalculado || 0) + newMov.monto;
            }
        } else {
            session.montoEgresosCalculado = (session.montoEgresosCalculado || 0) + newMov.monto;
            if (forma === 'efectivo') {
                session.montoEfectivoCalculado = Math.max(0, (session.montoEfectivoCalculado || 0) - newMov.monto);
            }
        }

        // Persistir en Supabase files
        await supabase
            .from('files')
            .upsert({
                id: 'sc_caja_chica_current',
                content: JSON.stringify(session),
                updated_at: new Date().toISOString()
            });

        // Registrar auditoría
        await logAuditAction(
            `caja_chica_${params.tipo}`,
            `Registrado ${params.tipo}: $${newMov.monto} - ${newMov.concepto} (${forma})`,
            'finanzas',
            'low'
        );

        return {
            ok: true,
            session,
            message: `✅ **${params.tipo === 'ingreso' ? 'Ingreso' : 'Egreso'} Registrado en Caja Chica**\n\n` +
                     `💵 **Monto:** $${newMov.monto.toFixed(2)}\n` +
                     `📝 **Concepto:** ${newMov.concepto}\n` +
                     `💳 **Forma de Pago:** ${forma.toUpperCase()}\n` +
                     (newMov.nombreCliente ? `👤 **Cliente:** ${newMov.nombreCliente}\n` : '') +
                     `⏰ **Hora:** ${newMov.fechaHora}`
        };
    } catch (e: any) {
        console.error("Error registrando movimiento de caja chica:", e);
        return { ok: false, message: `❌ Error al registrar movimiento: ${e.message}` };
    }
}

/**
 * Clientes con pase a IVA **mensual** en los próximos días (o ya pasados)
 * — 21-dic-2026. Lee `tax_profile.ivaCambioMensualDesde` (YYYY-MM-DD) de una
 * consulta ligera y devuelve los que caen en `dias` (por defecto 30) o ya
 * llegaron (dias <= 0), con los días restantes. Mutable en la web: ficha →
 * Configuración → «Pasa a IVA mensual desde».
 */
export interface CambioMensualCliente {
    ruc: string;
    name: string;
    desde: string;   // YYYY-MM-DD
    dias: number;    // negativo = ya pasó (ya es mensual)
}

export function cambiosMensualesProximos(
    clientes: Array<{ ruc?: string; name?: string; tax_profile?: { ivaCambioMensualDesde?: string | null } | null }>,
    dias = 30,
    hoy: Date = new Date(),
): CambioMensualCliente[] {
    const hoyUtc = Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
    const out: CambioMensualCliente[] = [];
    for (const c of clientes || []) {
        const desde = String(c?.tax_profile?.ivaCambioMensualDesde || '').trim();
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(desde);
        if (!m) continue;
        const cambio = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        const rest = Math.round((cambio - hoyUtc) / 86400000);
        // ya pasó hace poco (hasta 30 días) o cae en los próximos `dias`
        if (rest <= dias && rest >= -dias) out.push({ ruc: String(c.ruc || ''), name: String(c.name || ''), desde, dias: rest });
    }
    return out.sort((a, b) => a.dias - b.dias);
}

export async function getCambiosAMensualProximos(dias = 30, hoy: Date = new Date()): Promise<CambioMensualCliente[]> {
    try {
        const raw = await findClients('', 'ruc,name,tax_profile');
        return cambiosMensualesProximos(raw || [], dias, hoy);
    } catch (e) {
        console.warn('⚠️ [CAMBIO-MENSUAL] no se pudo leer tax_profile:', (e as Error)?.message);
        return [];
    }
}

/**
 * Devolución de IVA (tercera edad y discapacidad) — 21-dic-2026.
 *
 * Antes leía TODOS los clientes con `findClients('', '*')` (todas las columnas
 * y todos los blobs: carísimo en egress). Ahora lee la tabla nueva
 * `devoluciones_iva` (la del menú Devolución IVA de la web) con las columnas
 * justas: documento, nombre, tipo, próximo trámite, estado. Si la tabla aún no
 * existe (falta correr database/devoluciones_iva.sql), devuelve vacío sin
 * romper, y se cae al criterio viejo con una consulta LIGERA (sin blobs).
 */
export interface BeneficiarioDev {
    documento: string;
    nombre: string;
    tipo: 'adulto_mayor' | 'discapacidad' | string;
    porcentaje_discapacidad?: number | null;
    telefono?: string | null;
    proximo_tramite?: string | null;
    ultimo_tramite?: string | null;
    estado_tramite?: string | null;
    monto_ultimo?: number | null;
    estado?: string | null;
}

export async function getDevolucionesIvaList(): Promise<{ total: number; clients: any[]; beneficiarios: BeneficiarioDev[] }> {
    try {
        const { data, error } = await supabase
            .from('devoluciones_iva')
            .select('documento,nombre,tipo,porcentaje_discapacidad,telefono,proximo_tramite,ultimo_tramite,estado_tramite,monto_ultimo,estado')
            .order('proximo_tramite', { ascending: true, nullsFirst: false })
            .limit(300);
        if (!error && Array.isArray(data)) {
            const activos = (data as any[]).filter((b) => b.estado !== 'inactivo');
            return { total: activos.length, clients: activos as any[], beneficiarios: activos as any[] };
        }
        if (error && !/PGRST205|does not exist|relation/i.test(error.message || '')) {
            console.warn('⚠️ [DEVOLUCION] no se pudo leer devoluciones_iva:', error.message);
        }
    } catch (e) {
        console.warn('⚠️ [DEVOLUCION] error leyendo devoluciones_iva:', (e as Error)?.message);
    }
    // Fallback: criterio viejo, pero con columnas LIGERAS (sin blobs).
    try {
        const raw = await findClients('', 'id,name,ruc,regime,tax_profile,client_type');
        const devolucionClients = (raw || []).filter((c: any) => {
            const regime = (c.regime || '').toLowerCase();
            const act = (c.tax_profile?.activity || '').toLowerCase();
            const clientType = (c.clientType || '').toLowerCase();
            return (
                clientType === 'devolucion_iva' ||
                regime.includes('tercera edad') ||
                regime.includes('discapacidad') ||
                act.includes('discapacidad_3ra_edad') ||
                act.includes('tercera edad')
            );
        });
        return { total: devolucionClients.length, clients: devolucionClients, beneficiarios: [] };
    } catch (e) {
        console.error('Error listando devoluciones IVA:', e);
        return { total: 0, clients: [], beneficiarios: [] };
    }
}

/**
 * Beneficiarios de devolución con el trámite **por tocar**: próximo trámite
 * vencido o dentro de los próximos N días (por defecto 30). Devuelve días
 * restantes (negativo = vencido). Cálculo puro, mismo criterio que la web
 * (`diasParaTramite` de services/devolucionesIva.ts).
 */
export function devolucionesPorTocar(
    beneficiarios: BeneficiarioDev[],
    dias = 30,
    hoy: Date = new Date(),
): Array<BeneficiarioDev & { dias: number }> {
    const hoyUtc = Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
    const out: Array<BeneficiarioDev & { dias: number }> = [];
    for (const b of beneficiarios || []) {
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(b.proximo_tramite || ''));
        if (!m) continue;
        const diasRest = Math.round((Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - hoyUtc) / 86400000);
        if (diasRest <= dias) out.push({ ...b, dias: diasRest });
    }
    return out.sort((a, b) => a.dias - b.dias);
}

export function getSantiagoExecutiveCard(): string {
    return `📇 <b>TARJETA EJECUTIVA DIGITAL — SANTIAGO CÓRDOVA</b>\n\n` +
           `👤 <b>Santiago A. Córdoba Ramírez</b>\n` +
           `🎓 <b>Contador Público & Asesor Tributario Estratégico</b>\n` +
           `📍 <i>Pasaje / Machala — El Oro, Ecuador</i>\n\n` +
           `💼 <b>Servicios Especializados:</b>\n` +
           `• Declaraciones SRI (IVA, Renta, Anexos Transaccionales)\n` +
           `• Emisión e Instalación de Firmas Electrónicas .p12\n` +
           `• Facturación Electrónica SRI Automática\n` +
           `• Devolución Mensual de IVA (Tercera Edad y Discapacidad)\n` +
           `• Blindaje Tributario y Planificación Fiscal Corporativa\n\n` +
           `🏦 <b>Canal Oficial de Cobranza:</b>\n` +
           `• <b>Banco Pichincha:</b> Cuenta Corriente No. 2200XXXXXX\n` +
           `• <b>Titular:</b> Roberto Santiago Córdova Ramírez\n\n` +
           `🌐 <b>Portal Web & Clientes:</b> https://santiagocordova.com\n` +
           `📱 <b>WhatsApp Directo:</b> +593 98 012 3456\n\n` +
           `<i>"Eficiencia tributaria de élite, tranquilidad absoluta."</i>`;
}

export function getClientPortalShareText(client: any): string {
    const portalUrl = `https://santiagocordova.com`;
    return `📲 <b>ENLACE MÁGICO — PORTAL DEL CLIENTE</b>\n\n` +
           `👤 <b>Cliente:</b> ${client.name}\n` +
           `🆔 <b>RUC / Cédula:</b> <code>${client.ruc}</code>\n` +
           `🔗 <b>Portal Web:</b> ${portalUrl}\n\n` +
           `📋 <b>Mensaje listo para copiar y enviar a WhatsApp:</b>\n\n` +
           `<code>Estimado(a) ${client.name}, le saluda el despacho de Santiago Córdoba Asesoría Contable. Puede revisar en tiempo real el estado de sus declaraciones SRI, comprobantes y cuentas bancarias en su Portal de Cliente ingresando su RUC ${client.ruc} en: ${portalUrl}</code>`;
}

/**
 * ⚡ REPORTE DIARIO OPERATIVO BLINDADO — BAKU 3.0
/**
 * Determina si un período dado es anterior al inicio de obligaciones registrado para el cliente.
 * Si es anterior, para ese período el cliente es "No Aplica".
 */
export function isPeriodBeforeClientStart(clientStartPeriod: string | undefined | null, period: string): boolean {
    if (!clientStartPeriod) return false;
    const cleanPeriod = period.split(':')[0].trim();
    const start = clientStartPeriod.trim();
    if (!start) return false;

    // Caso 1: Período mensual (ej: '2026-08')
    if (/^\d{4}-\d{2}$/.test(cleanPeriod)) {
        if (/^\d{4}-\d{2}$/.test(start)) {
            return cleanPeriod < start;
        }
        if (start.includes('-S')) {
            const [sYearStr, sSemStr] = start.split('-S');
            const sYear = parseInt(sYearStr, 10);
            const sSem = parseInt(sSemStr, 10);
            const sStartMonth = sSem === 1 ? 1 : 7;
            const startMonthStr = `${sYear}-${String(sStartMonth).padStart(2, '0')}`;
            return cleanPeriod < startMonthStr;
        }
        if (start.length === 4) {
            return cleanPeriod < `${start}-01`;
        }
    }

    // Caso 2: Período semestral (ej: '2026-S1')
    if (cleanPeriod.includes('-S')) {
        const [pYearStr, pSemStr] = cleanPeriod.split('-S');
        const pYear = parseInt(pYearStr, 10);
        const pSem = parseInt(pSemStr, 10);

        if (start.includes('-S')) {
            const [sYearStr, sSemStr] = start.split('-S');
            const sYear = parseInt(sYearStr, 10);
            const sSem = parseInt(sSemStr, 10);
            if (pYear < sYear) return true;
            if (pYear === sYear && pSem < sSem) return true;
            return false;
        } else if (start.length === 7) { // YYYY-MM
            const sYear = parseInt(start.substring(0, 4), 10);
            const sMonth = parseInt(start.substring(5, 7), 10);
            const sSem = sMonth <= 6 ? 1 : 2;
            if (pYear < sYear) return true;
            if (pYear === sYear && pSem < sSem) return true;
            return false;
        } else if (start.length === 4) {
            return pYear < parseInt(start, 10);
        }
    }

    return false;
}

/**
 * Genera el informe consolidado directamente desde Supabase sin depender de IA.
 * Identifica con precisión quirúrgica:
 * 1. Claves SRI faltantes, cortas o con error de autenticación (bloqueadas/rechazadas).
 * 2. Declaraciones pendientes del período activo (IVA mensual / semestral) respetando clientStartPeriod (No Aplica).
 * 3. Identificación separada de clientes RIMPE Negocio Popular (Anual / Manual).
 * 4. Vencimientos próximos según el noveno dígito del RUC.
 * 5. Cartera vencida y honorarios pendientes de cobro (omitiendo períodos previos al inicio).
 * 6. Tareas de la agenda del día.
 */
/** El reporte diario como texto (lo usan /reporte y el botón del hub). */
export async function generateDailyOperationalReport(): Promise<string> {
    try {
        const datos = await datosReporteDiario();
        if (!datos) return `⚡ <b>Baku</b>\n\nNo hay clientes activos registrados.`;
        return armarReporteDiario(datos);
    } catch (e: any) {
        console.error("❌ Error en generateDailyOperationalReport:", e);
        return `❌ Error generando el reporte: ${e.message}`;
    }
}

/**
 * Junta los datos del reporte diario (22-nov-2026: separado del texto para que el
 * parte de la mañana los use sin repetir la consulta). Devuelve null sin clientes.
 */
export async function datosReporteDiario(): Promise<DatosReporte | null> {
    console.log("📊 [Baku] Juntando datos del reporte diario desde Supabase...");
    {
        const { data: clients, error } = await supabase
            .from('clients')
            .select('*, sri_declaraciones(*)')
            .eq('is_deleted', false);

        if (error) throw error;
        if (!clients || clients.length === 0) return null;

        // Tareas pendientes
        const { data: tasks } = await supabase
            .from('tasks')
            .select('*')
            .eq('status', 'Pendiente')
            .order('due_date', { ascending: true })
            .limit(5);

        const now = new Date();
        const currentYear = now.getFullYear();
        const currentMonth = now.getMonth() + 1; // 1 to 12
        const todayDay = now.getDate();

        // Período activo de IVA que se declara este mes (mes anterior)
        const prevMonthYear = currentMonth === 1 ? currentYear - 1 : currentYear;
        const prevMonthNum = currentMonth === 1 ? 12 : currentMonth - 1;
        const activeIvaPeriod = `${prevMonthYear}-${String(prevMonthNum).padStart(2, '0')}`;

        const activeSemestre = currentMonth <= 6 ? `${currentYear - 1}-S2` : `${currentYear}-S1`;
        const activeSemestreLabel = currentMonth <= 6 ? `2do Semestre ${currentYear - 1}` : `1er Semestre ${currentYear}`;

        const SRI_DUE_DATES: Record<number, number> = { 1: 10, 2: 12, 3: 14, 4: 16, 5: 18, 6: 20, 7: 22, 8: 24, 9: 26, 0: 28 };

        // Colecciones de auditoría
        const missingKeyClients: Array<{ name: string; ruc: string; reason: string }> = [];
        const pendingMonthlyDecl: Array<{ name: string; ruc: string; dueDay: number | string }> = [];
        const popularClients: Array<{ name: string; ruc: string }> = [];
        const semestralClients: Array<{ name: string; ruc: string }> = [];
        const pendingSemestralDecl: Array<{ name: string; ruc: string; dueDay: number | string }> = [];
        const upcomingDueThisWeek: Array<{ name: string; ruc: string; dueDay: number; status: string }> = [];
        const debtorsList: Array<{ name: string; debt: number }> = [];
        let totalDebt = 0;
        let alDiaMonthlyCount = 0;
        let alDiaSemestralCount = 0;
        let noAplicaMonthlyCount = 0;
        let verifiedKeyCount = 0;

        clients.forEach((c: any) => {
            // Los inactivos no se declaran ni se cobran: fuera del reporte (22-nov-2026).
            if (c.is_active === false) return;
            const regime = (c.regime || 'Régimen General').trim();
            const isPopular = esPopular(regime) || 
                              c.tax_profile?.ivaFrequency === 'Ninguno' || 
                              regime.toLowerCase().includes('popular');
            const isEmprendedor = esEmprendedor(regime);
            const ivaFreq = c.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));
            
            // 1. Auditoría de Credenciales
            const pass = (c.sri_password || c.sriPassword || '').trim();
            const sriCred = c.tax_profile?.sriCredencial;
            if (!pass) {
                missingKeyClients.push({ name: c.name, ruc: c.ruc, reason: 'Sin clave guardada' });
            } else if (sriCred?.estado === 'incorrecta') {
                missingKeyClients.push({ name: c.name, ruc: c.ruc, reason: 'Clave rechazada por el SRI' });
            } else if (sriCred?.estado === 'bloqueada') {
                missingKeyClients.push({ name: c.name, ruc: c.ruc, reason: 'Cuenta SRI bloqueada' });
            } else if (sriCred?.estado === 'caducada') {
                missingKeyClients.push({ name: c.name, ruc: c.ruc, reason: 'Clave caducada' });
            } else if (pass.length < 6) {
                missingKeyClients.push({ name: c.name, ruc: c.ruc, reason: 'Clave corta (< 6)' });
            } else if (sriCred?.estado === 'ok' || sriCred?.ultimo_ingreso) {
                verifiedKeyCount++;
            }

            // Unificar declaraciones (sri_declaraciones + declaration_history)
            const declTable = c.sri_declaraciones || [];
            const declJson = Array.isArray(c.declaration_history) ? c.declaration_history : [];
            const allDecls = [...declTable, ...declJson];

            // Noveno dígito y día de vencimiento
            const ninthChar = String(c.ruc || '').charAt(8);
            const ninthDigit = parseInt(ninthChar, 10);
            const dueDay = !isNaN(ninthDigit) && SRI_DUE_DATES[ninthDigit] !== undefined ? SRI_DUE_DATES[ninthDigit] : 'N/A';

            // Inicio de Obligaciones ("No Aplica")
            const startPeriod = c.tax_profile?.clientStartPeriod || c.clientStartPeriod || c.client_start_period || '';

            // 2. Clasificación de Régimen y Declaraciones
            if (isPopular) {
                popularClients.push({ name: c.name, ruc: c.ruc });
            } else if (ivaFreq === 'Semestral') {
                const isSemDeclared = allDecls.some((d: any) => {
                    const cleanP = String(d.period || '').split(':')[0].trim();
                    return (cleanP === activeSemestre || cleanP.includes(activeSemestre)) &&
                           (d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file);
                });
                if (isSemDeclared) {
                    alDiaSemestralCount++;
                } else {
                    pendingSemestralDecl.push({ name: c.name, ruc: c.ruc, dueDay });
                }
                semestralClients.push({ name: c.name, ruc: c.ruc });
            } else {
                // Verificar si para el período activo aplica o NO APLICA (inicio posterior)
                if (isPeriodBeforeClientStart(startPeriod, activeIvaPeriod)) {
                    noAplicaMonthlyCount++;
                } else {
                    // Mensual: revisar todos los meses desde startPeriod hasta activeIvaPeriod
                    const startMatch = startPeriod.match(/^(\d{4})-(\d{2})$/);
                    let hasAnyUnfiledMonth = false;
                    if (startMatch) {
                        const startYr = parseInt(startMatch[1], 10);
                        const startMo = parseInt(startMatch[2], 10);
                        const [actYrStr, actMoStr] = activeIvaPeriod.split('-');
                        const actYr = parseInt(actYrStr, 10);
                        const actMo = parseInt(actMoStr, 10);

                        let cY = startYr;
                        let cM = startMo;
                        while (cY < actYr || (cY === actYr && cM <= actMo)) {
                            const pStr = `${cY}-${String(cM).padStart(2, '0')}`;
                            const isPDec = allDecls.some((d: any) => {
                                const cleanP = String(d.period || '').split(':')[0].trim();
                                return cleanP === pStr && (d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file);
                            });
                            if (!isPDec) {
                                hasAnyUnfiledMonth = true;
                                break;
                            }
                            cM++;
                            if (cM > 12) { cM = 1; cY++; }
                        }
                    } else {
                        const declared = allDecls.some((d: any) => {
                            const cleanP = String(d.period || '').split(':')[0].trim();
                            return cleanP === activeIvaPeriod && (d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file);
                        });
                        hasAnyUnfiledMonth = !declared;
                    }

                    if (!hasAnyUnfiledMonth) {
                        alDiaMonthlyCount++;
                    } else {
                        pendingMonthlyDecl.push({ name: c.name, ruc: c.ruc, dueDay });
                    }

                    // Vencimiento próximo (próximos 5 días)
                    if (typeof dueDay === 'number') {
                        const daysUntil = dueDay - todayDay;
                        if (daysUntil >= 0 && daysUntil <= 5) {
                            upcomingDueThisWeek.push({
                                name: c.name,
                                ruc: c.ruc,
                                dueDay,
                                status: !hasAnyUnfiledMonth ? '✅ Al Día' : '🚨 Pendiente'
                            });
                        }
                    }
                }
            }

            // 3. Cartera de Honorarios (omitiendo períodos previos al inicio de obligaciones)
            const feeKey = ivaFreq === 'Mensual' ? 'monthly' : ivaFreq === 'Semestral' ? 'semestral' : undefined;
            const ivaFee = feeKey ? (c.fee_structure?.[feeKey] ?? (ivaFreq === 'Semestral' ? 10 : 5)) : 0;
            const rentaFee = c.fee_structure?.annual ?? 10;

            const unpaidIva = allDecls.filter((d: any) => d.type === 'IVA' && !d.is_paid && (d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file) && !isPeriodBeforeClientStart(startPeriod, d.period));
            const unpaidRenta = allDecls.filter((d: any) => d.type === 'RENTA' && !d.is_paid && (d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file) && !isPeriodBeforeClientStart(startPeriod, d.period));
            const clientDebt = (unpaidIva.length * ivaFee) + (unpaidRenta.length * rentaFee);

            if (clientDebt > 0) {
                totalDebt += clientDebt;
                debtorsList.push({ name: c.name, debt: clientDebt });
            }
        });

        // Ordenar listas
        debtorsList.sort((a, b) => b.debt - a.debt);
        upcomingDueThisWeek.sort((a, b) => a.dueDay - b.dueDay);

        // Mensaje corto (22-nov-2026): sólo lo que pide acción arriba, una línea por
        // tema y nada de listas de clientes al día. Ver src/reporte_diario.ts.
        return {
            hoy: now,
            periodoIva: activeIvaPeriod,
            semestre: activeSemestre,
            proximoSemestral: currentMonth <= 6 ? 'julio' : 'enero',
            mensualAlDia: alDiaMonthlyCount,
            mensualPendientes: pendingMonthlyDecl,
            semestralAlDia: alDiaSemestralCount,
            semestralPendientes: pendingSemestralDecl.length,
            clavesVerificadas: verifiedKeyCount,
            clavesConProblema: missingKeyClients,
            proximos5: upcomingDueThisWeek.map(u => ({ name: u.name, dueDay: u.dueDay, alDia: u.status.includes('Al Día') })),
            porCobrar: totalDebt,
            deudores: debtorsList,
            pendientesTareas: (tasks || []).length,
            fichasRucDanado: clients
                .filter((c: any) => c.is_active !== false && !rucValido(c.ruc))
                .map((c: any) => ({ name: c.name, ruc: c.ruc })),
        };
    }
}

/**
 * Obtiene la lista completa de clientes cuya clave SRI está vacía, es muy corta o fue rechazada/bloqueada.
 */
export async function getMissingOrInvalidKeyClients(): Promise<Array<{ id: string; name: string; ruc: string; reason: string; phone?: string }>> {
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            .select('id, name, ruc, phones, sri_password, tax_profile')
            .eq('is_deleted', false);
        if (error || !clients) return [];

        const results: Array<{ id: string; name: string; ruc: string; reason: string; phone?: string }> = [];
        for (const c of clients) {
            const pass = (c.sri_password || (c as any).sriPassword || '').trim();
            const sriCred = c.tax_profile?.sriCredencial;
            let reason = '';
            if (!pass) {
                reason = 'Sin clave guardada';
            } else if (sriCred?.estado === 'incorrecta') {
                reason = 'Clave rechazada por SRI';
            } else if (sriCred?.estado === 'bloqueada') {
                reason = 'Cuenta bloqueada SRI';
            } else if (sriCred?.estado === 'caducada') {
                reason = 'Clave caducada';
            } else if (pass.length < 6) {
                reason = 'Clave corta (< 6 caracteres)';
            }
            if (reason) {
                const firstPhone = Array.isArray(c.phones) ? c.phones[0] : (c as any).phone || '';
                results.push({ id: c.id, name: c.name, ruc: c.ruc, reason, phone: firstPhone });
            }
        }
        return results;
    } catch (e) {
        console.error("Error en getMissingOrInvalidKeyClients:", e);
        return [];
    }
}

/**
 * Obtiene clientes con información incompleta (falta teléfono, email, régimen o inicio de obligaciones).
 */
export async function getIncompleteClients(): Promise<Array<{ id: string; name: string; ruc: string; issues: string[] }>> {
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            .select('id, name, ruc, phones, email, regime, tax_profile')
            .eq('is_deleted', false);
        if (error || !clients) return [];

        const list: Array<{ id: string; name: string; ruc: string; issues: string[] }> = [];
        for (const c of clients) {
            const issues: string[] = [];
            const hasPhone = (Array.isArray(c.phones) && c.phones.length > 0 && c.phones[0]) || (c as any).phone;
            if (!hasPhone) issues.push('Sin teléfono');
            if (!c.email || !c.email.trim()) issues.push('Sin correo');
            if (!c.regime || c.regime === 'Sin Asignar') issues.push('Régimen sin asignar');
            if (!c.tax_profile?.clientStartPeriod) issues.push('Sin período inicio');
            if (issues.length > 0) {
                list.push({ id: c.id, name: c.name, ruc: c.ruc, issues });
            }
        }
        return list;
    } catch (e) {
        console.error("Error en getIncompleteClients:", e);
        return [];
    }
}

/**
 * Resumen cuantitativo para el Centro de Gestión Interna.
 */
export async function getInternalManagementSummary(): Promise<{
    missingKeysCount: number;
    expiringSignaturesCount: number;
    incompleteClientsCount: number;
    pendingIvaCount: number;
}> {
    try {
        const missingKeys = await getMissingOrInvalidKeyClients();
        const incomplete = await getIncompleteClients();
        const vault = await getSignaturesVaultList();
        const expiringSignatures = vault.filter(s => s.status === 'por_vencer' || s.status === 'caducada').length;

        // Declaraciones IVA activas pendientes
        const now = new Date();
        const currentYear = now.getFullYear();
        const currentMonth = now.getMonth() + 1;
        const prevMonthYear = currentMonth === 1 ? currentYear - 1 : currentYear;
        const prevMonthNum = currentMonth === 1 ? 12 : currentMonth - 1;
        const activeIvaPeriod = `${prevMonthYear}-${String(prevMonthNum).padStart(2, '0')}`;

        const { data: decls } = await supabase
            .from('sri_declaraciones')
            .select('id, status')
            .eq('type', 'IVA')
            .ilike('period', `${activeIvaPeriod}%`)
            .eq('status', 'Pendiente');

        return {
            missingKeysCount: missingKeys.length,
            expiringSignaturesCount: expiringSignatures,
            incompleteClientsCount: incomplete.length,
            pendingIvaCount: decls?.length || 0
        };
    } catch (e) {
        console.error("Error en getInternalManagementSummary:", e);
        return {
            missingKeysCount: 0,
            expiringSignaturesCount: 0,
            incompleteClientsCount: 0,
            pendingIvaCount: 0
        };
    }
}

/**
 * Resumen cuantitativo y categorización de Facturadores & Software Electrónico.
 */
export async function getFacturadoresSummary(): Promise<{
    totalClients: number;
    withSignatureCount: number;
    sinFirmaCount: number;
    externalAccountantCount: number;
    softwareBreakdown: {
        talonario: number;
        sriGratuito: number;
        ecuafact: number;
        zifact: number;
        otros: number;
    };
    expiringPlans: any[];
    lowDocsPlans: any[];
}> {
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            .select('id, name, ruc, phones, signature_file, signature_expiration, tax_profile, billing_plans')
            .eq('is_deleted', false)
            .order('name', { ascending: true });

        if (error) throw error;
        const list = clients || [];

        let talonarioCount = 0;
        let sriGratuitoCount = 0;
        let ecuafactCount = 0;
        let zifactCount = 0;
        let otrosCount = 0;

        let withSignatureCount = 0;
        let sinFirmaCount = 0;
        let externalAccountantCount = 0;

        const expiringPlans: any[] = [];
        const lowDocsPlans: any[] = [];

        const now = new Date();

        for (const c of list) {
            const hasSig = !!c.signature_file && (typeof c.signature_file === 'object' ? Object.keys(c.signature_file).length > 0 : true);
            if (hasSig) withSignatureCount++;
            else sinFirmaCount++;

            const tp = c.tax_profile || {};
            const isExternal = tp.hasExternalAccountant === true || tp.isExternalAccountant === true;
            if (isExternal) externalAccountantCount++;

            const bp = (Array.isArray(c.billing_plans) && c.billing_plans[0]) || tp.billingPlan || tp.billing_plan || null;
            const software = (bp?.software || tp.invoicingSoftware || (hasSig ? 'Talonario Amigo' : 'Facturador SRI')).trim();
            const sLower = software.toLowerCase();

            if (sLower.includes('talonario')) talonarioCount++;
            else if (sLower.includes('sri') || sLower.includes('gratuito')) sriGratuitoCount++;
            else if (sLower.includes('ecuafact')) ecuafactCount++;
            else if (sLower.includes('zifact')) zifactCount++;
            else otrosCount++;

            // Expiración de plan
            if (bp?.expirationDate) {
                const exp = new Date(bp.expirationDate);
                const diffDays = Math.ceil((exp.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
                if (diffDays <= 30) {
                    expiringPlans.push({
                        name: c.name,
                        ruc: c.ruc,
                        software,
                        daysRemaining: diffDays,
                        status: diffDays <= 0 ? 'VENCIDO' : `${diffDays}d`
                    });
                }
            }

            // Límite de comprobantes / timbres
            if (bp && bp.documentLimit && bp.documentLimit > 0) {
                const used = bp.documentsUsed || tp.documentsUsed || 0;
                const rem = bp.documentLimit - used;
                if (rem <= 15) {
                    lowDocsPlans.push({
                        name: c.name,
                        ruc: c.ruc,
                        software,
                        remaining: rem,
                        limit: bp.documentLimit
                    });
                }
            }
        }

        return {
            totalClients: list.length,
            withSignatureCount,
            sinFirmaCount,
            externalAccountantCount,
            softwareBreakdown: {
                talonario: talonarioCount,
                sriGratuito: sriGratuitoCount,
                ecuafact: ecuafactCount,
                zifact: zifactCount,
                otros: otrosCount
            },
            expiringPlans,
            lowDocsPlans
        };
    } catch (e: any) {
        console.error("Error en getFacturadoresSummary:", e);
        return {
            totalClients: 0,
            withSignatureCount: 0,
            sinFirmaCount: 0,
            externalAccountantCount: 0,
            softwareBreakdown: { talonario: 0, sriGratuito: 0, ecuafact: 0, zifact: 0, otros: 0 },
            expiringPlans: [],
            lowDocsPlans: []
        };
    }
}

/**
 * Resumen del Centro de Llenado de Facturas (Cobro por unidad $2, pack 5 $5, combo $10, lotes semestrales).
 */
export async function getLlenadoSummary(): Promise<{
    totalClients: number;
    comboCount: number;
    pack5Count: number;
    unitCount: number;
    semestralCount: number;
    freeCount: number;
    estimatedMonthlyRevenue: number;
    specialClients: any[];
}> {
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            .select('id, name, ruc, phones, tax_profile, billing_plans')
            .eq('is_deleted', false);

        if (error) throw error;
        const list = clients || [];

        let comboCount = 0; // $10 (declaracion + facturas)
        let unitCount = 0;  // $2/unidad
        let pack5Count = 0; // $5/mes (hasta 5)
        let semestralCount = 0; // Wilmer y similares
        let freeCount = 0;

        let estimatedMonthlyRevenue = 0;
        const specialClients: any[] = [];

        for (const c of list) {
            const tp = c.tax_profile || {};
            const bp = (Array.isArray(c.billing_plans) && c.billing_plans[0]) || tp.billingPlan || {};
            const mode = bp.defaultBillingMode || tp.invoicingBillingMode || 'gratuito_sri';

            if (mode === 'combo_10') {
                comboCount++;
                estimatedMonthlyRevenue += 10;
                specialClients.push({ name: c.name, ruc: c.ruc, mode: 'Combo $10/mes ($5 decl + $5 fac)' });
            } else if (mode === 'pack_5') {
                pack5Count++;
                estimatedMonthlyRevenue += 5;
                specialClients.push({ name: c.name, ruc: c.ruc, mode: 'Pack $5/mes (hasta 5 fac)' });
            } else if (mode === 'unidad_2') {
                unitCount++;
                specialClients.push({ name: c.name, ruc: c.ruc, mode: 'Tarifa $2 por factura' });
            } else if (mode === 'lote_semestral') {
                semestralCount++;
                specialClients.push({ name: c.name, ruc: c.ruc, mode: 'Lote Semestral Acumulado' });
            } else {
                freeCount++;
            }
        }

        return {
            totalClients: list.length,
            comboCount,
            pack5Count,
            unitCount,
            semestralCount,
            freeCount,
            estimatedMonthlyRevenue,
            specialClients: specialClients.slice(0, 15)
        };
    } catch (e: any) {
        console.error("Error en getLlenadoSummary:", e);
        return {
            totalClients: 0,
            comboCount: 0,
            pack5Count: 0,
            unitCount: 0,
            semestralCount: 0,
            freeCount: 0,
            estimatedMonthlyRevenue: 0,
            specialClients: []
        };
    }
}

/**
 * Consulta y formato Nivel Contador de credenciales para facturar rápidamente.
 */
export async function getClientFacturadorCredentials(query: string): Promise<{ ok: boolean; message: string; client?: any }> {
    try {
        const clients = await findClients(query);
        if (!clients || clients.length === 0) {
            return { ok: false, message: `🔍 No se encontró ningún cliente que coincida con "${query}".` };
        }

        const c = clients[0];
        const tp = c.tax_profile || {};
        const bp = (Array.isArray(c.billing_plans) && c.billing_plans[0]) || tp.billingPlan || {};
        
        const software = bp.software || tp.invoicingSoftware || (c.signature_file ? 'Talonario Amigo' : 'Facturador SRI Gratuito');
        const username = bp.username || c.ruc;
        const password = bp.password || tp.sri_password || tp.sriCredencial?.password || 'No registrada';
        const sriPass = c.sri_password || tp.sri_password || tp.sriCredencial?.password || 'No registrada';
        const sigPass = c.signature_password || tp.electronicSignaturePassword || 'No registrada';
        
        // Portal URL
        let portalUrl = 'https://srienlinea.sri.gob.ec';
        const sLower = software.toLowerCase();
        if (sLower.includes('talonario')) portalUrl = 'https://talonarioamigo.com/login';
        else if (sLower.includes('ecuafact')) portalUrl = 'https://www.ecuafact.com/iniciar-sesion';
        else if (sLower.includes('zifact')) portalUrl = 'https://app.zifact.com';

        // Certificado RUC
        const certDate = tp.rucCertificateIssueDate || null;
        let certStatus = 'Sin certificado registrado';
        if (certDate) {
            const days = Math.floor((Date.now() - new Date(certDate).getTime()) / (1000 * 60 * 60 * 24));
            if (days > 90) certStatus = `⚠️ Caducado (${days} días - vence c/ 3 meses)`;
            else certStatus = `✅ Vigente (${90 - days} días restantes)`;
        }

        const isExternal = tp.hasExternalAccountant === true || tp.isExternalAccountant === true;
        const clientTypeLabel = isExternal ? '⚠️ Particular (Tiene otro contador)' : '💼 Cliente de Planta';

        const text = 
            `💼 <b>CREDENCIALES PARA FACTURAR (NIVEL CONTADOR)</b>\n\n` +
            `👤 <b>Cliente:</b> ${c.name}\n` +
            `🆔 <b>RUC:</b> <code>${c.ruc}</code>\n` +
            `🏷️ <b>Clasificación:</b> ${clientTypeLabel}\n\n` +
            `💻 <b>Software:</b> <b>${software}</b>\n` +
            `🌐 <b>Link de Acceso:</b> <a href="${portalUrl}">${portalUrl}</a>\n` +
            `👤 <b>Usuario Facturador:</b> <code>${username}</code>\n` +
            `🔑 <b>Clave Facturador:</b> <code>${password}</code>\n\n` +
            `🏛️ <b>Clave SRI en Línea:</b> <code>${sriPass}</code>\n` +
            `🔐 <b>Clave Firma .p12:</b> <code>${sigPass}</code>\n` +
            `📜 <b>Certificado RUC:</b> ${certStatus}\n` +
            (bp.documentLimit ? `📊 <b>Timbres:</b> ${bp.documentsUsed || 0} / ${bp.documentLimit} usados\n` : '') +
            (bp.expirationDate ? `📅 <b>Vence Plan:</b> ${bp.expirationDate}\n` : '') +
            `\n💡 <i>Toca sobre las credenciales para copiarlas al instante.</i>`;

        return { ok: true, message: text, client: c };
    } catch (e: any) {
        console.error("Error en getClientFacturadorCredentials:", e);
        return { ok: false, message: `❌ Error al consultar credenciales: ${e.message}` };
    }
}

/**
 * Resumen consolidado de renovaciones críticas (Planes de software, firmas y certificados RUC).
 */
export async function getRenovacionesSummary(): Promise<{
    expiringPlans: any[];
    expiringSignatures: any[];
    expiringRucCerts: any[];
}> {
    try {
        const { data: clients, error } = await supabase
            .from('clients')
            .select('id, name, ruc, phones, signature_file, signature_expiration, tax_profile, billing_plans')
            .eq('is_deleted', false)
            .order('name', { ascending: true });

        if (error) throw error;
        const list = clients || [];
        const now = new Date();

        const expiringPlans: any[] = [];
        const expiringSignatures: any[] = [];
        const expiringRucCerts: any[] = [];

        for (const c of list) {
            const tp = c.tax_profile || {};
            const bp = (Array.isArray(c.billing_plans) && c.billing_plans[0]) || tp.billingPlan;

            // Plan facturador
            if (bp?.expirationDate) {
                const exp = new Date(bp.expirationDate);
                const diffDays = Math.ceil((exp.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
                if (diffDays <= 30) {
                    expiringPlans.push({
                        name: c.name,
                        ruc: c.ruc,
                        software: bp.software || 'Facturador',
                        diffDays
                    });
                }
            }

            // Firma electronica
            if (c.signature_expiration) {
                const exp = new Date(c.signature_expiration);
                const diffDays = Math.ceil((exp.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
                if (diffDays <= 30) {
                    expiringSignatures.push({
                        name: c.name,
                        ruc: c.ruc,
                        diffDays
                    });
                }
            }

            // Certificado RUC (caduca cada 90 dias / 3 meses)
            if (tp.rucCertificateIssueDate) {
                const ageDays = Math.floor((now.getTime() - new Date(tp.rucCertificateIssueDate).getTime()) / (1000 * 60 * 60 * 24));
                if (ageDays >= 75) {
                    expiringRucCerts.push({
                        name: c.name,
                        ruc: c.ruc,
                        ageDays,
                        status: ageDays >= 90 ? 'CADUCADO' : `${90 - ageDays}d vigentes`
                    });
                }
            }
        }

        return {
            expiringPlans,
            expiringSignatures,
            expiringRucCerts
        };
    } catch (e: any) {
        console.error("Error en getRenovacionesSummary:", e);
        return {
            expiringPlans: [],
            expiringSignatures: [],
            expiringRucCerts: []
        };
    }
}





/**
 * Obligaciones de una SOCIEDAD (S.A.S. incluida): IVA mensual, ATS mensual,
 * 1021 Renta anual, REBEFICS anual y ADI anual. Días de vencimiento por 9.º dígito.
 */
export async function getCompanyObligations(ruc: string): Promise<string> {
    const limpio = String(ruc || '').replace(/\D/g, '');
    if (limpio.length !== 13) return '❌ Necesito el RUC de 13 dígitos de la empresa.';
    const esSociedad = limpio[2] === '9';
    const { data, error } = await supabase.from('clients').select('ruc,name,regime,tax_profile').eq('ruc', limpio).limit(1);
    if (error) return `❌ No pude leer la ficha: ${error.message}`;
    const c: any = (data && data[0]) || null;
    const nombre = c?.name || 'Empresa';
    const d9 = Number(limpio[8]);
    const dia = d9 === 0 ? 28 : 10 + (d9 - 1) * 2;
    const lineas = [
        `IVA (2011): mensual · vence el día ${dia} del mes siguiente`,
        `ATS: mensual · vence el día ${dia} del mes siguiente (XML + ZIP)`,
        `1021 Renta Sociedades: anual · abril, día ${dia}`,
        `REBEFICS (APS): anual · febrero, día ${dia} (o 28 días tras la constitución)`,
        `ADI Dividendos: anual · mayo, día ${dia} (solo si reparte utilidades)`,
    ].map((l) => '  • ' + l).join('\n');
    return [
        `${esSociedad ? '🏢 SOCIEDAD' : '👤 Persona natural'} · ${nombre} · RUC ${limpio}`,
        c?.regime ? `Régimen: ${c.regime}` : '',
        '',
        'Obligaciones:',
        lineas,
        '',
        esSociedad
            ? 'En cero: IVA, ATS y 1021 se pueden presentar sin valores; REBEFICS siempre se presenta.'
            : 'Esta ficha no tiene RUC de sociedad (el 3.er dígito no es 9).',
    ].filter(Boolean).join('\n');
}