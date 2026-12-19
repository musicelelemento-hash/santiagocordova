import { describe, it, expect } from 'vitest';
import { rolDeFirma, rolDeRespaldo, compararPorVigencia, diasParaVencer, rucValidoBasico, clienteDelDirectorio, rolDeFirmaEnDirectorio } from '../utils/firmasRoles';

// 18-dic-2026: los externos no deben confundirse con clientes que declaramos.
describe('Rol de firma (.p12)', () => {
  it('cliente activo que declara → cliente', () => {
    expect(rolDeFirma({ ruc: '0701234567001', requiresDeclarations: true, clientType: 'completo' })).toBe('cliente');
  });

  it('solo_plan / sin declaraciones NO es cliente', () => {
    expect(rolDeFirma({ ruc: '0701234567001', requiresDeclarations: false })).toBe('externo_ruc');
    expect(rolDeFirma({ ruc: '0701234567001', clientType: 'solo_plan' })).toBe('externo_ruc');
  });

  it('externo con RUC válido vs sin RUC válido', () => {
    expect(rolDeRespaldo({ ruc: '0701234567001' })).toBe('externo_ruc');
    expect(rolDeRespaldo({ ruc: '123' })).toBe('externo_sin_ruc');
    expect(rolDeRespaldo({})).toBe('externo_sin_ruc');
  });

  it('un externo (no activo en el directorio) nunca es cliente', () => {
    expect(rolDeFirma({ ruc: '0701234567001', requiresDeclarations: true }, false)).toBe('externo_ruc');
  });

  it('RUC básico: 13 dígitos y no termina en 000', () => {
    expect(rucValidoBasico('0701234567001')).toBe(true);
    expect(rucValidoBasico('0701234567000')).toBe(false);
    expect(rucValidoBasico('123')).toBe(false);
  });

  it('ordena por vigencia: primero la que vence antes y las sin fecha al final', () => {
    const items = [
      { id: 'sin', expiration: undefined },
      { id: 'tarde', expiration: '2027-06-01' },
      { id: 'pronto', expiration: '2026-12-20' },
    ];
    const ordenados = [...items].sort(compararPorVigencia).map(i => i.id);
    expect(ordenados).toEqual(['pronto', 'tarde', 'sin']);
  });

  it('días para vencer: negativos si caducó, null si no hay fecha', () => {
    const hoy = new Date(2026, 11, 18);
    // 18-dic → 25-dic = 7 días de calendario (comparación en UTC, sin depender
    // de la zona horaria: da lo mismo en Ecuador que en Vercel).
    expect(diasParaVencer('2026-12-25', hoy)).toBe(7);
    expect(diasParaVencer('2026-12-10', hoy)).toBeLessThan(0);
    expect(diasParaVencer(undefined, hoy)).toBeNull();
  });

  it('clienteDelDirectorio: coincide por RUC o por nombre; si no está → undefined (externa)', () => {
    const clientes = [
      { ruc: '0701234567001', name: 'PÉREZ JUAN', requiresDeclarations: true, clientType: 'completo', isActive: true },
      { ruc: '0709999999001', name: 'GARCÍA ANA', requiresDeclarations: false, clientType: 'solo_plan', isActive: true },
    ];
    expect(clienteDelDirectorio({ ruc: '0701234567001' }, clientes)?.name).toBe('PÉREZ JUAN');
    expect(clienteDelDirectorio({ titular: 'Perez Juan' }, clientes)?.name).toBe('PÉREZ JUAN');
    expect(clienteDelDirectorio({ ruc: '0102030405001', titular: 'RAUL RUBIO' }, clientes)).toBeUndefined();
  });

  it('rolDeFirmaEnDirectorio: si no está en Clientes o no declara → externa', () => {
    const clientes = [
      { ruc: '0701234567001', name: 'PÉREZ JUAN', requiresDeclarations: true, clientType: 'completo', isActive: true },
      { ruc: '0709999999001', name: 'GARCÍA ANA', requiresDeclarations: false, clientType: 'solo_plan', isActive: true },
    ];
    expect(rolDeFirmaEnDirectorio({ ruc: '0701234567001', titular: 'PÉREZ JUAN' }, clientes)).toBe('cliente');
    expect(rolDeFirmaEnDirectorio({ ruc: '0709999999001', titular: 'GARCÍA ANA' }, clientes)).toBe('externo_ruc');
    expect(rolDeFirmaEnDirectorio({ ruc: '0102030405001', titular: 'RAUL RUBIO' }, clientes)).toBe('externo_ruc');
    expect(rolDeFirmaEnDirectorio({ titular: 'SIN RUC' }, clientes)).toBe('externo_sin_ruc');
  });
});
