import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  Clock,
  ExternalLink,
  MessageCircle,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Send,
  Settings,
  ShieldCheck,
  Trash2,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import { supabase } from '../services/supabase';
import { NotificacionesScreen } from './NotificacionesScreen';
import {
  actualizarEstado,
  crearNotificaciones,
  honorariosDeCliente,
  Notificacion,
  plantilla,
  telefonoDe,
} from '../services/notifications';
import { estadoAlCobrar } from '../services/complianceEngine';
import { useAppStore } from '../store/useAppStore';
import type { Screen } from '../types';
import type { Client, Declaration } from '../types/client';

interface WhatsAppScreenProps {
  navigate: (screen: Screen) => void;
  clients: Client[];
}

interface WhatsAppBotConfig {
  autoEnviarDesdeExtension: boolean;
  pausaEnvios: boolean;
  /** Interruptor general de respuestas del bot en los chats. */
  respuestasAutomaticas: boolean;
  actualizadoEn: string;
}

const CONFIG_DOC_ID = 'whatsapp_bot_config';
const PLANTILLA_DOC_ID = 'whatsapp_plantilla_declaracion';
const DATOS_PAGO_DOC_ID = 'whatsapp_datos_pago';
const CONTACTOS_DOC_ID = 'whatsapp_contactos';
const RESPUESTA_PAGO_DOC_ID = 'whatsapp_respuesta_pago';
const GRUPOS_PAGO_DOC_ID = 'grupos_pago';
const PLANTILLA_ADICIONAL_DOC_ID = 'whatsapp_plantilla_adicional';

const PLANTILLA_ADICIONAL_DEFAULT =
  'Buen día {nombre}, te paso también los comprobantes de {obligaciones} del período {periodo}.\n\nCualquier consulta me avisás.\n\nSaludos cordiales, SC Tributario';

interface GrupoPago {
  id: string;
  nombre: string;
  telefono: string;
  miembros: string[];
  montoMensual: number;
  activo?: boolean;
}
/** Respuesta por defecto cuando el cliente avisa que pagó (editable). */
const RESPUESTA_PAGO_DEFAULT = 'Muy amable, estimado. ¡Gracias!';

/** Mensaje por defecto: corto, el que le gusta a Santiago. */
const PLANTILLA_DEFAULT =
  'Buen día {nombre}, adjunto el comprobante de la declaración de {periodo}.\n\nCualquier consulta me avisás.\n\nSaludos cordiales, SC Tributario';

const DATOS_PAGO_DEFAULT = [
  'Banco Pichincha · Cuenta de Ahorros',
  'Titular: Roberto Santiago Córdova Ramírez',
  'RUC: 0705787745001',
].join('\n');

/** Servidor local que expone el bot para la bandeja de conversaciones. */
const BOT_LOCAL_URL = 'http://127.0.0.1:3901';

interface MensajeConversacion {
  de: 'cliente' | 'bot' | 'vos';
  texto: string;
  ts: number;
}

interface Conversacion {
  jid: string;
  telefono: string;
  nombre: string;
  ultimoTexto: string;
  ultimaVez: number;
  controlHasta: number;
  mensajes: MensajeConversacion[];
}

/**
 * «Por aprobar» hoy se representa con `estado: 'programado'` + `programada_para: null`
 * + `metadata.pendienteAprobacion` (el CHECK de la base NO acepta 'por_aprobar').
 * Se aceptan las dos formas para no romper filas viejas.
 */
const esPendienteAprobacion = (n: Notificacion): boolean =>
  (n.estado as string) === 'por_aprobar' ||
  (n.estado === 'programado' &&
    !n.programada_para &&
    Boolean(n.metadata?.pendienteAprobacion));

export const WhatsAppScreen: React.FC<WhatsAppScreenProps> = ({ navigate, clients }) => {
  const [config, setConfig] = useState<WhatsAppBotConfig>({
    autoEnviarDesdeExtension: false,
    pausaEnvios: false,
    // Por defecto el bot está en silencio: sólo escucha y registra comprobantes.
    respuestasAutomaticas: false,
    actualizadoEn: '',
  });
  const [savingConfig, setSavingConfig] = useState(false);
  const [notificaciones, setNotificaciones] = useState<Notificacion[]>([]);
  const [loading, setLoading] = useState(true);
  // 23-dic-2026 · 5 pestañas limpias: Comprobantes · Conversaciones · Pagos · Bandeja · Ajustes
  const [tab, setTab] = useState<'comprobantes' | 'conversaciones' | 'pagos' | 'bandeja' | 'ajustes'>('comprobantes');
  const [filtroEstado, setFiltroEstado] = useState<string>('todos');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [plantillaCuerpo, setPlantillaCuerpo] = useState(PLANTILLA_DEFAULT);
  const [plantillaAdicional, setPlantillaAdicional] = useState(PLANTILLA_ADICIONAL_DEFAULT);
  const [datosPago, setDatosPago] = useState(DATOS_PAGO_DEFAULT);
  const [guardandoPlantilla, setGuardandoPlantilla] = useState(false);
  const [contactos, setContactos] = useState<
    Record<string, { modo?: 'auto' | 'manual'; etiqueta?: string; relacion?: string }>
  >({});
  const [respuestaPago, setRespuestaPago] = useState(RESPUESTA_PAGO_DEFAULT);
  const [guardandoRespuestaPago, setGuardandoRespuestaPago] = useState(false);
  const [pagoModal, setPagoModal] = useState<{
    nota: Notificacion;
    client: Client | null;
  } | null>(null);
  const [declSeleccionada, setDeclSeleccionada] = useState<string>('');
  const [marcarGrupo, setMarcarGrupo] = useState(false);
  const [gruposPago, setGruposPago] = useState<GrupoPago[]>([]);
  const [mostrarGrupos, setMostrarGrupos] = useState(false);
  const [nuevoGrupo, setNuevoGrupo] = useState<{
    nombre: string;
    telefono: string;
    monto: string;
    miembros: string[];
  }>({ nombre: '', telefono: '', monto: '', miembros: [] });
  const [busquedaGrupo, setBusquedaGrupo] = useState('');
  const [enviandoAck, setEnviandoAck] = useState(false);
  const updateClientStore = useAppStore((s) => s.updateClient);

  // ── Bandeja de conversaciones (tomar control del bot) ──
  const [conversaciones, setConversaciones] = useState<Conversacion[]>([]);
  const [botLocalOk, setBotLocalOk] = useState<boolean | null>(null);
  const [chatActivo, setChatActivo] = useState<string | null>(null);
  const [respuestaManual, setRespuestaManual] = useState('');
  const [enviandoManual, setEnviandoManual] = useState(false);
  const [encolandoTodos, setEncolandoTodos] = useState(false);
  const [minutosControl, setMinutosControl] = useState(60);
  const [tickChats, setTickChats] = useState(0);
  const [filtroRelacion, setFiltroRelacion] = useState<
    'todos' | 'mensual' | 'semestral' | 'familiar' | 'amigo'
  >('todos');
  const [baseBotOk, setBaseBotOk] = useState(BOT_LOCAL_URL);
  const [aprendizaje, setAprendizaje] = useState<{
    perfil?: {
      muestras?: number;
      largoPromedio?: number;
      emojis?: number;
      saludos?: string[];
      cierres?: string[];
      muletillas?: string[];
    };
    sugerencias?: Array<{ id?: string; texto?: string; created_at?: string }>;
  } | null>(null);

  const cargarAprendizaje = useCallback(async () => {
    for (const base of [BOT_LOCAL_URL, 'http://localhost:3901']) {
      try {
        const res = await fetch(`${base}/aprendizaje`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) continue;
        setAprendizaje(await res.json());
        return;
      } catch {
        // siguiente host
      }
    }
  }, []);

  useEffect(() => {
    void cargarAprendizaje();
    const id = window.setInterval(() => void cargarAprendizaje(), 25_000);
    return () => window.clearInterval(id);
  }, [cargarAprendizaje]);

  const cargarConversaciones = useCallback(async () => {
    for (const base of [BOT_LOCAL_URL, 'http://localhost:3901']) {
      try {
        const res = await fetch(`${base}/chats`, { cache: 'no-store' });
        if (!res.ok) throw new Error('sin respuesta');
        const data = (await res.json()) as {
          whatsappConnected?: boolean;
          chats?: Conversacion[];
        };
        const chats = Array.isArray(data?.chats) ? data.chats : [];
        setBaseBotOk(base);
        setConversaciones(chats);
        setBotLocalOk(Boolean(data?.whatsappConnected));
        setChatActivo((prev) => {
          if (prev && chats.some((c) => c.jid === prev)) return prev;
          return chats[0]?.jid || null;
        });
        return;
      } catch {
        // Se prueba el siguiente host (127.0.0.1 / localhost)
      }
    }
    setBotLocalOk(false);
  }, []);

  useEffect(() => {
    void cargarConversaciones();
    const id = window.setInterval(() => void cargarConversaciones(), 8000);
    return () => window.clearInterval(id);
  }, [cargarConversaciones, tickChats]);

  const chatVisible = useMemo(
    () => conversaciones.find((c) => c.jid === chatActivo) || null,
    [conversaciones, chatActivo],
  );

  /** Filtro por relación: separa clientes mensuales/semestrales de familia/amigos. */
  const conversacionesFiltradas = useMemo(() => {
    if (filtroRelacion === 'todos') return conversaciones;
    return conversaciones.filter((c) => {
      const rel = String(contactos[c.jid]?.relacion || '').toLowerCase();
      const etiqueta = String(contactos[c.jid]?.etiqueta || '').toLowerCase();
      if (filtroRelacion === 'familiar') return rel === 'familiar' || /famili/.test(etiqueta);
      if (filtroRelacion === 'amigo') return rel === 'amigo' || /amig/.test(etiqueta);
      return rel === filtroRelacion;
    });
  }, [conversaciones, contactos, filtroRelacion]);

  const nombreDeChat = (c: Conversacion): string =>
    c.nombre || c.telefono || String(c.jid).split('@')[0] || 'Chat';

  const controlActivo = Boolean(
    chatVisible && chatVisible.controlHasta && chatVisible.controlHasta > Date.now(),
  );

  const enviarRespuestaManual = async () => {
    const texto = respuestaManual.trim();
    if (!texto || !chatVisible) return;
    setEnviandoManual(true);
    try {
      const res = await fetch(`${baseBotOk}/chats/enviar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jid: chatVisible.jid, texto }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(data?.error || 'No se pudo enviar.');
      setRespuestaManual('');
      await cargarConversaciones();
    } catch (e) {
      setFeedback(
        `No se pudo enviar: ${e instanceof Error ? e.message : 'revisá que el bot esté corriendo'}`,
      );
      setTimeout(() => setFeedback(null), 4000);
    } finally {
      setEnviandoManual(false);
    }
  };

  /**
   * Clasificación permanente del contacto: 'auto' (bot siempre), 'manual'
   * (solo contestás vos) o vacío (usa el interruptor general). Se guarda en
   * files/whatsapp_contactos y el bot la lee al contestar.
   */
  const guardarClasificacionContacto = async (
    jid: string,
    modo: '' | 'auto' | 'manual',
    etiqueta?: string,
  ) => {
    const prev = contactos[jid] || {};
    const nuevo: { modo?: 'auto' | 'manual'; etiqueta?: string } = { ...prev };
    if (modo) nuevo.modo = modo;
    else delete nuevo.modo;
    if (etiqueta !== undefined) {
      const limpia = etiqueta.trim();
      if (limpia) nuevo.etiqueta = limpia;
      else delete nuevo.etiqueta;
    }
    const siguientes = { ...contactos };
    if (!nuevo.modo && !nuevo.etiqueta) delete siguientes[jid];
    else siguientes[jid] = nuevo;
    setContactos(siguientes);
    try {
      await supabase.from('files').upsert({
        id: CONTACTOS_DOC_ID,
        content: JSON.stringify(siguientes),
        updated_at: new Date().toISOString(),
      });
    } catch {
      setFeedback('No se pudo guardar la clasificación del contacto.');
      setTimeout(() => setFeedback(null), 3000);
    }
  };

  /** Relación del contacto (mensual/semestral/familiar/amigo…). */
  const guardarRelacionContacto = async (jid: string, relacion: string) => {
    const prev = contactos[jid] || {};
    const siguiente = { ...prev };
    if (relacion) siguiente.relacion = relacion;
    else delete siguiente.relacion;
    const siguientes = { ...contactos };
    if (!siguiente.modo && !siguiente.etiqueta && !siguiente.relacion) delete siguientes[jid];
    else siguientes[jid] = siguiente;
    setContactos(siguientes);
    try {
      await supabase.from('files').upsert({
        id: CONTACTOS_DOC_ID,
        content: JSON.stringify(siguientes),
        updated_at: new Date().toISOString(),
      });
    } catch {
      setFeedback('No se pudo guardar la relación del contacto.');
      setTimeout(() => setFeedback(null), 3000);
    }
  };

  const controlarChat = async (minutos: number) => {    if (!chatVisible) return;
    try {
      await fetch(`${baseBotOk}/chats/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jid: chatVisible.jid, minutos }),
      });
      setFeedback(
        minutos > 0
          ? `Chat tomado por ${minutos} min: el bot no responde ese número.`
          : 'Chat devuelto al bot.',
      );
      setTimeout(() => setFeedback(null), 3000);
      await cargarConversaciones();
    } catch {
      setFeedback('No se pudo cambiar el control del chat.');
      setTimeout(() => setFeedback(null), 3000);
    }
  };

  const cargarTodo = useCallback(async () => {
    setLoading(true);
    try {
      const [cfgRes, notifRes] = await Promise.all([
        supabase
          .from('files')
          .select('content')
          .eq('id', CONFIG_DOC_ID)
          .maybeSingle(),
        supabase
          .from('notifications')
          .select('*')
          .in('canal', ['whatsapp', 'nota'])
          .order('created_at', { ascending: false })
          .limit(200),
      ]);

      const { data: plantillaDoc } = await supabase
        .from('files')
        .select('content')
        .eq('id', PLANTILLA_DOC_ID)
        .maybeSingle();
      const { data: datosPagoDoc } = await supabase
        .from('files')
        .select('content')
        .eq('id', DATOS_PAGO_DOC_ID)
        .maybeSingle();
      const leerDoc = (content: unknown): string => {
        if (!content) return '';
        try {
          const parsed = typeof content === 'string' ? JSON.parse(content) : content;
          return String(
            (parsed as { cuerpo?: string; texto?: string })?.cuerpo ??
              (parsed as { texto?: string })?.texto ??
              '',
          ).trim();
        } catch {
          return '';
        }
      };
      setPlantillaCuerpo(leerDoc(plantillaDoc?.content) || PLANTILLA_DEFAULT);
      setDatosPago(leerDoc(datosPagoDoc?.content) || DATOS_PAGO_DEFAULT);

      const { data: plantillaAdicionalDoc } = await supabase
        .from('files')
        .select('content')
        .eq('id', PLANTILLA_ADICIONAL_DOC_ID)
        .maybeSingle();
      if (plantillaAdicionalDoc?.content) {
        try {
          const parsed =
            typeof plantillaAdicionalDoc.content === 'string'
              ? JSON.parse(plantillaAdicionalDoc.content)
              : plantillaAdicionalDoc.content;
          const t = String(
            (parsed as { cuerpo?: string; texto?: string })?.cuerpo ??
              (parsed as { texto?: string })?.texto ??
              '',
          ).trim();
          if (t) setPlantillaAdicional(t);
        } catch {
          /* default */
        }
      }

      const { data: respuestaPagoDoc } = await supabase
        .from('files')
        .select('content')
        .eq('id', RESPUESTA_PAGO_DOC_ID)
        .maybeSingle();
      if (respuestaPagoDoc?.content) {
        try {
          const parsed =
            typeof respuestaPagoDoc.content === 'string'
              ? JSON.parse(respuestaPagoDoc.content)
              : respuestaPagoDoc.content;
          const t = String((parsed as { texto?: string })?.texto || '').trim();
          if (t) setRespuestaPago(t);
        } catch {
          /* queda la respuesta por defecto */
        }
      }

      const { data: gruposDoc } = await supabase
        .from('files')
        .select('content')
        .eq('id', GRUPOS_PAGO_DOC_ID)
        .maybeSingle();      if (gruposDoc?.content) {
        try {
          const parsed =
            typeof gruposDoc.content === 'string'
              ? JSON.parse(gruposDoc.content)
              : gruposDoc.content;
          const lista = Array.isArray((parsed as { grupos?: unknown })?.grupos)
            ? ((parsed as { grupos: GrupoPago[] }).grupos || [])
            : [];
          setGruposPago(
            lista.filter(
              (g) => g && typeof g === 'object' && Array.isArray(g.miembros) && g.miembros.length > 0,
            ),
          );
        } catch {
          /* sin grupos guardados */
        }
      }

      const { data: contactosDoc } = await supabase
        .from('files')
        .select('content')
        .eq('id', CONTACTOS_DOC_ID)
        .maybeSingle();
      if (contactosDoc?.content) {
        try {
          const parsed =
            typeof contactosDoc.content === 'string'
              ? JSON.parse(contactosDoc.content)
              : contactosDoc.content;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            setContactos(
              parsed as Record<
                string,
                { modo?: 'auto' | 'manual'; etiqueta?: string; relacion?: string }
              >,
            );
          }
        } catch {
          // Sin clasificación guardada
        }
      }

      if (cfgRes.data?.content) {
        try {
          const parsed =
            typeof cfgRes.data.content === 'string'
              ? JSON.parse(cfgRes.data.content)
              : cfgRes.data.content;
          setConfig({
            autoEnviarDesdeExtension: Boolean(parsed?.autoEnviarDesdeExtension),
            pausaEnvios: Boolean(parsed?.pausaEnvios),
            respuestasAutomaticas: parsed?.respuestasAutomaticas === true,
            actualizadoEn: String(parsed?.actualizadoEn || ''),
          });
        } catch {
          // Mantener default
        }
      }

      if (!notifRes.error && Array.isArray(notifRes.data)) {
        setNotificaciones(notifRes.data as Notificacion[]);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void cargarTodo();
  }, [cargarTodo]);

  const guardarConfig = async (parcial: Partial<WhatsAppBotConfig>) => {
    const next: WhatsAppBotConfig = {
      ...config,
      ...parcial,
      actualizadoEn: new Date().toISOString(),
    };
    setConfig(next);
    setSavingConfig(true);
    try {
      // El interruptor de respuestas se aplica YA en el bot local (archivo),
      // sin depender de que Supabase responda; después se persiste en la nube.
      if (parcial.respuestasAutomaticas !== undefined) {
        for (const base of [BOT_LOCAL_URL, 'http://localhost:3901']) {
          try {
            const res = await fetch(`${base}/config/respuestas`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ on: next.respuestasAutomaticas }),
              signal: AbortSignal.timeout(5000),
            });
            if (res.ok) break;
          } catch {
            // Probar el otro host
          }
        }
      }
      // Se fusiona con lo que hay guardado AHORA: si otra pestaña u otro
      // proceso tocó la config, no se pisan los campos ajenos (esto era lo que
      // volvía a prender el bot solo).
      let actual: Record<string, unknown> = {};
      try {
        const { data } = await supabase
          .from('files')
          .select('content')
          .eq('id', CONFIG_DOC_ID)
          .maybeSingle();
        if (data?.content) {
          actual = JSON.parse(
            typeof data.content === 'string' ? data.content : JSON.stringify(data.content),
          );
        }
      } catch {
        // Si Supabase no responde, se guarda igual lo que tenemos.
      }
      await supabase.from('files').upsert({
        id: CONFIG_DOC_ID,
        content: JSON.stringify({ ...actual, ...next }),
        updated_at: new Date().toISOString(),
      });
      setFeedback('Configuración guardada.');
      setTimeout(() => setFeedback(null), 2500);
    } finally {
      setSavingConfig(false);
    }
  };

  const guardarPlantillaMensaje = async () => {
    setGuardandoPlantilla(true);
    try {
      const cuerpo = plantillaCuerpo.trim() || PLANTILLA_DEFAULT;
      await supabase.from('files').upsert({
        id: PLANTILLA_DOC_ID,
        content: JSON.stringify({ cuerpo, actualizadoEn: new Date().toISOString() }),
        updated_at: new Date().toISOString(),
      });
      setFeedback('Plantilla del mensaje guardada.');
      setTimeout(() => setFeedback(null), 2500);
    } finally {
      setGuardandoPlantilla(false);
    }
  };

  const guardarPlantillaAdicional = async () => {
    setGuardandoPlantilla(true);
    try {
      const cuerpo = plantillaAdicional.trim() || PLANTILLA_ADICIONAL_DEFAULT;
      await supabase.from('files').upsert({
        id: PLANTILLA_ADICIONAL_DOC_ID,
        content: JSON.stringify({ cuerpo, actualizadoEn: new Date().toISOString() }),
        updated_at: new Date().toISOString(),
      });
      setFeedback('Plantilla de comprobantes adicionales guardada.');
      setTimeout(() => setFeedback(null), 2500);
    } finally {
      setGuardandoPlantilla(false);
    }
  };

  const guardarDatosDePago = async () => {
    setGuardandoPlantilla(true);
    try {
      const texto = datosPago.trim() || DATOS_PAGO_DEFAULT;
      await supabase.from('files').upsert({
        id: DATOS_PAGO_DOC_ID,
        content: JSON.stringify({ texto, actualizadoEn: new Date().toISOString() }),
        updated_at: new Date().toISOString(),
      });
      setFeedback('Datos de pago guardados.');
      setTimeout(() => setFeedback(null), 2500);
    } finally {
      setGuardandoPlantilla(false);
    }
  };

  const enviosWhatsApp = useMemo(
    () => notificaciones.filter((n) => n.canal === 'whatsapp'),
    [notificaciones]
  );

  const avisosPago = useMemo(
    () =>
      notificaciones.filter(
        (n) => n.canal === 'nota' && n.tipo === 'pago'
      ),
    [notificaciones]
  );

  const conteos = useMemo(() => {
    const porAprobar = enviosWhatsApp.filter(esPendienteAprobacion).length;
    const pendientes = enviosWhatsApp.filter((n) => n.estado === 'pendiente').length;
    const enviados = enviosWhatsApp.filter((n) => n.estado === 'enviado').length;
    const fallidos = enviosWhatsApp.filter((n) => n.estado === 'fallido').length;
    const pagosPendientes = avisosPago.filter((n) => n.estado === 'pendiente').length;
    return { porAprobar, pendientes, enviados, fallidos, pagosPendientes };
  }, [enviosWhatsApp, avisosPago]);

  const enviosFiltrados = useMemo(() => {
    if (filtroEstado === 'todos') return enviosWhatsApp;
    if (filtroEstado === 'por_aprobar') return enviosWhatsApp.filter(esPendienteAprobacion);
    return enviosWhatsApp.filter((n) => (n.estado as string) === filtroEstado);
  }, [enviosWhatsApp, filtroEstado]);

  /**
   * Todos los declarados del período con su estado de aviso. Es la MISMA
   * fuente que usa Notificaciones, así los menús muestran los mismos números y
   * el resto de clientes no «desaparece» cuando todavía no se les encoló nada.
   */
  const avisosPeriodo = useMemo(() => {
    const periodos = new Set<string>();
    clients.forEach((c) =>
      (c.declarations || []).forEach((d) => {
        const p = String(d.period || '').split(':')[0].trim();
        if (/^\d{4}-\d{2}$/.test(p)) periodos.add(p);
      }),
    );
    const periodo = Array.from(periodos).sort().reverse()[0] || '';
    const notifPorClave = new Map<string, Notificacion>();
    notificaciones
      .filter((n) => n.canal === 'whatsapp' && n.tipo === 'declaracion')
      .forEach((n) =>
        notifPorClave.set(
          `${n.ruc}|${String(n.periodo || '').split(':')[0].trim()}`,
          n,
        ),
      );
    type Fila = {
      client: Client;
      ruc: string;
      nombre: string;
      tel: string;
      periodo: string;
      pdf: string;
      pdfUrls: string[];
      obligaciones: string[];
      estado: 'entregada' | 'enviada' | 'en_cola' | 'por_aprobar' | 'sin_aviso';
    };
    const filas: Fila[] = [];
    if (periodo) {
      clients.forEach((c) => {
        // TODAS las obligaciones mensuales del período (IVA, ICE, anexo,
        // ATS…), cada una con su PDF. Así Guido recibe sus 3 comprobantes y
        // Vimarbo su IVA + anexo ATS, no sólo el primero.
        const declsPeriodo = (c.declarations || [])
          .filter((d) => {
            const p = String(d.period || '').split(':')[0].trim();
            const tipo = String((d as unknown as { type?: string }).type || 'IVA').toUpperCase();
            return p === periodo && ['IVA', 'ICE', 'ANEXO', 'ATS'].includes(tipo);
          })
          .map((d) => {
            const contenido = String(d.proof_file?.content || '');
            const url = d.proof_file?.url
              ? String(d.proof_file.url)
              : contenido.length > 200 && /^data:/i.test(contenido)
                ? contenido
                : '';
            return {
              tipo: String((d as unknown as { type?: string }).type || 'IVA').toUpperCase(),
              url,
            };
          })
          .filter((d) => d.url);
        if (!declsPeriodo.length) return;
        const pdfUrls = declsPeriodo
          .map((d) => d.url)
          .filter((u) => /^https?:\/\//i.test(u));
        const obligaciones = [...new Set(declsPeriodo.map((d) => d.tipo))];
        const notif = notifPorClave.get(`${c.ruc}|${periodo}`);
        const entregada = Boolean(
          notif?.metadata &&
            typeof notif.metadata === 'object' &&
            (notif.metadata as Record<string, unknown>).entregadoEn,
        );
        const estado = entregada
          ? 'entregada'
          : !notif
            ? 'sin_aviso'
            : notif.estado === 'enviado'
              ? 'enviada'
              : notif.estado === 'pendiente'
                ? 'en_cola'
                : notif.estado === 'fallido'
                  ? 'sin_aviso'
                  : 'por_aprobar';
        filas.push({
          client: c,
          ruc: String(c.ruc || ''),
          nombre: c.tradeName || c.name || String(c.ruc || ''),
          tel: telefonoDe(c),
          periodo,
          pdf: pdfUrls[0] || '',
          pdfUrls,
          obligaciones,
          estado,
        });
      });
      const orden = ['sin_aviso', 'por_aprobar', 'en_cola', 'enviada', 'entregada'];
      filas.sort(
        (a, b) =>
          orden.indexOf(a.estado) - orden.indexOf(b.estado) ||
          a.nombre.localeCompare(b.nombre),
      );
    }
    return {
      periodo,
      filas,
      notificados: filas.filter((f) => f.estado !== 'sin_aviso').length,
      entregados: filas.filter((f) => f.estado === 'entregada').length,
      conPdf: filas.filter((f) => f.pdfUrls.length > 0).length,
      sinTelefono: filas.filter((f) => !f.tel).length,
      pendientes: filas.filter((f) => f.estado === 'sin_aviso' && f.tel).length,
    };
  }, [clients, notificaciones]);

  /** Sugerencias: teléfonos compartidos que todavía no están en un grupo manual. */
  const gruposSugeridos = useMemo(() => {
    const porTel = new Map<string, Client[]>();
    clients.forEach((c) => {
      const t = telefonoDe(c);
      if (t.length < 9) return;
      const k = t.slice(-9);
      porTel.set(k, [...(porTel.get(k) || []), c]);
    });
    const cubiertos = new Set(gruposPago.flatMap((g) => g.miembros.map(String)));
    return [...porTel.entries()]
      .filter(([, cs]) => cs.length > 1 && !cs.every((c) => cubiertos.has(String(c.ruc))))
      .map(([tel, cs]) => ({
        telefono: tel,
        clientes: cs,
        monto: cs.reduce((s, c) => s + (honorariosDeCliente(c) || 0), 0),
      }));
  }, [clients, gruposPago]);

  const crearGrupoDesdeSugerencia = async (s: {
    telefono: string;
    clientes: Client[];
    monto: number;
  }) => {
    const id = `g-${Date.now().toString(36)}`;
    const nombre = `Familia ${String(s.clientes[0]?.name || '').split(' ')[0] || 'acoplada'}`;
    await guardarGruposPago([
      ...gruposPago,
      {
        id,
        nombre,
        telefono: s.telefono,
        miembros: s.clientes.map((c) => String(c.ruc)),
        montoMensual: s.monto,
      },
    ]);
  };

  const crearGrupoManual = async () => {
    const nombre = nuevoGrupo.nombre.trim();
    const telefono = nuevoGrupo.telefono.replace(/\D/g, '');
    const monto = Number(String(nuevoGrupo.monto).replace(',', '.')) || 0;
    if (!nombre || nuevoGrupo.miembros.length === 0) {
      setFeedback('Poné un nombre y elegí al menos un integrante.');
      setTimeout(() => setFeedback(null), 3000);
      return;
    }
    await guardarGruposPago([
      ...gruposPago,
      {
        id: `g-${Date.now().toString(36)}`,
        nombre,
        telefono,
        miembros: [...nuevoGrupo.miembros],
        montoMensual: monto,
      },
    ]);
    setNuevoGrupo({ nombre: '', telefono: '', monto: '', miembros: [] });
    setBusquedaGrupo('');
  };

  const actualizarGrupo = async (id: string, parche: Partial<GrupoPago>) => {
    await guardarGruposPago(gruposPago.map((g) => (g.id === id ? { ...g, ...parche } : g)));
  };

  const eliminarGrupo = async (id: string) => {
    await guardarGruposPago(gruposPago.filter((g) => g.id !== id));
  };

  /** «Correr todo de una»: encola el comprobante a todos los pendientes con teléfono. */
  const encolarTodosLosPendientes = async () => {
    const pendientes = avisosPeriodo.filas.filter((f) => f.estado === 'sin_aviso' && f.tel);
    if (!pendientes.length) {
      setFeedback('No hay declarados pendientes con teléfono cargado.');
      setTimeout(() => setFeedback(null), 3000);
      return;
    }
    setEncolandoTodos(true);
    try {
      const filas = pendientes.map((f) => {
        const { asunto, cuerpo } = plantilla('declaracion', f.client, f.periodo);
        return {
          ruc: f.ruc,
          cliente_nombre: f.nombre,
          canal: 'whatsapp' as const,
          tipo: 'declaracion' as const,
          destinatario: f.tel,
          asunto,
          cuerpo,
          periodo: f.periodo,
          metadata: {
            source: 'web_whatsapp_panel_bulk',
            pdfUrl: f.pdf || null,
            pdfUrls: f.pdfUrls,
            obligaciones: f.obligaciones,
            tipoDeclaracion: f.obligaciones.join(','),
          },
        };
      });
      await crearNotificaciones(filas);
      setFeedback(
        `${filas.length} aviso(s) encolados. El bot los envía 1 por 1 (18 s entre clientes).`,
      );
      setTimeout(() => setFeedback(null), 4000);
      await cargarTodo();
    } catch (e) {
      setFeedback(
        `No se pudieron encolar: ${e instanceof Error ? e.message : 'error'}`,
      );
      setTimeout(() => setFeedback(null), 4000);
    } finally {
      setEncolandoTodos(false);
    }
  };

  const encolarAviso = async (fila: {
    client: Client;
    ruc: string;
    nombre: string;
    tel: string;
    periodo: string;
    pdf: string;
    pdfUrls: string[];
    obligaciones: string[];
  }) => {
    if (!fila.tel) return;
    setBusyId(fila.ruc);
    try {
      const { asunto, cuerpo } = plantilla('declaracion', fila.client, fila.periodo);
      await crearNotificaciones([
        {
          ruc: fila.ruc,
          cliente_nombre: fila.nombre,
          canal: 'whatsapp',
          tipo: 'declaracion',
          destinatario: fila.tel,
          asunto,
          cuerpo,
          periodo: fila.periodo,
          metadata: {
            source: 'web_whatsapp_panel',
            pdfUrl: fila.pdf || null,
            pdfUrls: fila.pdfUrls,
            obligaciones: fila.obligaciones,
            tipoDeclaracion: fila.obligaciones.join(','),
          },
        },
      ]);
      setFeedback('Aviso encolado: el bot lo envía en menos de un minuto.');
      setTimeout(() => setFeedback(null), 3000);
      await cargarTodo();
    } finally {
      setBusyId(null);
    }
  };

  const aprobarEnvio = async (id: string) => {
    setBusyId(id);
    try {
      await actualizarEstado(id, 'pendiente');
      setNotificaciones((prev) =>
        prev.map((n) => (n.id === id ? { ...n, estado: 'pendiente' } : n))
      );
      setFeedback('Aprobado: el bot de WhatsApp lo enviará en su turno (pausa de 18 s).');
      setTimeout(() => setFeedback(null), 3500);
    } finally {
      setBusyId(null);
    }
  };

  const aprobarTodosPorAprobar = async () => {
    const ids = enviosWhatsApp
      .filter(esPendienteAprobacion)
      .map((n) => n.id);
    if (!ids.length) return;
    setBusyId('bulk');
    try {
      await supabase
        .from('notifications')
        .update({ estado: 'pendiente' })
        .in('id', ids);
      setNotificaciones((prev) =>
        prev.map((n) => (ids.includes(n.id) ? { ...n, estado: 'pendiente' } : n))
      );
      setFeedback(`${ids.length} comprobantes aprobados para envío 1 a 1.`);
      setTimeout(() => setFeedback(null), 3500);
    } finally {
      setBusyId(null);
    }
  };

  const cambiarEstado = async (
    id: string,
    estado: 'enviado' | 'cancelado' | 'pendiente'
  ) => {
    setBusyId(id);
    try {
      await actualizarEstado(id, estado);
      setNotificaciones((prev) =>
        prev.map((n) => (n.id === id ? { ...n, estado } : n))
      );
    } finally {
      setBusyId(null);
    }
  };

  // ── Pagos: marcar cobrado con revisión + responder amable ──────────────
  const guardarRespuestaPago = async () => {
    setGuardandoRespuestaPago(true);
    try {
      const texto = respuestaPago.trim() || RESPUESTA_PAGO_DEFAULT;
      await supabase.from('files').upsert({
        id: RESPUESTA_PAGO_DOC_ID,
        content: JSON.stringify({ texto, actualizadoEn: new Date().toISOString() }),
        updated_at: new Date().toISOString(),
      });
      setFeedback('Respuesta de pago guardada.');
      setTimeout(() => setFeedback(null), 2500);
    } finally {
      setGuardandoRespuestaPago(false);
    }
  };

  /** Declaraciones del cliente que todavía no están pagadas (para el modal). */
  const pendientesDeCobro = (client: Client | null): Declaration[] => {
    if (!client) return [];
    const hoy = new Date();
    const desde = `${hoy.getFullYear()}-${String(hoy.getMonth() - 5 > 0 ? hoy.getMonth() - 5 : 1).padStart(2, '0')}`;
    const vistas = new Set<string>();
    return (client.declarations || [])
      .filter((d) => {
        const st = String(d.status || '').toLowerCase();
        const periodo = String(d.period || '').slice(0, 7);
        const tipo = String((d as unknown as { type?: string }).type || 'IVA').toUpperCase();
        const clave = `${periodo}|${tipo}`;
        if (vistas.has(clave)) return false;
        if (d.is_paid === true) return false;
        if (/pagad|anulad/.test(st)) return false;
        if (periodo < desde) return false;
        vistas.add(clave);
        return true;
      })
      .sort((a, b) => String(b.period || '').localeCompare(String(a.period || '')));
  };

  /** Grupo manual (files/grupos_pago): parejas/familias que pagan juntas. */
  const grupoManualDeNota = (nota: Notificacion | null): GrupoPago | null => {
    if (!nota) return null;
    const tel = String(nota.destinatario || '').replace(/\D/g, '').slice(-9);
    return (
      gruposPago.find(
        (g) =>
          (g.telefono && String(g.telefono).replace(/\D/g, '').slice(-9) === tel) ||
          (Array.isArray(g.miembros) && g.miembros.includes(String(nota.ruc))),
      ) || null
    );
  };

  /** Clientes del pago: primero el grupo manual, si no los que comparten teléfono. */
  const grupoPagoDe = (nota: Notificacion | null): Client[] => {
    if (!nota) return [];
    const manual = grupoManualDeNota(nota);
    if (manual) {
      const miembros = manual.miembros
        .map((ruc) => clients.find((c) => String(c.ruc) === String(ruc)))
        .filter(Boolean) as Client[];
      if (miembros.length) return miembros;
    }
    const tel = String(nota.destinatario || '').replace(/\D/g, '').slice(-9);
    if (tel.length < 9) return [];
    return clients.filter((c) => {
      const t = telefonoDe(c);
      return t.length >= 9 && t.slice(-9) === tel;
    });
  };

  const montoGrupoDe = (nota: Notificacion | null): number => {
    const manual = grupoManualDeNota(nota);
    if (manual) return Number(manual.montoMensual) || 0;
    return grupoPagoDe(nota).reduce((s, c) => s + (honorariosDeCliente(c) || 0), 0);
  };

  const nombreGrupoDe = (nota: Notificacion | null): string => {
    const manual = grupoManualDeNota(nota);
    if (manual) return manual.nombre;
    return grupoPagoDe(nota)
      .map((c) => c.name)
      .join(' · ');
  };

  /** Resumen del mes para la pestaña Pagos (avisos + cobros). */
  const periodoActual = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }, []);

  const resumenPagosMes = useMemo(() => {
    const pendientes = avisosPago.filter((n) => n.estado === 'pendiente');
    const estimado = pendientes.reduce(
      (s, n) => s + (Number((n.metadata as Record<string, unknown> | undefined)?.monto) || 0),
      0,
    );
    let cobradas = 0;
    let esperadas = 0;
    clients.forEach((c) => {
      (c.declarations || []).forEach((d) => {
        if (!String(d.period || '').startsWith(periodoActual)) return;
        esperadas++;
        if (d.is_paid === true || /pagad/i.test(String(d.status || ''))) cobradas++;
      });
    });
    return { pendientes: pendientes.length, estimado, cobradas, esperadas, grupos: gruposPago.length };
  }, [avisosPago, clients, periodoActual, gruposPago]);

  const grupoPagadoMes = (g: GrupoPago) => {
    const miembros = g.miembros
      .map((ruc) => clients.find((c) => String(c.ruc) === String(ruc)))
      .filter(Boolean) as Client[];
    const pagados = miembros.filter((c) =>
      (c.declarations || []).some(
        (d) =>
          String(d.period || '').startsWith(periodoActual) &&
          (d.is_paid === true || /pagad/i.test(String(d.status || ''))),
      ),
    ).length;
    return { pagados, total: miembros.length };
  };

  const guardarGruposPago = async (nuevos: GrupoPago[]) => {
    setGruposPago(nuevos);
    try {
      await supabase.from('files').upsert({
        id: GRUPOS_PAGO_DOC_ID,
        content: JSON.stringify({ grupos: nuevos }),
        updated_at: new Date().toISOString(),
      });
      setFeedback('Grupos de pago guardados.');
      setTimeout(() => setFeedback(null), 2500);
    } catch {
      setFeedback('No se pudieron guardar los grupos de pago.');
      setTimeout(() => setFeedback(null), 3000);
    }
  };

  const abrirPagoModal = (nota: Notificacion) => {
    const client = clients.find((c) => String(c.ruc) === String(nota.ruc)) || null;
    setPagoModal({ nota, client });
    const grupo = grupoPagoDe(nota);
    setMarcarGrupo(grupo.length > 1);
    const primera = pendientesDeCobro(client)[0];
    setDeclSeleccionada(
      primera
        ? `${String(primera.period || '')}|${String((primera as unknown as { type?: string }).type || 'IVA')}`
        : '',
    );
  };

  const marcarDeclaracionPagada = async (client: Client, decl: Declaration) => {
    const estado = estadoAlCobrar(decl);
    const sriId =
      (decl as unknown as { sriId?: string; id?: string }).sriId ||
      (decl as unknown as { id?: string }).id;
    const tipo = String((decl as unknown as { type?: string }).type || 'IVA').toUpperCase();
    // 1) API local del bot (service key): no depende de la RLS.
    let hecho = false;
    for (const base of [BOT_LOCAL_URL, 'http://localhost:3901']) {
      try {
        const res = await fetch(`${base}/clientes/marcar-pagado`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sriId: sriId || undefined,
            ruc: sriId ? undefined : client.ruc,
            periodo: sriId ? undefined : decl.period,
            tipo,
            estado,
          }),
          signal: AbortSignal.timeout(15000),
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (res.ok && data?.ok) {
          hecho = true;
          break;
        }
        if (res.status === 400 || res.status === 404) {
          throw new Error(data?.error || 'No se pudo marcar la declaración.');
        }
      } catch (e) {
        if (e instanceof Error && /No se pudo marcar/.test(e.message)) throw e;
        // bot apagado: se intenta Supabase directo
      }
    }
    if (!hecho) {
      const consulta = sriId
        ? supabase.from('sri_declaraciones').update({ is_paid: true, status: estado }).eq('id', sriId)
        : supabase
            .from('sri_declaraciones')
            .update({ is_paid: true, status: estado })
            .eq('client_id', client.id)
            .eq('period', decl.period)
            .eq('type', tipo);
      const { error } = await consulta;
      if (error) throw new Error(error.message);
    }
    const nuevas = (client.declarations || []).map((d) =>
      d === decl ? { ...d, is_paid: true, status: estado } : d,
    );
    updateClientStore(client.id, { declarations: nuevas });
  };

  const enviarAckDePago = async (nota: Notificacion): Promise<boolean> => {
    const telefono = String(nota.destinatario || '').replace(/\D/g, '');
    const texto = (respuestaPago.trim() || RESPUESTA_PAGO_DEFAULT).trim();
    if (!telefono) return false;
    setEnviandoAck(true);
    try {
      for (const base of [BOT_LOCAL_URL, 'http://localhost:3901']) {
        try {
          const res = await fetch(`${base}/chats/enviar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ telefono, texto }),
            signal: AbortSignal.timeout(15000),
          });
          if (res.ok) {
            await actualizarEstado(nota.id, 'enviado');
            setNotificaciones((prev) =>
              prev.map((n) => (n.id === nota.id ? { ...n, estado: 'enviado' } : n)),
            );
            return true;
          }
        } catch {
          /* siguiente host */
        }
      }
      return false;
    } finally {
      setEnviandoAck(false);
    }
  };

  const ejecutarPago = async (modo: 'pagar' | 'pagar_responder' | 'revisar') => {
    const modal = pagoModal;
    if (!modal) return;
    setBusyId(modal.nota.id);
    try {
      const grupo = grupoPagoDe(modal.nota);
      const objetivos = marcarGrupo && grupo.length > 1 ? grupo : modal.client ? [modal.client] : [];
      let marcadas = 0;
      if (modo !== 'revisar') {
        for (const cliente of objetivos) {
          const pendientes = pendientesDeCobro(cliente);
          const decl =
            marcarGrupo && grupo.length > 1
              ? pendientes[0]
              : pendientes.find(
                  (d) =>
                    `${String(d.period || '')}|${String(
                      (d as unknown as { type?: string }).type || 'IVA',
                    )}` === declSeleccionada,
                );
          if (decl) {
            await marcarDeclaracionPagada(cliente, decl);
            marcadas++;
          }
        }
      }
      let respondido = false;
      if (modo === 'pagar_responder') respondido = await enviarAckDePago(modal.nota);
      else await actualizarEstado(modal.nota.id, 'enviado');
      setFeedback(
        modo === 'revisar'
          ? 'Aviso marcado como revisado (sin tocar el pago).'
          : `Pago marcado: ${marcadas} cuenta(s)${respondido ? ' · respuesta enviada' : ' (sin respuesta)'}.`,
      );
      setTimeout(() => setFeedback(null), 4500);
      setPagoModal(null);
      await cargarTodo();
    } catch (e) {
      setFeedback(`No se pudo marcar: ${e instanceof Error ? e.message : 'error'}`);
      setTimeout(() => setFeedback(null), 4500);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/10 bg-slate-900/75 p-5 shadow-xl backdrop-blur">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-emerald-400/30 bg-emerald-500/15 text-emerald-300">
            <MessageCircle className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-white">
              Centro WhatsApp Business (0978980722)
            </h1>
            <p className="text-xs text-slate-400">
              Control de envíos de comprobantes PDF, interruptor con la extensión y avisos de pago.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {feedback && (
            <span className="rounded-lg border border-emerald-400/30 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-300">
              {feedback}
            </span>
          )}
          <button
            onClick={() => setTab('ajustes')}
            className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold ${tab === 'ajustes' ? 'bg-amber-400 text-slate-950' : 'border border-white/15 bg-white/5 text-slate-200 hover:bg-white/10'}`}
            title="Ajustes del bot (plantillas, datos de pago, interruptores)"
          >
            Ajustes {tab === 'ajustes' ? '▲' : '▼'}
          </button>
          <button
            onClick={() => void cargarTodo()}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
        </div>
      </div>

      {/* Avisos del período: TODOS los declarados, con su estado (sólo en la pestaña Comprobantes) */}
      {tab === 'comprobantes' && avisosPeriodo.periodo && (
        <div className="rounded-2xl border border-sky-500/25 bg-sky-500/10 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold text-white">
                Avisos por WhatsApp · {avisosPeriodo.periodo}
              </div>
              <p className="mt-1 text-xs text-sky-200/80">
                Declarados: <strong>{avisosPeriodo.filas.length}</strong> · Notificados:{' '}
                <strong>{avisosPeriodo.notificados}</strong> · Pendientes con teléfono:{' '}
                <strong>{avisosPeriodo.pendientes}</strong> · Sin teléfono:{' '}
                <strong>{avisosPeriodo.sinTelefono}</strong>
              </p>
              <div className="mt-2 grid gap-1.5 sm:grid-cols-3">
                {[
                  { label: 'Con PDF real', hechos: avisosPeriodo.conPdf, color: 'bg-emerald-500' },
                  { label: 'Notificados', hechos: avisosPeriodo.notificados, color: 'bg-sky-500' },
                  { label: 'Entregados', hechos: avisosPeriodo.entregados, color: 'bg-violet-500' },
                ].map((b) => {
                  const total = avisosPeriodo.filas.length || 1;
                  const pct = Math.round((b.hechos / total) * 100);
                  return (
                    <div key={b.label}>
                      <div className="flex justify-between text-[10px] text-slate-300">
                        <span>{b.label}</span>
                        <span className="font-mono">
                          {b.hechos}/{avisosPeriodo.filas.length}
                        </span>
                      </div>
                      <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-white/10">
                        <div
                          className={`h-full rounded-full ${b.color} transition-all`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {avisosPeriodo.pendientes > 0 && (
                <button
                  onClick={() => void encolarTodosLosPendientes()}
                  disabled={encolandoTodos}
                  className="rounded-lg bg-emerald-500 px-3 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  {encolandoTodos
                    ? 'Encolando…'
                    : `Enviar a todos los pendientes (${avisosPeriodo.pendientes})`}
                </button>
              )}
              <button
                onClick={() => navigate('notificaciones')}
                className="rounded-lg bg-sky-400 px-3 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-sky-300"
              >
                Cargar teléfonos / ver detalle
              </button>
            </div>
          </div>
          <div className="mt-3 max-h-72 overflow-auto rounded-xl border border-white/10 bg-slate-950/40">
            <table className="w-full text-left text-[11px]">
              <thead className="sticky top-0 bg-slate-950/90 text-slate-400">
                <tr>
                  <th className="px-3 py-2 font-semibold">Cliente</th>
                  <th className="px-3 py-2 font-semibold">Teléfono</th>
                  <th className="px-3 py-2 font-semibold">Estado</th>
                  <th className="px-3 py-2 text-right font-semibold">Acción</th>
                </tr>
              </thead>
              <tbody>
                {avisosPeriodo.filas.map((f) => {
                  const colores: Record<string, string> = {
                    entregada: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
                    enviada: 'border-sky-500/30 bg-sky-500/15 text-sky-300',
                    en_cola: 'border-indigo-500/30 bg-indigo-500/15 text-indigo-300',
                    por_aprobar: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
                    sin_aviso: 'border-white/15 bg-slate-500/15 text-slate-300',
                  };
                  const textos: Record<string, string> = {
                    entregada: 'Entregada ✓',
                    enviada: 'Enviada',
                    en_cola: 'En cola',
                    por_aprobar: 'Por aprobar',
                    sin_aviso: 'Sin aviso',
                  };
                  return (
                    <tr key={f.ruc} className="border-t border-white/5">
                      <td className="px-3 py-1.5 text-slate-200">
                        {f.nombre}{' '}
                        <span className="ml-1 font-mono text-[10px] text-slate-500">{f.ruc}</span>
                        {f.obligaciones.length > 0 && (
                          <div className="text-[9px] font-semibold uppercase tracking-wide text-emerald-400/80">
                            {f.obligaciones.join(' + ')} · {f.pdfUrls.length || f.obligaciones.length} PDF
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-slate-300">
                        {f.tel || <span className="text-rose-300">falta</span>}
                      </td>
                      <td className="px-3 py-1.5">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${colores[f.estado]}`}
                        >
                          {textos[f.estado]}
                        </span>
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        {f.estado === 'sin_aviso' ? (
                          <button
                            onClick={() => void encolarAviso(f)}
                            disabled={!f.tel || busyId === f.ruc}
                            className="rounded-lg bg-emerald-500 px-2.5 py-1 text-[10px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
                          >
                            {busyId === f.ruc ? 'Encolando…' : f.tel ? 'Enviar' : 'Sin teléfono'}
                          </button>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 23-dic-2026 · Conversaciones: ahora es una pestaña, no ocupa el tope */}
      {tab === 'conversaciones' && (
      <div className="rounded-2xl border border-white/10 bg-slate-900/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="text-sm font-semibold text-white">
              Conversaciones · responder a mano
            </div>
            <span
              className={`h-1.5 w-1.5 rounded-full ${botLocalOk ? 'bg-emerald-400' : 'bg-rose-400'}`}
            />
            <span className="text-[10px] text-slate-400">
              {botLocalOk === null
                ? 'conectando…'
                : botLocalOk
                  ? 'bot conectado'
                  : 'bot no detectado'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={minutosControl}
              onChange={(e) => setMinutosControl(Number(e.target.value))}
              className="rounded-lg border border-white/10 bg-slate-950/60 px-2 py-1 text-[10px] text-slate-200"
            >
              <option value={30}>30 min</option>
              <option value={60}>1 hora</option>
              <option value={120}>2 horas</option>
              <option value={480}>8 horas</option>
            </select>
            <button
              onClick={() => setTickChats((n) => n + 1)}
              className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[10px] font-semibold text-slate-300 hover:bg-white/10"
            >
              Actualizar
            </button>
          </div>
        </div>

        {botLocalOk === false && (
          <div className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
            <div className="font-semibold">El bot está apagado en esta PC.</div>
            <p className="mt-0.5 text-amber-200/90">
              Abrilo con el acceso directo <strong>SantiagoCordova_WhatsAppBot</strong> del
              menú Inicio (o con <span className="font-mono">iniciar_oculto.vbs</span> en la
              carpeta del bot). Queda solo: si se cae, se reinicia. Cuando arranque, esta
              pantalla se conecta sola.
            </p>
            <button
              onClick={() => {
                setTickChats((n) => n + 1);
                void cargarAprendizaje();
                void cargarConversaciones();
              }}
              className="mt-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[10px] font-bold text-amber-200 hover:bg-amber-500/25"
            >
              Reintentar conexión
            </button>
          </div>
        )}

        {conversaciones.length === 0 ? (
          <p className="mt-3 text-[11px] text-slate-400">
            Todavía no hay conversaciones registradas. Cuando un cliente escriba (o el
            bot responda), aparecen acá para que puedas intervenir.
          </p>
        ) : (
          <>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {[
                ['todos', 'Todos'],
                ['mensual', 'Clientes mensuales'],
                ['semestral', 'Semestrales'],
                ['familiar', 'Familia'],
                ['amigo', 'Amigos'],
              ].map(([val, lbl]) => (
                <button
                  key={val}
                  onClick={() =>
                    setFiltroRelacion(
                      val as 'todos' | 'mensual' | 'semestral' | 'familiar' | 'amigo',
                    )
                  }
                  className={`rounded-lg px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${
                    filtroRelacion === val
                      ? 'bg-emerald-500 text-slate-950'
                      : 'border border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          <div className="mt-2 grid gap-3 md:grid-cols-[240px_1fr]">
            <div className="max-h-72 overflow-auto rounded-xl border border-white/10 bg-slate-950/40">
              {conversacionesFiltradas.map((c) => {
                const esperando = Boolean(
                  c.controlHasta && c.controlHasta > Date.now(),
                );
                return (
                  <button
                    key={c.jid}
                    onClick={() => setChatActivo(c.jid)}
                    className={`w-full border-b border-white/5 px-3 py-2 text-left ${
                      chatActivo === c.jid ? 'bg-emerald-500/10' : 'hover:bg-white/5'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1">
                        <span className="truncate text-[11px] font-semibold text-slate-200">
                          {nombreDeChat(c)}
                        </span>
                        {contactos[c.jid]?.etiqueta && (
                          <span className="shrink-0 rounded-full border border-white/10 bg-white/5 px-1 py-0.5 text-[8px] font-bold uppercase text-slate-400">
                            {contactos[c.jid].etiqueta}
                          </span>
                        )}
                        {contactos[c.jid]?.relacion && (
                          <span className="shrink-0 rounded-full border border-violet-500/30 bg-violet-500/10 px-1 py-0.5 text-[8px] font-bold uppercase text-violet-300">
                            {contactos[c.jid].relacion}
                          </span>
                        )}
                      </span>
                      {esperando && (
                        <span className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-300">
                          vos
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[10px] text-slate-400">
                      {c.ultimoTexto || '—'}
                    </div>
                    <div className="mt-0.5 font-mono text-[9px] text-slate-500">
                      {c.ultimaVez
                        ? new Date(c.ultimaVez).toLocaleString('es-EC', { hour12: false })
                        : ''}
                    </div>
                  </button>
                );
              })}
            </div>

            {chatVisible && (
              <div className="flex min-h-0 flex-col rounded-xl border border-white/10 bg-slate-950/40">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
                  <div>
                    <div className="text-[11px] font-semibold text-white">
                      {nombreDeChat(chatVisible)}
                    </div>
                    <div className="font-mono text-[9px] text-slate-500">
                      {chatVisible.jid}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <select
                        value={contactos[chatVisible.jid]?.modo || ''}
                        onChange={(e) =>
                          void guardarClasificacionContacto(
                            chatVisible.jid,
                            e.target.value as '' | 'auto' | 'manual',
                          )
                        }
                        className="rounded-lg border border-white/10 bg-slate-950/60 px-2 py-1 text-[10px] text-slate-200"
                        title="Clasificación permanente de este contacto"
                      >
                        <option value="">Automático (interruptor general)</option>
                        <option value="auto">Bot siempre responde</option>
                        <option value="manual">Solo yo (el bot no responde)</option>
                      </select>
                      <select
                        value={contactos[chatVisible.jid]?.relacion || ''}
                        onChange={(e) =>
                          void guardarRelacionContacto(chatVisible.jid, e.target.value)
                        }
                        className="rounded-lg border border-white/10 bg-slate-950/60 px-2 py-1 text-[10px] text-slate-200"
                        title="Relación: separa clientes de familia/amigos"
                      >
                        <option value="">Sin clasificar</option>
                        <option value="mensual">Cliente mensual</option>
                        <option value="semestral">Cliente semestral</option>
                        <option value="familiar">Familiar</option>
                        <option value="amigo">Amigo</option>
                        <option value="proveedor">Proveedor</option>
                        <option value="otro">Otro</option>
                      </select>
                      <input
                        key={`tag-${chatVisible.jid}-${contactos[chatVisible.jid]?.etiqueta || ''}`}
                        defaultValue={contactos[chatVisible.jid]?.etiqueta || ''}
                        placeholder="etiqueta: familia, amigo…"
                        onBlur={(e) =>
                          void guardarClasificacionContacto(
                            chatVisible.jid,
                            contactos[chatVisible.jid]?.modo || '',
                            e.target.value,
                          )
                        }
                        className="w-36 rounded-lg border border-white/10 bg-slate-950/60 px-2 py-1 text-[10px] text-slate-200 placeholder:text-slate-500 focus:border-emerald-400/40 focus:outline-none"
                      />
                    </div>
                  </div>
                  {controlActivo ? (
                    <button
                      onClick={() => void controlarChat(0)}
                      className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[10px] font-bold text-emerald-300 hover:bg-emerald-500/25"
                    >
                      Devolver al bot
                    </button>
                  ) : (
                    <button
                      onClick={() => void controlarChat(minutosControl)}
                      className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[10px] font-bold text-amber-300 hover:bg-amber-500/25"
                    >
                      Tomar control ({minutosControl} min)
                    </button>
                  )}
                </div>
                <div className="max-h-64 flex-1 space-y-1.5 overflow-auto px-3 py-2">
                  {chatVisible.mensajes.map((m, i) => (
                    <div
                      key={`${m.ts}-${i}`}
                      className={`flex ${m.de === 'cliente' ? 'justify-start' : 'justify-end'}`}
                    >
                      <div
                        className={`max-w-[85%] rounded-xl px-2.5 py-1.5 text-[11px] ${
                          m.de === 'cliente'
                            ? 'bg-slate-800 text-slate-200'
                            : m.de === 'vos'
                              ? 'bg-amber-500/20 text-amber-100'
                              : 'bg-emerald-500/15 text-emerald-100'
                        }`}
                      >
                        <div className="whitespace-pre-wrap">{m.texto}</div>
                        <div className="mt-0.5 text-right font-mono text-[8px] opacity-60">
                          {new Date(m.ts).toLocaleTimeString('es-EC', { hour12: false })}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="border-t border-white/10 p-2">
                  <div className="flex items-end gap-2">
                    <textarea
                      value={respuestaManual}
                      onChange={(e) => setRespuestaManual(e.target.value)}
                      rows={2}
                      placeholder="Escribí la respuesta… (sale por el WhatsApp del estudio)"
                      className="min-h-[44px] flex-1 resize-none rounded-lg border border-white/10 bg-slate-950/60 px-3 py-2 text-[11px] text-white placeholder:text-slate-500 focus:border-emerald-400/40 focus:outline-none"
                    />
                    <button
                      onClick={() => void enviarRespuestaManual()}
                      disabled={enviandoManual || !respuestaManual.trim()}
                      className="rounded-lg bg-emerald-500 px-3 py-2 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
                    >
                      {enviandoManual ? 'Enviando…' : 'Enviar'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
          </>
        )}
      </div>
      )}

      {tab === 'ajustes' && (
      <>
      {/* Aprendizaje en modo escucha */}
      <div className="rounded-2xl border border-white/10 bg-slate-900/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-semibold text-white">
              🧠 Aprendizaje del bot (modo escucha)
            </div>
            <p className="mt-1 text-xs text-slate-400">
              El bot no contesta: aprende de tus respuestas manuales y deja sugerencias
              (tareas, pagos, facturas) para que las apruebes.
            </p>
          </div>
          <span className="rounded-lg border border-violet-500/30 bg-violet-500/10 px-2.5 py-1 text-[10px] font-bold text-violet-300">
            {aprendizaje?.perfil?.muestras ?? 0} respuesta(s) tuya(s) aprendidas
          </span>
        </div>
        {aprendizaje?.perfil && (aprendizaje.perfil.muestras ?? 0) > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5 text-[10px]">
            <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-slate-300">
              largo promedio: {aprendizaje.perfil.largoPromedio ?? 0} caracteres
            </span>
            <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-slate-300">
              emojis: {aprendizaje.perfil.emojis ?? 0}%
            </span>
            {(aprendizaje.perfil.saludos || []).map((s) => (
              <span key={s} className="rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-emerald-300">
                saluda «{s}»
              </span>
            ))}
            {(aprendizaje.perfil.muletillas || []).map((m) => (
              <span key={m} className="rounded-full border border-sky-500/20 bg-sky-500/10 px-2 py-0.5 text-sky-300">
                «{m}»
              </span>
            ))}
          </div>
        )}
        {(aprendizaje?.sugerencias?.length ?? 0) > 0 && (
          <div className="mt-3 max-h-52 space-y-1 overflow-auto rounded-xl border border-white/10 bg-slate-950/40 p-2">
            {(aprendizaje?.sugerencias || []).map((s, i) => (
              <div key={s.id || i} className="rounded-lg border border-white/5 bg-white/[0.02] px-2 py-1.5">
                <div className="text-[10.5px] text-slate-200">{s.texto}</div>
                <div className="mt-0.5 font-mono text-[8.5px] text-slate-500">
                  {s.created_at ? new Date(s.created_at).toLocaleString('es-EC', { hour12: false }) : ''}
                </div>
              </div>
            ))}
          </div>
        )}
        {botLocalOk === false && (
          <p className="mt-2 text-[11px] text-amber-200">
            El bot no está corriendo en esta PC: no hay aprendizaje nuevo por ahora.
          </p>
        )}
      </div>

      {/* Interruptores de control Extensión <-> Bot */}
      <div className="grid gap-4 md:grid-cols-3">
        <div className="flex items-center justify-between gap-4 rounded-2xl border border-white/10 bg-slate-900/60 p-4">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <MessageCircle className="h-4 w-4 text-sky-300" />
              Respuestas automáticas (chats)
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {config.respuestasAutomaticas
                ? 'ENCENDIDO: el bot contesta solo (salvo los contactos marcados «solo yo»).'
                : 'APAGADO: el bot no contesta nada; los mensajes quedan en la bandeja para que respondas vos.'}
            </p>
          </div>
          <button
            onClick={() =>
              void guardarConfig({
                respuestasAutomaticas: !config.respuestasAutomaticas,
              })
            }
            disabled={savingConfig}
            className={`shrink-0 rounded-xl px-4 py-2 text-xs font-bold transition ${
              config.respuestasAutomaticas
                ? 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                : 'border border-white/15 bg-white/5 text-slate-300 hover:bg-white/10'
            }`}
          >
            {config.respuestasAutomaticas ? 'BOT ON' : 'BOT OFF'}
          </button>
        </div>
        <div className="flex items-center justify-between gap-4 rounded-2xl border border-white/10 bg-slate-900/60 p-4">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <ShieldCheck className="h-4 w-4 text-amber-300" />
              Envío automático al declarar en la extensión
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {config.autoEnviarDesdeExtension
                ? 'ENCENDIDO: apenas la extensión guarda el PDF, el bot lo envía 1 a 1.'
                : 'APAGADO: los PDFs quedan en "Por aprobar" hasta que pulses aprobar aquí.'}
            </p>
          </div>
          <button
            onClick={() =>
              void guardarConfig({
                autoEnviarDesdeExtension: !config.autoEnviarDesdeExtension,
              })
            }
            disabled={savingConfig}
            className={`rounded-xl px-4 py-2 text-xs font-bold transition ${
              config.autoEnviarDesdeExtension
                ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                : 'border border-white/15 bg-white/5 text-slate-300 hover:bg-white/10'
            }`}
          >
            {config.autoEnviarDesdeExtension ? 'AUTO ON' : 'APROBACIÓN'}
          </button>
        </div>

        <div className="flex items-center justify-between gap-4 rounded-2xl border border-white/10 bg-slate-900/60 p-4">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              {config.pausaEnvios ? (
                <PauseCircle className="h-4 w-4 text-rose-400" />
              ) : (
                <PlayCircle className="h-4 w-4 text-emerald-400" />
              )}
              Cola de despachos del bot WhatsApp
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {config.pausaEnvios
                ? 'PAUSADO: el bot responde consultas pero no envía PDFs hasta reanudar.'
                : 'ACTIVO: despacha la cola pendiente 1 por 1 con 18 s entre clientes.'}
            </p>
          </div>
          <button
            onClick={() =>
              void guardarConfig({ pausaEnvios: !config.pausaEnvios })
            }
            disabled={savingConfig}
            className={`rounded-xl px-4 py-2 text-xs font-bold transition ${
              config.pausaEnvios
                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
            }`}
          >
            {config.pausaEnvios ? 'PAUSADO' : 'ACTIVO'}
          </button>
        </div>
      </div>

      {/* Mensaje al enviar el comprobante + datos de pago a pedido */}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-2xl border border-white/10 bg-slate-900/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold text-white">
              Mensaje al enviar el comprobante
            </div>
            <button
              onClick={() => void guardarPlantillaMensaje()}
              disabled={guardandoPlantilla}
              className="rounded-lg bg-emerald-500 px-3 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              Guardar
            </button>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Marcadores disponibles: <span className="font-mono">{'{nombre}'}</span>,{' '}
            <span className="font-mono">{'{periodo}'}</span>,{' '}
            <span className="font-mono">{'{obligaciones}'}</span> (ej. IVA, ICE, anexo ICE).
          </p>
          <textarea
            value={plantillaCuerpo}
            onChange={(e) => setPlantillaCuerpo(e.target.value)}
            rows={7}
            className="mt-2 w-full rounded-lg border border-white/10 bg-slate-950/60 px-3 py-2 font-mono text-xs text-white focus:border-emerald-400/40 focus:outline-none"
          />
          <button
            onClick={() => setPlantillaCuerpo(PLANTILLA_DEFAULT)}
            className="mt-2 text-[11px] text-slate-400 underline hover:text-slate-200"
          >
            Restaurar mensaje simple
          </button>
        </div>

        <div className="rounded-2xl border border-white/10 bg-slate-900/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold text-white">
              Datos de pago (sólo si el cliente pregunta)
            </div>
            <button
              onClick={() => void guardarDatosDePago()}
              disabled={guardandoPlantilla}
              className="rounded-lg bg-emerald-500 px-3 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              Guardar
            </button>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Tus bancos, uno por línea. El bot los manda con el valor de honorarios
            cuando el cliente escribe «¿cuánto es?» o «¿dónde deposito?». El aviso
            mensual del comprobante ya <strong>no</strong> los incluye.
          </p>
          <textarea
            value={datosPago}
            onChange={(e) => setDatosPago(e.target.value)}
            rows={7}
            className="mt-2 w-full rounded-lg border border-white/10 bg-slate-950/60 px-3 py-2 font-mono text-xs text-white focus:border-emerald-400/40 focus:outline-none"
          />
        </div>
      </div>

      <div className="rounded-2xl border border-white/10 bg-slate-900/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold text-white">
            Mensaje de comprobantes adicionales
          </div>
          <button
            onClick={() => void guardarPlantillaAdicional()}
            disabled={guardandoPlantilla}
            className="rounded-lg bg-emerald-500 px-3 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            Guardar
          </button>
        </div>
        <p className="mt-1 text-xs text-slate-400">
          Se usa cuando faltaban PDFs (ICE, anexo, ATS) y se completan después. Marcadores:{' '}
          <span className="font-mono">{'{nombre}'}</span>,{' '}
          <span className="font-mono">{'{periodo}'}</span>,{' '}
          <span className="font-mono">{'{obligaciones}'}</span> (sólo los comprobantes incluidos).
        </p>
        <textarea
          value={plantillaAdicional}
          onChange={(e) => setPlantillaAdicional(e.target.value)}
          rows={4}
          className="mt-2 w-full rounded-lg border border-white/10 bg-slate-950/60 px-3 py-2 font-mono text-xs text-white focus:border-emerald-400/40 focus:outline-none"
        />
      </div>

      </>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {[
          { label: 'Por aprobar', value: conteos.porAprobar, color: 'text-amber-300' },
          { label: 'En cola (saliendo)', value: conteos.pendientes, color: 'text-sky-300' },
          { label: 'Enviados', value: conteos.enviados, color: 'text-emerald-300' },
          { label: 'Fallidos', value: conteos.fallidos, color: 'text-rose-300' },
          { label: 'Avisos de pago', value: conteos.pagosPendientes, color: 'text-purple-300' },
        ].map((k) => (
          <div
            key={k.label}
            className="rounded-xl border border-white/10 bg-slate-900/50 p-3.5"
          >
            <div className="text-[11px] uppercase tracking-wider text-slate-400">
              {k.label}
            </div>
            <div className={`mt-1 text-2xl font-extrabold ${k.color}`}>
              {k.value}
            </div>
          </div>
        ))}
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          <button
            onClick={() => setTab('comprobantes')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold ${
              tab === 'comprobantes'
                ? 'bg-amber-400 text-slate-950'
                : 'border border-white/10 bg-slate-900/60 text-slate-300'
            }`}
          >
            <Send className="h-3.5 w-3.5" />
            Comprobantes ({enviosWhatsApp.length})
          </button>
          {/* 23-dic-2026 · Conversaciones como pestaña (antes siempre visible arriba) */}
          <button
            onClick={() => setTab('conversaciones')}
            title="Conversaciones: responder a mano los chats del WhatsApp del estudio"
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold ${
              tab === 'conversaciones'
                ? 'bg-amber-400 text-slate-950'
                : 'border border-white/10 bg-slate-900/60 text-slate-300'
            }`}
          >
            <MessageCircle className="h-3.5 w-3.5" />
            Conversaciones ({conversaciones.length})
          </button>
          <button
            onClick={() => setTab('pagos')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold ${
              tab === 'pagos'
                ? 'bg-amber-400 text-slate-950'
                : 'border border-white/10 bg-slate-900/60 text-slate-300'
            }`}
          >
            <Wallet className="h-3.5 w-3.5" />
            Avisos de Pago ({conteos.pagosPendientes})
          </button>
          {/* 21-dic-2026 · Fusión real: la bandeja/teléfonos vive aquí como pestaña */}
          <button
            onClick={() => setTab('bandeja')}
            title="Bandeja de avisos, por período y teléfonos"
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold ${
              tab === 'bandeja'
                ? 'bg-amber-400 text-slate-950'
                : 'border border-white/10 bg-slate-900/60 text-slate-300'
            }`}
          >
            <Bell className="h-3.5 w-3.5" />
            Bandeja y teléfonos
          </button>
          {/* 23-dic-2026 · Ajustes como pestaña (plantillas, datos de pago, interruptores) */}
          <button
            onClick={() => setTab('ajustes')}
            title="Ajustes del bot: plantillas, datos de pago, interruptores y aprendizaje"
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold ${
              tab === 'ajustes'
                ? 'bg-amber-400 text-slate-950'
                : 'border border-white/10 bg-slate-900/60 text-slate-300'
            }`}
          >
            <Settings className="h-3.5 w-3.5" />
            Ajustes
          </button>
        </div>

        {tab === 'comprobantes' && conteos.porAprobar > 0 && (
          <button
            onClick={() => void aprobarTodosPorAprobar()}
            disabled={busyId === 'bulk'}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
          >
            <CheckCircle2 className="h-4 w-4" />
            Aprobar y enviar los {conteos.porAprobar} pendientes
          </button>
        )}
      </div>

      {tab === 'comprobantes' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {[
              ['todos', 'Todos'],
              ['por_aprobar', 'Por aprobar'],
              ['pendiente', 'En cola'],
              ['enviado', 'Enviados'],
              ['fallido', 'Fallidos'],
            ].map(([val, lbl]) => (
              <button
                key={val}
                onClick={() => setFiltroEstado(val)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  filtroEstado === val
                    ? 'bg-white/15 text-white'
                    : 'bg-white/5 text-slate-400 hover:text-white'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="overflow-hidden rounded-2xl border border-white/10 bg-slate-900/60">
            {enviosFiltrados.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-400">
                No hay comprobantes en esta vista. Cuando la extensión declare un mes, aparecerán aquí.
                Si declaraste y no aparece nada, revisá <strong>Notificaciones → «Falta teléfono»</strong>:
                al cliente puede faltarle el celular cargado (sin número no hay a dónde enviar).
              </div>
            ) : (
              <div className="divide-y divide-white/5">
                {enviosFiltrados.map((n) => {
                  const est = n.estado as string;
                  const pdfUrl =
                    typeof n.metadata?.pdfUrl === 'string' ? n.metadata.pdfUrl : '';
                  return (
                    <div
                      key={n.id}
                      className="flex flex-wrap items-center justify-between gap-3 p-4 hover:bg-white/[0.02]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-white">
                            {n.cliente_nombre || n.ruc}
                          </span>
                          <span className="rounded bg-white/5 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                            {n.destinatario || 'Sin teléfono'}
                          </span>
                          {n.periodo && (
                            <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                              {n.periodo}
                            </span>
                          )}
                          <span className="rounded border border-white/10 px-2 py-0.5 text-[11px] uppercase text-slate-300">
                            {esPendienteAprobacion(n) ? 'Por aprobar' : est}
                          </span>
                        </div>
                        {n.error && (
                          <div className="mt-1 text-xs text-rose-400">
                            Error: {n.error}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        {pdfUrl && (
                          <a
                            href={pdfUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/10"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            PDF
                          </a>
                        )}
                        {(esPendienteAprobacion(n) || est === 'fallido') && (
                          <button
                            onClick={() => void aprobarEnvio(n.id)}
                            disabled={busyId === n.id}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                          >
                            <Send className="h-3.5 w-3.5" />
                            {est === 'fallido' ? 'Reintentar' : 'Aprobar y enviar'}
                          </button>
                        )}
                        {est === 'pendiente' && (
                          <span className="inline-flex items-center gap-1 text-xs text-sky-300">
                            <Clock className="h-3.5 w-3.5" />
                            En cola
                          </span>
                        )}
                        {est !== 'enviado' && est !== 'cancelado' && (
                          <button
                            onClick={() => void cambiarEstado(n.id, 'cancelado')}
                            disabled={busyId === n.id}
                            title="Cancelar"
                            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : tab === 'pagos' ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              {
                label: 'Avisos pendientes',
                valor: String(resumenPagosMes.pendientes),
                color: 'text-amber-300',
              },
              {
                label: '$ estimado',
                valor: `$${resumenPagosMes.estimado.toFixed(2)}`,
                color: 'text-emerald-300',
              },
              {
                label: `Cobradas ${periodoActual}`,
                valor: `${resumenPagosMes.cobradas}/${resumenPagosMes.esperadas}`,
                color: 'text-sky-300',
              },
              {
                label: 'Grupos acoplados',
                valor: String(resumenPagosMes.grupos),
                color: 'text-violet-300',
              },
            ].map((s) => (
              <div
                key={s.label}
                className="rounded-xl border border-white/10 bg-slate-900/60 px-3 py-2"
              >
                <div className="text-[10px] uppercase tracking-wide text-slate-400">{s.label}</div>
                <div className={`mt-0.5 font-mono text-lg font-bold ${s.color}`}>{s.valor}</div>
              </div>
            ))}
          </div>

          <div className="rounded-2xl border border-violet-500/25 bg-violet-500/[0.06] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-white">Grupos de pago (acoplados)</div>
                <p className="mt-1 text-xs text-slate-400">
                  Parejas o familias que pagan una sola cantidad. Se detectan por teléfono
                  compartido o se crean a mano.
                </p>
              </div>
              <button
                onClick={() => setMostrarGrupos((v) => !v)}
                className="rounded-lg border border-violet-500/40 bg-violet-500/15 px-3 py-1.5 text-[11px] font-bold text-violet-200 hover:bg-violet-500/25"
              >
                {mostrarGrupos ? 'Ocultar' : `Administrar (${gruposPago.length})`}
              </button>
            </div>

            {mostrarGrupos && (
              <div className="mt-3 space-y-3">
                {gruposPago.length > 0 && (
                  <div className="space-y-1.5">
                    {gruposPago.map((g) => (
                      <div
                        key={g.id}
                        className="flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-slate-950/40 px-2.5 py-2 text-[11px]"
                      >
                        <input
                          value={g.nombre}
                          onChange={(e) =>
                            setGruposPago((prev) =>
                              prev.map((x) => (x.id === g.id ? { ...x, nombre: e.target.value } : x)),
                            )
                          }
                          onBlur={() => void actualizarGrupo(g.id, { nombre: g.nombre })}
                          className="w-44 rounded border border-white/10 bg-slate-950/60 px-2 py-1 text-white"
                          placeholder="Nombre del grupo"
                        />
                        <span className="text-slate-400">{g.miembros.length} integrantes</span>
                        {(() => {
                          const p = grupoPagadoMes(g);
                          return (
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                p.pagados === p.total
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : 'bg-amber-500/15 text-amber-300'
                              }`}
                              title={`Cuentas cobradas del período ${periodoActual}`}
                            >
                              {periodoActual}: {p.pagados}/{p.total}
                            </span>
                          );
                        })()}
                        <span className="font-mono text-[10px] text-slate-500">
                          {g.telefono ? `0${g.telefono.replace(/\D/g, '').slice(-9)}` : 'sin teléfono'}
                        </span>
                        <span className="ml-auto flex items-center gap-1.5">
                          <span className="text-slate-500">$</span>
                          <input
                            value={String(g.montoMensual ?? '')}
                            onChange={(e) =>
                              setGruposPago((prev) =>
                                prev.map((x) =>
                                  x.id === g.id
                                    ? { ...x, montoMensual: Number(e.target.value.replace(',', '.')) || 0 }
                                    : x,
                                ),
                              )
                            }
                            onBlur={() => void actualizarGrupo(g.id, { montoMensual: g.montoMensual })}
                            className="w-16 rounded border border-white/10 bg-slate-950/60 px-2 py-1 text-right font-mono text-emerald-300"
                          />
                          <button
                            onClick={() => void eliminarGrupo(g.id)}
                            className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] font-bold text-rose-300 hover:bg-rose-500/20"
                          >
                            Eliminar
                          </button>
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {gruposSugeridos.length > 0 && (
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
                      Sugerencias por teléfono compartido
                    </div>
                    {gruposSugeridos.map((s) => (
                      <div
                        key={s.telefono}
                        className="mt-1 flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-slate-950/40 px-2.5 py-2 text-[11px]"
                      >
                        <span className="text-slate-300">
                          {s.clientes.map((c) => c.name).join(' · ')}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500">
                          0{s.telefono.replace(/\D/g, '').slice(-9)}
                        </span>
                        <span className="font-mono text-emerald-300">
                          ${s.monto.toFixed(2)}
                        </span>
                        <button
                          onClick={() => void crearGrupoDesdeSugerencia(s)}
                          className="ml-auto rounded bg-violet-500 px-2 py-1 text-[10px] font-bold text-white hover:bg-violet-400"
                        >
                          Crear grupo
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="rounded-lg border border-white/10 bg-slate-950/40 p-2.5">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
                    Nuevo grupo
                  </div>
                  <div className="mt-1.5 grid gap-1.5 sm:grid-cols-3">
                    <input
                      value={nuevoGrupo.nombre}
                      onChange={(e) => setNuevoGrupo((p) => ({ ...p, nombre: e.target.value }))}
                      placeholder="Nombre (Familia Pérez)"
                      className="rounded border border-white/10 bg-slate-950/60 px-2 py-1.5 text-[11px] text-white placeholder:text-slate-500"
                    />
                    <input
                      value={nuevoGrupo.telefono}
                      onChange={(e) => setNuevoGrupo((p) => ({ ...p, telefono: e.target.value }))}
                      placeholder="Teléfono que paga"
                      className="rounded border border-white/10 bg-slate-950/60 px-2 py-1.5 font-mono text-[11px] text-white placeholder:text-slate-500"
                    />
                    <input
                      value={nuevoGrupo.monto}
                      onChange={(e) => setNuevoGrupo((p) => ({ ...p, monto: e.target.value }))}
                      placeholder="Monto fijo ($)"
                      className="rounded border border-white/10 bg-slate-950/60 px-2 py-1.5 font-mono text-[11px] text-white placeholder:text-slate-500"
                    />
                  </div>
                  <input
                    value={busquedaGrupo}
                    onChange={(e) => setBusquedaGrupo(e.target.value)}
                    placeholder="Buscar cliente para agregar…"
                    className="mt-1.5 w-full rounded border border-white/10 bg-slate-950/60 px-2 py-1.5 text-[11px] text-white placeholder:text-slate-500"
                  />
                  <div className="mt-1.5 max-h-36 overflow-auto rounded border border-white/10">
                    {clients
                      .filter((c) => {
                        const q = busquedaGrupo.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          String(c.name || '').toLowerCase().includes(q) ||
                          String(c.ruc || '').includes(q)
                        );
                      })
                      .slice(0, 40)
                      .map((c) => {
                        const ruc = String(c.ruc);
                        const marcado = nuevoGrupo.miembros.includes(ruc);
                        return (
                          <label
                            key={ruc}
                            className="flex cursor-pointer items-center justify-between gap-2 border-b border-white/5 px-2 py-1 text-[11px] text-slate-300 hover:bg-white/5"
                          >
                            <span className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={marcado}
                                onChange={() =>
                                  setNuevoGrupo((prev) => ({
                                    ...prev,
                                    miembros: marcado
                                      ? prev.miembros.filter((r) => r !== ruc)
                                      : [...prev.miembros, ruc],
                                  }))
                                }
                              />
                              {c.name}
                            </span>
                            <span className="font-mono text-[9px] text-slate-500">
                              {ruc} · ${(honorariosDeCliente(c) || 0).toFixed(2)}
                            </span>
                          </label>
                        );
                      })}
                  </div>
                  <button
                    onClick={() => void crearGrupoManual()}
                    className="mt-2 rounded bg-violet-500 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-violet-400"
                  >
                    Guardar grupo
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-white/10 bg-slate-900/60 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-white">
                  Respuesta al confirmar pago
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  Se envía al cliente cuando marcás «pagado y responder». Editable.
                </p>
              </div>
              <button
                onClick={() => void guardarRespuestaPago()}
                disabled={guardandoRespuestaPago}
                className="rounded-lg bg-emerald-500 px-3 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                Guardar
              </button>
            </div>
            <input
              value={respuestaPago}
              onChange={(e) => setRespuestaPago(e.target.value)}
              className="mt-2 w-full rounded-lg border border-white/10 bg-slate-950/60 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400/40 focus:outline-none"
              placeholder="Muy amable, estimado. ¡Gracias!"
            />
          </div>

          <div className="overflow-hidden rounded-2xl border border-white/10 bg-slate-900/60">
            {avisosPago.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-400">
                No hay avisos de pago recibidos por WhatsApp todavía. Cuando un cliente mande una
                foto de depósito, aparece acá para marcarlo.
              </div>
            ) : (
              <div className="divide-y divide-white/5">
                {avisosPago.map((n) => {
                  const monto = (() => {
                    const m = String(n.cuerpo || '').match(/(?:\$|USD)\s*([\d.,]+)/i);
                    return m ? m[1] : '';
                  })();
                  return (
                    <div key={n.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-white">
                            {n.cliente_nombre || n.destinatario}
                          </span>
                          <span className="rounded bg-white/5 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                            {n.ruc}
                          </span>
                          <span className="rounded border border-white/10 px-2 py-0.5 text-[11px] uppercase text-slate-300">
                            {n.estado}
                          </span>
                          {monto && (
                            <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                              ≈ ${monto}
                            </span>
                          )}
                          {(() => {
                            const grupo = grupoPagoDe(n);
                            if (grupo.length <= 1) return null;
                            const monto = montoGrupoDe(n);
                            return (
                              <span className="rounded bg-violet-500/15 px-2 py-0.5 text-[11px] font-bold text-violet-300">
                                Acoplado: {nombreGrupoDe(n)} · {grupo.length} cuentas
                                {monto > 0 ? ` · $${monto.toFixed(2)}` : ''}
                              </span>
                            );
                          })()}
                        </div>
                        <p className="mt-1 whitespace-pre-line text-xs text-slate-300">
                          {n.cuerpo}
                        </p>
                        {(() => {
                          const imagen = (n.metadata as Record<string, unknown> | undefined)?.imagen;
                          if (typeof imagen !== 'string' || !imagen) return null;
                          const src = `${baseBotOk}/comprobantes/${encodeURIComponent(imagen)}`;
                          return (
                            <a
                              href={src}
                              target="_blank"
                              rel="noreferrer"
                              className="mt-2 inline-block"
                              title="Ver la foto del comprobante"
                            >
                              <img
                                src={src}
                                alt="Comprobante de pago"
                                className="h-20 w-20 rounded-lg border border-white/10 object-cover hover:border-emerald-400/50"
                              />
                            </a>
                          );
                        })()}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {n.estado === 'pendiente' && (
                          <button
                            onClick={() => abrirPagoModal(n)}
                            disabled={busyId === n.id}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Marcar pagado
                          </button>
                        )}
                        {n.estado === 'pendiente' && (
                          <button
                            onClick={async () => {
                              const ok = await enviarAckDePago(n);
                              setFeedback(
                                ok
                                  ? 'Respuesta enviada al cliente.'
                                  : 'No se pudo enviar (¿el bot está apagado?).',
                              );
                              setTimeout(() => setFeedback(null), 3500);
                            }}
                            disabled={enviandoAck}
                            className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                          >
                            Responder «muy amable»
                          </button>
                        )}
                        <button
                          onClick={() => navigate('cobranza')}
                          className="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/10"
                        >
                          Ir a Cobranza
                        </button>
                        {n.estado === 'pendiente' && (
                          <button
                            onClick={() => void cambiarEstado(n.id, 'cancelado')}
                            disabled={busyId === n.id}
                            title="Descartar aviso"
                            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-rose-300"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {pagoModal && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
              <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-slate-900 p-4 text-slate-200 shadow-2xl">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm font-bold text-white">
                    Marcar pago · {pagoModal.client?.name || pagoModal.nota.ruc}
                  </div>
                  <button
                    onClick={() => setPagoModal(null)}
                    className="text-slate-500 hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Revisá el comprobante y elegí qué se está cancelando. Se marca como pagado con la
                  misma regla que Cobranza (no convierte en “Pagada” una declaración que no se hizo).
                </p>
                {(() => {
                  const imagen = (pagoModal.nota.metadata as Record<string, unknown> | undefined)
                    ?.imagen;
                  if (typeof imagen !== 'string' || !imagen) return null;
                  const src = `${baseBotOk}/comprobantes/${encodeURIComponent(imagen)}`;
                  return (
                    <a href={src} target="_blank" rel="noreferrer" className="mt-2 block">
                      <img
                        src={src}
                        alt="Comprobante de pago"
                        className="max-h-48 w-auto rounded-lg border border-white/10 object-contain"
                      />
                    </a>
                  );
                })()}

                {(() => {
                  const grupo = grupoPagoDe(pagoModal.nota);
                  if (grupo.length < 2) return null;
                  return (
                    <label className="mt-3 flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-100">
                      <input
                        type="checkbox"
                        checked={marcarGrupo}
                        onChange={(e) => setMarcarGrupo(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>
                        <strong>Pago acoplado</strong>:{' '}
                        {nombreGrupoDe(pagoModal.nota) || 'este teléfono'} ({grupo.length} cuentas
                        {montoGrupoDe(pagoModal.nota) > 0
                          ? ` · $${montoGrupoDe(pagoModal.nota).toFixed(2)}`
                          : ''}
                        ). Si está tildado, se marcan las {grupo.length} como pagadas de una.
                      </span>
                    </label>
                  );
                })()}
                {pagoModal.client ? (
                  pendientesDeCobro(pagoModal.client).length > 0 ? (
                    <div className="mt-3 space-y-1.5">
                      {pendientesDeCobro(pagoModal.client).map((d) => {
                        const clave = `${String(d.period || '')}|${String((d as unknown as { type?: string }).type || 'IVA')}`;
                        const monto = Number(d.amount || 0);
                        return (
                          <label
                            key={clave}
                            className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                              declSeleccionada === clave
                                ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-100'
                                : 'border-white/10 bg-white/[0.02] text-slate-300'
                            }`}
                          >
                            <span className="flex items-center gap-2">
                              <input
                                type="radio"
                                checked={declSeleccionada === clave}
                                onChange={() => setDeclSeleccionada(clave)}
                              />
                              {String((d as unknown as { type?: string }).type || 'IVA').toUpperCase()}{' '}
                              {d.period}
                              <span className="text-slate-500">· {d.status || 'sin estado'}</span>
                            </span>
                            <span className="font-mono text-[11px] text-emerald-300">
                              {monto > 0 ? `$${monto.toFixed(2)}` : ''}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                      No hay declaraciones pendientes de cobro en la ficha. Puede ser un pago de
                      facturación/honorarios: podés marcarlo como revisado y cobrarlo en Cobranza.
                    </p>
                  )
                ) : (
                  <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                    No encontré la ficha del cliente en la web (¿fue agregado hoy?). Marcá revisado
                    y cobralo desde Cobranza.
                  </p>
                )}

                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <button
                    onClick={() => void ejecutarPago('revisar')}
                    disabled={busyId === pagoModal.nota.id}
                    className="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-50"
                  >
                    Solo revisado
                  </button>
                  <button
                    onClick={() => void ejecutarPago('pagar')}
                    disabled={busyId === pagoModal.nota.id}
                    className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                  >
                    Marcar pagado (sin responder)
                  </button>
                  <button
                    onClick={() => void ejecutarPago('pagar_responder')}
                    disabled={busyId === pagoModal.nota.id}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {enviandoAck ? 'Enviando…' : 'Marcar pagado y responder'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : tab === 'bandeja' ? (
        /* 21-dic-2026 · Fusión real: la Bandeja / Por período / Teléfonos vive aquí */
        <NotificacionesScreen navigate={navigate} clients={clients} embedded />
      ) : null}
    </div>
  );
};
