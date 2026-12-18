import { describe, it, expect } from 'vitest';
import {
  diasHastaVencer,
  estadoDeFirma,
  clientesDeclarantesSinFirmaActiva,
  tocaAviso,
  mensajeRenovacion,
  etiquetaOrigen,
} from '../utils/firmasControl';

const HOY = new Date(2026, 11, 18); // 18-dic-2026

describe('Control de firmas: estado y sin-firma', () => {
  it('sin archivo = sin_firma', () => {
    expect(estadoDeFirma({ name: 'A' }, HOY)).toBe('sin_firma');
  });

  it('con archivo: activa / por_vencer / vencida', () => {
    expect(estadoDeFirma({ signatureFile: {}, signatureExpirationDate: '2027-06-01' }, HOY)).toBe('activa');
    expect(estadoDeFirma({ signatureFile: {}, signatureExpirationDate: '2026-12-25' }, HOY)).toBe('por_vencer');
    expect(estadoDeFirma({ signatureFile: {}, signatureExpirationDate: '2026-12-01' }, HOY)).toBe('vencida');
  });

  it('sin fecha de caducidad cuenta como activa', () => {
    expect(estadoDeFirma({ signatureFile: {} }, HOY)).toBe('activa');
  });

  it('clientes declarantes sin firma activa: excluye solo_plan y sin declaraciones', () => {
    const clientes = [
      { ruc: '1', name: 'Sin firma', requiresDeclarations: true },
      { ruc: '2', name: 'Vencida', requiresDeclarations: true, signatureFile: {}, signatureExpirationDate: '2026-12-01' },
      { ruc: '3', name: 'Activa', requiresDeclarations: true, signatureFile: {}, signatureExpirationDate: '2027-06-01' },
      { ruc: '4', name: 'Solo plan', clientType: 'solo_plan' as const, requiresDeclarations: false },
      { ruc: '5', name: 'No declara', requiresDeclarations: false },
    ];
    const resultado = clientesDeclarantesSinFirmaActiva(clientes, HOY).map(c => c.name);
    expect(resultado).toEqual(['Sin firma', 'Vencida']);
  });
});

describe('Avisos de renovación', () => {
  it('toca aviso cuando vence dentro del umbral', () => {
    expect(tocaAviso('2026-12-30', null, 30, HOY)).toBe(true);
    expect(tocaAviso('2027-06-01', null, 30, HOY)).toBe(false);
  });

  it('ya vencida también toca aviso', () => {
    expect(tocaAviso('2026-12-01', null, 30, HOY)).toBe(true);
  });

  it('no re-avisa si se avisó hace menos de 7 días', () => {
    expect(tocaAviso('2026-12-25', new Date(2026, 11, 15).toISOString(), 30, HOY)).toBe(false);
    expect(tocaAviso('2026-12-25', new Date(2026, 11, 1).toISOString(), 30, HOY)).toBe(true);
  });

  it('mensaje de renovación incluye nombre y fecha', () => {
    const m = mensajeRenovacion('Ana Pérez', '25 dic 2026');
    expect(m).toContain('Ana Pérez');
    expect(m).toContain('25 dic 2026');
  });

  it('etiquetas de origen legibles', () => {
    expect(etiquetaOrigen('nosotros')).toContain('nosotros');
    expect(etiquetaOrigen('propia')).toContain('tenía');
    expect(etiquetaOrigen(undefined)).toContain('desconocido');
  });

  it('diasHastaVencer funciona con fechas (días de calendario, sin depender de la zona horaria)', () => {
    // 18-dic → 25-dic = 7 días de calendario, igual en Ecuador (UTC-5) que en UTC.
    expect(diasHastaVencer('2026-12-25', HOY)).toBe(7);
    expect(diasHastaVencer(undefined, HOY)).toBeNull();
  });
});
