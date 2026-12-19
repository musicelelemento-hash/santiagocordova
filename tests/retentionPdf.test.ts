import { describe, it, expect } from 'vitest';
import {
  puedePodarPdf,
  cicloCerrado,
  cicloCerradoOAntiguo,
  normalizarTipo,
  finDePeriodo,
  constanciaDe,
  POLITICA_DEFAULT,
} from '../utils/retentionPdf';

const HOY = new Date(2026, 11, 19); // 19-dic-2026

const pagada = { period: '2025-10', type: 'IVA', status: 'Pagada', is_paid: true, isNotifiedWhatsApp: true };

describe('Retención de PDFs de declaraciones', () => {
  it('clasifica el tipo de declaración', () => {
    expect(normalizarTipo({ type: 'IVA', period: '2025-10' })).toBe('mensual');
    expect(normalizarTipo({ type: 'SEMESTRAL', period: '2025-S1' })).toBe('semestral');
    expect(normalizarTipo({ type: 'RENTA', period: '2025' })).toBe('anual');
  });

  it('fin del periodo', () => {
    expect(finDePeriodo('2025-10')?.getMonth()).toBe(9);
    expect(finDePeriodo('2025-S2')?.getMonth()).toBe(11);
    expect(finDePeriodo('nada')).toBeNull();
  });

  it('el ciclo sólo se cierra si pagada y avisada', () => {
    expect(cicloCerrado({ ...pagada, proof_file: { content: 'x' } })).toBe(true);
    expect(cicloCerrado({ ...pagada, isNotifiedWhatsApp: false })).toBe(false);
    expect(cicloCerrado({ ...pagada, is_paid: false, status: 'Enviada' })).toBe(false);
  });

  it('no poda si no hay PDF o ya es URL', () => {
    expect(puedePodarPdf({ ...pagada }, HOY).podar).toBe(false);
    expect(puedePodarPdf({ ...pagada, proof_file: { url: 'https://x' } }, HOY).podar).toBe(false);
  });

  it('no poda mensual dentro de la ventana (año en curso / últimos 6 meses)', () => {
    const d = { ...pagada, period: '2026-08', proof_file: { content: 'base64...' } };
    expect(puedePodarPdf(d, HOY).podar).toBe(false);
  });

  it('poda mensual viejo (pagado y avisado)', () => {
    const d = { ...pagada, period: '2025-02', proof_file: { content: 'base64...' } };
    expect(puedePodarPdf(d, HOY).podar).toBe(true);
  });

  it('no poda semestral dentro de 3 años; sí después', () => {
    const dentro = { period: '2024-S1', type: 'SEMESTRAL', status: 'Pagada', is_paid: true, isNotifiedWhatsApp: true, proof_file: { content: 'x' } };
    const fuera = { ...dentro, period: '2023-S1' };
    expect(puedePodarPdf(dentro, HOY).podar).toBe(false);
    expect(puedePodarPdf(fuera, HOY).podar).toBe(true);
  });

  it('la constancia conserva el rastro aunque se borre el PDF', () => {
    const c = constanciaDe({ ...pagada, proof_file: { content: 'base64...', name: 'd.pdf', size: 90000 } });
    expect(c.content).toBeNull();
    expect(c.podado).toBe(true);
    expect((c.constancia as any).periodo).toBe('2025-10');
    expect((c.constancia as any).redescargable).toBe('SRI');
  });

  it('política desactivada no poda nada', () => {
    const d = { ...pagada, period: '2020-01', proof_file: { content: 'base64...' } };
    expect(puedePodarPdf(d, HOY, { ...POLITICA_DEFAULT, activa: false }).podar).toBe(false);
  });

  it('pagada pero SIN marca de aviso: se poda igual si es antigua (más de 12 meses)', () => {
    // En la base sólo 130 de 1223 pagadas tienen el flag; por eso se acepta
    // «pagada + periodo terminado hace > 12 meses» como ciclo cerrado.
    const reciente = { period: '2026-06', type: 'IVA', status: 'Pagada', is_paid: true, proof_file: { content: 'base64...' } };
    const vieja = { period: '2024-06', type: 'IVA', status: 'Pagada', is_paid: true, proof_file: { content: 'base64...' } };
    expect(cicloCerradoOAntiguo(reciente, HOY)).toBe(false);
    expect(cicloCerradoOAntiguo(vieja, HOY)).toBe(true);
  });

  it('no poda referencias __SPLIT__ (sólo el base64 directo)', () => {
    const split = { period: '2024-01', type: 'IVA', status: 'Pagada', is_paid: true, isNotifiedWhatsApp: true, proof_file: { content: '__SPLIT__:id' } };
    expect(puedePodarPdf(split, HOY).podar).toBe(false);
  });
});
