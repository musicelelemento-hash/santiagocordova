import fs from 'fs';
import path from 'path';

export interface MensajeMemoria {
  rol: 'user' | 'model';
  texto: string;
  ts: number;
}

interface EstadoMemoria {
  chats: Record<string, MensajeMemoria[]>;
  silenciadosHasta: Record<string, number>;
}

const ARCHIVO_MEMORIA = path.resolve(__dirname, '../memoria_chats.json');
const MAX_MENSAJES_POR_CHAT = 10;

let estado: EstadoMemoria = { chats: {}, silenciadosHasta: {} };

function cargar(): void {
  try {
    if (fs.existsSync(ARCHIVO_MEMORIA)) {
      const raw = JSON.parse(fs.readFileSync(ARCHIVO_MEMORIA, 'utf8'));
      if (raw && typeof raw === 'object') {
        estado = {
          chats: raw.chats && typeof raw.chats === 'object' ? raw.chats : {},
          silenciadosHasta:
            raw.silenciadosHasta && typeof raw.silenciadosHasta === 'object'
              ? raw.silenciadosHasta
              : {},
        };
      }
    }
  } catch {
    estado = { chats: {}, silenciadosHasta: {} };
  }
}

function guardar(): void {
  try {
    fs.writeFileSync(ARCHIVO_MEMORIA, JSON.stringify(estado, null, 2), 'utf8');
  } catch {
    // Sin disco escribible: sigue funcionando en memoria
  }
}

cargar();

export function obtenerHistorial(jid: string): MensajeMemoria[] {
  return Array.isArray(estado.chats[jid]) ? estado.chats[jid] : [];
}

export function agregarAMemoria(jid: string, rol: 'user' | 'model', texto: string): void {
  const limpio = String(texto || '').trim();
  if (!limpio) return;
  const lista = obtenerHistorial(jid).slice(-(MAX_MENSAJES_POR_CHAT - 1));
  lista.push({ rol, texto: limpio.slice(0, 1000), ts: Date.now() });
  estado.chats[jid] = lista;
  guardar();
}

/**
 * Silencia el bot en un chat (por ejemplo cuando Santiago responde manualmente
 * desde su celular, o cuando se detecta una conversación personal).
 *
 * OJO con el número: antes el llamador usaba 120 minutos y, como este registro
 * se guarda en disco, un cliente podía quedar sin atención por horas después de
 * que Santiago le contestara una vez. Hoy la pausa por respuesta manual es de
 * 1 minuto; el silencio largo es sólo para `!bot off` explícito.
 */
export function silenciarChat(jid: string, minutos = 5): void {
  estado.silenciadosHasta[jid] = Date.now() + minutos * 60_000;
  guardar();
}

export function reactivarChat(jid: string): void {
  delete estado.silenciadosHasta[jid];
  guardar();
}

export function estaSilenciado(jid: string): boolean {
  const hasta = estado.silenciadosHasta[jid] || 0;
  if (!hasta) return false;
  if (Date.now() > hasta) {
    delete estado.silenciadosHasta[jid];
    guardar();
    return false;
  }
  return true;
}

/** Hasta cuándo está en silencio el bot en este chat (0 = sin silencio). */
export function silencioHasta(jid: string): number {
  const hasta = estado.silenciadosHasta[jid] || 0;
  return hasta > Date.now() ? hasta : 0;
}
