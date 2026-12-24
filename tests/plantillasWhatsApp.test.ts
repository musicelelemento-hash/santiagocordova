import { describe, it, expect, vi } from 'vitest';

vi.mock('../services/supabase', () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) },
}));

import {
  aplicarPlaceholders,
  cargarPlantilla,
  cuerpoDeclaracionConPlantilla,
  PLANTILLA_DECLARACION_DEFAULT,
  PLANTILLA_ADICIONAL_DEFAULT,
} from '../services/plantillasWhatsApp';

describe('plantillasWhatsApp (plantillas A/B en un solo lugar)', () => {
  it('aplicarPlaceholders reemplaza los 4 marcadores (insensible a mayúsculas)', () => {
    const out = aplicarPlaceholders('Hola {nombre}, {PERIODO}: {obligaciones} {honorarios}', {
      nombre: 'Ana', periodo: 'octubre 2026', obligaciones: 'IVA', honorarios: '$20.00',
    });
    expect(out).toBe('Hola Ana, octubre 2026: IVA $20.00');
  });

  it('aplicarPlaceholders deja intacto lo que no es marcador y vacía lo que falta', () => {
    expect(aplicarPlaceholders('Buen día {nombre}, {otro}', { nombre: 'Ana' })).toBe('Buen día Ana, {otro}');
    expect(aplicarPlaceholders('Hola {nombre}.', {})).toBe('Hola .');
  });

  it('la plantilla A y la B son textos distintos y cierran con SC Tributario', () => {
    expect(PLANTILLA_DECLARACION_DEFAULT).toContain('{nombre}');
    expect(PLANTILLA_ADICIONAL_DEFAULT).toContain('{obligaciones}');
    expect(PLANTILLA_DECLARACION_DEFAULT).not.toBe(PLANTILLA_ADICIONAL_DEFAULT);
    expect(PLANTILLA_DECLARACION_DEFAULT).toContain('SC Tributario');
  });

  it('cargarPlantilla cae al default si no hay doc en la nube', async () => {
    const t = await cargarPlantilla('declaracion');
    expect(t).toBe(PLANTILLA_DECLARACION_DEFAULT);
  });

  it('cuerpoDeclaracionConPlantilla arma y usa el respaldo si la plantilla está vacía', () => {
    const armado = cuerpoDeclaracionConPlantilla(PLANTILLA_DECLARACION_DEFAULT, { nombre: 'Ana', periodo: 'octubre 2026' }, 'x');
    expect(armado).toContain('Ana');
    expect(armado).toContain('octubre 2026');
    expect(cuerpoDeclaracionConPlantilla('', {}, 'respaldo')).toBe('respaldo');
  });
});
