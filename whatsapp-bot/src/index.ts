import fs from 'fs';
import http from 'http';
import path from 'path';
import dotenv from 'dotenv';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import { PDFDocument } from 'pdf-lib';
import {
  makeWASocket,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  WASocket,
} from '@whiskeysockets/baileys';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { formatearCatalogoParaPrompt } from './catalogo';
import {
  agregarAMemoria,
  estaSilenciado,
  obtenerHistorial,
  reactivarChat,
  silencioHasta,
  silenciarChat,
} from './memoria';

dotenv.config();
dotenv.config({ path: path.resolve(__dirname, '../../telegram-bot/.env') });

const SUPABASE_URL = String(process.env.SUPABASE_URL || '').trim();
const SUPABASE_KEY = String(
  process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_ANON_KEY || ''
).trim();
const GEMINI_API_KEY = String(process.env.GEMINI_API_KEY || '').trim();
const OPENROUTER_API_KEY = String(process.env.OPENROUTER_API_KEY || '').trim();
const OPENROUTER_MODEL = String(
  process.env.OPENROUTER_MODEL || 'openrouter/free'
).trim();
const R2_AUTH_KEY = String(process.env.R2_AUTH_KEY || '').trim();
const PORT = Number(process.env.PORT || 3901);

const PAUSA_ENTRE_ENVIOS_MS = 18_000;
const INTERVALO_COLA_MS = 30_000;
const COOLDOWN_IA_MS = 8_000;
const MODELOS_GEMINI = ['gemini-flash-latest', 'gemini-2.0-flash', 'gemini-2.5-flash-lite'];
const MODELOS_OPENROUTER = [
  OPENROUTER_MODEL,
  'openrouter/free',
  'meta-llama/llama-3.3-70b-instruct:free',
];

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('❌ Faltan SUPABASE_URL o SUPABASE_SERVICE_KEY en .env');
  process.exit(1);
}

// Todas las consultas a Supabase con tope de 12 s: sin esto, un «upstream
// request timeout» deja la app colgada esperando (y la pantalla de teléfonos
// parecía colgada/borrada). Si falla, cada flujo decide reintentar o encolar.
const fetchConTimeout: typeof fetch = (entrada, opciones) =>
  fetch(entrada, { ...(opciones || {}), signal: AbortSignal.timeout(12_000) } as RequestInit);
const supabase: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_KEY, {
  global: { fetch: fetchConTimeout },
});
const logger = pino({ level: process.env.BAILEYS_DEBUG === '1' ? 'debug' : 'silent' });
const ultimoReplyPorChat = new Map<string, number>();
const mensajesEnviadosPorBot = new Set<string>();
// id del mensaje -> a quién se le mandó y qué notificación es, para poder
// confirmar la ENTREGA (doble flechita) y dejarla anotada en la fila.
const etiquetasEnviadas = new Map<string, { destino: string; notifId?: string }>();
const menuAdminActivo = new Map<string, number>();

let sockActual: WASocket | null = null;
let estaConectado = false;
let despachando = false;
let iniciandoSocket = false;
let generacionSocket = 0;
let desconexiones440 = 0;
let timerReconexion: NodeJS.Timeout | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function normalizarTelefonoEcuador(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0') && digits.length === 10) return '593' + digits.slice(1);
  return digits;
}

function ultimos9(raw: string): string {
  const d = String(raw || '').replace(/\D/g, '');
  return d.length >= 9 ? d.slice(-9) : d;
}

function jidDesdeTelefono(tel: string): string {
  return `${normalizarTelefonoEcuador(tel)}@s.whatsapp.net`;
}

// ---------------------------------------------------------------------------
// LID: WhatsApp ya migró los chats a `@lid`. Comprobado el 08-dic-2026 con el
// socket real: mandar a `...@lid` funciona, y mandar a `...@s.whatsapp.net`
// devuelve `bad-request` en `assertSessions` (falla la consulta USync). Por eso
// ANTES de mandar a un teléfono se resuelve su LID con `onWhatsApp()` y se
// cachea; lo que ya viene como `@lid` (los mensajes entrantes) se usa tal cual.
// ---------------------------------------------------------------------------
const destinoPorNumero = new Map<string, { jid: string; ts: number }>();
const numeroPorLid = new Map<string, string>();
let guardadoMapaLidTimer: NodeJS.Timeout | null = null;
const CACHE_DESTINO_MS = 12 * 60 * 60_000;

function numeroDeJid(jid: string): string {
  return String(jid || '')
    .split('@')[0]
    .split(':')[0]
    .replace(/\D/g, '');
}

/** Guarda teléfono ↔ LID (se persiste para que un mensaje entrante de ese LID
 *  se pueda identificar como cliente, incluso después de reiniciar el bot). */
function recordarLid(numero: string, lid: string): void {
  const base = String(lid || '').split('@')[0].split(':')[0];
  const num = String(numero || '').replace(/\D/g, '');
  if (!base || !num) return;
  numeroPorLid.set(base, num);
  destinoPorNumero.set(num, { jid: `${base}@lid`, ts: Date.now() });
  if (guardadoMapaLidTimer) return;
  guardadoMapaLidTimer = setTimeout(() => {
    guardadoMapaLidTimer = null;
    const obj: Record<string, string> = {};
    for (const [lidBase, tel] of numeroPorLid) obj[tel] = lidBase;
    supabase
      .from('files')
      .upsert({
        id: 'whatsapp_lid_map',
        content: JSON.stringify(obj),
        updated_at: new Date().toISOString(),
      })
      .then(
        () => undefined,
        () => undefined
      );
  }, 10_000);
}

async function cargarMapaLid(): Promise<void> {
  try {
    const { data } = await supabase
      .from('files')
      .select('content')
      .eq('id', 'whatsapp_lid_map')
      .maybeSingle();
    if (!data?.content) return;
    const obj =
      typeof data.content === 'string' ? JSON.parse(data.content) : data.content;
    for (const [num, lid] of Object.entries(obj || {})) {
      const base = String(lid || '').split('@')[0];
      if (num && base) {
        numeroPorLid.set(base, String(num));
        destinoPorNumero.set(String(num), { jid: `${base}@lid`, ts: Date.now() });
      }
    }
    if (numeroPorLid.size) {
      console.log(`🗂️ [LID] Mapa teléfono↔LID cargado (${numeroPorLid.size}).`);
    }
  } catch {
    // Sin mapa: se resuelve por onWhatsApp cuando haga falta.
  }
}

async function resolverDestino(sock: WASocket, jid: string): Promise<string> {
  const original = String(jid || '').trim();
  if (!original) return original;
  if (!original.endsWith('@s.whatsapp.net')) return original; // @lid, @g.us, etc.

  const numero = numeroDeJid(original);
  if (!numero) return original;

  const cache = destinoPorNumero.get(numero);
  if (cache && Date.now() - cache.ts < CACHE_DESTINO_MS) return cache.jid;

  try {
    const res: any[] = ((await (sock as any).onWhatsApp(
      `${numero}@s.whatsapp.net`
    )) || []) as any[];
    const hit = res.find((r) => r && r.exists !== false);
    if (hit?.lid) {
      const lid = String(hit.lid).includes('@lid') ? String(hit.lid) : `${hit.lid}@lid`;
      recordarLid(numero, lid);
      return lid;
    }
    if (hit?.jid) return String(hit.jid);
    if (Array.isArray(res) && res.length > 0 && res[0]?.exists === false) {
      throw new Error(`El número ${numero} no está registrado en WhatsApp`);
    }
  } catch (e: any) {
    console.warn(
      `⚠️ [LID] No se pudo resolver el LID de ${numero}:`,
      String(e?.message || e).slice(0, 100)
    );
  }
  return original;
}

// Saludo según la hora REAL de envío (no la hora en que se encoló el aviso
// en la extensión) — zona horaria de Ecuador fija, sin depender del reloj
// del sistema donde corra este proceso (hoy una PC en Pasaje, mañana podría
// ser un servidor en otro huso horario).
function saludoPorHora(): string {
  const hora = Number(
    new Intl.DateTimeFormat('es-EC', {
      timeZone: 'America/Guayaquil',
      hour: 'numeric',
      hour12: false,
    }).format(new Date())
  );
  if (hora >= 5 && hora < 12) return 'Buenos días';
  if (hora >= 12 && hora < 19) return 'Buenas tardes';
  return 'Buenas noches';
}

function esConsultaContable(texto: string): boolean {
  return /\b(iva|ruc|sri|declaraci[oó]n|declarar|impuesto|renta|rimpe|factura|facturaci[oó]n|anexo|firma|contab|contador|honorarios|precio|costo|cotiz|servicio|horario|requisitos|comprobante|pdf|retenci[oó]n|anular|renovar|plan|tarea|saldo|pago)\b/i.test(
    texto
  );
}

type TareaLite = {
  id: string;
  title?: string;
  description?: string;
  status?: string;
  due_date?: string;
  cost?: number;
  advance_payment?: number;
};

type PlanLite = {
  program_name?: string;
  expiration_date?: string;
  document_status?: string;
  document_count?: number;
  price?: number;
};

type ClienteLite = {
  id: string;
  ruc: string;
  name?: string;
  phones?: string[];
  tax_profile?: { phones?: string[] } | null;
  declaration_history?: Array<{
    period?: string;
    status?: string;
    proof_file?: { url?: string } | null;
    proofFile?: { url?: string } | null;
    pdfUrl?: string;
  }>;
  tareasPendientes?: TareaLite[];
  planFacturacion?: PlanLite | null;
};

type ConfigBot = {
  autoEnviarDesdeExtension: boolean;
  pausaEnvios: boolean;
  /** Interruptor general de respuestas del bot en los chats. */
  respuestasAutomaticas: boolean;
};

let cacheConfigBot: { valor: ConfigBot; ts: number } | null = null;

async function leerConfigBot(force = false): Promise<ConfigBot> {
  if (!force && cacheConfigBot && Date.now() - cacheConfigBot.ts < 5_000) {
    return cacheConfigBot.valor;
  }
  let valor: ConfigBot = {
    autoEnviarDesdeExtension: false,
    pausaEnvios: false,
    // Por defecto el bot NO contesta: sólo escucha y registra comprobantes.
    // Se enciende a propósito desde la web (BOT ON) o con `!respuestas on`.
    respuestasAutomaticas: false,
  };
  try {
    const { data } = await supabase
      .from('files')
      .select('content')
      .eq('id', 'whatsapp_bot_config')
      .maybeSingle();
    if (data?.content) {
      const parsed =
        typeof data.content === 'string' ? JSON.parse(data.content) : data.content;
      valor = {
        autoEnviarDesdeExtension: Boolean(parsed?.autoEnviarDesdeExtension),
        pausaEnvios: Boolean(parsed?.pausaEnvios),
        // Sólo se considera encendido si está explícito en `true`.
        respuestasAutomaticas: parsed?.respuestasAutomaticas === true,
      };
    }
  } catch {
    // Default seguro: en silencio
  }
  cacheConfigBot = { valor, ts: Date.now() };
  return valor;
}

// ── Teléfonos en cola local (si Supabase falla, no se pierde nada) ────────
// Mientras el usuario carga teléfonos, Supabase puede responder timeout: el
// número se guarda acá y se reintenta cada minuto hasta que entre.
const ARCHIVO_TELS_PENDIENTES = path.resolve(__dirname, '../telefonos_pendientes.json');
type TelefonoPendiente = { ruc: string; telefono: string; desde: number };
let telefonosPendientes: TelefonoPendiente[] = [];

function cargarTelefonosPendientes(): void {
  try {
    if (!fs.existsSync(ARCHIVO_TELS_PENDIENTES)) return;
    const raw = JSON.parse(fs.readFileSync(ARCHIVO_TELS_PENDIENTES, 'utf8'));
    if (Array.isArray(raw)) {
      telefonosPendientes = raw.filter(
        (p: any) => p && String(p.ruc || '').length === 13 && String(p.telefono || '').length >= 9
      );
    }
  } catch {
    telefonosPendientes = [];
  }
}

function guardarTelefonosPendientes(): void {
  try {
    fs.writeFileSync(
      ARCHIVO_TELS_PENDIENTES,
      JSON.stringify(telefonosPendientes),
      'utf8'
    );
  } catch {
    /* sin disco: queda en memoria */
  }
}

async function escribirTelefonoEnSupabase(
  ruc: string,
  telefono: string
): Promise<{ ok: boolean; phones: string[]; error?: string }> {
  const local =
    telefono.length === 12 && telefono.startsWith('593') ? `0${telefono.slice(3)}` : telefono;
  let ultimoError = '';
  // Un solo intento acotado (12 s): si Supabase está caído, el número va a la
  // cola local y se reintenta en segundo plano cada minuto. Así la pantalla no
  // queda esperando y no se pierde lo cargado.
  {
    try {
      const { data: cli, error } = await supabase
        .from('clients')
        .select('id,phones')
        .eq('ruc', ruc)
        .maybeSingle();
      if (error || !cli) {
        ultimoError = error?.message || 'cliente no encontrado';
      } else {
        const actuales = Array.isArray((cli as any).phones)
          ? ((cli as any).phones as string[]).filter(
              (p) => String(p || '').replace(/\D/g, '').length >= 9
            )
          : [];
        const phones = Array.from(new Set([...actuales, local]));
        const { error: errorUpdate } = await supabase
          .from('clients')
          .update({ phones })
          .eq('id', (cli as any).id);
        if (!errorUpdate) return { ok: true, phones };
        ultimoError = errorUpdate.message;
      }
    } catch (e: any) {
      ultimoError = String(e?.message || e);
    }
  }
  return { ok: false, phones: [], error: ultimoError };
}

/** Guarda el teléfono; si Supabase falla queda en la cola local y se reintenta. */
async function guardarTelefonoCliente(
  ruc: string,
  telefono: string
): Promise<{ ok: boolean; phones: string[]; pendiente?: boolean; error?: string }> {
  const res = await escribirTelefonoEnSupabase(ruc, telefono);
  if (res.ok) {
    telefonosPendientes = telefonosPendientes.filter((p) => p.ruc !== ruc);
    guardarTelefonosPendientes();
    return res;
  }
  const local =
    telefono.length === 12 && telefono.startsWith('593') ? `0${telefono.slice(3)}` : telefono;
  if (!telefonosPendientes.some((p) => p.ruc === ruc && p.telefono === local)) {
    telefonosPendientes.push({ ruc, telefono: local, desde: Date.now() });
    guardarTelefonosPendientes();
  }
  console.warn(
    `📞 [CLIENTE] No se pudo guardar ${ruc} ahora (${res.error}); queda en cola local.`
  );
  return { ok: true, phones: [local], pendiente: true };
}

async function reintentarTelefonosPendientes(): Promise<void> {
  if (!telefonosPendientes.length) return;
  const copia = [...telefonosPendientes];
  let guardados = 0;
  for (const p of copia) {
    const res = await escribirTelefonoEnSupabase(p.ruc, p.telefono);
    if (res.ok) {
      telefonosPendientes = telefonosPendientes.filter(
        (x) => !(x.ruc === p.ruc && x.telefono === p.telefono)
      );
      guardados++;
      if (typeof guardarTelefonosPendientes === 'function') {
        guardarTelefonosPendientes();
      }
    }
  }
  if (guardados) {
    console.log(`📞 [CLIENTE] ${guardados} teléfono(s) en cola local guardados en la ficha.`);
  }
}

cargarTelefonosPendientes();

async function guardarConfigBot(parcial: {
  autoEnviarDesdeExtension?: boolean;
  pausaEnvios?: boolean;
  respuestasAutomaticas?: boolean;
}): Promise<void> {
  const actual = await leerConfigBot(true);
  const next = {
    ...actual,
    ...parcial,
    actualizadoEn: new Date().toISOString(),
  };
  await supabase.from('files').upsert({
    id: 'whatsapp_bot_config',
    content: JSON.stringify(next),
    updated_at: new Date().toISOString(),
  });
  cacheConfigBot = { valor: next as ConfigBot, ts: Date.now() };
}

// ── Clasificación de contactos: a quién le responde el bot ─────────────────
// Se guarda en files/whatsapp_contactos y se edita desde la bandeja de la web.
// `modo`: 'auto' (responde siempre) · 'manual' (solo contesta Santiago).
type ModoContacto = { modo?: 'auto' | 'manual'; etiqueta?: string };
let cacheModosContacto: { valor: Record<string, ModoContacto>; ts: number } | null = null;

async function leerModosContacto(force = false): Promise<Record<string, ModoContacto>> {
  if (!force && cacheModosContacto && Date.now() - cacheModosContacto.ts < 30_000) {
    return cacheModosContacto.valor;
  }
  let valor: Record<string, ModoContacto> = {};
  try {
    const { data } = await supabase
      .from('files')
      .select('content')
      .eq('id', 'whatsapp_contactos')
      .maybeSingle();
    if (data?.content) {
      const parsed =
        typeof data.content === 'string' ? JSON.parse(data.content) : data.content;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        valor = parsed as Record<string, ModoContacto>;
      }
    }
  } catch {
    // Sin clasificación: todos usan el interruptor general.
  }
  cacheModosContacto = { valor, ts: Date.now() };
  return valor;
}

// ── Interruptor local de respuestas (no depende de Supabase) ─────────────
// Archivo respuestas_off.json: { off: true } = bot en silencio, pase lo que
// pase con la nube. La web lo cambia por POST /config/respuestas.
const ARCHIVO_RESPUESTAS = path.resolve(__dirname, '../respuestas_off.json');
let overrideRespuestasOff: boolean | null = null;

function cargarOverrideRespuestas(): void {
  try {
    const raw = JSON.parse(fs.readFileSync(ARCHIVO_RESPUESTAS, 'utf8'));
    if (typeof raw?.off === 'boolean') overrideRespuestasOff = raw.off;
  } catch {
    overrideRespuestasOff = null;
  }
}

function guardarOverrideRespuestas(off: boolean): void {
  overrideRespuestasOff = off;
  try {
    fs.writeFileSync(ARCHIVO_RESPUESTAS, JSON.stringify({ off }), 'utf8');
  } catch {
    /* sin disco: queda en memoria */
  }
}

cargarOverrideRespuestas();

/** ¿El bot debe contestar solo en este chat? (global + clasificación). */
async function respuestasHabilitadasEnChat(
  jid: string,
  telefono: string
): Promise<{ habilitado: boolean; motivo: string }> {
  const [cfg, modos] = await Promise.all([leerConfigBot(), leerModosContacto()]);
  const clave9 = telefono ? ultimos9(telefono) : '';
  const candidatos = [jid, telefono, clave9].filter(Boolean);
  let modo: ModoContacto | undefined;
  for (const c of candidatos) {
    if (modos[c]?.modo) {
      modo = modos[c];
      break;
    }
  }
  if (modo?.modo === 'auto') return { habilitado: true, motivo: 'contacto: auto' };
  if (modo?.modo === 'manual') return { habilitado: false, motivo: 'contacto: solo yo' };
  // El archivo local manda sobre la config de la nube (así el apagado es
  // inmediato aunque Supabase esté caído).
  if (overrideRespuestasOff !== null) {
    return {
      habilitado: !overrideRespuestasOff,
      motivo: overrideRespuestasOff ? 'local: apagado' : 'local: encendido',
    };
  }
  return {
    habilitado: cfg.respuestasAutomaticas === true,
    motivo: cfg.respuestasAutomaticas === true ? 'global: on' : 'global: off',
  };
}

/**
 * Un mismo teléfono puede estar asociado a VARIOS contribuyentes (matrimonios,
 * familias, el contador de una compañía). Devuelve todos para no tratar a la
 * esposa como si fuera el esposo.
 */
async function buscarClientesPorTelefono(telefono: string): Promise<ClienteLite[]> {
  const clave9 = ultimos9(telefono);
  if (clave9.length < 9) return [];

  // ⚡ 21-dic-2026 · EGRESS: antes se bajaba `declaration_history` (6.5 MB) de
  // TODA la tabla en cada mensaje entrante. Ahora se busca por teléfono sin ese
  // campo y sólo se pide `declaration_history` de los clientes que coinciden.
  const { data, error } = await supabase
    .from('clients')
    .select('id,ruc,name,phones,tax_profile')
    .limit(1000);

  if (error || !Array.isArray(data)) return [];
  const encontrados: ClienteLite[] = [];
  for (const c of data as ClienteLite[]) {
    const lista = [
      ...(Array.isArray(c.phones) ? c.phones : []),
      ...(Array.isArray(c.tax_profile?.phones) ? c.tax_profile!.phones! : []),
    ];
    if (lista.some((p) => ultimos9(p) === clave9)) encontrados.push(c);
  }
  if (!encontrados.length) return [];

  // declaration_history sólo de los clientes que coinciden (normalmente 1-3)
  const idsMatch = encontrados.map((c) => c.id).filter(Boolean);
  if (idsMatch.length > 0) {
    try {
      const { data: conHist } = await supabase
        .from('clients')
        .select('id,declaration_history')
        .in('id', idsMatch);
      const histPorId = new Map<string, any>();
      for (const c of (Array.isArray(conHist) ? conHist : []) as any[]) histPorId.set(String(c.id), c.declaration_history);
      for (const e of encontrados) e.declaration_history = histPorId.get(String(e.id));
    } catch { /* sin histórico: el resumen sigue funcionando */ }
  }

  for (const encontrado of encontrados) {
    const [{ data: tareas }, { data: planes }] = await Promise.all([
      supabase
        .from('tasks')
        .select('id,title,description,status,due_date,cost,advance_payment')
        .eq('client_id', encontrado.id)
        .limit(20),
      supabase
        .from('billing_plans')
        .select('program_name,expiration_date,document_status,document_count,price')
        .eq('client_id', encontrado.id)
        .limit(1),
    ]);
    encontrado.tareasPendientes = Array.isArray(tareas)
      ? (tareas as TareaLite[]).filter(
          (t) => !/completad|pagad|cerrad|listo|done/i.test(String(t.status || ''))
        )
      : [];
    encontrado.planFacturacion =
      Array.isArray(planes) && planes.length > 0 ? (planes[0] as PlanLite) : null;
  }
  return encontrados;
}

async function buscarClientePorRuc(ruc: string): Promise<ClienteLite | null> {
  const limpio = String(ruc || '').replace(/\D/g, '');
  if (limpio.length !== 13) return null;
  const { data } = await supabase
    .from('clients')
    .select('id,ruc,name,phones,tax_profile,declaration_history')
    .eq('ruc', limpio)
    .maybeSingle();
  return (data as ClienteLite) || null;
}

/** Vincula un teléfono nuevo a la ficha del cliente (para reconocerlo después). */
async function agregarTelefonoACliente(clienteId: string, telefono: string): Promise<void> {
  const numero = String(telefono || '').replace(/\D/g, '');
  if (!numero || !clienteId) return;
  try {
    const { data } = await supabase
      .from('clients')
      .select('phones')
      .eq('id', clienteId)
      .maybeSingle();
    const actuales = Array.isArray((data as any)?.phones)
      ? ((data as any).phones as string[]).filter((p) => String(p || '').replace(/\D/g, '').length >= 9)
      : [];
    if (actuales.some((p) => ultimos9(p) === ultimos9(numero))) return;
    const local = numero.startsWith('593') && numero.length === 12 ? `0${numero.slice(3)}` : numero;
    await supabase
      .from('clients')
      .update({ phones: [...actuales, local] })
      .eq('id', clienteId);
    console.log(`👤 [CLIENTE] Teléfono ${local} vinculado al cliente ${clienteId}.`);
  } catch {
    // No es crítico: la conversación sigue igual.
  }
}

/** Minúsculas y sin acentos, para comparar nombres escritos a mano. */
function normalizarSinAcentos(t: string): string {
  return String(t || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function primerNombre(nombre: string): string {
  const partes = String(nombre || '').trim().split(/\s+/);
  return partes[0] ? partes[0].charAt(0) + partes[0].slice(1).toLowerCase() : '';
}

type PdfListo = { buffer: Buffer; filename: string };

/**
 * Une varios comprobantes en un solo PDF (el caso de Guido Chávez: IVA, ICE y
 * anexo ICE del mismo mes en un único archivo).
 */
async function unirPdfs(
  pdfs: PdfListo[],
  ruc: string,
  periodo: string | null
): Promise<PdfListo | null> {
  try {
    const salida = await PDFDocument.create();
    for (const pdf of pdfs) {
      const fuente = await PDFDocument.load(pdf.buffer, { ignoreEncryption: true });
      const paginas = await salida.copyPages(fuente, fuente.getPageIndices());
      for (const pagina of paginas) salida.addPage(pagina);
    }
    const bytes = await salida.save();
    return {
      buffer: Buffer.from(bytes),
      filename: `Comprobantes_${ruc}_${periodo || 'declaracion'}.pdf`,
    };
  } catch (e: any) {
    console.warn(
      '⚠️ [PDF] No se pudieron unir los comprobantes:',
      String(e?.message || e).slice(0, 140)
    );
    return null;
  }
}

const MESES_ES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

/** `2026-10` → «octubre 2026»; `2026-S1` → «primer semestre 2026». */
function nombrePeriodoLegible(periodo: string): string {
  const p = String(periodo || '').trim();
  const mensual = p.match(/^(\d{4})-(\d{2})$/);
  if (mensual) {
    const mes = Number(mensual[2]);
    if (mes >= 1 && mes <= 12) return `${MESES_ES[mes - 1]} ${mensual[1]}`;
  }
  const semestral = p.match(/^(\d{4})-S(\d)$/i);
  if (semestral) {
    return `${semestral[2] === '1' ? 'primer' : 'segundo'} semestre ${semestral[1]}`;
  }
  return p;
}

/**
 * Clave para comparar períodos entre tablas que los guardan distinto:
 * `sri_declaraciones` puede tener «2026-6» y la web «2026-06».
 */
function clavePeriodo(periodo: string): string {
  const s = String(periodo || '').trim().toUpperCase();
  const semestral = s.match(/^(\d{4})[-_/ ]?S(\d)$/);
  if (semestral) return `${semestral[1]}-S${semestral[2]}`;
  const mensual = s.match(/^(\d{4})[-_/ ]?(\d{1,2})$/);
  if (mensual) return `${mensual[1]}-${String(Number(mensual[2])).padStart(2, '0')}`;
  return s;
}

/**
 * El comprobante puede venir embebido en `proof_file.content` como data URI
 * base64 (608 declaraciones de la base real están así) y no sólo como URL
 * pública en R2. Antes el bot sólo miraba `.url` y mandaba el aviso SIN PDF.
 */
function pdfDesdeDataUri(valor: string): Buffer | null {
  const s = String(valor || '').trim();
  if (!/^data:application\/pdf;base64,/i.test(s)) return null;
  const coma = s.indexOf(',');
  if (coma < 0) return null;
  try {
    const buf = Buffer.from(s.slice(coma + 1), 'base64');
    if (buf.length < 1000) return null;
    if (buf.subarray(0, 4).toString('latin1') !== '%PDF') return null;
    return buf;
  } catch {
    return null;
  }
}

/**
 * Algunos comprobantes viven en el bucket privado `sri_proofs` de Supabase y la
 * URL «pública» responde 400. Con la service key se genera una URL firmada y se
 * baja igual. Sin esto, esos avisos quedaban sin PDF (Guido ICE/anexo, Vimarbo ATS).
 */
async function bajarPdfDeSupabaseStorage(url: string): Promise<Buffer | null> {
  try {
    const m = String(url || '').match(
      /\/storage\/v1\/object\/(?:public|sign)\/([^/]+)\/([^?#]+)/
    );
    if (!m) return null;
    const bucket = decodeURIComponent(m[1]);
    const ruta = decodeURIComponent(m[2]);
    const { data, error } = await supabase.storage
      .from(bucket)
      .createSignedUrl(ruta, 600);
    if (error || !data?.signedUrl) return null;
    const res = await fetch(data.signedUrl, { signal: AbortSignal.timeout(25_000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1000 || buf.subarray(0, 4).toString('latin1') !== '%PDF') return null;
    return buf;
  } catch {
    return null;
  }
}

async function bajarPdfPorUrl(url: string): Promise<Buffer | null> {
  const limpia = String(url || '').trim();
  if (!limpia) return null;
  const desdeData = pdfDesdeDataUri(limpia);
  if (desdeData) return desdeData;
  if (!/^https?:\/\//i.test(limpia)) return null;
  try {
    const headers: Record<string, string> = {};
    if (R2_AUTH_KEY && limpia.includes('workers.dev/files/')) {
      headers['X-Custom-Auth'] = R2_AUTH_KEY;
    }
    const res = await fetch(limpia, { headers });
    if (!res.ok) return await bajarPdfDeSupabaseStorage(limpia);
    const arr = await res.arrayBuffer();
    if (!arr || arr.byteLength < 1000) {
      return await bajarPdfDeSupabaseStorage(limpia);
    }
    const buf = Buffer.from(arr);
    if (buf.subarray(0, 4).toString('latin1') !== '%PDF') {
      return await bajarPdfDeSupabaseStorage(limpia);
    }
    return buf;
  } catch {
    return await bajarPdfDeSupabaseStorage(limpia);
  }
}

function urlDeDeclaracion(decl: any): string {
  return String(decl?.proof_file?.url || decl?.proofFile?.url || decl?.pdfUrl || '').trim();
}

function contenidoDeDeclaracion(decl: any): string {
  return String(decl?.proof_file?.content || decl?.proofFile?.content || '').trim();
}

async function historialDeCliente(ruc: string): Promise<any[]> {
  const { data } = await supabase
    .from('clients')
    .select('declaration_history')
    .eq('ruc', ruc)
    .maybeSingle();
  const hist = (data as any)?.declaration_history;
  return Array.isArray(hist) ? hist : [];
}

/**
 * Declaraciones de la tabla relacional `sri_declaraciones` (una fila por
 * declaración, con su comprobante). Es la fuente que SÍ se actualiza cuando se
 * declara: el 08-dic-2026 la declaración de RAMON PACHECO estaba acá y NO en
 * `clients.declaration_history`, así que el bot no la veía.
 */
async function declaracionesSriDeCliente(clientId: string): Promise<any[]> {
  const { data } = await supabase
    .from('sri_declaraciones')
    .select('id,client_id,type,period,status,proof_file,is_notified_whatsapp,created_at,updated_at')
    .eq('client_id', clientId)
    .limit(200);
  return Array.isArray(data) ? data : [];
}

async function idClientePorRuc(ruc: string): Promise<string> {
  const { data } = await supabase.from('clients').select('id').eq('ruc', ruc).maybeSingle();
  return String((data as any)?.id || '');
}

/** PDF de una declaración nueva que sólo está en `sri_declaraciones`. */
async function pdfDeSriDeclaraciones(
  ruc: string,
  periodo: string | null
): Promise<PdfListo | null> {
  if (!periodo) return null;
  try {
    const clientId = await idClientePorRuc(ruc);
    if (!clientId) return null;
    const decls = await declaracionesSriDeCliente(clientId);
    const clave = clavePeriodo(periodo);
    const decl = decls.find((d) => clavePeriodo(String(d?.period || '')) === clave);
    if (!decl) return null;
    const filename = `Declaracion_${String(decl.type || 'IVA')}_${ruc}_${periodo}.pdf`;
    const desdeContenido = pdfDesdeDataUri(contenidoDeDeclaracion(decl));
    if (desdeContenido) return { buffer: desdeContenido, filename };
    const buffer = await bajarPdfPorUrl(urlDeDeclaracion(decl));
    if (buffer) return { buffer, filename };
  } catch {
    // Sin PDF en el registro relacional.
  }
  return null;
}

// ── Aprendizaje en modo escucha ───────────────────────────────────────────
// El bot no contesta, pero aprende: guarda CÓMO escribe Santiago (sus
// respuestas manuales) y convierte lo que piden los clientes en sugerencias de
// tarea/pago/factura para que él las apruebe desde la web.
const ARCHIVO_ESTILO = path.resolve(__dirname, '../estilo_santiago.json');
const ARCHIVO_SUGERENCIAS = path.resolve(__dirname, '../sugerencias_enviadas.json');
const ARCHIVO_SUGERENCIAS_LOCALES = path.resolve(__dirname, '../sugerencias_locales.json');
type MuestraEstilo = { texto: string; ts: number; chat: string };
type SugerenciaLocal = { texto: string; ts: number };
let muestrasEstilo: MuestraEstilo[] = [];
const ESTILO_MAX_MUESTRAS = 300;
let sugerenciasRecientes: Record<string, number> = {};
let sugerenciasLocales: SugerenciaLocal[] = [];

function cargarAprendizaje(): void {
  try {
    if (fs.existsSync(ARCHIVO_ESTILO)) {
      const raw = JSON.parse(fs.readFileSync(ARCHIVO_ESTILO, 'utf8'));
      if (Array.isArray(raw)) muestrasEstilo = raw.slice(-ESTILO_MAX_MUESTRAS);
    }
  } catch {
    muestrasEstilo = [];
  }
  try {
    if (fs.existsSync(ARCHIVO_SUGERENCIAS)) {
      const raw = JSON.parse(fs.readFileSync(ARCHIVO_SUGERENCIAS, 'utf8'));
      if (raw && typeof raw === 'object') sugerenciasRecientes = raw;
    }
  } catch {
    sugerenciasRecientes = {};
  }
  try {
    if (fs.existsSync(ARCHIVO_SUGERENCIAS_LOCALES)) {
      const raw = JSON.parse(fs.readFileSync(ARCHIVO_SUGERENCIAS_LOCALES, 'utf8'));
      if (Array.isArray(raw)) {
        sugerenciasLocales = raw.filter((s: any) => s && typeof s.texto === 'string').slice(-200);
      }
    }
  } catch {
    sugerenciasLocales = [];
  }
}

function guardarAprendizaje(): void {
  try {
    fs.writeFileSync(ARCHIVO_ESTILO, JSON.stringify(muestrasEstilo), 'utf8');
  } catch {
    /* sin disco: sigue en memoria */
  }
  try {
    fs.writeFileSync(ARCHIVO_SUGERENCIAS, JSON.stringify(sugerenciasRecientes), 'utf8');
  } catch {
    /* sin disco */
  }
  try {
    fs.writeFileSync(
      ARCHIVO_SUGERENCIAS_LOCALES,
      JSON.stringify(sugerenciasLocales),
      'utf8'
    );
  } catch {
    /* sin disco */
  }
}

cargarAprendizaje();

/** Guarda una respuesta manual de Santiago para aprender su estilo. */
function registrarEstiloSantiago(texto: string, chat: string): void {
  const limpio = String(texto || '').trim();
  if (!limpio) return;
  muestrasEstilo.push({ texto: limpio.slice(0, 1500), ts: Date.now(), chat });
  if (muestrasEstilo.length > ESTILO_MAX_MUESTRAS) {
    muestrasEstilo = muestrasEstilo.slice(-ESTILO_MAX_MUESTRAS);
  }
  guardarAprendizaje();
}

/** Perfil simple del estilo de Santiago (para mostrarlo y luego imitarlo). */
function perfilEstiloSantiago() {
  const total = muestrasEstilo.length;
  if (!total) {
    return { muestras: 0, largoPromedio: 0, emojis: 0, saludos: [], cierres: [], muletillas: [] };
  }
  const emojis = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u;
  let largo = 0;
  let conEmoji = 0;
  const muletillas: Record<string, number> = {};
  for (const m of muestrasEstilo) {
    largo += m.texto.length;
    if (emojis.test(m.texto)) conEmoji++;
    for (const palabra of ['dale', 'listo', 'ok', 'claro', 'perfecto', 'gracias', 'buenas', 'hola']) {
      if (new RegExp(`\\b${palabra}\\b`, 'i').test(m.texto)) {
        muletillas[palabra] = (muletillas[palabra] || 0) + 1;
      }
    }
  }
  const saludos = ['Hola', 'Buen día', 'Buenas tardes', 'Buenas noches'].filter((s) =>
    muestrasEstilo.some((m) => m.texto.toLowerCase().startsWith(s.toLowerCase()))
  );
  const cierres = ['Saludos cordiales', 'Gracias', 'Dale', 'Listo', 'Cualquier cosa']
    .filter((c) => muestrasEstilo.some((m) => m.texto.toLowerCase().includes(c.toLowerCase())));
  return {
    muestras: total,
    largoPromedio: Math.round(largo / total),
    emojis: Math.round((conEmoji / total) * 100),
    saludos,
    cierres,
    muletillas: Object.entries(muletillas)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([k]) => k),
  };
}

function etiquetaIntent(intent: string): string {
  if (intent === 'pago') return 'Posible pago / comprobante';
  if (intent === 'factura') return 'Pide factura';
  if (intent === 'llenado') return 'Facturas llenadas / llenado';
  if (intent === 'cita') return 'Pide llamada / reunión';
  if (intent === 'documento') return 'Pide documento o comprobante';
  return 'Mensaje para revisar';
}

/** Detecta qué pide el mensaje (sin contestar nada). */
function detectarIntents(texto: string, esMedia: boolean): string[] {
  const t = String(texto || '').toLowerCase();
  const intents: string[] = [];
  if (esMedia) intents.push('pago');
  if (/\b(factura|facturas|facturar|emitir factura|comprobante de venta)\b/.test(t)) intents.push('factura');
  if (/\b(llenar|llenado|llen[eé]|facturas llenadas|llenamos)\b/.test(t)) intents.push('llenado');
  if (/\b(ya pag|pagu[eé]|transfer[ií]|dep[oó]sit|comprobante de pago|me cancel)\b/.test(t)) intents.push('pago');
  if (/\b(llam|reuni[oó]n|cita|visita|mañana|el lunes|urgente)\b/.test(t)) intents.push('cita');
  if (/\b(comprobante|documento|pdf|declaraci[oó]n|retenci[oó]n)\b/.test(t)) intents.push('documento');
  return [...new Set(intents)];
}

function extraerMonto(texto: string): string {
  const m =
    String(texto || '').match(/(?:\$|USD)\s*([\d.,]+)/i) ||
    String(texto || '').match(/([\d.,]+)\s*(?:USD|d[oó]lares)/i);
  return m ? m[1] : '';
}

/** Deja una sugerencia: siempre queda en el archivo local; si la tabla existe, también en la nube. */
let avisoTablaSugerenciasFalló = false;
function agregarSugerencia(texto: string, clave: string): void {
  const ahora = Date.now();
  const anterior = sugerenciasRecientes[clave] || 0;
  if (ahora - anterior < 6 * 60 * 60_000) return;
  sugerenciasRecientes[clave] = ahora;
  // Copia local (no depende de la nube ni de que exista la tabla).
  sugerenciasLocales.push({ texto, ts: ahora });
  if (sugerenciasLocales.length > 200) {
    sugerenciasLocales = sugerenciasLocales.slice(-200);
  }
  guardarAprendizaje();
  void supabase
    .from('suggestions')
    .insert({
      level: 'sugerencia',
      area: 'general',
      texto,
      source: 'whatsapp_bot',
    })
    .then(({ error }) => {
      if (error) {
        if (!avisoTablaSugerenciasFalló) {
          console.warn(
            `⚠️ [APRENDIZAJE] La tabla suggestions no está disponible (${error.message}). Las sugerencias quedan guardadas localmente y se ven en la web.`
          );
          avisoTablaSugerenciasFalló = true;
        }
      } else {
        console.log(`🧠 [APRENDIZAJE] Sugerencia guardada: ${texto.slice(0, 90)}`);
      }
    });
}

/** Convierte un mensaje entrante en sugerencias (en modo escucha). */
function sugerirDesdeMensaje(datos: {
  nombre: string;
  telefono: string;
  texto: string;
  tipo: string;
  detallePago?: string | null;
  esImagen: boolean;
  esDocumento: boolean;
  cliente?: ClienteLite | null;
}): void {
  const intents = detectarIntents(datos.texto, datos.esImagen || datos.esDocumento);
  if (!intents.length) return;
  const quien = datos.nombre || datos.telefono || 'contacto';
  for (const intent of intents) {
    let texto = `WhatsApp · ${quien}: ${etiquetaIntent(intent)}.`;
    if (datos.detallePago && intent === 'pago') {
      const monto = extraerMonto(datos.detallePago);
      texto += ` Vision: ${datos.detallePago.slice(0, 200)}${monto ? ` (monto ≈ $${monto})` : ''}.`;
    } else if (datos.texto) {
      texto += ` Mensaje: «${datos.texto.slice(0, 160)}».`;
    }
    if (intent === 'factura' || intent === 'llenado') {
      texto += ' → Revisar en Facturadores/Pendientes y responder cuando se prenda el bot.';
    }
    if (intent === 'cita') {
      texto += ' → Agendar en Tareas.';
    }
    agregarSugerencia(texto, `${datos.nombre || datos.telefono}|${intent}`);
  }

  // Mientras escucha, también deja la TAREA agendada (para no perder el aviso).
  if (!datos.cliente) return;
  const titulos: Record<string, string> = {
    pago: 'Verificar pago de',
    factura: 'Emitir factura a',
    llenado: 'Llenado de facturas de',
    cita: 'Llamar / agendar con',
  };
  for (const intent of intents) {
    const base = titulos[intent];
    if (!base) continue;
    const claveTarea = `${datos.cliente.id}|tarea|${intent}`;
    const ahora = Date.now();
    if (ahora - (sugerenciasRecientes[claveTarea] || 0) < 6 * 60 * 60_000) continue;
    sugerenciasRecientes[claveTarea] = ahora;
    guardarAprendizaje();
    void crearTareaDesdeWhatsApp(
      datos.cliente,
      `${base} ${datos.nombre || datos.cliente.name || ''}`.trim(),
      `[Escucha WhatsApp] ${datos.texto || datos.tipo}\nTel: ${datos.telefono}`
    ).catch(() => {});
  }
}

/** Marca `sri_declaraciones.is_notified_whatsapp` (columnas que sí existen ahí). */
async function marcarSriNotificado(ruc: string, periodo: string | null): Promise<void> {
  if (!ruc || !periodo) return;
  try {
    const clientId = await idClientePorRuc(ruc);
    if (!clientId) return;
    const decls = await declaracionesSriDeCliente(clientId);
    const clave = clavePeriodo(periodo);
    const hit = decls.find((d) => clavePeriodo(String(d?.period || '')) === clave);
    if (!hit?.id) return;
    await supabase
      .from('sri_declaraciones')
      .update({
        is_notified_whatsapp: true,
        notified_whatsapp_at: new Date().toISOString(),
      })
      .eq('id', hit.id);
  } catch {
    // Columnas opcionales: si la tabla cambia, no rompe el envío.
  }
}

async function descargarPdfDeclaracion(
  ruc: string,
  periodo: string | null,
  urlDirecta?: string
): Promise<PdfListo | null> {
  const clave = periodo ? clavePeriodo(periodo) : '';
  const declaraciones = await historialDeCliente(ruc);
  const decl = periodo
    ? declaraciones.find((d: any) => clavePeriodo(String(d?.period || '')) === clave)
    : declaraciones[declaraciones.length - 1];

  const filename = `Declaracion_${String(decl?.type || 'IVA')}_${ruc}_${
    periodo || decl?.period || 'comprobante'
  }.pdf`;

  // 1) Base64 embebido: no depende de red ni de permisos de R2.
  const desdeContenido = pdfDesdeDataUri(contenidoDeDeclaracion(decl));
  if (desdeContenido) return { buffer: desdeContenido, filename };

  // 2) Si no, la URL pública (R2 / Supabase Storage), o la que venga en metadata.
  for (const url of [String(urlDirecta || '').trim(), urlDeDeclaracion(decl)]) {
    const buffer = await bajarPdfPorUrl(url);
    if (buffer) return { buffer, filename };
  }

  // 3) La declaración nueva puede estar sólo en `sri_declaraciones`
  //    (`clients.declaration_history` a veces no se actualiza).
  return pdfDeSriDeclaraciones(ruc, periodo);
}

async function analizarComprobanteBancario(
  imgBuffer: Buffer,
  mimeType: string
): Promise<string | null> {
  const b64 = imgBuffer.toString('base64');
  const prompt =
    'Analiza esta imagen. Si es un comprobante de pago o transferencia bancaria en Ecuador, extrae en máximo 4 líneas: Banco, Monto ($), Fecha y N° de comprobante/referencia. Si NO es un comprobante de pago, responde exactamente: NO_ES_PAGO';

  if (GEMINI_API_KEY) {
    for (const modelo of MODELOS_GEMINI) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-goog-api-key': GEMINI_API_KEY,
            },
            body: JSON.stringify({
              contents: [
                {
                  role: 'user',
                  parts: [
                    { text: prompt },
                    { inlineData: { mimeType: mimeType || 'image/jpeg', data: b64 } },
                  ],
                },
              ],
              generationConfig: { temperature: 0.1, maxOutputTokens: 200 },
            }),
          }
        );
        if (!res.ok) continue;
        const data = (await res.json()) as any;
        const txt =
          data?.candidates?.[0]?.content?.parts
            ?.map((p: any) => p?.text || '')
            .join('')
            .trim() || '';
        if (txt) return txt;
      } catch {
        // Siguiente modelo
      }
    }
  }

  if (OPENROUTER_API_KEY) {
    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${OPENROUTER_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'openrouter/free',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                {
                  type: 'image_url',
                  image_url: { url: `data:${mimeType || 'image/jpeg'};base64,${b64}` },
                },
              ],
            },
          ],
          max_tokens: 200,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as any;
        const txt = String(data?.choices?.[0]?.message?.content || '').trim();
        if (txt) return txt;
      }
    } catch {
      // Sin visión disponible
    }
  }

  return null;
}

/** Deja anotada en la fila de `notifications` la entrega/lectura confirmada. */
async function marcarNotificacionEntregada(
  notifId: string,
  estado: number,
  destino: string
): Promise<void> {
  try {
    const { data } = await supabase
      .from('notifications')
      .select('metadata')
      .eq('id', notifId)
      .maybeSingle();
    const meta =
      data?.metadata && typeof data.metadata === 'object'
        ? (data.metadata as Record<string, unknown>)
        : {};
    const parche: Record<string, unknown> = { ...meta };
    const ahora = new Date().toISOString();
    if (!parche.entregadoEn) parche.entregadoEn = ahora;
    if (estado >= 4) parche.leidoEn = ahora;
    parche.entregadoA = destino;
    await supabase.from('notifications').update({ metadata: parche }).eq('id', notifId);
  } catch {
    // Si la fila ya no está, no rompe el envío.
  }
}

// ── Conversaciones para responder a mano desde la web ──────────────────────
// El bot guarda los últimos mensajes de cada chat en memoria y los expone por
// HTTP local. La web (Centro WhatsApp → Conversaciones) puede leerlos, escribir
// una respuesta («tomar control») y devolvérselo al bot cuando termina.
type MensajeChat = { de: 'cliente' | 'bot' | 'vos'; texto: string; ts: number };
type ChatRegistro = {
  jid: string;
  telefono: string;
  nombre: string;
  ultimoTexto: string;
  ultimaVez: number;
  mensajes: MensajeChat[];
};
const conversaciones = new Map<string, ChatRegistro>();
const MAX_CHATS_MEMORIA = 200;
const MAX_MENSAJES_CHAT = 30;
const ARCHIVO_CONVERSACIONES = path.resolve(__dirname, '../conversaciones.json');
let guardadoConversacionesPendiente: NodeJS.Timeout | null = null;

/** La bandeja sobrevive a un reinicio del bot. */
function cargarConversacionesDeDisco(): void {
  try {
    if (!fs.existsSync(ARCHIVO_CONVERSACIONES)) return;
    const raw = JSON.parse(fs.readFileSync(ARCHIVO_CONVERSACIONES, 'utf8'));
    for (const c of Array.isArray(raw?.chats) ? raw.chats : []) {
      if (!c?.jid) continue;
      conversaciones.set(String(c.jid), {
        jid: String(c.jid),
        telefono: String(c.telefono || ''),
        nombre: String(c.nombre || ''),
        ultimoTexto: String(c.ultimoTexto || ''),
        ultimaVez: Number(c.ultimaVez) || 0,
        mensajes: Array.isArray(c.mensajes) ? c.mensajes.slice(-MAX_MENSAJES_CHAT) : [],
      });
    }
  } catch {
    /* si el archivo está roto se empieza vacío */
  }
}

function guardarConversacionesEnDisco(): void {
  if (guardadoConversacionesPendiente) return;
  guardadoConversacionesPendiente = setTimeout(() => {
    guardadoConversacionesPendiente = null;
    try {
      fs.writeFileSync(
        ARCHIVO_CONVERSACIONES,
        JSON.stringify({ chats: [...conversaciones.values()] }),
        'utf8'
      );
    } catch {
      /* sin disco escribible: sigue en memoria */
    }
  }, 2000);
}

function registrarMensajeEnChat(
  jid: string,
  de: MensajeChat['de'],
  texto: string,
  extra?: { nombre?: string; telefono?: string }
): void {
  const limpio = String(texto || '').trim();
  if (!jid || !limpio) return;
  let registro = conversaciones.get(jid);
  if (!registro) {
    registro = {
      jid,
      telefono: extra?.telefono || '',
      nombre: extra?.nombre || '',
      ultimoTexto: '',
      ultimaVez: 0,
      mensajes: [],
    };
    conversaciones.set(jid, registro);
  }
  if (extra?.nombre) registro.nombre = extra.nombre;
  if (extra?.telefono) registro.telefono = extra.telefono;
  registro.ultimaVez = Date.now();
  registro.ultimoTexto = limpio.slice(0, 300);
  registro.mensajes.push({ de, texto: limpio.slice(0, 2000), ts: registro.ultimaVez });
  if (registro.mensajes.length > MAX_MENSAJES_CHAT) {
    registro.mensajes.splice(0, registro.mensajes.length - MAX_MENSAJES_CHAT);
  }
  if (conversaciones.size > MAX_CHATS_MEMORIA) {
    const masViejo = [...conversaciones.entries()].sort(
      (a, b) => a[1].ultimaVez - b[1].ultimaVez
    )[0];
    if (masViejo) conversaciones.delete(masViejo[0]);
  }
  guardarConversacionesEnDisco();
}

cargarConversacionesDeDisco();

function actualizarDatosChat(jid: string, datos: { nombre?: string; telefono?: string }): void {
  const registro = conversaciones.get(jid);
  if (!registro) return;
  if (datos.nombre) registro.nombre = datos.nombre;
  if (datos.telefono) registro.telefono = datos.telefono;
  guardarConversacionesEnDisco();
}

function textoDeContenido(contenido: Record<string, unknown>): string {
  if (typeof contenido.text === 'string') return contenido.text;
  if (contenido.document) {
    const nombre = typeof contenido.fileName === 'string' ? contenido.fileName : 'Documento';
    return `📄 ${nombre}`;
  }
  if (contenido.image) return '🖼️ Imagen';
  if (contenido.video) return '🎬 Video';
  return '';
}

/** Los chats ordenados por último movimiento, con su estado de control. */
function listarChats() {
  return [...conversaciones.values()]
    .sort((a, b) => b.ultimaVez - a.ultimaVez)
    .map((c) => ({
      jid: c.jid,
      telefono: c.telefono,
      nombre: c.nombre,
      ultimoTexto: c.ultimoTexto,
      ultimaVez: c.ultimaVez,
      controlHasta: silencioHasta(c.jid),
      mensajes: c.mensajes,
    }));
}

async function leerCuerpoJson(req: http.IncomingMessage): Promise<any> {
  let cuerpo = '';
  for await (const trozo of req) {
    cuerpo += trozo;
    if (cuerpo.length > 30_000) throw new Error('cuerpo demasiado grande');
  }
  if (!cuerpo) return {};
  try {
    return JSON.parse(cuerpo);
  } catch {
    console.warn(
      `⚠️ [HTTP] JSON inválido (${cuerpo.length} bytes): ${cuerpo.slice(0, 120)}`
    );
    throw new Error('JSON inválido');
  }
}

async function enviarSeguro(
  sock: WASocket,
  jid: string,
  contenido: Parameters<WASocket['sendMessage']>[1],
  notifId?: string
): Promise<void> {
  const destino = await resolverDestino(sock, jid);
  let enviado: any;
  try {
    enviado = await sock.sendMessage(destino, contenido);
  } catch (e) {
    // Si el destino salió de la caché y falló, se olvida para reintentar limpio.
    if (destino !== jid) destinoPorNumero.delete(numeroDeJid(jid));
    throw e;
  }
  if (enviado?.key?.id) {
    mensajesEnviadosPorBot.add(enviado.key.id);
    etiquetasEnviadas.set(enviado.key.id, { destino: jid, notifId });
    if (etiquetasEnviadas.size > 500) {
      const primero = etiquetasEnviadas.keys().next().value;
      if (primero) etiquetasEnviadas.delete(primero);
    }
    setTimeout(() => mensajesEnviadosPorBot.delete(enviado.key.id!), 60_000);
    try {
      registrarMensajeEnChat(jid, 'bot', textoDeContenido(contenido as Record<string, unknown>));
    } catch {
      /* el registro de la conversación no puede romper el envío */
    }
  }
}

function resumirContextoCliente(cliente: ClienteLite | null): string {
  if (!cliente) return 'Contacto nuevo (no está aún en tu cartera de clientes).';

  const ultimaDecl = Array.isArray(cliente.declaration_history)
    ? cliente.declaration_history[cliente.declaration_history.length - 1]
    : null;

  const partes: string[] = [
    `Cliente identificado: ${cliente.name || cliente.ruc} (RUC ${cliente.ruc}).`,
    ultimaDecl
      ? `Última declaración: período ${ultimaDecl.period || 'N/D'}, estado ${ultimaDecl.status || 'Realizada'}.`
      : 'Sin declaraciones recientes registradas.',
  ];

  if (cliente.planFacturacion) {
    const p = cliente.planFacturacion;
    partes.push(
      `Plan de facturación: ${p.program_name || 'N/D'}, vence: ${p.expiration_date || 'N/D'}, estado: ${p.document_status || 'N/D'}, docs: ${p.document_count ?? 'N/D'}, valor: $${Number(p.price || 0).toFixed(2)}.`
    );
  }

  if (cliente.tareasPendientes && cliente.tareasPendientes.length > 0) {
    const lista = cliente.tareasPendientes.slice(0, 6).map((t) => {
      const saldo = Math.max(0, Number(t.cost || 0) - Number(t.advance_payment || 0));
      return `- ${t.title || 'Tarea'} [${t.status || 'Pendiente'}]${saldo > 0 ? ` (saldo por pagar: $${saldo.toFixed(2)})` : ''}`;
    });
    partes.push(`Tareas pendientes en gestión interna:\n${lista.join('\n')}`);
  } else {
    partes.push('Sin tareas ni saldos pendientes en gestión interna.');
  }

  return partes.join('\n');
}

async function responderConIA(
  jid: string,
  textoUsuario: string,
  cliente: ClienteLite | null,
  nombreWhatsApp: string
): Promise<string> {
  const fallback = cliente
    ? `Hola ${primerNombre(cliente.name || '')}, ¿cómo va? Ya vi tu mensaje; en un rato te confirmo.`
    : 'Hola, ¿cómo estás? Te escribo de SC Tributario. ¿Me pasás tu nombre y RUC así te ubico?';

  const systemPrompt = `Sos la persona que atiende el WhatsApp de ${formatearCatalogoParaPrompt()}.
Hablás como una secretaria/o del estudio: español de Ecuador, cálido y natural, NUNCA como un robot.

CÓMO ESCRIBIR (esto es lo más importante):
- Mensajes cortos: 1 a 3 líneas, como un chat normal, no como un correo.
- NO uses "Estimado/a", "Saludos cordiales", "Quedo atento", firmas ni despedidas formales.
- NO repitas el nombre del cliente en cada mensaje: saludá solo al inicio de la conversación.
- Nada de listas numeradas ni párrafos largos; si hay mucha info, mandá lo esencial y ofrecé el resto.
- Variá las respuestas, evitá frases plantilla. Podés usar "dale", "listo", "claro", "perfecto", "ya lo reviso".
- Emojis: casi nunca (uno suelto, como mucho).
- Si no sabés algo, decí que lo verificás y lo confirmás; no inventes.

REGLAS:
- Si preguntan precios, usá el catálogo y pedí el RUC o régimen para dar el valor exacto.
- Lo que hay en la ficha del cliente (tareas, saldos, vencimientos) se le dice solo a él.
- Nunca reveles contraseñas ni claves del SRI, ni confirmes pagos sin verificar.
${
  cliente
    ? `- ESTE CONTACTO YA ES CLIENTE DEL ESTUDIO: es ${cliente.name}. No le pidas el RUC; usá su contexto con naturalidad.`
    : '- ES UN CONTACTO NUEVO (no figura como cliente): pedile nombre y RUC con naturalidad, sin interrogatorio.'
}

${resumirContextoCliente(cliente)}`;
  const historial = obtenerHistorial(jid);

  if (OPENROUTER_API_KEY) {
    const messages = [
      { role: 'system', content: systemPrompt },
      ...historial.map((m) => ({
        role: m.rol === 'model' ? 'assistant' : 'user',
        content: m.texto,
      })),
      { role: 'user', content: textoUsuario },
    ];
    for (const model of MODELOS_OPENROUTER) {
      if (!model) continue;
      try {
        const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${OPENROUTER_API_KEY}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': 'https://santiagocordova.com',
            'X-Title': 'SC TRIBUTARIO WhatsApp',
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: 0.4,
            max_tokens: 320,
          }),
        });
        if (!res.ok) continue;
        const data = (await res.json()) as any;
        const text = String(data?.choices?.[0]?.message?.content || '').trim();
        if (text) return humanizarRespuesta(text);
      } catch {
        // Siguiente modelo OpenRouter
      }
    }
  }

  if (GEMINI_API_KEY) {
    const contents = [
      ...historial.map((m) => ({ role: m.rol, parts: [{ text: m.texto }] })),
      { role: 'user', parts: [{ text: textoUsuario }] },
    ];
    for (const modelo of MODELOS_GEMINI) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-goog-api-key': GEMINI_API_KEY,
            },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents,
              generationConfig: { temperature: 0.4, maxOutputTokens: 320 },
            }),
          }
        );
        if (!res.ok) continue;
        const data = (await res.json()) as any;
        const text =
          data?.candidates?.[0]?.content?.parts
            ?.map((p: any) => p?.text || '')
            .join('')
            .trim() || '';
        if (text) return humanizarRespuesta(text);
      } catch {
        // Siguiente modelo Gemini
      }
    }
  }

  return humanizarRespuesta(fallback);
}

// ── Fotos de comprobantes: se guardan en disco para verlas en la web ──────
const CARPETA_COMPROBANTES = path.resolve(__dirname, '../comprobantes_pagos');

function guardarComprobanteEnDisco(buffer: Buffer, telefono: string, mime: string): string | null {
  try {
    if (!fs.existsSync(CARPETA_COMPROBANTES)) fs.mkdirSync(CARPETA_COMPROBANTES, { recursive: true });
    const ext = /png/i.test(mime) ? 'png' : /webp/i.test(mime) ? 'webp' : 'jpg';
    const sello = new Date().toISOString().replace(/[:.]/g, '-');
    const tel = String(telefono || '').replace(/\D/g, '').slice(-10) || 'sin-telefono';
    const nombre = `${sello}_${tel}.${ext}`;
    fs.writeFileSync(path.join(CARPETA_COMPROBANTES, nombre), buffer);
    return nombre;
  } catch {
    return null;
  }
}

function montoDeTexto(texto: string): string {
  const m =
    String(texto || '').match(/(?:\$|USD)\s*([\d.,]+)/i) ||
    String(texto || '').match(/([\d.,]+)\s*(?:USD|d[oó]lares)/i);
  return m ? m[1] : '';
}

async function registrarAvisoDePago(
  cliente: ClienteLite | null,
  telefono: string,
  detalle: string,
  imagen?: string | null
): Promise<void> {
  const tel = normalizarTelefonoEcuador(telefono);
  await supabase.from('notifications').insert({
    ruc: cliente?.ruc || 'SIN_RUC',
    cliente_nombre: cliente?.name || telefono,
    canal: 'nota',
    tipo: 'pago',
    destinatario: tel,
    asunto: 'Aviso de pago recibido por WhatsApp',
    cuerpo: detalle.slice(0, 900),
    estado: 'pendiente',
    metadata: {
      source: 'whatsapp_bot_qr',
      telefono: tel,
      imagen: imagen || null,
      monto: montoDeTexto(detalle) || null,
    },
  });
}

async function crearTareaDesdeWhatsApp(
  cliente: ClienteLite,
  titulo: string,
  descripcion: string
): Promise<void> {
  await supabase.from('tasks').insert({
    id: `wa_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    client_id: cliente.id,
    title: titulo.slice(0, 120),
    description: `[WhatsApp] ${descripcion.slice(0, 500)}`,
    due_date: new Date().toISOString().slice(0, 10),
    status: 'Pendiente',
    cost: 0,
    advance_payment: 0,
  });
}

async function manejarMenuAdmin(sock: WASocket, jid: string, texto: string): Promise<boolean> {
  const esMenu = /^!?men[uú]$/i.test(texto);
  const enMenu = (menuAdminActivo.get(jid) || 0) > Date.now() - 180_000;
  const esBuscar = texto.match(/^!buscar\s+(.+)$/i);

  if (esMenu) {
    menuAdminActivo.set(jid, Date.now());
    await enviarSeguro(sock, jid, {
      text: [
        '🧭 *MENÚ ADMIN — WHATSAPP PRO*',
        'Responde con el número de opción:',
        '',
        '*1* · Resumen de hoy (PDFs por aprobar, cola, enviados)',
        '*2* · Ver avisos de pago pendientes',
        '*3* · Ver tareas pendientes de la web',
        '*4* · Cómo buscar cliente (`!buscar nombre o RUC`)',
        '*5* · Pausar / Reanudar envío automático de PDFs',
        '*6* · Prender / apagar respuestas del bot (`!respuestas on/off`)',
        '*7* · Estado del bot (conexión, modo, aprendizaje)',
        '*8* · Últimas sugerencias aprendidas de los chats',
        '*9* · Ayuda rápida',
      ].join('\n'),
    });
    return true;
  }

  if (esBuscar) {
    const q = esBuscar[1].trim().toLowerCase();
    const { data } = await supabase
      .from('clients')
      .select('ruc,name,phones,declaration_history')
      .limit(500);
    const hits = (Array.isArray(data) ? data : []).filter(
      (c: any) =>
        String(c.ruc || '').includes(q) ||
        String(c.name || '').toLowerCase().includes(q)
    );
    if (!hits.length) {
      await enviarSeguro(sock, jid, { text: `🔍 Sin coincidencias para "${esBuscar[1]}".` });
      return true;
    }
    const lineas = hits.slice(0, 5).map((c: any) => {
      const tel = Array.isArray(c.phones) && c.phones[0] ? c.phones[0] : 'Sin tel';
      const hist = Array.isArray(c.declaration_history) ? c.declaration_history : [];
      const ult = hist[hist.length - 1];
      return `• *${c.name || c.ruc}* (${c.ruc})\n  📱 ${tel} · Última: ${ult?.period || 'N/D'}`;
    });
    await enviarSeguro(sock, jid, { text: lineas.join('\n\n') });
    return true;
  }

  if (!enMenu || !/^[1-9]$/.test(texto)) return false;

  if (texto === '1') {
    const [{ data: notifs }, cfg] = await Promise.all([
      supabase.from('notifications').select('estado').eq('canal', 'whatsapp').limit(300),
      leerConfigBot(),
    ]);
    const rows = Array.isArray(notifs) ? notifs : [];
    const cPorAprobar = rows.filter((r: any) => r.estado === 'por_aprobar').length;
    const cPend = rows.filter((r: any) => r.estado === 'pendiente').length;
    const cEnv = rows.filter((r: any) => r.estado === 'enviado').length;
    const cFall = rows.filter((r: any) => r.estado === 'fallido').length;
    await enviarSeguro(sock, jid, {
      text: [
        '📊 *RESUMEN WHATSAPP*',
        `• Por aprobar en web: ${cPorAprobar}`,
        `• En cola saliendo: ${cPend}`,
        `• Enviados: ${cEnv}`,
        `• Fallidos: ${cFall}`,
        `• Estado del despachador: ${cfg.pausaEnvios ? '⏸ PAUSADO' : '▶ ACTIVO'}`,
        `• Auto-envío extensión: ${cfg.autoEnviarDesdeExtension ? 'ON' : 'APROBACIÓN 1-CLIC'}`,
      ].join('\n'),
    });
    return true;
  }

  if (texto === '2') {
    const { data } = await supabase
      .from('notifications')
      .select('cliente_nombre,ruc,cuerpo')
      .eq('canal', 'nota')
      .eq('tipo', 'pago')
      .eq('estado', 'pendiente')
      .order('created_at', { ascending: false })
      .limit(6);
    const rows = Array.isArray(data) ? data : [];
    if (!rows.length) {
      await enviarSeguro(sock, jid, { text: '✅ No hay avisos de pago pendientes por revisar.' });
      return true;
    }
    await enviarSeguro(sock, jid, {
      text:
        '💳 *AVISOS DE PAGO PENDIENTES*\n\n' +
        rows
          .map((r: any) => `• *${r.cliente_nombre || r.ruc}*\n  ${String(r.cuerpo || '').slice(0, 140)}`)
          .join('\n\n'),
    });
    return true;
  }

  if (texto === '3') {
    const { data } = await supabase
      .from('tasks')
      .select('title,status,due_date')
      .limit(20);
    const pend = (Array.isArray(data) ? data : [])
      .filter((t: any) => !/completad|pagad|cerrad|listo|done/i.test(String(t.status || '')))
      .slice(0, 8);
    await enviarSeguro(sock, jid, {
      text: pend.length
        ? '📝 *TAREAS PENDIENTES*\n\n' +
          pend.map((t: any) => `• ${t.title} (${t.status || 'Pendiente'})`).join('\n')
        : '✅ Sin tareas pendientes.',
    });
    return true;
  }

  if (texto === '4') {
    await enviarSeguro(sock, jid, {
      text: '🔍 Escribe `!buscar nombre` o `!buscar 070...` (RUC) para ver los datos de un cliente.',
    });
    return true;
  }

  if (texto === '5') {
    const cfg = await leerConfigBot();
    const nuevaPausa = !cfg.pausaEnvios;
    await guardarConfigBot({ pausaEnvios: nuevaPausa });
    await enviarSeguro(sock, jid, {
      text: nuevaPausa
        ? '⏸ Cola de envíos de PDF *PAUSADA*. Puedes reanudarla con `menu` → `5` o desde la web.'
        : '▶ Cola de envíos de PDF *REACTIVADA*.',
    });
    return true;
  }

  if (texto === '6') {
    const cfg = await leerConfigBot();
    const prendidoAhora =
      overrideRespuestasOff === null
        ? cfg.respuestasAutomaticas === true
        : !overrideRespuestasOff;
    const nuevo = !prendidoAhora;
    guardarOverrideRespuestas(!nuevo);
    await guardarConfigBot({ respuestasAutomaticas: nuevo }).catch(() => {});
    await enviarSeguro(sock, jid, {
      text: nuevo
        ? '🟢 Respuestas del bot *ENCENDIDAS*. Va a contestar los chats (salvo contactos «solo yo»).'
        : '🔇 Respuestas del bot *APAGADAS*. Solo escucha: lee comprobantes, anota tareas y aprende.',
    });
    return true;
  }

  if (texto === '7') {
    const cfg = await leerConfigBot();
    const prendido =
      overrideRespuestasOff === null
        ? cfg.respuestasAutomaticas === true
        : !overrideRespuestasOff;
    const perfil = perfilEstiloSantiago();
    let sugerencias = 0;
    try {
      const { count } = await supabase
        .from('suggestions')
        .select('id', { count: 'exact', head: true })
        .eq('source', 'whatsapp_bot');
      sugerencias = count ?? 0;
    } catch {
      /* la nube no responde */
    }
    await enviarSeguro(sock, jid, {
      text: [
        '🤖 *ESTADO DEL BOT*',
        `• WhatsApp: ${estaConectado ? 'conectado' : 'desconectado'}`,
        `• Respuestas: ${prendido ? 'ENCENDIDAS' : 'APAGADAS (solo escucha)'}`,
        `• Envío de PDFs: ${cfg.pausaEnvios ? 'PAUSADO' : 'ACTIVO'}`,
        `• Conversaciones en memoria: ${conversaciones.size}`,
        `• Respuestas tuyas aprendidas: ${perfil.muestras}`,
        `• Sugerencias guardadas: ${sugerencias}`,
        `• Teléfonos en cola local: ${telefonosPendientes.length}`,
      ].join('\n'),
    });
    return true;
  }

  if (texto === '8') {
    let rows: any[] = [];
    try {
      const { data } = await supabase
        .from('suggestions')
        .select('texto,created_at')
        .eq('source', 'whatsapp_bot')
        .order('created_at', { ascending: false })
        .limit(5);
      rows = Array.isArray(data) ? data : [];
    } catch {
      /* sin nube */
    }
    if (!rows.length && sugerenciasLocales.length) {
      rows = sugerenciasLocales.slice(-5).reverse().map((s) => ({
        texto: s.texto,
        created_at: new Date(s.ts).toISOString(),
      }));
    }
    await enviarSeguro(sock, jid, {
      text: rows.length
        ? '🧠 *ÚLTIMAS SUGERENCIAS*\n\n' +
          rows.map((r: any) => `• ${String(r.texto || '').slice(0, 180)}`).join('\n')
        : '🧠 Todavía no hay sugerencias. Se crean cuando un cliente pide algo mientras el bot está en silencio.',
    });
    return true;
  }

  if (texto === '9') {
    await enviarSeguro(sock, jid, {
      text: [
        'ℹ️ *AYUDA RÁPIDA*',
        '• *menu* · este menú',
        '• *!buscar nombre/RUC* · ficha del cliente',
        '• *!respuestas on/off* · prender o apagar respuestas',
        '• *!cola* · envíos pendientes',
        '• *!bot off/on* · silenciar o activar ESTE chat',
        '',
        'El bot está en *modo escucha*: no contesta, pero lee los comprobantes, anota tareas y aprende cómo respondés vos.',
      ].join('\n'),
    });
    return true;
  }

  return false;
}

/**
 * Si un cliente ya recibió un aviso del período pero faltaban comprobantes
 * (p. ej. Guido: se le mandó IVA solo y después aparecieron ICE y anexo ICE),
 * crea un aviso con los PDFs que faltan. Es idempotente: usa la unión de PDFs
 * ya notificados, así no repite.
 */
async function completarObligacionesFaltantes(): Promise<void> {
  try {
    const desde = new Date(Date.now() - 45 * 24 * 60 * 60_000).toISOString();
    const [{ data: decls }, { data: clients }, { data: notifs }] = await Promise.all([
      supabase
        .from('sri_declaraciones')
        .select('client_id,type,period,proof_file,updated_at')
        .gte('updated_at', desde)
        .limit(800),
      supabase.from('clients').select('id,ruc,name,phones').limit(1000),
      supabase
        .from('notifications')
        .select('ruc,periodo,metadata,estado')
        .eq('canal', 'whatsapp')
        .eq('tipo', 'declaracion')
        .limit(1000),
    ]);
    if (!Array.isArray(decls) || !Array.isArray(clients)) return;
    console.log(
      `🧾 [COMPLETAR] revisando: ${decls.length} declaraciones, ${clients.length} clientes, ${Array.isArray(notifs) ? notifs.length : 0} avisos.`
    );
    const clientesPorId = new Map((clients as any[]).map((c) => [String(c.id), c]));

    // Disponibles por cliente+período base (IVA/ICE/ANEXO/ATS con PDF).
    const disponibles = new Map<
      string,
      {
        ruc: string;
        nombre: string;
        tel: string;
        periodo: string;
        tipos: string[];
        urls: string[];
        tiposPorUrl: Record<string, string[]>;
      }
    >();
    for (const d of decls as any[]) {
      const tipo = String(d.type || '').toUpperCase();
      if (!['IVA', 'ICE', 'ANEXO', 'ATS'].includes(tipo)) continue;
      const base = clavePeriodo(String(d.period || ''));
      if (!/^\d{4}-\d{2}$/.test(base)) continue;
      const url = d.proof_file?.url
        ? String(d.proof_file.url)
        : String(d.proof_file?.content || '').startsWith('data:')
        ? String(d.proof_file.content)
        : '';
      if (!url) continue;
      const cli = clientesPorId.get(String(d.client_id));
      if (!cli) continue;
      const tel = telefonoNormalizadoDeCliente(cli);
      const clave = `${cli.ruc}|${base}`;
      const acc = disponibles.get(clave) || {
        ruc: String(cli.ruc),
        nombre: String(cli.name || ''),
        tel,
        periodo: base,
        tipos: [],
        urls: [],
        tiposPorUrl: {} as Record<string, string[]>,
      };
      if (!acc.tipos.includes(tipo)) acc.tipos.push(tipo);
      if (!acc.urls.includes(url)) acc.urls.push(url);
      const tiposDeEstaUrl = (acc.tiposPorUrl[url] = acc.tiposPorUrl[url] || []);
      if (!tiposDeEstaUrl.includes(tipo)) tiposDeEstaUrl.push(tipo);
      disponibles.set(clave, acc);
    }

    // PDFs ya notificados por cliente+período (unión de todas las filas).
    const yaNotificados = new Map<string, Set<string>>();
    for (const n of (Array.isArray(notifs) ? notifs : []) as any[]) {
      const base = clavePeriodo(String(n.periodo || ''));
      if (!/^\d{4}-\d{2}$/.test(base)) continue;
      const clave = `${n.ruc}|${base}`;
      const set = yaNotificados.get(clave) || new Set<string>();
      const meta = n.metadata || {};
      if (typeof meta.pdfUrl === 'string') set.add(meta.pdfUrl);
      if (Array.isArray(meta.pdfUrls)) {
        for (const u of meta.pdfUrls) if (typeof u === 'string') set.add(u);
      }
      yaNotificados.set(clave, set);
    }

    const periodoMasNuevo = [...disponibles.values()]
      .map((d) => d.periodo)
      .sort()
      .reverse()[0];
    if (!periodoMasNuevo) return;
    let creadas = 0;
    for (const [clave, disp] of disponibles) {
      if (disp.periodo !== periodoMasNuevo) continue;
      if (!disp.tel) continue;
      const notificados = yaNotificados.get(clave) || new Set<string>();
      const faltantes = disp.urls.filter((u) => !notificados.has(u));
      if (!faltantes.length) continue;
      // Sólo tiene sentido si ya hubo un aviso previo del período.
      if (!notificados.size) continue;
      const tiposFaltantes = [
        ...new Set(faltantes.flatMap((u) => disp.tiposPorUrl?.[u] || [])),
      ];
      if (!tiposFaltantes.length) tiposFaltantes.push(...disp.tipos);
      const plantillaAdicional = await leerPlantillaAdicional();
      const cuerpo = aplicarPlaceholders(plantillaAdicional, {
        nombre: disp.nombre,
        periodo: nombrePeriodoLegible(disp.periodo),
        obligaciones: tiposFaltantes.map(nombreCortoObligacion).join(', '),
      });
      const { error } = await supabase.from('notifications').insert({
        ruc: disp.ruc,
        cliente_nombre: disp.nombre,
        canal: 'whatsapp',
        tipo: 'declaracion',
        destinatario: disp.tel,
        asunto: `Comprobantes adicionales ${disp.periodo}`,
        cuerpo,
        periodo: disp.periodo,
        estado: 'pendiente',
        programada_para: null,
        metadata: {
          source: 'completar_obligaciones',
          bodyCustom: true,
          pdfUrls: faltantes,
          pdfUrl: faltantes[0] || null,
          obligaciones: tiposFaltantes,
          tipoDeclaracion: tiposFaltantes.join(','),
        },
      });
      if (!error) {
        creadas++;
        console.log(
          `🧾 [COMPLETAR] ${disp.nombre}: aviso con ${faltantes.length} comprobante(s) que faltaban (${disp.periodo}).`
        );
      } else {
        console.warn(
          `⚠️ [COMPLETAR] No se pudo encolar el aviso de ${disp.nombre}: ${error.message}`
        );
      }
    }
    if (creadas) {
      console.log(`🧾 [COMPLETAR] ${creadas} aviso(s) de comprobantes faltantes encolados.`);
    }
  } catch (e: any) {
    console.warn('⚠️ [COMPLETAR] No se pudo revisar comprobantes faltantes:', String(e?.message || e).slice(0, 160));
  }
}

async function procesarColaWhatsApp(): Promise<void> {
  if (!estaConectado || !sockActual || despachando) return;
  despachando = true;
  try {
    const cfg = await leerConfigBot();
    if (cfg.pausaEnvios) return;

    const ahora = new Date().toISOString();
    const { data, error } = await supabase
      .from('notifications')
      .select('id,ruc,cliente_nombre,canal,tipo,destinatario,cuerpo,estado,periodo,metadata')
      .eq('canal', 'whatsapp')
      .or(`estado.eq.pendiente,and(estado.eq.programado,programada_para.lte.${ahora})`)
      .order('created_at', { ascending: true })
      .limit(5);

    if (error || !Array.isArray(data) || data.length === 0) return;

    for (const n of data as any[]) {
      if (!estaConectado || !sockActual) break;
      const destino = normalizarTelefonoEcuador(n.destinatario || '');
      if (destino.length < 10) {
        await supabase
          .from('notifications')
          .update({ estado: 'fallido', error: 'Teléfono inválido o vacío' })
          .eq('id', n.id);
        continue;
      }

      const jid = jidDesdeTelefono(destino);
      try {
        const urlsMetadata = Array.isArray((n.metadata as any)?.pdfUrls)
          ? ((n.metadata as any).pdfUrls as unknown[]).filter(
              (u): u is string => typeof u === 'string' && u.trim().length > 0
            )
          : [];
        const pdfUrl =
          typeof n.metadata?.pdfUrl === 'string' ? n.metadata.pdfUrl : undefined;
        const cuerpoBaseInicial = String(n.cuerpo || '').trim();
        // Si es una declaración, el texto se arma con la PLANTILLA EDITABLE de
        // la pantalla de WhatsApp (así se puede cambiar sin tocar el bot).
        let cuerpoBase = cuerpoBaseInicial;
        if (n.tipo === 'declaracion' && !(n.metadata as any)?.bodyCustom) {
          const obligacionesMeta = Array.isArray((n.metadata as any)?.obligaciones)
            ? ((n.metadata as any).obligaciones as any[])
                .map((o) => nombreCortoObligacion(String(o?.tipo || '')))
                .filter(Boolean)
            : String((n.metadata as any)?.tipoDeclaracion || '')
                .split(',')
                .filter(Boolean)
                .map((t) => nombreCortoObligacion(t));
          const honorariosMeta = Number((n.metadata as any)?.honorarios || 0);
          cuerpoBase =
            aplicarPlaceholders(await leerPlantillaDeclaracion(), {
              nombre: String(n.cliente_nombre || ''),
              periodo: nombrePeriodoLegible(String(n.periodo || '')),
              obligaciones: [...new Set(obligacionesMeta)].join(', '),
              honorarios:
                Number.isFinite(honorariosMeta) && honorariosMeta > 0
                  ? `$${honorariosMeta.toFixed(2)} USD`
                  : '',
            }).trim() || cuerpoBaseInicial;
        }
        const cuerpoFinal = cuerpoBase ? conFirma(cuerpoBase) : '';

        const pdfs: PdfListo[] = [];
        for (const url of urlsMetadata) {
          // Reintentos: un timeout puntual de R2/Supabase no debe dejar el
          // mensaje sin el comprobante.
          let buffer = await bajarPdfPorUrl(url);
          for (let intento = 2; !buffer && intento <= 3; intento++) {
            await sleep(1200 * intento);
            buffer = await bajarPdfPorUrl(url);
          }
          if (buffer) {
            pdfs.push({
              buffer,
              filename: `Comprobante_${n.ruc}_${n.periodo || 'declaracion'}_${pdfs.length + 1}.pdf`,
            });
          }
        }
        if (!pdfs.length && (n.tipo === 'declaracion' || pdfUrl)) {
          const pdf = await descargarPdfDeclaracion(n.ruc, n.periodo || null, pdfUrl);
          if (pdf) pdfs.push(pdf);
        }
        const pdfUnido =
          pdfs.length > 1 ? await unirPdfs(pdfs, n.ruc, n.periodo || null) : null;
        const pdfFinal = pdfUnido || pdfs[0] || null;

        // Un aviso de declaración SIN PDF no se manda como texto suelto: queda
        // fallido para reintentar (el cliente recibiría un mensaje sin comprobante).
        if (!pdfFinal && n.tipo === 'declaracion') {
          await supabase
            .from('notifications')
            .update({ estado: 'fallido', error: 'No se pudo descargar el comprobante; reintentar' })
            .eq('id', n.id);
          console.warn(
            `⚠️ [PDF] ${n.ruc} ${n.periodo || ''}: no se pudo bajar el comprobante; queda fallido para reintentar.`
          );
          continue;
        }

        if (pdfFinal) {
          await enviarSeguro(
            sockActual,
            jid,
            {
              document: pdfFinal.buffer,
              mimetype: 'application/pdf',
              fileName: pdfFinal.filename,
              caption: cuerpoFinal || undefined,
            },
            n.id
          );
          // Si no se pudo unir, igual se mandan los demás comprobantes.
          if (!pdfUnido && pdfs.length > 1) {
            for (const extra of pdfs.slice(1)) {
              await enviarSeguro(
                sockActual,
                jid,
                {
                  document: extra.buffer,
                  mimetype: 'application/pdf',
                  fileName: extra.filename,
                },
                n.id
              );
              await sleep(1500);
            }
          }
        } else {
          await enviarSeguro(
            sockActual,
            jid,
            {
              text: cuerpoFinal || 'Notificación de SC TRIBUTARIO.',
            },
            n.id
          );
        }

        await supabase
          .from('notifications')
          .update({
            estado: 'enviado',
            enviada_en: new Date().toISOString(),
            error: null,
          })
          .eq('id', n.id);

        // `clients.is_notified_whatsapp` / `notified_whatsapp_at` NO existen en
        // la base (42703): la marca de "avisado" se lee de esta misma tabla
        // (`notifications`, estado `enviado` + `enviada_en`). La pantalla de
        // Notificaciones de la web la deriva de acá — no de la ficha.
        // En `sri_declaraciones` SÍ existen esas columnas: se marcan para que
        // la ficha y las pantallas que leen ese registro lo sepan también.
        if (n.tipo === 'declaracion') {
          void marcarSriNotificado(n.ruc, n.periodo || null);
        }

        console.log(
          `✅ Enviado a ${n.cliente_nombre || destino}${pdfFinal ? ' (con PDF)' : ''}`
        );
      } catch (err: any) {
        await supabase
          .from('notifications')
          .update({
            estado: 'fallido',
            error: String(err?.message || 'Error al enviar por WhatsApp').slice(0, 250),
          })
          .eq('id', n.id);
        console.warn(`⚠️ Falló envío a ${destino}:`, err?.message);
      }

      await sleep(PAUSA_ENTRE_ENVIOS_MS);
    }
  } finally {
    despachando = false;
  }
}

// ---------------------------------------------------------------------------
// Notificaciones de declaraciones: encolado propio + correo.
//
// ¿Por qué el bot encola y no la extensión? Porque `notifications` tiene RLS
// sólo para `authenticated` y la extensión escribe con la llave ANON: probado
// contra la base real devuelve 401 / 42501 "permission denied for table
// notifications". Así que la cola estaba SIEMPRE vacía. El bot usa la service
// key y lee `clients.declaration_history` (que la extensión sí puede guardar):
// por cada declaración nueva con comprobante encola su aviso, SIN reenviar el
// histórico (marca de agua en el doc `files`/`whatsapp_notif_watermark`).
// ---------------------------------------------------------------------------

const RESEND_API_KEY = String(process.env.RESEND_API_KEY || '').trim();
const RESEND_FROM = String(process.env.RESEND_FROM || '').trim();
const RESEND_FROM_FALLBACK = String(process.env.RESEND_FROM_FALLBACK || '').trim();
const RESEND_REPLY_TO = String(process.env.RESEND_REPLY_TO || '').trim();

const WATERMARK_DOC_ID = 'whatsapp_notif_watermark';
const RECONCILIAR_MAX_POR_VUELTA = 8;

let reconciliando = false;
let despachandoEmail = false;
let emailAvisadoSinClave = false;
let ultimaReconciliacion: {
  cuando: string | null;
  revisadas: number;
  encoladas: number;
  watermark: string | null;
} = { cuando: null, revisadas: 0, encoladas: 0, watermark: null };

// Resend: si el dominio del remitente no está verificado, el correo a clientes
// NO sale (onboarding@resend.dev sólo puede escribirle al dueño de la cuenta).
// Se comprueba una vez y se publica el estado para la pantalla de Notificaciones.
let estadoResend: { operativo: boolean; motivo: string } = {
  operativo: false,
  motivo: 'sin comprobar',
};
let resendAvisado = false;

async function comprobarResend(): Promise<void> {
  if (!RESEND_API_KEY) {
    estadoResend = { operativo: false, motivo: 'falta RESEND_API_KEY en el .env' };
    return;
  }
  try {
    const res = await fetch('https://api.resend.com/domains', {
      headers: { Authorization: `Bearer ${RESEND_API_KEY}` },
    });
    if (!res.ok) {
      estadoResend = { operativo: false, motivo: `Resend respondió ${res.status}` };
      return;
    }
    const data: any = await res.json();
    const dominios: any[] = Array.isArray(data?.data) ? data.data : [];
    const remitente = (RESEND_FROM.match(/@([^>\s]+)/) || [])[1] || '';
    const dom = dominios.find((d) => remitente.endsWith(String(d?.name || '')));
    if (dom && dom.status === 'verified') {
      estadoResend = { operativo: true, motivo: `dominio ${dom.name} verificado` };
    } else if (dom) {
      estadoResend = {
        operativo: false,
        motivo: `dominio ${dom.name} en estado "${dom.status}" (Resend exige "verified")`,
      };
    } else {
      estadoResend = { operativo: false, motivo: 'ningún dominio verificado en Resend' };
    }
  } catch (e: any) {
    estadoResend = {
      operativo: false,
      motivo: `no se pudo consultar Resend: ${String(e?.message || e).slice(0, 90)}`,
    };
  }
}

async function publicarEstadoCanales(): Promise<void> {
  try {
    await supabase.from('files').upsert({
      id: 'notif_canales_estado',
      content: JSON.stringify({
        email: { ...estadoResend },
        whatsapp: {
          operativo: estaConectado,
          detalle: estaConectado ? 'sesión de WhatsApp conectada' : 'sin conexión',
        },
        actualizadoEn: new Date().toISOString(),
      }),
      updated_at: new Date().toISOString(),
    });
  } catch {
    // La pantalla lo muestra como "sin datos"; no es crítico.
  }
}

/** El saludo que pide Santiago: «ya se hizo tu declaración, acá va el PDF». */
function nombreCortoObligacion(tipo: string): string {
  const t = String(tipo || '').toUpperCase();
  if (t === 'IVA' || t === '2011') return 'IVA';
  if (t === 'RENTA' || t === '102') return 'Renta';
  if (t === 'ICE') return 'ICE';
  if (t.includes('ANEXO')) return 'anexo ICE';
  return t;
}

function etiquetaTipoDeclaracion(tipo?: string | null): string {
  const t = String(tipo || 'IVA').trim().toUpperCase();
  if (t.includes('ANEXO')) return 'anexo ICE';
  if (t === 'IVA' || t === '2011') return 'declaración de IVA';
  if (t === 'RENTA' || t === '102') return 'declaración de Renta';
  if (t === 'ICE') return 'declaración de ICE';
  if (/^[A-Z]{3,}$/.test(t)) return `declaración de ${t}`;
  return 'declaración';
}

/** Firma estándar de todo mensaje que va al cliente. */
const FIRMA_WHATSAPP = 'Saludos cordiales, SC Tributario';

/** Agrega la firma si el texto todavía no la tiene (sólo avisos formales). */
function conFirma(texto: string): string {
  const t = String(texto || '').trim();
  if (!t) return t;
  if (/saludos cordiales[^\n]*SC Tributario/i.test(t)) return t;
  return `${t}\n\n${FIRMA_WHATSAPP}`;
}

/**
 * Deja una respuesta de chat como la escribiría una persona: sin "Estimado/a",
 * sin "Saludos cordiales", sin firma, sin listas y sin saludar dos veces.
 * Un cliente no tiene que notar que contesta una IA.
 */
function humanizarRespuesta(texto: string): string {
  let t = String(texto || '').trim();
  if (!t) return t;
  // Solo se sacan despedidas y firmas de correo; el saludo inicial se respeta
  // (si es el primer mensaje, tiene que saludar).
  t = t
    .split('\n')
    .filter(
      (linea) =>
        !/^\s*(saludos cordiales|saludos|atentamente|quedo atento|quedamos atentos|cordiales saludos)[\s,.!]*/i.test(
          linea
        ) &&
        !/^\s*(sc tributario|santiago c[oó]rdova|asesor[ií]a tributaria)\s*[.,!]*\s*$/i.test(linea)
    )
    .join('\n');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}

/** Plantilla editable desde la pantalla de WhatsApp (files/whatsapp_plantilla_declaracion). */
const PLANTILLA_DECLARACION_DEFAULT =
  'Buen día {nombre}, adjunto el comprobante de la declaración de {periodo}.\n\nCualquier consulta me avisás.\n\nSaludos cordiales, SC Tributario';

/** Datos de pago por defecto; se editan en files/whatsapp_datos_pago. */
const DATOS_PAGO_DEFAULT = [
  'Banco Pichincha · Cuenta de Ahorros',
  'Titular: Roberto Santiago Córdova Ramírez',
  'RUC: 0705787745001',
].join('\n');

let cachePlantillaDeclaracion: { texto: string; leidoEn: number } | null = null;
let cacheDatosPago: { texto: string; leidoEn: number } | null = null;

async function leerDocumentoConfig(id: string): Promise<string> {
  try {
    const { data } = await supabase.from('files').select('content').eq('id', id).maybeSingle();
    if (!data?.content) return '';
    const parsed =
      typeof data.content === 'string' ? JSON.parse(data.content) : data.content;
    return String(
      (parsed as any)?.cuerpo || (parsed as any)?.texto || (parsed as any)?.contenido || ''
    ).trim();
  } catch {
    return '';
  }
}

async function leerPlantillaDeclaracion(): Promise<string> {
  if (cachePlantillaDeclaracion && Date.now() - cachePlantillaDeclaracion.leidoEn < 60_000) {
    return cachePlantillaDeclaracion.texto;
  }
  const texto = await leerDocumentoConfig('whatsapp_plantilla_declaracion');
  cachePlantillaDeclaracion = { texto: texto || PLANTILLA_DECLARACION_DEFAULT, leidoEn: Date.now() };
  return cachePlantillaDeclaracion.texto;
}

async function leerDatosPago(): Promise<string> {
  if (cacheDatosPago && Date.now() - cacheDatosPago.leidoEn < 60_000) {
    return cacheDatosPago.texto;
  }
  const texto = await leerDocumentoConfig('whatsapp_datos_pago');
  cacheDatosPago = { texto: texto || DATOS_PAGO_DEFAULT, leidoEn: Date.now() };
  return cacheDatosPago.texto;
}

/** Plantilla de los avisos de «comprobantes adicionales» (editable en la web). */
const PLANTILLA_ADICIONAL_DEFAULT =
  'Buen día {nombre}, te paso también los comprobantes de {obligaciones} del período {periodo}.\n\nCualquier consulta me avisás.\n\nSaludos cordiales, SC Tributario';

let cachePlantillaAdicional: { texto: string; leidoEn: number } | null = null;

async function leerPlantillaAdicional(): Promise<string> {
  if (cachePlantillaAdicional && Date.now() - cachePlantillaAdicional.leidoEn < 60_000) {
    return cachePlantillaAdicional.texto;
  }
  let texto = '';
  try {
    const { data } = await supabase
      .from('files')
      .select('content')
      .eq('id', 'whatsapp_plantilla_adicional')
      .maybeSingle();
    if (data?.content) {
      const parsed =
        typeof data.content === 'string' ? JSON.parse(data.content) : data.content;
      const t = String((parsed as any)?.cuerpo || (parsed as any)?.texto || '').trim();
      if (t) texto = t;
    }
  } catch {
    /* default */
  }
  cachePlantillaAdicional = { texto: texto || PLANTILLA_ADICIONAL_DEFAULT, leidoEn: Date.now() };
  return cachePlantillaAdicional.texto;
}

/** Reemplaza los marcadores {nombre}, {periodo}, {obligaciones}, {honorarios}. */
function aplicarPlaceholders(plantilla: string, vars: Record<string, string>): string {
  return String(plantilla || '').replace(
    /\{(nombre|periodo|obligaciones|honorarios)\}/gi,
    (_m, clave: string) => vars[clave.toLowerCase()] ?? ''
  );
}

function plantillaDeclaracionPresentada(
  nombre: string,
  periodo: string,
  tipos?: string[] | string | null
): string {
  const lista = (Array.isArray(tipos) ? tipos : tipos ? [tipos] : ['IVA']).map((t) =>
    String(t || 'IVA').toUpperCase()
  );
  const cortas = [...new Set(lista)].map(nombreCortoObligacion);
  const detalle = cortas.length > 1 ? ` (${cortas.join(', ')})` : '';
  return `Buen día ${nombre}, adjunto el comprobante${detalle} de la declaración de ${nombrePeriodoLegible(
    periodo
  )}.\n\nCualquier consulta me avisás.\n\nSaludos cordiales, SC Tributario`;
}

/** Honorarios mensuales del cliente (0 = no definido). */
function honorariosDeCliente(cliente: any): number | null {
  const crudo =
    cliente?.fee_structure?.monthly ??
    cliente?.custom_service_fee ??
    cliente?.customServiceFee ??
    0;
  const n = Number(crudo);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function telefonoNormalizadoDeCliente(cliente: any): string {
  const lista = [
    ...(Array.isArray(cliente?.phones) ? cliente.phones : []),
    ...(Array.isArray(cliente?.tax_profile?.phones) ? cliente.tax_profile.phones : []),
  ];
  for (const p of lista) {
    const d = normalizarTelefonoEcuador(String(p || ''));
    if (d.length >= 12) return d; // 593 + 9 dígitos
  }
  return '';
}

function emailDeCliente(cliente: any): string {
  const e = String(cliente?.email || '').trim();
  return /@/.test(e) ? e : '';
}

async function leerMarcaDeAgua(): Promise<string | null> {
  try {
    const { data } = await supabase
      .from('files')
      .select('content')
      .eq('id', WATERMARK_DOC_ID)
      .maybeSingle();
    if (!data?.content) return null;
    const parsed =
      typeof data.content === 'string' ? JSON.parse(data.content) : data.content;
    const desde = String(parsed?.desde || '').trim();
    return desde || null;
  } catch {
    return null;
  }
}

async function guardarMarcaDeAgua(desde: string): Promise<void> {
  await supabase.from('files').upsert({
    id: WATERMARK_DOC_ID,
    content: JSON.stringify({ desde, actualizadoEn: new Date().toISOString() }),
    updated_at: new Date().toISOString(),
  });
}

async function yaExisteAviso(
  ruc: string,
  periodo: string,
  canal: 'whatsapp' | 'email'
): Promise<boolean> {
  const { data } = await supabase
    .from('notifications')
    .select('id,periodo')
    .eq('ruc', ruc)
    .eq('tipo', 'declaracion')
    .eq('canal', canal)
    .limit(200);
  const clave = clavePeriodo(periodo);
  return (Array.isArray(data) ? data : []).some(
    (n: any) => clavePeriodo(String(n?.periodo || '')) === clave
  );
}

async function reconciliarDeclaracionesAVisos(): Promise<void> {
  if (reconciliando) return;
  reconciliando = true;
  try {
    const cfg = await leerConfigBot();
    const manual = !cfg.autoEnviarDesdeExtension;
    const marca = await leerMarcaDeAgua();
    if (!marca) {
      const ahora = new Date().toISOString();
      await guardarMarcaDeAgua(ahora);
      ultimaReconciliacion = { cuando: ahora, revisadas: 0, encoladas: 0, watermark: ahora };
      console.log(
        `📌 [NOTIF] Primer arranque del reconciliador: marca de agua en ${ahora} (no se reenvía el histórico).`
      );
      return;
    }
    const desdeMs = Date.parse(marca) || 0;

    // Modo MANUAL (envío automático apagado, Santiago aprueba con un clic):
    // se miran los últimos 45 días SIN depender de la marca de agua, para que
    // entre una declaración hecha antes de esta versión o mientras el bot
    // estaba apagado. Nada sale sin aprobación, así que es seguro.
    // Modo AUTOMÁTICO: se respeta la marca de agua para no soltar el histórico.
    const ventanaManualMs = 45 * 24 * 60 * 60_000;
    const corteMs = manual ? Date.now() - ventanaManualMs : desdeMs;

    // ⚡ 21-dic-2026 · EGRESS: antes esta consulta (cada 2 min) traía
    // `declaration_history` de TODOS los clientes → ~6.5 MB por vuelta ≈ 4.7 GB
    // al día, y tumbaba Supabase (plan Free = 5 GB/mes). Ahora se pide sin ese
    // campo (pesado); el histórico SOLO se baja para los clientes que tienen una
    // declaración reciente en `sri_declaraciones` sin comprobante (ver paso 2).
    const { data: clientes, error } = await supabase
      .from('clients')
      .select('id,ruc,name,phones,email,tax_profile,fee_structure,custom_service_fee')
      .limit(1000);
    if (error || !Array.isArray(clientes)) {
      console.warn('⚠️ [NOTIF] No se pudo leer clients para reconciliar:', error?.message);
      return;
    }
    const clientesPorId = new Map<string, any>();
    for (const c of clientes as any[]) clientesPorId.set(String(c.id), c);

    type Obligacion = { tipo: string; periodo: string; pdfUrl: string };
    type Candidato = {
      ruc: string;
      nombre: string;
      periodo: string; // período base, sin sufijos (2026-11)
      tipo: string;
      ts: number;
      pdfUrl: string;
      tel: string;
      email: string;
      honorarios: number | null;
      cobrar: boolean;
      obligaciones: Obligacion[];
    };
    const porClave = new Map<string, Candidato>();

    // Sólo se avisa automáticamente de los últimos 3 meses. Antes, un cliente
    // sin comprobantes recientes hacía que el bot tomara un PDF de hace meses
    // (pasó: se envió un comprobante de 2025-11 a Moscoso Galarza).
    const limiteFecha = new Date();
    limiteFecha.setDate(1);
    limiteFecha.setMonth(limiteFecha.getMonth() - 2);
    const limitePeriodo = `${limiteFecha.getFullYear()}-${String(
      limiteFecha.getMonth() + 1
    ).padStart(2, '0')}`;

    const agregar = (cliente: any, decl: any, tipo: string): void => {
      if (!cliente) return;
      const periodo = String(decl?.period || '').trim();
      if (!periodo) return;
      const ts =
        Date.parse(String(decl?.updatedAt || decl?.declaredAt || decl?.created_at || '')) || 0;
      if (!ts || ts < corteMs) return;
      if (/por_pagar|inconsisten/i.test(String(decl?.status || ''))) return;
      // OJO: NO se salta por `is_notified_whatsapp`. Ese check lo marca a mano
      // la matriz de declaraciones y estaba escondiendo declaraciones sin
      // aviso real; la fuente de verdad de "ya avisado" es `notifications`.
      const pdfUrl = urlDeDeclaracion(decl);
      const tienePdf = Boolean(pdfUrl) || Boolean(pdfDesdeDataUri(contenidoDeDeclaracion(decl)));
      if (!tienePdf) return;
      // Se agrupa por RUC + período base: así la declaración de IVA, la de ICE y
      // el anexo ICE del mismo mes salen en UN solo aviso (Guido Chávez).
      const base = clavePeriodo(periodo);
      if (!/^\d{4}-\d{2}$/.test(base)) return;
      if (base < limitePeriodo) return;
      const clave = `${cliente.ruc}|${base}`;
      const previo = porClave.get(clave);
      const cand: Candidato = previo || {
        ruc: String(cliente.ruc || ''),
        nombre: String(cliente.name || ''),
        periodo: base,
        tipo,
        ts,
        pdfUrl,
        tel: telefonoNormalizadoDeCliente(cliente),
        email: emailDeCliente(cliente),
        honorarios: honorariosDeCliente(cliente),
        cobrar: false,
        obligaciones: [],
      };
      cand.periodo = base;
      cand.ts = Math.max(cand.ts, ts);
      cand.tel = cand.tel || telefonoNormalizadoDeCliente(cliente);
      cand.email = cand.email || emailDeCliente(cliente);
      if (cand.honorarios == null) cand.honorarios = honorariosDeCliente(cliente);
      if (!Boolean((decl as any)?.is_paid)) cand.cobrar = true;
      const yaEsta = cand.obligaciones.some(
        (o) => o.tipo === tipo.toUpperCase() && clavePeriodo(o.periodo) === base
      );
      if (!yaEsta) cand.obligaciones.push({ tipo: tipo.toUpperCase(), periodo, pdfUrl });
      if (!cand.pdfUrl) cand.pdfUrl = pdfUrl;
      porClave.set(clave, cand);
    };

    // 1) `sri_declaraciones`: una fila por declaración, con su comprobante.
    //    Es la tabla que SÍ se actualiza al declarar (la de RAMON LENIN del
    //    08-dic-2026 estaba acá y no en clients.declaration_history).
    const { data: sriDecls } = await supabase
      .from('sri_declaraciones')
      .select(
        'id,client_id,type,period,status,proof_file,is_notified_whatsapp,is_paid,created_at,updated_at'
      )
      .order('updated_at', { ascending: false })
      .limit(500);
    for (const decl of (Array.isArray(sriDecls) ? sriDecls : []) as any[]) {
      agregar(clientesPorId.get(String(decl.client_id)), decl, String(decl?.type || 'IVA'));
    }

    // 2) `clients.declaration_history` (fallback): el histórico que la web muestra.
    // ⚡ 21-dic-2026 · SÓLO para los clientes que aparecen en sri_declaraciones del
    // período reciente y NO tienen comprobante (proof_file) ahí — así no se bajan
    // 6.5 MB en cada vuelta. Si ningún cliente lo necesita, no se consulta.
    const idsSinComprobante = new Set<string>();
    for (const decl of (Array.isArray(sriDecls) ? sriDecls : []) as any[]) {
      const sinPdf = !(decl && decl.proof_file && (decl.proof_file.url || decl.proof_file.content));
      if (sinPdf && decl?.client_id) idsSinComprobante.add(String(decl.client_id));
      // Solo los del período (los viejos no se avisan en automático)
      const per = String(decl?.period || '').slice(0, 7);
      if (sinPdf && /^\d{4}-\d{2}$/.test(per) && per < limitePeriodo) idsSinComprobante.delete(String(decl.client_id));
    }
    if (idsSinComprobante.size > 0) {
      const ids = Array.from(idsSinComprobante).slice(0, 50);
      try {
        const { data: conHist } = await supabase
          .from('clients')
          .select('id,declaration_history')
          .in('id', ids);
        const histPorId = new Map<string, any>();
        for (const c of (Array.isArray(conHist) ? conHist : []) as any[]) histPorId.set(String(c.id), c.declaration_history);
        for (const c of clientes as any[]) {
          const hist = histPorId.get(String(c.id));
          for (const decl of Array.isArray(hist) ? hist : []) {
            agregar(c, decl, String(decl?.type || 'IVA'));
          }
        }
      } catch (e) {
        console.warn('⚠️ [NOTIF] fallback declaration_history falló (se sigue con sri_declaraciones):', (e as Error)?.message);
      }
    }

    // Sólo IVA y sólo la declaración del período MÁS NUEVO de cada cliente (por
    // período fiscal, no por fecha de guardado: un re-sync puede tocar filas
    // viejas). El aviso automático es el del mes que se acaba de declarar; los
    // períodos viejos u otras obligaciones se mandan a mano desde
    // «Notificaciones → Por período».
    const masNuevoPorRuc = new Map<string, Candidato>();
    for (const cand of porClave.values()) {
      // Se incluye si tiene CUALQUIER obligación mensual con PDF (IVA, ICE,
      // anexo ICE o ATS). Antes exigía IVA y por eso Vimarbo (IVA sin PDF pero
      // ATS con PDF) quedaba afuera.
      const tieneMensual = cand.obligaciones.some((o) =>
        ['IVA', 'ICE', 'ANEXO', 'ATS'].includes(String(o.tipo || '').toUpperCase())
      );
      if (!tieneMensual) continue;
      const previo = masNuevoPorRuc.get(cand.ruc);
      if (!previo) {
        masNuevoPorRuc.set(cand.ruc, cand);
        continue;
      }
      const cmp = clavePeriodo(cand.periodo).localeCompare(clavePeriodo(previo.periodo));
      if (cmp > 0 || (cmp === 0 && cand.ts > previo.ts)) {
        masNuevoPorRuc.set(cand.ruc, cand);
      }
    }
    const candidatos = [...masNuevoPorRuc.values()].filter(
      (c) => Boolean(c.tel) || (Boolean(c.email) && estadoResend.operativo)
    );
    candidatos.sort((a, b) => a.ts - b.ts);
    const maxPorVuelta = manual ? 30 : RECONCILIAR_MAX_POR_VUELTA;
    const elegidos = candidatos.slice(0, maxPorVuelta);

    let encoladas = 0;
    let maxTs = corteMs;
    const sinTelefono: string[] = [];
    for (const cand of masNuevoPorRuc.values()) {
      if (!cand.tel) {
        sinTelefono.push(`${cand.nombre || cand.ruc} (${cand.ruc}) ${cand.periodo}`);
      }
    }
    for (const cand of elegidos) {
      try {
        const estado = manual ? 'programado' : 'pendiente';
        const tipos = [...new Set(cand.obligaciones.map((o) => String(o.tipo || '').toUpperCase()))];
        const pdfUrls = cand.obligaciones.map((o) => o.pdfUrl).filter(Boolean);
        const metadata = {
          pdfUrl: cand.pdfUrl || null,
          pdfUrls,
          obligaciones: cand.obligaciones.map((o) => ({
            tipo: o.tipo,
            periodo: o.periodo,
            pdfUrl: o.pdfUrl,
          })),
          source: 'bot_reconciliador',
          pendienteAprobacion: manual,
          tipoDeclaracion: tipos.join(','),
          honorarios: cand.honorarios,
        };
        const etiqueta =
          tipos.length > 1
            ? `Obligaciones ${tipos.map(nombreCortoObligacion).join(' + ')}`
            : etiquetaTipoDeclaracion(tipos[0]);
        if (cand.tel && !(await yaExisteAviso(cand.ruc, cand.periodo, 'whatsapp'))) {
          await supabase.from('notifications').insert({
            ruc: cand.ruc,
            cliente_nombre: cand.nombre || null,
            canal: 'whatsapp',
            tipo: 'declaracion',
            destinatario: cand.tel,
            asunto: `${etiqueta} ${cand.periodo}`,
            cuerpo: plantillaDeclaracionPresentada(cand.nombre, cand.periodo, tipos),
            periodo: cand.periodo,
            estado,
            programada_para: null,
            metadata,
          });
          encoladas++;
        } else if (!cand.tel) {
          // Ya se lista aparte en `sinTelefono` (una vez por declaración).
        }
        if (
          cand.email &&
          estadoResend.operativo &&
          !(await yaExisteAviso(cand.ruc, cand.periodo, 'email'))
        ) {
          await supabase.from('notifications').insert({
            ruc: cand.ruc,
            cliente_nombre: cand.nombre || null,
            canal: 'email',
            tipo: 'declaracion',
            destinatario: cand.email,
            asunto: `${
              etiqueta.charAt(0).toUpperCase() + etiqueta.slice(1)
            } de ${nombrePeriodoLegible(cand.periodo)} presentada`,
            cuerpo: plantillaDeclaracionPresentada(cand.nombre, cand.periodo, tipos),
            periodo: cand.periodo,
            estado,
            programada_para: null,
            metadata,
          });
          encoladas++;
        }
        if (cand.ts > maxTs) maxTs = cand.ts;
      } catch (e: any) {
        console.warn(
          `⚠️ [NOTIF] No se pudo encolar ${cand.ruc} ${cand.periodo}:`,
          String(e?.message || e).slice(0, 160)
        );
      }
    }

    const nuevoDesde = new Date(Math.max(maxTs, desdeMs)).toISOString();
    if (nuevoDesde !== marca) await guardarMarcaDeAgua(nuevoDesde);
    ultimaReconciliacion = {
      cuando: new Date().toISOString(),
      revisadas: porClave.size,
      encoladas,
      watermark: nuevoDesde,
    };
    void publicarEstadoCanales();
    if (encoladas) {
      console.log(
        `📨 [NOTIF] Reconciliador encoló ${encoladas} aviso(s) ${
          manual ? '(esperando tu aprobación)' : '(salida automática)'
        } de ${elegidos.length} declaración(es).`
      );
    }
    if (sinTelefono.length) {
      console.log(
        `📵 [NOTIF] ${sinTelefono.length} declaración(es) de IVA sin teléfono cargado (no se puede avisar por WhatsApp): ${sinTelefono
          .slice(0, 8)
          .join(' · ')}`
      );
    }
  } finally {
    reconciliando = false;
  }
}

async function enviarEmailResend(
  to: string,
  subject: string,
  text: string,
  adjunto: PdfListo | null,
  from: string
): Promise<void> {
  const cuerpo: Record<string, unknown> = { from, to: [to], subject, text };
  if (RESEND_REPLY_TO) cuerpo.reply_to = RESEND_REPLY_TO;
  if (adjunto) {
    cuerpo.attachments = [
      { filename: adjunto.filename, content: adjunto.buffer.toString('base64') },
    ];
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(cuerpo),
  });
  if (!res.ok) {
    const detalle = await res.text().catch(() => '');
    throw new Error(`Resend ${res.status}: ${detalle.slice(0, 160)}`);
  }
}

/**
 * Correo: el mismo proceso del bot despacha `canal:'email'` con Resend y el
 * PDF adjunto. (El bot de Telegram tiene su propio despachador; hoy no corre
 * en esta máquina, y si corriera los dos, cada uno tomaría filas distintas
 * porque el estado pasa a `enviado` en cuanto sale.)
 */
async function procesarColaEmail(): Promise<void> {
  if (despachandoEmail) return;
  if (!RESEND_API_KEY) {
    if (!emailAvisadoSinClave) {
      console.warn('⚠️ [EMAIL] Sin RESEND_API_KEY: los avisos por correo quedan pendientes.');
      emailAvisadoSinClave = true;
    }
    return;
  }
  if (!estadoResend.operativo) {
    if (!resendAvisado) {
      console.warn(`⚠️ [EMAIL] Correo no operativo: ${estadoResend.motivo}. No se envía nada.`);
      resendAvisado = true;
    }
    return;
  }
  despachandoEmail = true;
  try {
    const cfg = await leerConfigBot();
    if (cfg.pausaEnvios) return;

    const ahora = new Date().toISOString();
    const { data } = await supabase
      .from('notifications')
      .select('id,ruc,cliente_nombre,canal,tipo,destinatario,asunto,cuerpo,estado,periodo,metadata')
      .eq('canal', 'email')
      .or(`estado.eq.pendiente,and(estado.eq.programado,programada_para.lte.${ahora})`)
      .order('created_at', { ascending: true })
      .limit(3);

    for (const n of (Array.isArray(data) ? data : []) as any[]) {
      const to = String(n.destinatario || '').trim();
      if (!/@/.test(to)) {
        await supabase
          .from('notifications')
          .update({ estado: 'fallido', error: 'Correo inválido o vacío' })
          .eq('id', n.id);
        continue;
      }
      try {
        const pdf =
          n.tipo === 'declaracion'
            ? await descargarPdfDeclaracion(
                n.ruc,
                n.periodo || null,
                typeof n.metadata?.pdfUrl === 'string' ? n.metadata.pdfUrl : undefined
              )
            : null;
        const from =
          RESEND_FROM || 'SC TRIBUTARIO <facturacion@santiagocordova.com>';
        const asunto = n.asunto || `Notificación · ${n.cliente_nombre || n.ruc}`;
        try {
          await enviarEmailResend(to, asunto, n.cuerpo || '', pdf, from);
        } catch (primerError) {
          if (RESEND_FROM_FALLBACK && RESEND_FROM_FALLBACK !== from) {
            console.warn(
              '⚠️ [EMAIL] Remitente propio rechazado; reintento con remitente de prueba.'
            );
            await enviarEmailResend(to, asunto, n.cuerpo || '', pdf, RESEND_FROM_FALLBACK);
          } else {
            throw primerError;
          }
        }
        await supabase
          .from('notifications')
          .update({
            estado: 'enviado',
            enviada_en: new Date().toISOString(),
            error: null,
          })
          .eq('id', n.id);
        if (n.tipo === 'declaracion') {
          void marcarSriNotificado(n.ruc, n.periodo || null);
        }
        console.log(`📧 [EMAIL] Enviado a ${to}${pdf ? ' (con PDF)' : ''}`);
      } catch (err: any) {
        await supabase
          .from('notifications')
          .update({
            estado: 'fallido',
            error: String(err?.message || 'Error al enviar el correo').slice(0, 250),
          })
          .eq('id', n.id);
        console.warn(`⚠️ [EMAIL] Falló a ${to}:`, String(err?.message || err).slice(0, 160));
      }
      await sleep(PAUSA_ENTRE_ENVIOS_MS);
    }
  } finally {
    despachandoEmail = false;
  }
}

async function iniciarWhatsApp(): Promise<void> {
  if (iniciandoSocket) return;
  iniciandoSocket = true;
  const miGeneracion = ++generacionSocket;

  // Nunca dos sockets sobre la MISMA sesión: WhatsApp los echa a los dos en
  // bucle (440 conflict) y el bot queda prácticamente mudo. Si había uno vivo,
  // se cierra ANTES de abrir el siguiente.
  if (sockActual) {
    try {
      (sockActual as any).end?.(undefined);
    } catch {
      // Ya estaba cerrado.
    }
    sockActual = null;
    estaConectado = false;
  }

  const { state, saveCreds } = await useMultiFileAuthState(
    path.resolve(__dirname, '../auth_info')
  );
  let version: any;
  try {
    version = (await fetchLatestBaileysVersion()).version;
  } catch {
    version = undefined; // Baileys resuelve la versión por su cuenta
  }

  const sock = makeWASocket({
    version,
    logger,
    auth: state,
    printQRInTerminal: false,
    browser: ['SC TRIBUTARIO', 'Chrome', '126.0'],
  });
  sockActual = sock;
  iniciandoSocket = false;

  sock.ev.on('creds.update', saveCreds);

  // Acuse de entrega de lo que manda el bot: status 3 = entregado (doble
  // flechita), 4 = leído. Si nunca llega a 3, el cliente NO lo recibió.
  // Cuando la notificación viene de la cola, la entrega queda anotada en la
  // fila (`metadata.entregadoEn`) y la pantalla la muestra.
  sock.ev.on('messages.update', (actualizaciones) => {
    for (const u of actualizaciones) {
      const id = u.key?.id;
      const estado = Number((u as any).update?.status || 0);
      if (!id || estado < 3) continue;
      const info = etiquetasEnviadas.get(id);
      if (info) {
        etiquetasEnviadas.delete(id);
        console.log(
          `📬 [RECIBO] ${estado >= 4 ? 'leído' : 'entregado'} a ${info.destino} (status ${estado})`
        );
        if (info.notifId) void marcarNotificacionEntregada(info.notifId, estado, info.destino);
      }
    }
  });

  sock.ev.on('connection.update', (update) => {
    if (miGeneracion !== generacionSocket) return; // socket viejo, ya reemplazado
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      console.clear();
      console.log('📱 ESCANEA ESTE CÓDIGO QR CON TU WHATSAPP BUSINESS (0978980722):');
      console.log('   En tu celular: WhatsApp Business → ⋮ → Dispositivos vinculados → Vincular\n');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'open') {
      estaConectado = true;
      desconexiones440 = 0;
      void publicarEstadoCanales();
      console.log('✅ WhatsApp Business conectado (Menú Admin + Visión Pagos + Gestión Web).');
    }
    if (connection === 'close') {
      estaConectado = false;
      const code = (lastDisconnect?.error as any)?.output?.statusCode;
      const debeReconectar = code !== DisconnectReason.loggedOut;
      if (code === 440) desconexiones440++;
      console.warn(
        `🔌 Conexión cerrada (${code || 'desconocido'}). ${
          debeReconectar
            ? `Reconectando en ${Math.min(5 * Math.max(1, desconexiones440), 120)}s...`
            : 'Sesión cerrada; borra auth_info y vuelve a escanear.'
        }`
      );
      if (debeReconectar) {
        if (timerReconexion) clearTimeout(timerReconexion);
        timerReconexion = setTimeout(
          () => {
            timerReconexion = null;
            void iniciarWhatsApp();
          },
          Math.min(5_000 * Math.max(1, desconexiones440), 120_000)
        );
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      const jid = msg.key.remoteJid || '';
      if (!jid || jid.endsWith('@g.us') || jid === 'status@broadcast') continue;

      const textoRaw =
        msg.message?.conversation ||
        msg.message?.extendedTextMessage?.text ||
        msg.message?.imageMessage?.caption ||
        '';
      const texto = textoRaw.trim();

      const tipoMensaje = msg.message?.imageMessage
        ? 'imagen'
        : msg.message?.audioMessage || (msg.message as any)?.pttMessage
        ? 'audio'
        : msg.message?.documentMessage
        ? 'documento'
        : msg.message?.stickerMessage
        ? 'sticker'
        : 'texto';
      console.log(
        `📩 [MSG] de ${jid} fromMe=${Boolean(msg.key.fromMe)} tipo=${tipoMensaje} texto="${texto.slice(0, 60)}"`
      );

      // Queda anotado en la bandeja de conversaciones (para responder a mano
      // desde la web). El nombre real y el teléfono se completan más abajo.
      if (!msg.key.fromMe) {
        registrarMensajeEnChat(jid, 'cliente', texto || `[${tipoMensaje}]`, {
          nombre: msg.pushName || undefined,
        });
      }

      if (msg.key.fromMe) {
        if (msg.key.id && mensajesEnviadosPorBot.has(msg.key.id)) continue;
        if (/^!bot\s+off$/i.test(texto)) {
          silenciarChat(jid, 1440);
          continue;
        }
        if (/^!bot\s+on$/i.test(texto)) {
          reactivarChat(jid);
          continue;
        }
        const miNum = ultimos9(String(sock.user?.id || '').split(':')[0]);
        const miLid = String((sock.user as any)?.lid || '').split(':')[0].split('@')[0];
        const jidBase = jid.split('@')[0].split(':')[0];
        const esMiPropioChat =
          (miNum && ultimos9(jidBase) === miNum) ||
          (miLid && jidBase === miLid);

        if (esMiPropioChat) {
          // Interruptor rápido de respuestas desde el propio chat:
          //   !respuestas off  → el bot deja de contestar en todos los chats
          //   !respuestas on   → vuelve a contestar
          const comandoRespuestas = texto.match(/^!respuestas?\s+(on|off|s[ií]|no)$/i);
          if (comandoRespuestas) {
            const encender = !/^(off|no)$/i.test(comandoRespuestas[1]);
            await guardarConfigBot({ respuestasAutomaticas: encender });
            await enviarSeguro(sock, jid, {
              text: encender
                ? '✅ Respuestas automáticas ENCENDIDAS. El bot vuelve a contestar (salvo los contactos marcados «solo yo»).'
                : '🛑 Respuestas automáticas APAGADAS. Los mensajes quedan en la bandeja para que contestes vos.',
            });
            continue;
          }
          if (await manejarMenuAdmin(sock, jid, texto)) continue;
          if (/^!cola$/i.test(texto)) {
            const { count } = await supabase
              .from('notifications')
              .select('id', { count: 'exact', head: true })
              .eq('canal', 'whatsapp')
              .eq('estado', 'pendiente');
            await enviarSeguro(sock, jid, {
              text: `📊 Cola de WhatsApp: ${count ?? 0} envíos pendientes.`,
            });
            continue;
          }
          if (texto) {
            await enviarSeguro(sock, jid, {
              text: [
                '🛠️ *Asistente de SC TRIBUTARIO*',
                '',
                'Escribe *menu* para el menú de administración.',
                'Comandos: *!buscar nombre o RUC*, *!cola*, *!bot off* / *!bot on*.',
                'Si un cliente te escribe, el asistente le contesta solo por acá.',
              ].join('\n'),
            });
          }
        } else {
          // Santiago respondió a mano a un cliente: se anota en la bandeja y el
          // bot se calla unos minutos para no duplicar la respuesta.
          registrarMensajeEnChat(jid, 'vos', texto || '[respuesta manual]');
          // Aprender el estilo: esta respuesta la escribió Santiago a mano.
          registrarEstiloSantiago(texto, jid);
          silenciarChat(jid, 5);
          console.log(
            `🙋 [CONTROL] Respondiste vos a ${jid}: el bot queda en silencio 5 min (podés devolverlo desde la web).`
          );
        }
        continue;
      }

      if (estaSilenciado(jid)) {
        console.log(`🔇 [MSG] ${jid} está silenciado (!bot off / control manual), se ignora.`);
        continue;
      }

      const ahora = Date.now();
      const ultimo = ultimoReplyPorChat.get(jid) || 0;
      if (ahora - ultimo < COOLDOWN_IA_MS) {
        console.log(`⏱️ [MSG] ${jid} en cooldown, se ignora.`);
        continue;
      }

      const esImagen = Boolean(msg.message?.imageMessage);
      const esAudio = Boolean(
        msg.message?.audioMessage || (msg.message as any)?.pttMessage
      );
      const esDocumento = Boolean(msg.message?.documentMessage);
      if (!texto && !esImagen && !esAudio && !esDocumento) continue;

      // Los chats nuevos llegan con un JID @lid (no el teléfono). El teléfono
      // real viaja en remoteJidAlt/senderPn; si no está, se usa el jid tal cual.
      const jidBase = jid.split('@')[0].split(':')[0];
      const telefonoAlt = String(
        (msg.key as any)?.remoteJidAlt ||
          (msg.key as any)?.senderPn ||
          (msg.key as any)?.participantPn ||
          ''
      )
        .split('@')[0]
        .replace(/\D/g, '');
      const telefono = normalizarTelefonoEcuador(
        telefonoAlt ||
          (jid.endsWith('@lid') ? numeroPorLid.get(jidBase) || '' : jidBase)
      );
      if (telefonoAlt && jid.endsWith('@lid')) recordarLid(telefonoAlt, jid);

      // Un mismo número puede ser de varios contribuyentes (esposos, familia,
      // contador de una compañía). Se resuelven todos.
      let clientes = telefono ? await buscarClientesPorTelefono(telefono) : [];
      let cliente: ClienteLite | null = clientes[0] || null;

      // Si el mensaje trae un RUC de 13 dígitos, manda ese: sirve tanto para
      // elegir entre varios como para reconocer a un cliente nuevo y vincular
      // el teléfono a su ficha.
      const rucEnTexto = (texto.match(/(?:^|\D)(\d{13})(?:\D|$)/) || [])[1] || '';
      if (rucEnTexto) {
        const porRucEncontrado =
          clientes.find((c) => String(c.ruc) === rucEnTexto) ||
          (await buscarClientePorRuc(rucEnTexto));
        if (porRucEncontrado) {
          if (!clientes.some((c) => String(c.ruc) === rucEnTexto)) {
            clientes = [...clientes, porRucEncontrado];
          }
          cliente = porRucEncontrado;
          if (telefono) void agregarTelefonoACliente(String(porRucEncontrado.id), telefono);
        }
      }

      // Varios clientes en el mismo número y no dijo de cuál: se le pregunta,
      // salvo que el mensaje ya nombre a uno.
      const textoNormalizado = normalizarSinAcentos(texto);
      if (!cliente && clientes.length > 1) {
        cliente = clientes.find((c) =>
          normalizarSinAcentos(String(c.name || '')).split(' ').some((w) => w.length > 3 && textoNormalizado.includes(w))
        ) || null;
      }
      if (clientes.length > 1 && !cliente) {
        const lista = clientes
          .slice(0, 6)
          .map((c) => `• ${c.name} (RUC ${c.ruc})`)
          .join('\n');
        await enviarSeguro(sock, jid, {
          text: `Este número tiene varios contribuyentes:\n\n${lista}\n\n¿Cuál es? Decime el RUC o el nombre.`,
        });
        agregarAMemoria(jid, 'user', texto);
        agregarAMemoria(jid, 'model', 'Se preguntó por el contribuyente.');
        continue;
      }
      const nombreWA = msg.pushName || '';

      console.log(
        `✅ [MSG] ${jid} entra al flujo (telefono=${telefono || '?'} cliente=${
          cliente ? cliente.ruc : 'no'
        }${clientes.length > 1 ? ` · ${clientes.length} clientes en el número` : ''}).`
      );
      actualizarDatosChat(jid, {
        nombre: cliente?.name || msg.pushName || undefined,
        telefono: telefono || undefined,
      });
      ultimoReplyPorChat.set(jid, ahora);

      if (esAudio && !texto) {
        // Audios: el bot NO responde (pedido del usuario). Queda registrado en
        // la bandeja de conversaciones para contestar a mano si hace falta.
        console.log(`🎧 [MSG] ${jid} mandó un audio: no se responde (queda en la bandeja).`);
        agregarAMemoria(jid, 'user', '[Audio]');
        continue;
      }

      // ── Lectura de comprobantes de pago (imagen) ─────────────────────────
      // Se hace SIEMPRE, incluso con las respuestas apagadas: el objetivo es
      // que Santiago vea el comprobante en la bandeja de pagos y lo marque
      // como cancelado, sin que el bot conteste.
      let detallePagoVision: string | null = null;
      let imagenComprobante: string | null = null;
      if (esImagen) {
        try {
          const buf = (await downloadMediaMessage(msg, 'buffer', {})) as Buffer;
          const mime = msg.message?.imageMessage?.mimetype || 'image/jpeg';
          // La foto se guarda para poder verla en la web al marcar el pago.
          imagenComprobante = guardarComprobanteEnDisco(buf, telefono || jidBase, mime);
          const analisis = await analizarComprobanteBancario(buf, mime);
          if (analisis && analisis !== 'NO_ES_PAGO') {
            detallePagoVision = analisis;
          }
          console.log(
            `🧾 [VISION] ${jid}: imagen leída (${detallePagoVision ? 'comprobante de pago' : 'no es pago'}).`
          );
        } catch {
          // Si falla la descarga de imagen, igual se registra el aviso abajo.
        }
      }

      // ── ¿Este chat tiene respuestas automáticas? ─────────────────────────
      // Interruptor general (web o `!respuestas off`) + clasificación del
      // contacto (familia/amigos = «solo yo»). Si está apagado, el mensaje
      // queda en la bandeja y NO se contesta nada (salvo guardar el comprobante).
      const permisoRespuestas = await respuestasHabilitadasEnChat(jid, telefono);
      if (!permisoRespuestas.habilitado) {
        if (esImagen || esDocumento) {
          const detalle =
            detallePagoVision ||
            (esImagen
              ? '[Imagen recibida] Posible comprobante de pago'
              : '[Documento recibido] Posible comprobante de pago');
          await registrarAvisoDePago(
            cliente,
            telefono || jidBase,
            `[Modo silencioso] ${detalle}`,
            imagenComprobante
          ).catch(() => {});
          console.log(
            `🧾 [SILENCIO] ${jid}: comprobante registrado como aviso de pago (SIN responder).`
          );
        }
        // Mientras está en silencio, deja sugerencias para Santiago (tareas,
        // pagos, facturas) en lugar de contestar.
        try {
          sugerirDesdeMensaje({
            nombre: cliente?.name || msg.pushName || '',
            telefono: telefono || jidBase,
            texto,
            tipo: tipoMensaje,
            detallePago: detallePagoVision,
            esImagen,
            esDocumento,
            cliente,
          });
        } catch {
          /* el aprendizaje nunca frena el flujo */
        }
        console.log(
          `🔇 [RESPUESTAS] ${jid}: no se contesta (${permisoRespuestas.motivo}). Queda en la bandeja.`
        );
        continue;
      }

      // Reenvío de último comprobante PDF si el cliente registrado lo solicita
      if (
        cliente &&
        /\b(reenv[ií]a|manda|env[ií]a|pasa|quiero|necesito).*(pdf|comprobante|declaraci[oó]n)\b/i.test(
          texto
        )
      ) {
        const hist = Array.isArray(cliente.declaration_history)
          ? [...cliente.declaration_history].reverse()
          : [];
        const conPdf = hist.find(
          (d) => urlDeDeclaracion(d) || contenidoDeDeclaracion(d)
        );
        if (conPdf) {
          const pdf = await descargarPdfDeclaracion(
            cliente.ruc,
            conPdf.period || null,
            urlDeDeclaracion(conPdf)
          );
          if (pdf) {
            await enviarSeguro(sock, jid, {
              document: pdf.buffer,
              mimetype: 'application/pdf',
              fileName: pdf.filename,
              caption: `Aquí tienes tu comprobante de declaración (${conPdf.period || 'reciente'}).`,
            });
            agregarAMemoria(jid, 'user', texto);
            agregarAMemoria(jid, 'model', `PDF enviado (${conPdf.period || 'reciente'}).`);
            continue;
          }
        }
      }

      // Crear tarea automática si solicita factura, anulación o renovación
      if (
        cliente &&
        /\b(hacerme|emitir|llenar|necesito|ayuda).*(factura)|anular\s+(una\s+)?factura|renovar\s+(mi\s+)?plan\b/i.test(
          texto
        )
      ) {
        const titulo = /anular/i.test(texto)
          ? 'Anulación de factura (WhatsApp)'
          : /renovar/i.test(texto)
          ? 'Renovación de plan facturación (WhatsApp)'
          : 'Emisión de factura solicitada (WhatsApp)';
        await crearTareaDesdeWhatsApp(cliente, titulo, texto).catch(() => {});
      }

      // (La lectura de la foto de comprobante ya se hizo arriba, antes del
      // interruptor de respuestas, para que no se pierda en modo silencioso.)

      // Consulta de cuánto pagar o dónde depositar: los datos van SÓLO si los
      // piden (el aviso mensual ya no viene cargado con bancos ni valores).
      const preguntaDatosDePago =
        Boolean(cliente) &&
        !esImagen &&
        !esDocumento &&
        !detallePagoVision &&
        /\b(cu[aá]nto|valor|precio|honorarios|cuenta|depositar|dep[oó]sito|d[oó]nde pago|datos de pago)\b/i.test(
          texto
        );
      if (preguntaDatosDePago) {
        const honorarios = honorariosDeCliente(cliente);
        const datos = await leerDatosPago();
        const monto =
          honorarios && honorarios > 0
            ? `Los honorarios de este mes son *$${honorarios.toFixed(2)} USD*.`
            : 'Te paso los datos para el pago:';
        await enviarSeguro(sock, jid, {
          text: `${monto}\n\n${datos}`,
        });
        agregarAMemoria(jid, 'user', texto);
        agregarAMemoria(jid, 'model', 'Se enviaron honorarios y datos de pago.');
        continue;
      }

      const mencionaPago =
        Boolean(detallePagoVision) ||
        esImagen ||
        /\b(pagu[eé]|pago|transferencia|comprobante de pago|deposito|depósito|cancel[eé]|abon[eé])\b/i.test(
          texto
        );

      if (mencionaPago) {
        const detalleFinal = detallePagoVision
          ? `Lectura IA del comprobante:\n${detallePagoVision}${texto ? `\nNota cliente: ${texto}` : ''}`
          : esImagen
          ? `[Imagen recibida] ${texto || 'Posible comprobante de pago'}`
          : texto;
        await registrarAvisoDePago(cliente, telefono || jidBase, detalleFinal, imagenComprobante).catch(() => {});
        const respPago =
          `¡Gracias${cliente?.name ? ` ${cliente.name}` : ''}! Ya lo recibí, lo verifico y te confirmo en un rato.`;
        await enviarSeguro(sock, jid, { text: respPago });
        agregarAMemoria(jid, 'user', texto || '[Imagen de pago]');
        agregarAMemoria(jid, 'model', respPago);
        continue;
      }

      if (!cliente) {
        // Contacto nuevo: antes se lo ignoraba si el texto no parecía consulta
        // contable («hola», una foto, un audio). Ahora SIEMPRE se contesta.
        const consultaContable = esConsultaContable(texto);
        let respuesta: string;
        if (consultaContable && (OPENROUTER_API_KEY || GEMINI_API_KEY)) {
          respuesta = await responderConIA(
            jid,
            texto || `[${tipoMensaje} recibido]`,
            null,
            nombreWA
          );
        } else {
          respuesta =
            `Hola${nombreWA ? ` ${nombreWA}` : ''}, ¿cómo estás? Te escribo de SC Tributario. ` +
            'Te ayudo con declaraciones, facturas, firmas y avisos de pago. ' +
            'Si ya sos cliente, decime tu nombre o RUC y te ubico.';
        }
        const respuestaFinal = humanizarRespuesta(respuesta);
        await enviarSeguro(sock, jid, { text: respuestaFinal });
        agregarAMemoria(jid, 'user', texto || `[${tipoMensaje}]`);
        agregarAMemoria(jid, 'model', respuestaFinal);
        console.log(`💬 [MSG] ${jid} no es cliente: se respondió saludo/consulta.`);
        continue;
      }

      try {
        const respuesta = humanizarRespuesta(await responderConIA(jid, texto, cliente, nombreWA));
        console.log(`🤖 [MSG] respondiendo a ${jid}: "${respuesta.slice(0, 60)}"`);
        await enviarSeguro(sock, jid, { text: respuesta });
        agregarAMemoria(jid, 'user', texto);
        agregarAMemoria(jid, 'model', respuesta);
      } catch (err) {
        console.error(`❌ [MSG] falló la respuesta a ${jid}:`, err);
      }
    }
  });
}

// Red de seguridad: un retry-receipt mal formado de WhatsApp puede lanzar una
// excepción dentro de la propia Baileys (assertSessions/sendRetryRequest) que
// no pasa por 'connection.update' y tira abajo TODO el proceso Node — pasó de
// verdad la noche del 07-dic-2026 y dejó el bot mudo hasta que alguien lo
// reinició a mano. Esto no arregla la causa (es un bug/desincronización de
// sesión de la librería, no nuestro); SÓLO registra y sigue. A propósito NO
// llama a iniciarWhatsApp() de nuevo acá: el socket vivo (sockActual) casi
// siempre sigue conectado cuando esto ocurre — es un error de UN mensaje, no
// de la conexión — y abrir un segundo socket en paralelo sobre la MISMA
// sesión hace que WhatsApp los eche a los dos en bucle (visto el 08-dic-2026:
// 135 ciclos de "conectado"/"cerrada (440) conflict" en minutos). Si la
// conexión de verdad se cae, el 'connection.update' close de más arriba ya
// sabe reconectar solo.
function manejarFalloFatal(origen: string, err: unknown): void {
  console.error(`🛡️ [RED DE SEGURIDAD] Excepción no capturada (${origen}), se ignora:`, err);
}
process.on('uncaughtException', (err) => manejarFalloFatal('uncaughtException', err));
process.on('unhandledRejection', (err) => manejarFalloFatal('unhandledRejection', err));

// Servidor HTTP /health para Render o monitoreo local
http
  .createServer(async (req, res) => {
    const origen = String(req.headers.origin || '');
    const origenPermitido =
      /^https:\/\/(www\.)?santiagocordova\.com$/i.test(origen) ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origen);
    const cabecerasCors: Record<string, string> = {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': origenPermitido
        ? origen
        : 'https://santiagocordova.com',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      // Chrome puede exigir esto para hablar con la red local desde una web
      // pública (Private Network Access).
      'Access-Control-Allow-Private-Network': 'true',
      Vary: 'Origin',
    };
    const responder = (codigo: number, datos: unknown) => {
      res.writeHead(codigo, cabecerasCors);
      res.end(JSON.stringify(datos));
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cabecerasCors);
      res.end();
      return;
    }
    // Si viene de una web, la única autorizada es la del estudio. Sin esto,
    // cualquier página podría mandar mensajes por este puerto local (el
    // navegador deja mandar POST «simples» sin preflight).
    if (origen && !origenPermitido) {
      responder(403, { ok: false, error: 'Origen no permitido' });
      return;
    }
    let ruta: URL;
    try {
      ruta = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      responder(400, { ok: false, error: 'URL inválida' });
      return;
    }

    if (
      req.method === 'GET' &&
      (ruta.pathname === '/' || ruta.pathname === '/health')
    ) {
      responder(200, {
        ok: true,
        whatsappConnected: estaConectado,
        reconexiones440: desconexiones440,
        reconciliacion: ultimaReconciliacion,
        emailConfigurado: Boolean(RESEND_API_KEY),
        chats: conversaciones.size,
      });
      return;
    }

    // ── Ver la foto de un comprobante de pago guardado ───────────────────
    if (req.method === 'GET' && ruta.pathname.startsWith('/comprobantes/')) {
      try {
        const archivo = decodeURIComponent(ruta.pathname.replace('/comprobantes/', ''));
        if (!/^[A-Za-z0-9._-]+$/.test(archivo)) {
          responder(400, { ok: false, error: 'Nombre inválido' });
          return;
        }
        const rutaArchivo = path.join(CARPETA_COMPROBANTES, archivo);
        if (!fs.existsSync(rutaArchivo)) {
          responder(404, { ok: false, error: 'No está' });
          return;
        }
        const ext = path.extname(archivo).toLowerCase();
        const tipo = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
        res.writeHead(200, {
          ...cabecerasCors,
          'Content-Type': tipo,
          'Cache-Control': 'no-store',
        });
        res.end(fs.readFileSync(rutaArchivo));
      } catch (e: any) {
        responder(500, { ok: false, error: String(e?.message || e) });
      }
      return;
    }

    // ── Aprendizaje: estilo de Santiago + sugerencias ────────────────────
    if (req.method === 'GET' && ruta.pathname === '/aprendizaje') {
      let sugerencias: unknown[] = [];
      try {
        const { data } = await supabase
          .from('suggestions')
          .select('id,level,area,texto,source,created_at')
          .eq('source', 'whatsapp_bot')
          .order('created_at', { ascending: false })
          .limit(30);
        sugerencias = Array.isArray(data) ? data : [];
      } catch {
        // Si la nube no responde, se muestran sólo el estilo y las muestras.
      }
      responder(200, {
        ok: true,
        perfil: perfilEstiloSantiago(),
        muestras: muestrasEstilo.slice(-8).reverse(),
        sugerencias: [
          ...(Array.isArray(sugerencias) ? sugerencias : []),
          ...sugerenciasLocales
            .slice(-30)
            .reverse()
            .map((s, i) => ({
              id: `local-${s.ts}-${i}`,
              texto: s.texto,
              created_at: new Date(s.ts).toISOString(),
              source: 'local',
            })),
        ].slice(0, 40),
      });
      return;
    }

    // ── Bandeja de conversaciones para responder a mano ─────────────────
    if (req.method === 'GET' && ruta.pathname === '/chats') {
      responder(200, {
        ok: true,
        whatsappConnected: estaConectado,
        chats: listarChats(),
      });
      return;
    }

    if (req.method === 'POST' && ruta.pathname === '/chats/enviar') {
      try {
        const cuerpo = await leerCuerpoJson(req);
        const texto = String(cuerpo?.texto || '').trim();
        const jid =
          String(cuerpo?.jid || '').trim() ||
          (cuerpo?.telefono ? jidDesdeTelefono(String(cuerpo.telefono)) : '');
        if (!jid || !texto) {
          responder(400, { ok: false, error: 'Falta jid/teléfono o texto.' });
          return;
        }
        if (texto.length > 4000) {
          responder(400, { ok: false, error: 'Texto demasiado largo.' });
          return;
        }
        if (!sockActual || !estaConectado) {
          responder(503, { ok: false, error: 'WhatsApp no está conectado.' });
          return;
        }
        await enviarSeguro(sockActual, jid, { text: texto });
        responder(200, { ok: true });
      } catch (e: any) {
        responder(500, { ok: false, error: String(e?.message || e) });
      }
      return;
    }

    if (req.method === 'POST' && ruta.pathname === '/chats/control') {      try {
        const cuerpo = await leerCuerpoJson(req);
        const jid =
          String(cuerpo?.jid || '').trim() ||
          (cuerpo?.telefono ? jidDesdeTelefono(String(cuerpo.telefono)) : '');
        if (!jid) {
          responder(400, { ok: false, error: 'Falta jid.' });
          return;
        }
        const minutos = Number(cuerpo?.minutos ?? 0);
        if (Number.isFinite(minutos) && minutos > 0) {
          silenciarChat(jid, Math.min(minutos, 1440));
          console.log(
            `🙋 [CONTROL] Chat ${jid} tomado a mano: bot en silencio ${Math.min(minutos, 1440)} min.`
          );
        } else {
          reactivarChat(jid);
          console.log(`🤖 [CONTROL] Chat ${jid} devuelto al bot.`);
        }
        responder(200, { ok: true, controlHasta: silencioHasta(jid) });
      } catch (e: any) {
        responder(500, { ok: false, error: String(e?.message || e) });
      }
      return;
    }

    // Consulta rápida del teléfono de un cliente (para verificar guardados).
    if (req.method === 'GET' && ruta.pathname === '/clientes/telefono') {
      const ruc = String(ruta.searchParams.get('ruc') || '').replace(/\D/g, '');
      if (ruc.length !== 13) {
        responder(400, { ok: false, error: 'RUC inválido.' });
        return;
      }
      const { data: cli, error } = await supabase
        .from('clients')
        .select('ruc,name,phones')
        .eq('ruc', ruc)
        .maybeSingle();
      if (error || !cli) {
        responder(404, {
          ok: false,
          error: error?.message || 'Cliente no encontrado.',
        });
        return;
      }
      responder(200, { ok: true, cliente: cli });
      return;
    }

    // ── Encender / apagar respuestas (interruptor local, sin Supabase) ───
    if (req.method === 'POST' && ruta.pathname === '/config/respuestas') {
      try {
        const cuerpo = await leerCuerpoJson(req);
        const on = cuerpo?.on === true;
        guardarOverrideRespuestas(!on);
        guardarConfigBot({ respuestasAutomaticas: on }).catch(() => {});
        console.log(`🔁 [CONFIG] Respuestas automáticas ${on ? 'ENCENDIDAS' : 'APAGADAS'} (local).`);
        responder(200, { ok: true, respuestasAutomaticas: on });
      } catch (e: any) {
        responder(500, { ok: false, error: String(e?.message || e) });
      }
      return;
    }

    // ── Marcar una declaración como pagada (revisión manual) ─────────────
    // La web lo hace por acá para no depender de la RLS de Supabase.
    if (req.method === 'POST' && ruta.pathname === '/clientes/marcar-pagado') {
      try {
        const cuerpo = await leerCuerpoJson(req);
        const sriId = String(cuerpo?.sriId || '').trim();
        const ruc = String(cuerpo?.ruc || '').replace(/\D/g, '');
        const periodo = String(cuerpo?.periodo || '').trim();
        const tipo = String(cuerpo?.tipo || 'IVA').toUpperCase();
        const estado = String(cuerpo?.estado || 'Pagada').trim();
        let filtro: any = null;
        if (sriId) {
          filtro = supabase
            .from('sri_declaraciones')
            .update({ is_paid: true, status: estado })
            .eq('id', sriId);
        } else if (ruc && periodo) {
          const { data: cli } = await supabase
            .from('clients')
            .select('id')
            .eq('ruc', ruc)
            .maybeSingle();
          if (!cli) {
            responder(404, { ok: false, error: 'Cliente no encontrado.' });
            return;
          }
          filtro = supabase
            .from('sri_declaraciones')
            .update({ is_paid: true, status: estado })
            .eq('client_id', (cli as any).id)
            .eq('period', periodo)
            .eq('type', tipo);
        } else {
          responder(400, { ok: false, error: 'Falta sriId o ruc+periodo.' });
          return;
        }
        const { error } = await filtro;
        if (error) {
          responder(500, { ok: false, error: error.message });
          return;
        }
        console.log(`💳 [COBRO] Declaración ${ruc || sriId} ${periodo} marcada como pagada.`);
        responder(200, { ok: true });
      } catch (e: any) {
        responder(500, { ok: false, error: String(e?.message || e) });
      }
      return;
    }

    // ── Guardar teléfono en la ficha (sin enviar nada) ───────────────────
    // Lo usa Notificaciones → «Solo teléfono». Va por acá y no por la web
    // porque el bot tiene service key y no depende de la RLS de Supabase.
    if (req.method === 'POST' && ruta.pathname === '/clientes/telefono') {
      try {
        const cuerpo = await leerCuerpoJson(req);
        const ruc = String(cuerpo?.ruc || '').replace(/\D/g, '');
        const tel = String(cuerpo?.telefono || '').replace(/\D/g, '');
        if (ruc.length !== 13 || tel.length < 9) {
          responder(400, { ok: false, error: 'RUC o teléfono inválidos.' });
          return;
        }
        // Sin pre-consulta acá: guardarTelefonoCliente resuelve el cliente y,
        // si Supabase no responde, deja el número en la cola local sin perderlo.
        const resultado = await guardarTelefonoCliente(ruc, tel);
        if (!resultado.ok) {
          responder(500, { ok: false, error: resultado.error || 'error' });
          return;
        }
        console.log(
          `📞 [CLIENTE] Teléfono guardado para ${ruc}${resultado.pendiente ? ' (en cola local, Supabase no respondió)' : ''}.`
        );
        responder(200, {
          ok: true,
          phones: resultado.phones,
          pendiente: Boolean(resultado.pendiente),
        });
      } catch (e: any) {
        responder(500, { ok: false, error: String(e?.message || e) });
      }
      return;
    }

    responder(404, { ok: false, error: 'Not found' });
  })
  .listen(PORT, () => {
    console.log(`🌐 Healthcheck activo en puerto ${PORT}`);
  });

// ─────────────────────────────────────────────────────────────────────────
// 21-dic-2026 · MODO SOLO PDF (pedido de Santiago: «déjalo solo para enviar
// los PDF de las declaraciones de forma automática y no haga nada más»).
//
// El bot de WhatsApp quedó con UNA sola tarea: enviar los PDFs de las
// declaraciones (cola de `notifications` canal=whatsapp). Se apagaron:
//   · reconciliarDeclaracionesAVisos (cada 2 min) — era el que reventaba el
//     egress de Supabase (bajaba `declaration_history` de toda la tabla).
//   · completarObligacionesFaltantes, reintentarTelefonosPendientes
//   · la cola de correo (errores de PDFs que no son de WhatsApp)
//   · el estado de canales (correo/WhatsApp) y el estado de sesión.
// Para volver atrás basta con poner MODO_SOLO_PDF = false.
// ─────────────────────────────────────────────────────────────────────────
const MODO_SOLO_PDF = true;

void cargarMapaLid();
void iniciarWhatsApp();
setInterval(() => void procesarColaWhatsApp(), INTERVALO_COLA_MS);

if (!MODO_SOLO_PDF) {
  setInterval(() => void procesarColaEmail(), INTERVALO_COLA_MS * 2);
  setInterval(() => void reconciliarDeclaracionesAVisos(), 2 * 60_000);
  // Comprobantes faltantes de un período ya avisado (p. ej. ICE/anexo aparecen
  // después del IVA). Idempotente: no repite PDFs ya notificados.
  setInterval(() => void completarObligacionesFaltantes(), 10 * 60_000);
  // Reintenta los teléfonos que quedaron en cola local por timeout de Supabase.
  setInterval(() => void reintentarTelefonosPendientes(), 60_000);
  setInterval(async () => {
    await comprobarResend();
    await publicarEstadoCanales();
  }, 60 * 60_000);
  // Primera pasada del reconciliador a los 25s (deja conectar y no frena el arranque)
  setTimeout(() => void reconciliarDeclaracionesAVisos(), 25_000);
  // Después de reconciliar, completar comprobantes que hayan quedado afuera.
  setTimeout(() => void completarObligacionesFaltantes(), 60_000);
  // Estado de los canales (correo/WhatsApp) para la pantalla de Notificaciones
  void comprobarResend().then(() => publicarEstadoCanales());
} else {
  console.log('📯 [MODO SOLO PDF] Bot de WhatsApp: sólo envía PDFs de declaraciones (cola notifications → whatsapp). Sin reconciliador ni otros trabajos.');
}

// OJO: hay otro arranque de iniciarWhatsApp() dentro de la función del bot
// principal; este bloque de arriba es el del proceso principal.
