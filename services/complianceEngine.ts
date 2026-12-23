import { Client, Declaration, DeclarationStatus, TaxRegime, TaxObligationType, InternalStatus } from '../types';
import { clienteRequiereAts, getPeriod, getDueDateForPeriod, getNinthDigit, getDaysUntilDue, requiresIva, getClientIvaFrequency } from './sri';
import { SRI_DUE_DATES } from '../constants';
import { subMonths, format, getYear } from 'date-fns';
import { isCourtesyClient } from './clientService';
import { estaAvisadoEnNotificaciones } from './avisosNotificados';

// Normaliza el formato semestral alternativo histórico (2026-2S -> 2026-S2)
// para que todo el motor trate ambos formatos por igual.
const normalizeSemester = (p: string): string => p.replace(/(20\d{2})-([12])S/i, '$1-S$2');

// Compara dos períodos tolerando el formato semestral alternativo histórico y normalizaciones SRI.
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

const periodsMatch = (a?: string, b?: string): boolean => arePeriodsEqual(a, b);


// ─────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────

export type ComplianceColor = 'green' | 'yellow' | 'orange' | 'red' | 'gray';
export type TaxFrequency = 'Mensual' | 'Semestral' | 'Anual' | 'all';

export interface ObligationStatus {
    type: TaxObligationType;
    period: string;
    label: string;
    color: ComplianceColor;
    daysRemaining: number | null;
    dueDate: Date | null;
    declaration: Declaration | null;
    isDeclared: boolean;
    isPaid: boolean;
}

export interface ClientCompliance {
    overallColor: ComplianceColor;
    score: number;
    obligations: ObligationStatus[];
    urgentCount: number;
    overdueCount: number;
    syncHealth: 'healthy' | 'warning' | 'critical';
}

export interface ComplianceSummary {
    green: number;
    yellow: number;
    orange: number;
    red: number;
    gray: number;
    total: number;
    averageScore: number;
}

// ─────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────

export const isDeclared = (decl: Declaration | undefined): boolean => {
    if (!decl) return false;
    return !!decl.proof_file ||
        decl.status === DeclarationStatus.Enviada ||
        decl.status === DeclarationStatus.Pagada;
};

/**
 * Estado que debe quedar en una declaración al COBRAR el honorario.
 *
 * Cobrar no es declarar: el cobro se marca con `is_paid`; el estado sólo sube
 * a «Pagada» si la declaración ya estaba presentada (Enviada/Pagada o con
 * comprobante). Si no, se conserva (Pendiente, Vencida…) para que el período
 * siga figurando como pendiente ante el SRI. Antes, cobrar por adelantado
 * dejaba el período como «Pagada» y todo el sistema lo leía como declarado.
 * Misma regla que `markPaymentAsPaid` del bot (15-nov-2026).
 */
export const estadoAlCobrar = (decl: Declaration | undefined): DeclarationStatus => {
    if (isDeclared(decl)) return DeclarationStatus.Pagada;
    return (decl?.status as DeclarationStatus) || DeclarationStatus.Pendiente;
};

export const isPaid = (decl: Declaration | undefined, client?: Client): boolean => {
    if (client && isCourtesyClient(client)) return true;
    if (!decl) return false;
    return decl.status === DeclarationStatus.Pagada || !!decl.is_paid;
};

const getColor = (daysRemaining: number | null, declared: boolean, paid: boolean, internalStatus?: InternalStatus): ComplianceColor => {
    if (declared && paid) return 'green';
    if (declared && !paid) return 'yellow';
    
    // Digital-First logic: If synced and ready, but not sent, and close to deadline
    if (!declared && internalStatus === InternalStatus.ReadyToDeclare) return 'orange';
    if (!declared && internalStatus === InternalStatus.InValidation) return 'yellow';
    if (!declared && internalStatus === InternalStatus.WaitingSync && daysRemaining !== null && daysRemaining <= 3) return 'orange';

    if (daysRemaining === null) return 'gray';
    if (daysRemaining < 0) return 'red';
    if (daysRemaining === 0) return 'orange';
    if (daysRemaining <= 5) return 'yellow';
    return 'gray';
};

export const isPeriodBeforeClientStart = (client: Client, period: string): boolean => {
    if (!client.clientStartPeriod) return false;

    // Remove any suffix like :ICE, :DEV, etc.
    let cleanPeriod = normalizeSemester(period.split(':')[0]);
    let start = normalizeSemester(client.clientStartPeriod.trim());
    if (!start) return false;

    // Case 1: Semestral Period (e.g. '2026-S1')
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
        } else if (start.length === 4) { // YYYY
            const sYear = parseInt(start, 10);
            return pYear < sYear;
        }
    }

    // Case 2: Monthly Period (e.g. '2026-05')
    if (/^\d{4}-\d{2}$/.test(cleanPeriod)) {
        const [pYearStr, pMonthStr] = cleanPeriod.split('-');
        const pYear = parseInt(pYearStr, 10);
        const pMonth = parseInt(pMonthStr, 10);

        if (start.length === 7) { // YYYY-MM
            const [sYearStr, sMonthStr] = start.split('-');
            const sYear = parseInt(sYearStr, 10);
            const sMonth = parseInt(sMonthStr, 10);
            if (pYear < sYear) return true;
            if (pYear === sYear && pMonth < sMonth) return true;
            return false;
        } else if (start.includes('-S')) {
            const [sYearStr, sSemStr] = start.split('-S');
            const sYear = parseInt(sYearStr, 10);
            const sSem = parseInt(sSemStr, 10);
            const sMonth = sSem === 1 ? 1 : 7;
            if (pYear < sYear) return true;
            if (pYear === sYear && pMonth < sMonth) return true;
            return false;
        } else if (start.length === 4) {
            const sYear = parseInt(start, 10);
            return pYear < sYear;
        }
    }

    // Case 3: Annual Renta Period (e.g. '2025')
    if (/^\d{4}$/.test(cleanPeriod)) {
        const pYear = parseInt(cleanPeriod, 10);
        const sYear = parseInt(start.substring(0, 4), 10);
        return pYear < sYear;
    }

    return false;
};

export const getClientFloors = (client: Client): { monthly: string; semestral: string; annual: string } => {
    const clientStartPeriod = client.clientStartPeriod ? normalizeSemester(client.clientStartPeriod.trim()) : null;

    const fallbackMonthly = '2025-01';
    const fallbackSemestral = '2025-S1';
    const fallbackAnnual = '2025';

    let floorMonthly = fallbackMonthly;
    let floorSemestral = fallbackSemestral;
    let floorAnnual = fallbackAnnual;

    if (clientStartPeriod) {
        if (clientStartPeriod.includes('-S')) {
            floorSemestral = clientStartPeriod;
            const yearStr = clientStartPeriod.split('-S')[0];
            const semNum = parseInt(clientStartPeriod.split('-S')[1], 10);
            floorMonthly = `${yearStr}-${semNum === 1 ? '01' : '07'}`;
            floorAnnual = yearStr;
        } else if (clientStartPeriod.length === 7) {
            floorMonthly = clientStartPeriod;
            const yearStr = clientStartPeriod.substring(0, 4);
            const monthNum = parseInt(clientStartPeriod.substring(5, 7), 10);
            floorSemestral = `${yearStr}-S${monthNum <= 6 ? '1' : '2'}`;
            floorAnnual = yearStr;
        } else if (clientStartPeriod.length === 4) {
            floorAnnual = clientStartPeriod;
            floorSemestral = `${clientStartPeriod}-S1`;
            floorMonthly = `${clientStartPeriod}-01`;
        }
    }

    return {
        monthly: floorMonthly,
        semestral: floorSemestral,
        annual: floorAnnual
    };
};

// ─────────────────────────────────────────────────────────
// CORE: Get all obligations for a client at a given date
// ─────────────────────────────────────────────────────────

export const getClientObligations = (client: Client, date: Date, frequency: 'Mensual' | 'Semestral' | 'Anual' | 'all' = 'all'): ObligationStatus[] => {

    if (client.isDeleted || !client.isActive) return [];

    const obligations: ObligationStatus[] = [];
    const declarations = client.declarations || [];
    const currentYear = getYear(date);
    const rentaPeriod = (currentYear - 1).toString();

    // 1. IVA (Mensual / Semestral)
    const clientIvaFreq = getClientIvaFrequency(client);
    const shouldIncludeIva = (frequency === 'all') || 
                            (frequency === 'Mensual' && clientIvaFreq === 'Mensual') ||
                            (frequency === 'Semestral' && clientIvaFreq === 'Semestral');

    if (requiresIva(client) && shouldIncludeIva && clientIvaFreq !== 'Popular') {
        const ivaPeriod = getPeriod(client, date, clientIvaFreq);
        const ivaDecl = declarations.find(d => periodsMatch(d.period, ivaPeriod));
        const ivaDue = getDueDateForPeriod(client, ivaPeriod);
        const ivaDays = ivaDue ? getDaysUntilDue(ivaDue) : null;
        const ivaDeclared = isDeclared(ivaDecl);
        const ivaPaids = isPaid(ivaDecl, client);

        obligations.push({
            type: 'IVA',
            period: ivaPeriod,
            label: clientIvaFreq === 'Semestral' ? `IVA Semestral` : `IVA Mensual`,
            color: getColor(ivaDays, ivaDeclared, ivaPaids, ivaDecl?.internalStatus),
            daysRemaining: ivaDays,
            dueDate: ivaDue,
            declaration: ivaDecl || null,
            isDeclared: ivaDeclared,
            isPaid: ivaPaids,
        });
    }


    // 2. Renta Anual
    const shouldIncludeRenta = (frequency === 'all' || frequency === 'Anual');
    const needsRenta = client.taxProfile?.requiresAnnualRenta ??
        (client.regime === TaxRegime.RimpeEmprendedor ||
            client.regime === TaxRegime.RimpeNegocioPopular ||
            client.regime === TaxRegime.General);

    if (needsRenta && shouldIncludeRenta) {

        const rentaDecl = declarations.find(d => periodsMatch(d.period, rentaPeriod));
        const rentaDue = getDueDateForPeriod(client, rentaPeriod);
        const rentaDays = rentaDue ? getDaysUntilDue(rentaDue) : null;
        const rentaDeclared = isDeclared(rentaDecl);
        const rentaPaidStatus = isPaid(rentaDecl, client);

        obligations.push({
            type: 'RENTA',
            period: rentaPeriod,
            label: 'Renta Anual',
            color: getColor(rentaDays, rentaDeclared, rentaPaidStatus, rentaDecl?.internalStatus),
            daysRemaining: rentaDays,
            dueDate: rentaDue,
            declaration: rentaDecl || null,
            isDeclared: rentaDeclared,
            isPaid: rentaPaidStatus,
        });
    }

    // 3. ICE Mensual (clientes como Chávez Cordova)
    if (client.taxProfile?.requiresIce && (frequency === 'all' || frequency === 'Mensual')) {

        const icePeriod = getPeriod({ ...client, taxProfile: { ...client.taxProfile!, ivaFrequency: 'Mensual' } }, date);
        const iceFullPeriod = `${icePeriod}:ICE`;
        const iceDecl = declarations.find(d => periodsMatch(d.period, iceFullPeriod) || periodsMatch(d.period, `${icePeriod}-ICE`));
        const iceDue = getDueDateForPeriod(client, icePeriod);
        const iceDays = iceDue ? getDaysUntilDue(iceDue) : null;
        const iceDeclared = isDeclared(iceDecl);
        const icePaidStatus = isPaid(iceDecl, client);

        obligations.push({
            type: 'ICE',
            period: icePeriod,
            label: 'ICE Mensual',
            color: getColor(iceDays, iceDeclared, icePaidStatus, iceDecl?.internalStatus),
            daysRemaining: iceDays,
            dueDate: iceDue,
            declaration: iceDecl || null,
            isDeclared: iceDeclared,
            isPaid: icePaidStatus,
        });

        // ICE Anexo (same period)
        const iceAnexoPeriod = `${icePeriod}:ANEXO_ICE`;
        const iceAnexoDecl = declarations.find(d => periodsMatch(d.period, iceAnexoPeriod));
        obligations.push({
            type: 'ANEXO',
            period: icePeriod,
            label: 'Anexo ICE',
            color: getColor(iceDays, isDeclared(iceAnexoDecl), isPaid(iceAnexoDecl, client)),
            daysRemaining: iceDays,
            dueDate: iceDue,
            declaration: iceAnexoDecl || null,
            isDeclared: isDeclared(iceAnexoDecl),
            isPaid: isPaid(iceAnexoDecl, client),
        });
    }

    // 4. Anexo PVP Anual
    if (client.taxProfile?.requiresAnexoPvp && (frequency === 'all' || frequency === 'Anual')) {

        const pvpPeriod = `${currentYear - 1}:PVP`;
        const pvpDecl = declarations.find(d => periodsMatch(d.period, pvpPeriod));
        const pvpDue = new Date(currentYear, 0, 5); // 5 de enero
        const pvpDays = getDaysUntilDue(pvpDue);
        obligations.push({
            type: 'PVP',
            period: pvpPeriod,
            label: 'Anexo PVP',
            color: getColor(pvpDays, isDeclared(pvpDecl), isPaid(pvpDecl, client)),
            daysRemaining: pvpDays,
            dueDate: pvpDue,
            declaration: pvpDecl || null,
            isDeclared: isDeclared(pvpDecl),
            isPaid: isPaid(pvpDecl, client),
        });
    }

    // 5. Devolución de IVA
    if (client.taxProfile?.hasActiveDevolucionIva && (frequency === 'all' || frequency === 'Mensual')) {

        const devPeriod = getPeriod({ ...client, taxProfile: { ...client.taxProfile!, ivaFrequency: 'Mensual' } }, date);
        const devDecl = declarations.find(d => periodsMatch(d.period, `${devPeriod}:DEV`));
        const devDue = getDueDateForPeriod(client, devPeriod);
        const devDays = devDue ? getDaysUntilDue(devDue) : null;
        obligations.push({
            type: 'ANEXO',
            period: devPeriod,
            label: 'Dev. IVA',
            color: getColor(devDays, isDeclared(devDecl), isPaid(devDecl, client)),
            daysRemaining: devDays,
            dueDate: devDue,
            declaration: devDecl || null,
            isDeclared: isDeclared(devDecl),
            isPaid: isPaid(devDecl, client),
        });
    }

    // 6. Anexo de Gastos Personales
    if (client.taxProfile?.requiresAnexosGastos && (frequency === 'all' || frequency === 'Anual')) {

        const gapPeriod = `${currentYear - 1}:GAP`;
        const gapDecl = declarations.find(d => periodsMatch(d.period, gapPeriod));
        const gapDue = new Date(currentYear, 1, 28); // Feb 28
        const gapDays = getDaysUntilDue(gapDue);
        obligations.push({
            type: 'ANEXO',
            period: gapPeriod,
            label: 'Anexo Gastos',
            color: getColor(gapDays, isDeclared(gapDecl), isPaid(gapDecl, client)),
            daysRemaining: gapDays,
            dueDate: gapDue,
            declaration: gapDecl || null,
            isDeclared: isDeclared(gapDecl),
            isPaid: isPaid(gapDecl, client),
        });
    }

    // Determine the earliest period this client should have obligations for.
    // clientStartPeriod takes precedence over the global system floor.
    const floors = getClientFloors(client);

    return obligations.filter(ob => {
        if (isPeriodBeforeClientStart(client, ob.period)) {
            return false;
        }
        if (ob.period.length === 4) {
            return ob.period >= floors.annual;
        }
        if (ob.period.includes('-S')) {
            return ob.period >= floors.semestral;
        }
        // Monthly
        return ob.period >= floors.monthly;
    });
};

/**
 * Returns the expected obligations for a specific period (month or semester)
 * This is used mainly for the Matrix view to know what to display for historical cells.
 */
/** ¿Es una sociedad? Por tipo explícito o por el 3.er dígito del RUC (9). */
const esSociedadParaObligaciones = (client: Client): boolean => {
    if (client.entity_type === 'sociedad') return true;
    const ruc = String(client.ruc || '').replace(/\D/g, '');
    return ruc.length === 13 && ruc[2] === '9';
};

export const getObligationsForPeriod = (client: Client, period: string): Array<{ type: TaxObligationType, label: string }> => {
    // Check if period is before the client's start date
    const floors = getClientFloors(client);
    period = normalizeSemester(period);

    const isSemester = period.includes('-S');
    const isYearPeriod = /^\d{4}$/.test(period);

    if (isYearPeriod) {
        if (period < floors.annual) return [];
    } else if (isSemester) {
        if (period < floors.semestral) return [];
    } else {
        // Monthly
        if (period < floors.monthly) return [];
    }

    const obligations: Array<{ type: TaxObligationType, label: string }> = [];
    
    // RENTA (período anual puro: "2025", "2024", etc.)
    if (isYearPeriod) {
        // La sociedad declara con el 1021; no se agrega además la "Renta Anual"
        // genérica (eran dos tiles para la misma obligación).
        const needsRenta = (client.taxProfile?.requiresAnnualRenta ||
            client.regime === TaxRegime.RimpeEmprendedor ||
            client.regime === TaxRegime.RimpeNegocioPopular ||
            client.regime === TaxRegime.General) && !esSociedadParaObligaciones(client);
        if (needsRenta) {
            obligations.push({ type: 'RENTA', label: 'Renta Anual' });
        }
        if (client.taxProfile?.requiresAnexosGastos) {
            obligations.push({ type: 'ANEXO', label: 'Anexo Gastos' });
        }
        if (client.taxProfile?.requiresAnexoPvp) {
            obligations.push({ type: 'PVP', label: 'Anexo PVP' });
        }
        // ── Sociedades: obligaciones anuales propias ──────────────────
        if (esSociedadParaObligaciones(client)) {
            obligations.push({ type: '1021', label: 'Renta Sociedades' });
            obligations.push({ type: 'REBEFICS', label: 'REBEFICS' });
            // El propio certificado de RUC lista el ADI como obligación de la
            // sociedad: se muestra siempre y se registra con o sin movimiento.
            obligations.push({ type: 'ADI', label: 'Anexo Dividendos' });
            // ── Superintendencia de Compañías (SCVS) ──────────────
            // Sociedades: nómina de socios (fin de febrero) y paquete anual
            // (estados financieros + actas) hasta el 30 de abril.
            obligations.push({ type: 'SCVS_SOCIOS', label: 'SCVS · Nómina de socios' });
            obligations.push({ type: 'SCVS_EEFF', label: 'SCVS · Estados financieros' });
            obligations.push({ type: 'SCVS_ACTAS', label: 'SCVS · Actas de junta' });
        }
        return obligations;
    }
    
    // IVA
    if (requiresIva(client)) {
        const clientFreq = getClientIvaFrequency(client);
        if (isSemester && clientFreq === 'Semestral') {
            obligations.push({ type: 'IVA', label: 'IVA Semestral' });
        } else if (!isSemester && clientFreq === 'Mensual') {
            obligations.push({ type: 'IVA', label: 'IVA Mensual' });
        }
    }
    
    // ATS mensual: obligatorio para sociedades y obligados a llevar contabilidad
    if (!isSemester && esSociedadParaObligaciones(client)) {
        obligations.push({ type: 'ATS', label: 'ATS Mensual' });
    }

    // ICE (Always monthly if required)
    if (!isSemester && client.taxProfile?.requiresIce) {
        obligations.push({ type: 'ICE', label: 'ICE Mensual' });
        obligations.push({ type: 'ANEXO', label: 'Anexo ICE' });
    }
    
    return obligations;
};
// ─────────────────────────────────────────────────────────
// COMPLIANCE STATUS: Full client compliance snapshot
// ─────────────────────────────────────────────────────────

// Memory Cache for Compliance results to speed up large list analysis
const complianceCache = new Map<string, { result: ClientCompliance, timestamp: number, clientHash: string }>();

export const getClientCompliance = (client: Client, date: Date, frequency: 'Mensual' | 'Semestral' | 'Anual' | 'all' = 'all'): ClientCompliance => {
    // Cache Key: clientId + frequency + date string (day level)
    const dateKey = format(date, 'yyyy-MM-dd');
    const cacheKey = `${client.id}-${frequency}-${dateKey}`;
    
    // Simple hash based on declarations length and updatedAt
    const clientHash = `${client.declarations?.length || 0}-${client.updatedAt || ''}-${client.isActive}-${client.regime}`;
    
    const cached = complianceCache.get(cacheKey);
    if (cached && cached.clientHash === clientHash) {
        return cached.result;
    }

    const obligations = getClientObligations(client, date, frequency);


    if (obligations.length === 0) {
        return { overallColor: 'gray', score: 100, obligations, urgentCount: 0, overdueCount: 0, syncHealth: 'healthy' };
    }

    // Calculate overall color: worst obligation wins
    const colorPriority: Record<ComplianceColor, number> = { red: 0, orange: 1, yellow: 2, green: 3, gray: 4 };
    let worstColor: ComplianceColor = 'green';

    let declaredCount = 0;
    let urgentCount = 0;
    let overdueCount = 0;
    let activeObligations = 0;

    for (const ob of obligations) {
        if (ob.color === 'gray' && !ob.isDeclared && ob.daysRemaining !== null && ob.daysRemaining > 5) continue;

        activeObligations++;
        if (ob.isDeclared) declaredCount++;
        if (ob.color === 'red') overdueCount++;
        if (ob.color === 'orange' || ob.color === 'red') urgentCount++;

        if (colorPriority[ob.color] < colorPriority[worstColor]) {
            worstColor = ob.color;
        }
    }

    // Score: porcentaje de obligaciones cumplidas
    const score = activeObligations > 0
        ? Math.round((declaredCount / activeObligations) * 100)
        : 100;

    // Determine sync health based on last sync timestamp (ideally in the last 24h)
    let syncHealth: 'healthy' | 'warning' | 'critical' = 'healthy';
    const lastSyncStr = obligations[0]?.declaration?.lastSyncTimestamp;
    if (lastSyncStr) {
        const lastSync = new Date(lastSyncStr);
        const hoursDiff = (Date.now() - lastSync.getTime()) / 36e5;
        if (hoursDiff > 72) syncHealth = 'critical';
        else if (hoursDiff > 24) syncHealth = 'warning';
    }

    const result = {
        overallColor: worstColor,
        score,
        obligations,
        urgentCount,
        overdueCount,
        syncHealth,
    };

    // Store in cache
    complianceCache.set(cacheKey, { result, timestamp: Date.now(), clientHash });

    return result;
};

// ─────────────────────────────────────────────────────────
// PORTFOLIO SUMMARY: Aggregate across all clients
// ─────────────────────────────────────────────────────────

export const getComplianceSummary = (clients: Client[], date: Date, frequency: 'Mensual' | 'Semestral' | 'Anual' | 'all' = 'all'): ComplianceSummary => {

    const summary: ComplianceSummary = {
        green: 0, yellow: 0, orange: 0, red: 0, gray: 0,
        total: 0, averageScore: 0,
    };

    let totalScore = 0;
    let activeClients = 0;

    for (const client of clients) {
        if (client.isDeleted || !client.isActive) continue;
        activeClients++;

        const compliance = getClientCompliance(client, date, frequency);

        summary[compliance.overallColor]++;
        summary.total++;
        totalScore += compliance.score;
    }

    summary.averageScore = activeClients > 0 ? Math.round(totalScore / activeClients) : 0;
    return summary;
};

// ─────────────────────────────────────────────────────────
// HISTORICAL SCORE: Last N months compliance percentage
// ─────────────────────────────────────────────────────────

export const getHistoricalScore = (client: Client, months: number = 6): number[] => {
    const scores: number[] = [];
    const now = new Date();

    for (let i = months - 1; i >= 0; i--) {
        const refDate = subMonths(now, i);
        const period = normalizeSemester(getPeriod(client, refDate));
        
        // Skip periods before the client's start (derivado del cliente, no de un año fijo)
        const floors = getClientFloors(client);
        const isBeforeStart = period.includes('-S') ? period < floors.semestral : 
                             (period.length === 4 ? period < floors.annual : period < floors.monthly);
        
        if (isBeforeStart) {
            scores.push(100); // Consider compliant if before system start
            continue;
        }

        const decl = (client.declarations || []).find(d => periodsMatch(d.period, period));
        const declared = isDeclared(decl);
        scores.push(declared ? 100 : 0);
    }

    return scores;
};

// ─────────────────────────────────────────────────────────
// DEADLINE HELPERS: For bot & alerts
// ─────────────────────────────────────────────────────────

export const getClientsExpiringInDays = (clients: Client[], days: number, date: Date, frequency?: TaxFrequency): Client[] => {
    return clients.filter(c => {
        if (c.isDeleted || !c.isActive) return false;
        const compliance = getClientCompliance(c, date, frequency);
        return compliance.obligations.some(ob =>
            !ob.isDeclared && ob.daysRemaining !== null && ob.daysRemaining >= 0 && ob.daysRemaining <= days
        );
    });
};

/**
 * 20-dic-2026 · Resumen de estados del mes para el inicio «Hoy», usando la
 * fuente ÚNICA `estadoDelMes` (en vez de que Hoy haga su propio cálculo).
 * Cuenta cuántos clientes activos están en cada estado de su período actual.
 */
export interface ResumenEstadosMes {
    total: number;
    pendientes: number;       // pendiente declarar
    sinPdf: number;           // declarado_sin_pdf
    sinAvisar: number;        // con_pdf
    porCobrar: number;        // avisado
    completos: number;        // pagado
    sinObligacion: number;
    /** clientes en los estados que requieren algo (pendiente / sin PDF / sin avisar) */
    atencion: Client[];
}

export const resumenEstadosMes = (clients: Client[], date: Date = new Date()): ResumenEstadosMes => {
    const activos = clients.filter(c => !c.isDeleted && c.isActive);
    const r: ResumenEstadosMes = { total: 0, pendientes: 0, sinPdf: 0, sinAvisar: 0, porCobrar: 0, completos: 0, sinObligacion: 0, atencion: [] };
    for (const c of activos) {
        // El período actual según el régimen (mensual / semestral / anual)
        const per = getPeriod(c, date);
        const e = estadoDelMes(c, per);
        r.total++;
        switch (e.estado) {
            case 'pendiente': r.pendientes++; r.atencion.push(c); break;
            case 'declarado_sin_pdf': r.sinPdf++; r.atencion.push(c); break;
            case 'con_pdf': r.sinAvisar++; r.atencion.push(c); break;
            case 'avisado': r.porCobrar++; break;
            case 'pagado': r.completos++; break;
            default: r.sinObligacion++; break;
        }
    }
    return r;
};

export const getClientsOverdue = (clients: Client[], date: Date, frequency?: TaxFrequency): Client[] => {
    return clients.filter(c => {
        if (c.isDeleted || !c.isActive) return false;
        const compliance = getClientCompliance(c, date, frequency);
        return compliance.overdueCount > 0;
    });
};

// ─────────────────────────────────────────────────────────
// UI HELPERS
// ─────────────────────────────────────────────────────────

export const COMPLIANCE_COLORS: Record<ComplianceColor, { bg: string; text: string; border: string; dot: string; label: string }> = {
    green: {
        bg: 'bg-emerald-50 dark:bg-emerald-900/10',
        text: 'text-emerald-600 dark:text-emerald-400',
        border: 'border-emerald-200 dark:border-emerald-800/30',
        dot: 'bg-emerald-500',
        label: 'Al Día',
    },
    yellow: {
        bg: 'bg-amber-50 dark:bg-amber-900/10',
        text: 'text-amber-600 dark:text-amber-400',
        border: 'border-amber-200 dark:border-amber-800/30',
        dot: 'bg-amber-400',
        label: 'Próximo',
    },
    orange: {
        bg: 'bg-orange-50 dark:bg-orange-900/10',
        text: 'text-orange-600 dark:text-orange-400',
        border: 'border-orange-200 dark:border-orange-800/30',
        dot: 'bg-orange-500 animate-pulse',
        label: 'Vence Hoy',
    },
    red: {
        bg: 'bg-rose-50 dark:bg-rose-900/10',
        text: 'text-rose-600 dark:text-rose-400',
        border: 'border-rose-200 dark:border-rose-800/30',
        dot: 'bg-rose-500 animate-pulse',
        label: 'Vencido',
    },
    gray: {
        bg: 'bg-slate-50 dark:bg-slate-800/20',
        text: 'text-slate-400 dark:text-slate-500',
        border: 'border-slate-200 dark:border-slate-800/30',
        dot: 'bg-slate-300 dark:bg-slate-600',
        label: 'Sin Obligación',
    },
};

/**
 * Devuelve el día de vencimiento SRI según el 9no dígito del RUC
 */
export const getSriDueDay = (ruc: string): number | null => {
    const digit = getNinthDigit(ruc);
    if (digit === -1) return null;
    return SRI_DUE_DATES[digit] ?? null;
};

// ─────────────────────────────────────────────────────────
// ELITE MULTI-PERIOD COMPLIANCE ENGINE EXTENSION
// ─────────────────────────────────────────────────────────

import { isPast } from 'date-fns';
import { getClientServiceFee } from './clientService';

export const getActivePeriodsForClient = (client: Client, date: Date = new Date()): string[] => {
    if (client.requiresDeclarations === false || client.clientType === 'solo_plan') {
        return [];
    }
    const periods: string[] = [];
    const clientFreq = getClientIvaFrequency(client);
    
    // Determine the floor period for this client
    const floors = getClientFloors(client);

    if (requiresIva(client) && clientFreq !== 'Popular') {
        let currentDate = date;
        for (let i = 0; i < 24; i++) {
            const period = getPeriod(client, currentDate, clientFreq);
            const isBeforeStart = period.includes('-S') ? period < floors.semestral : period < floors.monthly;
            if (isBeforeStart) break;
            if (!periods.includes(period)) {
                periods.push(period);
            }
            if (clientFreq === 'Mensual') {
                currentDate = subMonths(currentDate, 1);
            } else if (clientFreq === 'Semestral') {
                currentDate = subMonths(currentDate, 6);
            }
        }
    }
    
    // We check Renta periods (2025 onwards, since 2025 renta is filed in 2026)
    const needsRenta = client.taxProfile?.requiresAnnualRenta ??
        (client.regime === TaxRegime.RimpeEmprendedor ||
         client.regime === TaxRegime.RimpeNegocioPopular ||
         client.regime === TaxRegime.General);
    if (needsRenta) {
        const currentYear = getYear(date);
        for (let year = currentYear - 1; year >= 2025; year--) {
            const yStr = year.toString();
            if (isPeriodBeforeClientStart(client, yStr)) break;
            if (!periods.includes(yStr)) {
                periods.push(yStr);
            }
        }
    }
    
    return periods;
};

export interface ClientDebtSummary {
    totalDebt: number;
    unpaidPeriodsCount: number;
    unpaidPeriods: string[];
    hasPendingPayment: boolean;
}

export interface ClientUndeclaredSummary {
    undeclaredPeriodsCount: number;
    undeclaredPeriods: string[];
    hasPendingObligation: boolean;
    overduePeriodsCount: number;
    overduePeriods: string[];
}

export const getClientDebtSummary = (client: Client, fees: any, date: Date = new Date()): ClientDebtSummary => {
    const activePeriods = getActivePeriodsForClient(client, date);
    const clientFreq = getClientIvaFrequency(client);
    const unpaidPeriods: string[] = [];
    let totalDebt = 0;
    
    activePeriods.forEach(period => {
        // Blindaje extra: Popular y Semestral NUNCA computan deuda sobre períodos mensuales de IVA
        const isMonthlyIvaFormat = /^\d{4}-(0[1-9]|1[0-2])$/.test(period?.split(':')[0] || '');
        if ((clientFreq === 'Popular' || clientFreq === 'Semestral') && isMonthlyIvaFormat) return;
        if (clientFreq === 'Popular' && period.includes('-S')) return;

        const decl = (client.declarations || []).find(d => periodsMatch(d.period, period));
        const declared = isDeclared(decl);
        const paid = isPaid(decl);
        
        // A pending collection (Cobro Pendiente) is a period that is declared but not paid
        if (declared && !paid) {
            unpaidPeriods.push(period);
            const amount = decl?.amount || getClientServiceFee(client, fees, period);
            totalDebt += amount;
        }
    });
    
    return {
        totalDebt,
        unpaidPeriodsCount: unpaidPeriods.length,
        unpaidPeriods,
        hasPendingPayment: unpaidPeriods.length > 0
    };
};

export const getClientUndeclaredSummary = (client: Client, date: Date = new Date()): ClientUndeclaredSummary => {
    if (client.requiresDeclarations === false || client.clientType === 'solo_plan') {
        return {
            undeclaredPeriodsCount: 0,
            undeclaredPeriods: [],
            hasPendingObligation: false,
            overduePeriodsCount: 0,
            overduePeriods: []
        };
    }
    const activePeriods = getActivePeriodsForClient(client, date);
    const clientFreq = getClientIvaFrequency(client);
    const undeclaredPeriods: string[] = [];
    const overduePeriods: string[] = [];
    
    activePeriods.forEach(period => {
        // Blindaje extra: Popular y Semestral NUNCA deben reportar faltantes u obligaciones vencidas sobre meses de IVA
        const isMonthlyIvaFormat = /^\d{4}-(0[1-9]|1[0-2])$/.test(period?.split(':')[0] || '');
        if ((clientFreq === 'Popular' || clientFreq === 'Semestral') && isMonthlyIvaFormat) return;
        if (clientFreq === 'Popular' && period.includes('-S')) return;

        const decl = (client.declarations || []).find(d => periodsMatch(d.period, period));
        const declared = isDeclared(decl);
        
        if (!declared) {
            undeclaredPeriods.push(period);
            const dueDate = getDueDateForPeriod(client, period);
            if (dueDate && isPast(dueDate)) {
                overduePeriods.push(period);
            }
        }
    });
    
    return {
        undeclaredPeriodsCount: undeclaredPeriods.length,
        undeclaredPeriods,
        hasPendingObligation: undeclaredPeriods.length > 0,
        overduePeriodsCount: overduePeriods.length,
        overduePeriods
    };
};

// ─────────────────────────────────────────────────────────
// ESTADO DEL MES (20-dic-2026)
// ─────────────────────────────────────────────────────────
/**
 * Estado ÚNICO de un cliente en un período: declarado → con PDF → avisado →
 * pagado. Es LA fuente que debería usar Hoy / Declaraciones / Cobranza / Ficha
 * (hoy cada pantalla calcula el suyo y por eso se contradicen).
 *
 * `periodo`: 'YYYY-MM' (mensual), 'YYYY-S1'/'YYYY-S2' (semestral) o 'YYYY' (anual).
 */
export type EstadoMes = 'sin_obligacion' | 'pendiente' | 'declarado_sin_pdf' | 'con_pdf' | 'avisado' | 'pagado';

export interface EstadoDelMes {
    estado: EstadoMes;
    declarado: boolean;
    conPdf: boolean;
    avisado: boolean;
    pagado: boolean;
    /** hay obligación para ese cliente en ese período */
    tieneObligacion: boolean;
    /** la declaración encontrada, si existe */
    declaration?: Declaration;
}

export const estadoDelMes = (
    client: Client,
    period: string,
    opciones?: { esCredito?: boolean },
): EstadoDelMes => {
    const p = normalizeSemester(String(period || '').trim());
    const obligaciones = getObligationsForPeriod(client, p);

    // ¿Hay obligación? Para un período mensual el cliente puede ser semestral
    // (no tendría IVA mensual) → sin obligación; igual que un Popular.
    const tieneObligacion = obligaciones.length > 0;

    let decl: Declaration | undefined;
    for (const ob of obligaciones) {
        const found = (client.declarations || []).find(d => periodsMatch(d.period, p));
        if (found) { decl = found; break; }
    }
    if (!decl) decl = (client.declarations || []).find(d => periodsMatch(d.period, p));

    const declarado = isDeclared(decl);
    const conPdf = !!(decl?.proof_file && (decl.proof_file.url || (typeof decl.proof_file.content === 'string' && decl.proof_file.content.length > 0)));
    // 23-dic-2026 · «Notificado»: fuente única = `notifications` (avisos que de
    // verdad salieron). Si la tabla aún no está cargada (o no hay Internet), se
    // cae a la marca antigua `isNotifiedWhatsApp` para no romper nada.
    const avisado = estaAvisadoEnNotificaciones(String((client as any).ruc || ''), p)
        || !!(decl?.isNotifiedWhatsApp || decl?.notifiedWhatsAppAt);
    // Cobrar es aparte; el estado «pagado» aquí es el honorario (is_paid/status Pagada/cortesía)
    const pagado = isPaid(decl, client) && !(opciones?.esCredito && false);

    let estado: EstadoMes;
    if (!tieneObligacion && !decl) estado = 'sin_obligacion';
    else if (!declarado) estado = 'pendiente';
    else if (!conPdf) estado = 'declarado_sin_pdf';
    else if (!avisado) estado = 'con_pdf';
    else if (!pagado) estado = 'avisado';
    else estado = 'pagado';

    return { estado, declarado, conPdf, avisado, pagado, tieneObligacion, declaration: decl };
};

/** Etiqueta y color para pintar el `estadoDelMes` de forma consistente. */
export const ESTADO_MES_INFO: Record<EstadoMes, { label: string; color: string }> = {
    sin_obligacion: { label: 'Sin obligación', color: 'gray' },
    pendiente: { label: 'Pendiente declarar', color: 'red' },
    declarado_sin_pdf: { label: 'Declarado, sin PDF', color: 'orange' },
    con_pdf: { label: 'PDF listo, sin avisar', color: 'yellow' },
    avisado: { label: 'Avisado, por cobrar', color: 'blue' },
    pagado: { label: 'Completo (pagado)', color: 'green' },
};

