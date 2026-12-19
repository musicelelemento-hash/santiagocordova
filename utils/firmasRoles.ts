/**
 * Categoría de rol de una firma .p12 dentro del menú «Firmas Electrónicas».
 *
 * Tres grupos, para no confundir los clientes que llevamos contabilidad con las
 * firmas externas (18-dic-2026, pedido del usuario):
 *   - `cliente`      → cliente nuestro que declara (IVA/Renta): su firma vive
 *                      en la Bóveda y NO es externa.
 *   - `externo_ruc`  → firma de un externo (otro contador, facturador, venta
 *                      suelta) pero con RUC válido → se puede emitir con ella.
 *   - `externo_sin_ruc` → externa sin RUC válido: sólo custodia, no factura.
 *
 * Regla dura (la que pidió el usuario): un externo NUNCA debe aparecer en la
 * lista de declaraciones. `cliente` exige `requiresDeclarations !== false` y
 * `clientType !== 'solo_plan'` — la misma condición que `complianceEngine`
 * usa para excluirlo del calendario tributario.
 */

export type RolFirma = 'cliente' | 'externo_ruc' | 'externo_sin_ruc';

export interface FirmaRolInput {
    ruc?: string;
    requiresDeclarations?: boolean;
    clientType?: 'completo' | 'solo_plan';
    isDeleted?: boolean;
    isActive?: boolean;
}

/** ¿El RUC es tributario válido? (13 dígitos terminando en 001-999). Aprox. estructural. */
export function rucValidoBasico(ruc?: string): boolean {
    const limpio = (ruc || '').replace(/\D/g, '');
    return limpio.length === 13 && !limpio.endsWith('000');
}

/**
 * Decide el rol de una firma.
 * @param firma  campos del cliente (.p12 guardado en un cliente nuestro)
 * @param esClienteActivo  true si está en el directorio activo (no borrado)
 */
export function rolDeFirma(firma: FirmaRolInput, esClienteActivo = true): RolFirma {
    if (firma.isDeleted) return 'externo_sin_ruc';
    const declara = firma.requiresDeclarations !== false && firma.clientType !== 'solo_plan';
    if (esClienteActivo && declara) return 'cliente';
    return rucValidoBasico(firma.ruc) ? 'externo_ruc' : 'externo_sin_ruc';
}

/** Rol de una firma guardada en la bóveda de respaldos (sin cliente en el directorio). */
export function rolDeRespaldo(item: { ruc?: string }): RolFirma {
    return rucValidoBasico(item.ruc) ? 'externo_ruc' : 'externo_sin_ruc';
}

const soloDigitos = (s?: string) => (s || '').replace(/\D/g, '');
const normNombre = (s?: string) =>
    (s || '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * 19-dic-2026 · ¿Esta firma corresponde a un cliente del menú «Clientes»?
 * (pedido del usuario: las firmas cuyo nombre/RUC NO estén en Clientes se
 * marcan como EXTERNAS). Se compara:
 *   1) por RUC (los 13 dígitos; o los 10 de cédula al inicio);
 *   2) por nombre normalizado (sin tildes/puntos) si no hay RUC.
 * Devuelve el cliente que coincide (o undefined).
 */
export function clienteDelDirectorio<T extends { ruc?: string; name?: string }>(
    firma: { ruc?: string; titular?: string; name?: string },
    clientes: T[],
): T | undefined {
    const rucF = soloDigitos(firma.ruc);
    if (rucF.length >= 10) {
        const porRuc = clientes.find(c => {
            const r = soloDigitos(c.ruc);
            return r.length >= 10 && (r === rucF || r.slice(0, 10) === rucF.slice(0, 10));
        });
        if (porRuc) return porRuc;
    }
    const nombreF = normNombre(firma.titular || firma.name);
    if (nombreF.length >= 5) {
        return clientes.find(c => normNombre(c.name) === nombreF);
    }
    return undefined;
}

/** Rol de una firma considerando el directorio: si está en Clientes y declara → cliente; si no → externa. */
export function rolDeFirmaEnDirectorio(
    firma: { ruc?: string; titular?: string; name?: string },
    clientes: Array<{ ruc?: string; name?: string; requiresDeclarations?: boolean; clientType?: string; isDeleted?: boolean; isActive?: boolean }>,
): RolFirma {
    const c = clienteDelDirectorio(firma, clientes.filter(x => !x.isDeleted && x.isActive));
    if (c) {
        const declara = c.requiresDeclarations !== false && c.clientType !== 'solo_plan';
        if (declara) return 'cliente';
    }
    return rucValidoBasico(firma.ruc) ? 'externo_ruc' : 'externo_sin_ruc';
}

/**
 * Orden por vigencia: primero la que vence antes (más urgente), y al final las
 * que no tienen fecha. Devuelve un comparador estable para `Array.sort`.
 */
export function compararPorVigencia(a: { expiration?: string }, b: { expiration?: string }): number {
    const ta = a.expiration ? new Date(a.expiration).getTime() : Number.POSITIVE_INFINITY;
    const tb = b.expiration ? new Date(b.expiration).getTime() : Number.POSITIVE_INFINITY;
    if (ta === tb) return 0;
    return ta - tb;
}

/**
 * Días que faltan para vencer (negativo = caducada). `null` si no hay fecha.
 *
 * 19-dic-2026: cálculo por FECHA DE CALENDARIO, sin depender de la zona horaria.
 * Antes `new Date('2026-12-25')` se parseaba en UTC (18:00 del 24 en Ecuador) y
 * daba 6 días en Ecuador pero 7 en UTC (Vercel) → el test fallaba en el build.
 * Ahora se toma la parte `YYYY-MM-DD` literal y se compara en UTC.
 */
export function diasParaVencer(expiration?: string, ahora: Date = new Date()): number | null {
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
