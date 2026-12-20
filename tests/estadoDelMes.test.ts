import { describe, it, expect } from 'vitest';
import { estadoDelMes, ESTADO_MES_INFO } from '../services/complianceEngine';
import { TaxRegime } from '../types/client';
import { DeclarationStatus } from '../types';

// 20-dic-2026: estado ÚNICO del mes: pendiente → declarado → con PDF → avisado → pagado.
const baseClient = (extra: any = {}) => ({
  id: 'c1', ruc: '0701234567001', name: 'TEST', regime: TaxRegime.General,
  isActive: true, isDeleted: false, declarations: [],
  taxProfile: { ivaFrequency: 'Mensual', requiresAnnualRenta: true },
  ...extra,
});

describe('estadoDelMes (estado único del período)', () => {
  it('sin declaración → pendiente', () => {
    const r = estadoDelMes(baseClient() as any, '2026-11');
    expect(r.estado).toBe('pendiente');
    expect(r.declarado).toBe(false);
  });

  it('declarada sin PDF → declarado_sin_pdf', () => {
    const c = baseClient({ declarations: [{ period: '2026-11', type: 'IVA', status: DeclarationStatus.Enviada, updatedAt: '2026-12-01' }] });
    expect(estadoDelMes(c as any, '2026-11').estado).toBe('declarado_sin_pdf');
  });

  it('declarada con PDF sin avisar → con_pdf', () => {
    const c = baseClient({ declarations: [{ period: '2026-11', type: 'IVA', status: DeclarationStatus.Enviada, updatedAt: '2026-12-01', proof_file: { url: 'https://x/a.pdf' } }] });
    expect(estadoDelMes(c as any, '2026-11').estado).toBe('con_pdf');
  });

  it('avisada sin pagar → avisado', () => {
    const c = baseClient({ declarations: [{ period: '2026-11', type: 'IVA', status: DeclarationStatus.Enviada, updatedAt: '2026-12-01', proof_file: { url: 'https://x/a.pdf' }, isNotifiedWhatsApp: true }] });
    expect(estadoDelMes(c as any, '2026-11').estado).toBe('avisado');
  });

  it('avisada y pagada → pagado (completo)', () => {
    const c = baseClient({ declarations: [{ period: '2026-11', type: 'IVA', status: DeclarationStatus.Pagada, is_paid: true, updatedAt: '2026-12-01', proof_file: { url: 'https://x/a.pdf' }, isNotifiedWhatsApp: true }] });
    expect(estadoDelMes(c as any, '2026-11').estado).toBe('pagado');
  });

  it('Popular sin obligación de IVA en un mes → sin_obligacion', () => {
    const c = baseClient({ regime: TaxRegime.RimpeNegocioPopular, taxProfile: { ivaFrequency: 'Ninguno', requiresAnnualRenta: true } });
    expect(estadoDelMes(c as any, '2026-11').estado).toBe('sin_obligacion');
  });

  it('semestral no tiene obligación en un mes normal, sí en S1', () => {
    const c = baseClient({ regime: TaxRegime.RimpeEmprendedor, taxProfile: { ivaFrequency: 'Semestral', requiresAnnualRenta: true } });
    expect(estadoDelMes(c as any, '2026-11').estado).toBe('sin_obligacion');
    expect(estadoDelMes(c as any, '2026-S1').estado).toBe('pendiente');
  });

  it('cada estado tiene etiqueta y color', () => {
    expect(ESTADO_MES_INFO.pagado.label).toContain('Completo');
    expect(ESTADO_MES_INFO.pendiente.color).toBe('red');
  });
});
