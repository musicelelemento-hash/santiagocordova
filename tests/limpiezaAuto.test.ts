import { describe, it, expect, beforeEach, vi } from 'vitest';

// limpiezaAuto usa localStorage y los servicios; se prueba la parte pura (modo/ventana)
// con un localStorage falso.
const store: Record<string, string> = {};
(globalThis as any).localStorage = {
  getItem: (k: string) => (k in store ? store[k] : null),
  setItem: (k: string, v: string) => { store[k] = String(v); },
  removeItem: (k: string) => { delete store[k]; },
};

vi.mock('../services/retentionPdfService', () => ({
  simularLimpiezaPdf: vi.fn(async () => ({ clientesRevisados: 1, pdfsPodados: 2, bytesAhorrados: 1000, clientesActualizados: 1, errores: 0 })),
  aplicarLimpiezaPdf: vi.fn(async () => ({ clientesRevisados: 1, pdfsPodados: 2, bytesAhorrados: 1000, clientesActualizados: 1, errores: 0 })),
}));
vi.mock('../services/migracionPdfR2', () => ({
  simularMigracionPdfR2: vi.fn(async () => ({ clientesRevisados: 1, archivosMigrados: 0, bytesLiberados: 0, fallidos: 0, r2Disponible: true })),
  aplicarMigracionPdfR2: vi.fn(async () => ({ clientesRevisados: 1, archivosMigrados: 0, bytesLiberados: 0, fallidos: 0, r2Disponible: true })),
}));

import { leerModo, guardarModo, tocaRevisar, marcarRevisado, revisarLimpieza } from '../services/limpiezaAuto';

describe('Limpieza automática de PDFs', () => {
  beforeEach(() => { for (const k of Object.keys(store)) delete store[k]; });

  it('modo por defecto es avisar', () => {
    expect(leerModo()).toBe('avisar');
  });

  it('guarda y lee el modo', () => {
    guardarModo('auto');
    expect(leerModo()).toBe('auto');
    guardarModo('off');
    expect(leerModo()).toBe('off');
  });

  it('toca revisar si nunca se revisó o pasó la ventana de 24 h', () => {
    expect(tocaRevisar(1000)).toBe(true);
    marcarRevisado(1000);
    expect(tocaRevisar(1000 + 60_000)).toBe(false);
    expect(tocaRevisar(1000 + 25 * 60 * 60 * 1000)).toBe(true);
  });

  it('modo off no simula ni aplica', async () => {
    guardarModo('off');
    const r = await revisarLimpieza({ forzar: true });
    expect(r.hayTrabajo).toBe(false);
    expect(r.aplicado).toBe(false);
  });

  it('modo auto aplica cuando hay trabajo', async () => {
    guardarModo('auto');
    const r = await revisarLimpieza({ forzar: true });
    expect(r.hayTrabajo).toBe(true);
    expect(r.aplicado).toBe(true);
    expect(r.resultadoLimpieza?.pdfsPodados).toBe(2);
  });

  it('modo avisar detecta trabajo sin aplicar', async () => {
    guardarModo('avisar');
    const r = await revisarLimpieza({ forzar: true });
    expect(r.hayTrabajo).toBe(true);
    expect(r.aplicado).toBe(false);
  });
});
