import { describe, it, expect } from 'vitest';
import { TaxRegime } from '../types/client';
import {
  regimenDelCliente, etiquetaRegimenCorta, etiquetaRegimenLarga,
  tieneIva, frecuenciaIva, debePasarAEmprendedor, REGIMENES,
  obligacionesSegunRegimen, resumenObligaciones, esCompania,
  ventasAnualesEstimadas, avisoPopularSupera20k,
} from '../utils/regimenes';

describe('Clasificación de regímenes (3 regímenes)', () => {
  it('detecta los tres regímenes del enum', () => {
    expect(regimenDelCliente({ regime: TaxRegime.RimpeNegocioPopular }).key).toBe('popular');
    expect(regimenDelCliente({ regime: TaxRegime.RimpeEmprendedor }).key).toBe('emprendedor');
    expect(regimenDelCliente({ regime: TaxRegime.General }).key).toBe('general');
  });

  it('tolerante a datos viejos (texto con POPULAR/EMPRENDEDOR, RIMPE a secas, vacío)', () => {
    expect(regimenDelCliente({ regime: 'RIMPE - NEGOCIO POPULAR' }).key).toBe('popular');
    expect(regimenDelCliente({ regime: 'RIMPE - EMPRENDEDOR' }).key).toBe('emprendedor');
    expect(regimenDelCliente({ regime: 'RIMPE' }).key).toBe('emprendedor');
    expect(regimenDelCliente({ regime: '' }).key).toBe('general');
    expect(regimenDelCliente(null).key).toBe('general');
  });

  it('etiquetas cortas y largas', () => {
    expect(etiquetaRegimenCorta(TaxRegime.RimpeNegocioPopular)).toBe('Popular');
    expect(etiquetaRegimenLarga(TaxRegime.RimpeNegocioPopular)).toBe('RIMPE Negocio Popular');
    expect(etiquetaRegimenCorta(TaxRegime.RimpeEmprendedor)).toBe('Emprendedor');
    expect(etiquetaRegimenCorta(TaxRegime.General)).toBe('General');
  });

  it('IVA: Popular no declara IVA; Emprendedor semestral; General mensual', () => {
    expect(tieneIva({ regime: TaxRegime.RimpeNegocioPopular })).toBe(false);
    expect(tieneIva({ regime: TaxRegime.RimpeEmprendedor })).toBe(true);
    expect(frecuenciaIva({ regime: TaxRegime.RimpeEmprendedor })).toBe('Semestral');
    expect(frecuenciaIva({ regime: TaxRegime.General })).toBe('Mensual');
    expect(frecuenciaIva({ regime: TaxRegime.RimpeNegocioPopular })).toBe('Ninguno');
  });

  it('respeta taxProfile.ivaFrequency si está definido', () => {
    expect(frecuenciaIva({ regime: TaxRegime.General, taxProfile: { ivaFrequency: 'Semestral' } })).toBe('Semestral');
    expect(tieneIva({ regime: TaxRegime.General, taxProfile: { ivaFrequency: 'Ninguno' } })).toBe(false);
  });

  it('tope de USD 20.000 en Negocio Popular → debería pasar a Emprendedor', () => {
    expect(debePasarAEmprendedor({ regime: TaxRegime.RimpeNegocioPopular }, 25000)).toBe(true);
    expect(debePasarAEmprendedor({ regime: TaxRegime.RimpeNegocioPopular }, 18000)).toBe(false);
    expect(debePasarAEmprendedor({ regime: TaxRegime.RimpeEmprendedor }, 25000)).toBe(false);
  });

  it('cada régimen define su color y descripción', () => {
    expect(REGIMENES.popular.color).toBeTruthy();
    expect(REGIMENES.emprendedor.renta).toBe(true);
    expect(REGIMENES.general.descripcion).toContain('IVA');
  });
});

describe('Obligaciones según régimen (20-dic-2026)', () => {
  it('Negocio Popular: solo Renta anual (no declara IVA)', () => {
    const obs = obligacionesSegunRegimen({ regime: TaxRegime.RimpeNegocioPopular, requiresDeclarations: true });
    expect(obs.map(o => o.key)).toEqual(['RENTA']);
    expect(resumenObligaciones({ regime: TaxRegime.RimpeNegocioPopular })).toContain('Renta anual');
  });

  it('Emprendedor: IVA semestral + Renta anual', () => {
    const obs = obligacionesSegunRegimen({ regime: TaxRegime.RimpeEmprendedor, requiresDeclarations: true });
    expect(obs.map(o => o.key)).toEqual(['IVA_SEMESTRAL', 'RENTA']);
  });

  it('General: IVA mensual + Renta; con ivaFrequency semestral cambia', () => {
    expect(obligacionesSegunRegimen({ regime: TaxRegime.General, requiresDeclarations: true }).map(o => o.key)).toEqual(['IVA_MENSUAL', 'RENTA']);
    expect(obligacionesSegunRegimen({ regime: TaxRegime.General, requiresDeclarations: true, taxProfile: { ivaFrequency: 'Semestral' } }).map(o => o.key)).toEqual(['IVA_SEMESTRAL', 'RENTA']);
  });

  it('cliente solo_plan / sin declaraciones no lleva IVA ni Renta', () => {
    expect(obligacionesSegunRegimen({ regime: TaxRegime.General, clientType: 'solo_plan' })).toEqual([]);
    expect(obligacionesSegunRegimen({ regime: TaxRegime.General, requiresDeclarations: false })).toEqual([]);
  });

  it('extras: ICE, PVP, gastos, devolución y compañía', () => {
    const obs = obligacionesSegunRegimen({
      regime: TaxRegime.General, requiresDeclarations: true,
      taxProfile: { requiresIce: true, requiresAnexoPvp: true, requiresAnexosGastos: true, hasActiveDevolucionIva: true },
      ruc: '0790123456001',
    });
    const keys = obs.map(o => o.key);
    expect(keys).toContain('ICE'); expect(keys).toContain('ANEXO_ICE');
    expect(keys).toContain('ANEXO_PVP'); expect(keys).toContain('ANEXO_GASTOS');
    expect(keys).toContain('DEVOLUCION_IVA'); expect(keys).toContain('ATS'); expect(keys).toContain('SCVS'); expect(keys).toContain('EEFF');
  });

  it('esCompania por RUC (3.ª cifra 9) o por company', () => {
    expect(esCompania({ ruc: '0790123456001' })).toBe(true);
    expect(esCompania({ ruc: '0701234567001' })).toBe(false);
    expect(esCompania({ company: {} })).toBe(true);
  });

  it('ventasAnualesEstimadas suma ventas15+ventas0 de las declaraciones IVA del año', () => {
    const c = {
      regime: TaxRegime.RimpeNegocioPopular,
      declarations: [
        { period: '2026-03', type: 'IVA', proof_file: { metadata: { ventas15: 8000, ventas0: 0 } } },
        { period: '2026-04', type: 'IVA', proof_file: { metadata: { ventas15: 9000, ventas0: 500 } } },
        { period: '2025-12', type: 'IVA', proof_file: { metadata: { ventas15: 99999 } } },
      ],
    };
    expect(ventasAnualesEstimadas(c, 2026)).toBe(17500);
  });

  it('avisoPopularSupera20k avisa solo si Popular y ventas > 20000', () => {
    const pop = { regime: TaxRegime.RimpeNegocioPopular, declarations: [{ period: '2026-03', type: 'IVA', proof_file: { metadata: { ventas15: 25000, ventas0: 0 } } }] };
    const empr = { regime: TaxRegime.RimpeEmprendedor, declarations: [{ period: '2026-03', type: 'IVA', proof_file: { metadata: { ventas15: 25000, ventas0: 0 } } }] };
    expect(avisoPopularSupera20k(pop, 2026).supera).toBe(true);
    expect(avisoPopularSupera20k(empr, 2026).supera).toBe(false);
  });
});
