/**
 * Lógica de respaldo para abrir un archivo .p12 SIN saber su contraseña.
 *
 * Extraída de `components/features/BulkP12UploaderModal.tsx` para que viva en
 * un solo lugar (sin dependencias de React) y se pueda probar.
 *
 * Regla de oro: la contraseña manual SIEMPRE manda. Esto es sólo la segunda
 * opción cuando el usuario no escribió la clave (17-dic-2026).
 */

export interface BackupPasswordSource {
    ruc?: string;
    sriPassword?: string;
    electronicSignaturePassword?: string;
    name?: string;
}

const BASE_PREFIXES = ['Sri', 'Sri.', 'Firma', 'Clave', 'Ecuafact', 'Security', 'Anf', 'Consejo'];
const SPECIAL_SYMBOLS = ['', '#@', '#', '@', '.', '*', '!', '$'];

/** Años a probar: los actuales ±2, nunca fijos (el año del sistema manda). */
export function candidateYears(now: Date = new Date()): string[] {
    const y = now.getFullYear();
    return [String(y), String(y - 1), String(y - 2), String(y - 3), String(y + 1)];
}

/** «ROBERTO SANTIAGO» -> «Roberto», «Santiago» (TitleCase). */
export function titleCaseTokens(fullName?: string): string[] {
    if (!fullName) return [];
    const clean = fullName.replace(/[\.\-_]+/g, ' ').trim();
    const parts = clean
        .split(/\s+/)
        .filter(w => w.length >= 2 && !/^\d+$/.test(w))
        .filter(w => !['cert', 'p12', 'pfx', 'identity', 'keystore', 'sri', 'firma'].includes(w.toLowerCase()));
    return Array.from(new Set(parts)).map(t => t.charAt(0).toUpperCase() + t.slice(1).toLowerCase());
}

/**
 * Contraseña manual primero; después el patrón (cédula/RUC, nombre+año+símbolo).
 * `manualPassword` se devuelve primero si existe, pero quien
 * decide el orden final (manual → patrón) es el invocador.
 */
export function buildBackupPasswordCandidates(
    source: BackupPasswordSource,
    rucOrCedula?: string,
    now: Date = new Date(),
): string[] {
    const years = candidateYears(now);
    const candidates = new Set<string>();

    const stored = [source?.sriPassword, source?.electronicSignaturePassword];
    stored.forEach(p => { if (p && p.trim()) candidates.add(p.trim()); });

    const ruc = (rucOrCedula || source?.ruc || '').replace(/\D/g, '');
    const cedula = ruc.length >= 10 ? ruc.slice(0, 10) : '';
    const first4 = ruc.length >= 4 ? ruc.slice(0, 4) : '';
    const last4 = ruc.length >= 4 ? ruc.slice(-4) : '';

    // 1. Cédula y RUC con y sin símbolos
    if (ruc) {
        candidates.add(ruc);
        if (cedula) candidates.add(cedula);
        SPECIAL_SYMBOLS.forEach(sym => {
            if (!sym) return;
            candidates.add(`${ruc}${sym}`);
            if (cedula) candidates.add(`${cedula}${sym}`);
        });
    }

    // 2. Patrones estándar de certificadoras / SRI
    BASE_PREFIXES.forEach(pref => {
        years.forEach(y => {
            SPECIAL_SYMBOLS.forEach(sym => candidates.add(`${pref}${y}${sym}`));
        });
    });

    // 3. Nombre / apellidos + años + símbolos + pedacitos del RUC
    const tokens = titleCaseTokens(source?.name);
    tokens.forEach(t => {
        years.forEach(y => {
            SPECIAL_SYMBOLS.forEach(sym => candidates.add(`${t}${y}${sym}`));
        });
        if (first4) SPECIAL_SYMBOLS.forEach(sym => { if (sym) candidates.add(`${t}${first4}${sym}`); });
        if (last4) SPECIAL_SYMBOLS.forEach(sym => { if (sym) candidates.add(`${t}${last4}${sym}`); });
    });

    return Array.from(candidates);
}

/** Las sugerencias que se muestran como chips: sólo las más probables. */
export function backupPasswordSuggestions(source: BackupPasswordSource, rucOrCedula?: string, now: Date = new Date()): string[] {
    return buildBackupPasswordCandidates(source, rucOrCedula, now).slice(0, 12);
}
