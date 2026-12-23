import { describe, it, expect, vi } from 'vitest';

vi.mock('../services/supabase', () => ({ supabase: { from: () => ({ select: () => ({}) }) } }));

import { claveAviso, estaAvisadoEnNotificaciones, avisosCargados, refrescarAvisosNotificados } from '../services/avisosNotificados';

describe('avisosNotificados (fuente única «avisado» = notifications)', () => {
  it('claveAviso normaliza RUC y quita sufijos del período', () => {
    expect(claveAviso('0701234567001', '2026-11:ICE')).toBe('0701234567001|2026-11');
    expect(claveAviso('0701234567', ' 2026-09 ')).toBe('0701234567|2026-09');
    expect(claveAviso('', '2026-09')).toBe('|2026-09');
  });

  it('sin cargar (o sin red) devuelve false y no rompe', async () => {
    await refrescarAvisosNotificados(true); // el mock no tiene .eq encadenado → cae en catch
    expect(avisosCargados()).toBe(true);
    expect(estaAvisadoEnNotificaciones('0701234567001', '2026-11')).toBe(false);
  });

  it('ruc/período vacíos → false', () => {
    expect(estaAvisadoEnNotificaciones('', '2026-11')).toBe(false);
    expect(estaAvisadoEnNotificaciones('0701234567001', '')).toBe(false);
  });
});
