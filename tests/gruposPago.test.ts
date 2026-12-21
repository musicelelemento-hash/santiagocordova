import { describe, it, expect, vi } from 'vitest';
vi.mock('../services/db', () => ({ db: { get: async () => undefined, set: async () => {}, getLocal: async () => undefined, setLocal: async () => {} } }));
vi.mock('../services/complianceEngine', () => ({
  estadoAlCobrar: (d: any) => (d?.proof_file || d?.status === 'Enviada' || d?.status === 'Pagada') ? 'Pagada' : (d?.status || 'Pendiente'),
}));
import { sugerirGruposPorTelefono, grupoDeCliente, marcarPagoDeGrupo } from '../services/gruposPago';

const clientes: any[] = [
  { id: 'a', ruc: '0703459495001', name: 'ENCALADA LOJA SEGUNDO', isActive: true, isDeleted: false, phones: ['0997688374'], declarations: [] },
  { id: 'b', ruc: '0750103442001', name: 'ENCALADA BAUTISTA JOEL', isActive: true, isDeleted: false, phones: ['0997688374'], declarations: [] },
  { id: 'c', ruc: '0703371740001', name: 'BAUTISTA BUSTOS ANA', isActive: true, isDeleted: false, phones: ['0997688374'], declarations: [] },
  { id: 'd', ruc: '0701234567001', name: 'SOLO', isActive: true, isDeleted: false, phones: ['0987407644'], declarations: [] },
];

describe('Grupos de pago (20-dic-2026)', () => {
  it('sugiere grupos por teléfono compartido (Encalada = 3)', () => {
    const s = sugerirGruposPorTelefono(clientes);
    const encalada = s.find(g => g.telefono === '0997688374');
    expect(encalada?.miembros).toHaveLength(3);
    expect(s.some(g => g.telefono === '0987407644')).toBe(false);
  });

  it('grupoDeCliente encuentra al miembro', () => {
    const g = { id: 'enc', nombre: 'Familia Encalada', miembros: ['0703459495001', '0750103442001', '0703371740001'], activo: true };
    expect(grupoDeCliente([g], '0750103442001')?.nombre).toBe('Familia Encalada');
    expect(grupoDeCliente([g], '0701234567001')).toBeUndefined();
  });

  it('marcarPagoDeGrupo marca solo a los miembros y respeta estadoAlCobrar (cobrar no es declarar)', () => {
    const g = { id: 'enc', nombre: 'Familia Encalada', miembros: ['0703459495001', '0750103442001', '0703371740001'], activo: true };
    const res = marcarPagoDeGrupo(clientes, g, '2026-11', '2026-12-01T00:00:00.000Z');
    const a = res.find(c => c.ruc === '0703459495001') as any;
    expect(a.declarations[0].is_paid).toBe(true);
    expect(a.declarations[0].status).toBe('Pendiente');   // no estaba declarada → no sube a Pagada
    const solo = res.find(c => c.ruc === '0701234567001') as any;
    expect(solo.declarations).toHaveLength(0);            // el que no es miembro no se toca
  });
});
