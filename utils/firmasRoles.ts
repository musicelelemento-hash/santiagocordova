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

/** Días que faltan para vencer (negativo = caducada). `null` si no hay fecha. */
export function diasParaVencer(expiration?: string, ahora: Date = new Date()): number | null {
    if (!expiration) return null;
    const exp = new Date(expiration);
    if (isNaN(exp.getTime())) return null;
    exp.setHours(0, 0, 0, 0);
    const hoy = new Date(ahora);
    hoy.setHours(0, 0, 0, 0);
    return Math.ceil((exp.getTime() - hoy.getTime()) / 86400000);
}
