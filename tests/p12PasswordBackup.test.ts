import { describe, it, expect } from 'vitest';
import {
  buildBackupPasswordCandidates,
  backupPasswordSuggestions,
  candidateYears,
  titleCaseTokens,
} from '../utils/p12PasswordBackup';

// 17-dic-2026: respaldo de claves .p12 SOLO como segunda opción (la manual manda).
describe('Respaldo de contraseñas .p12', () => {
  it('los años salen del reloj, no de una lista vieja', () => {
    expect(candidateYears(new Date(2026, 11, 17))).toContain('2026');
    expect(candidateYears(new Date(2027, 2, 1))).toContain('2027');
  });

  it('TitleCase limpia el nombre del archivo cert-…', () => {
    expect(titleCaseTokens('CORDOVA RAMIREZ ROBERTO SANTIAGO')).toEqual([
      'Cordova', 'Ramirez', 'Roberto', 'Santiago',
    ]);
  });

  it('las claves guardadas del cliente van primero', () => {
    const cands = buildBackupPasswordCandidates(
      { ruc: '0701234567001', sriPassword: 'MiClaveSRI', electronicSignaturePassword: 'MiFirma88#' },
      '0701234567001',
      new Date(2026, 11, 17),
    );
    expect(cands[0]).toBe('MiClaveSRI');
    expect(cands[1]).toBe('MiFirma88#');
  });

  it('incluye cédula, RUC y nombre + año + símbolo', () => {
    const cands = buildBackupPasswordCandidates(
      { ruc: '0701234567001', name: 'Perez Juan' },
      '0701234567001',
      new Date(2026, 11, 17),
    );
    expect(cands).toContain('0701234567001');
    expect(cands).toContain('0701234567');
    expect(cands).toContain('Perez2026');
    expect(cands).toContain('Juan2026#');
  });

  it('las sugerencias para los chips son como mucho 12 y nunca vacías', () => {
    const s = backupPasswordSuggestions({ ruc: '0701234567001' }, undefined, new Date(2026, 11, 17));
    expect(s.length).toBeGreaterThan(0);
    expect(s.length).toBeLessThanOrEqual(12);
  });

  it('sin datos NO lanza: sigue devolviendo los patrones genéricos', () => {
    const cands = buildBackupPasswordCandidates(null, undefined, new Date(2026, 11, 17));
    expect(cands).toContain('Sri.2026');
    expect(cands.length).toBeGreaterThan(10);
  });
});
