import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Inbox,
  Mail,
  MessageCircle,
  Phone,
  RefreshCw,
  Search,
  Send,
  StickyNote,
  Trash2,
  Wallet,
  XCircle,
} from 'lucide-react';
import {
  actualizarEstado,
  aprobarNotificacion,
  crearNotificaciones,
  esPorAprobar,
  esProgramadaPorEnviar,
  estadoColor,
  cuerpoDeclaracionEditable,
  honorariosDeCliente,
  listarNotificaciones,
  nombrePeriodo,
  plantilla,
  reintentarNotificacion,
  telefonoDe,
} from '../services/notifications';
import type { CanalNotificacion, EstadoNotificacion, Notificacion } from '../services/notifications';
import type { Client, Declaration } from '../types/client';
import type { Screen } from '../types';
import { supabase } from '../services/supabase';
import { useAppStore } from '../store/useAppStore';

interface NotificacionesScreenProps {
  navigate: (screen: Screen) => void;
  /** Los clientes ya cargados en la app (declaraciones, teléfonos y correos). */
  clients: Client[];
  /** 21-dic-2026 · Se incrusta dentro de WhatsApp (sin cabecera ni márgenes). */
  embedded?: boolean;
  /** Pestaña inicial al incrustar (bandeja | periodo | pagos | telefono | solo-telefono). */
  initialTab?: Tab;
}

type Tab = 'bandeja' | 'periodo' | 'pagos' | 'telefono' | 'solo-telefono';
type FiltroEstado = 'todos' | 'por_aprobar' | EstadoNotificacion;
type FiltroCanal = 'todos' | CanalNotificacion;
type VistaPeriodo = 'todos' | 'declarados' | 'sin_declarar';

/**
 * Estado de los canales que publica el bot en `files/notif_canales_estado`
 * (correo vía Resend y sesión de WhatsApp). Es lo que permite decir en
 * pantalla si el correo realmente puede salir o si el dominio no está
 * verificado — sin eso, la bandeja mostraría "fallida" sin explicar por qué.
 */
interface EstadoCanales {
  email?: { operativo?: boolean; motivo?: string };
  whatsapp?: { operativo?: boolean; detalle?: string };
  actualizadoEn?: string;
}

const cargarEstadoCanales = async (): Promise<EstadoCanales | null> => {
  try {
    const { data } = await supabase
      .from('files')
      .select('content')
      .eq('id', 'notif_canales_estado')
      .maybeSingle();
    if (!data?.content) return null;
    const parsed =
      typeof data.content === 'string' ? JSON.parse(data.content) : data.content;
    return parsed && typeof parsed === 'object' ? (parsed as EstadoCanales) : null;
  } catch {
    return null;
  }
};

const LIMITE_NOTIFICACIONES = 300;

const CANALES: Array<{ valor: FiltroCanal; etiqueta: string }> = [
  { valor: 'todos', etiqueta: 'Todos' },
  { valor: 'whatsapp', etiqueta: 'WhatsApp' },
  { valor: 'email', etiqueta: 'Correo' },
  { valor: 'nota', etiqueta: 'Notas' },
];

const ESTADOS: Array<{ valor: FiltroEstado; etiqueta: string }> = [
  { valor: 'todos', etiqueta: 'Todos' },
  { valor: 'por_aprobar', etiqueta: 'Por aprobar' },
  { valor: 'pendiente', etiqueta: 'En cola' },
  { valor: 'programado', etiqueta: 'Programadas' },
  { valor: 'enviado', etiqueta: 'Enviadas' },
  { valor: 'fallido', etiqueta: 'Fallidas' },
  { valor: 'cancelado', etiqueta: 'Canceladas' },
];

const mensajeDeError = (e: unknown): string =>
  e instanceof Error ? e.message : String(e || 'error desconocido');

const fechaCorta = (iso?: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('es-EC', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const etiquetaCanal = (canal: CanalNotificacion): string =>
  canal === 'whatsapp' ? 'WhatsApp' : canal === 'email' ? 'Correo' : 'Nota';

const IconoCanal: React.FC<{ canal: CanalNotificacion; className?: string }> = ({ canal, className }) => {
  if (canal === 'whatsapp') return <MessageCircle className={className || 'h-3.5 w-3.5'} />;
  if (canal === 'email') return <Mail className={className || 'h-3.5 w-3.5'} />;
  return <StickyNote className={className || 'h-3.5 w-3.5'} />;
};

const etiquetaEstado = (n: Pick<Notificacion, 'estado' | 'programada_para' | 'metadata'>): string => {
  if (esPorAprobar(n)) return 'Por aprobar';
  if (esProgramadaPorEnviar(n)) return 'Por enviar';
  switch (n.estado) {
    case 'pendiente': return 'En cola';
    case 'programado': return 'Programada';
    case 'enviado':
      return n.metadata && typeof n.metadata === 'object' && (n.metadata as Record<string, unknown>).entregadoEn
        ? 'Entregada ✓'
        : 'Enviada';
    case 'fallido': return 'Fallida';
    case 'cancelado': return 'Cancelada';
    default: return String(n.estado);
  }
};

/** Color del badge: «por aprobar» y las vencidas se ven ámbar, como pide el pedido. */
const claseEstado = (n: Notificacion): string => {
  if (esPorAprobar(n) || esProgramadaPorEnviar(n)) {
    return 'border-amber-500/35 bg-amber-500/10 text-amber-300';
  }
  return estadoColor(n.estado);
};

const emailDe = (c: Client): string => {
  const e = String(c.email || '').trim();
  return /@/.test(e) ? e : '';
};

/** Minúsculas y sin acentos, para comparar nombres pegados a mano. */
const normalizarTexto = (t: string): string =>
  String(t || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Los períodos pueden venir como «2026-05» o «2026-05:IVA»: siempre trabajamos con la parte limpia. */
const periodoLimpio = (p?: string | null): string => String(p || '').split(':')[0].trim();

const esClienteActivo = (c: Client): boolean =>
  !c.isDeleted && (c.isActive ?? true) && c.clientType !== 'solo_plan' && c.requiresDeclarations !== false;

/** Declaración del período: manda la de IVA; si no hay, cualquiera con ese período. */
const declaracionDe = (c: Client, periodo: string): Declaration | undefined => {
  const conPeriodo = (c.declarations || []).filter((d) => periodoLimpio(d.period) === periodo);
  return conPeriodo.find((d) => (d.type || 'IVA') === 'IVA') || conPeriodo[0];
};

/** URL o data URI del comprobante, igual que lo detecta el bot (proof_file o pdfUrl). */
const pdfDeDeclaracion = (decl?: Declaration): string => {
  if (!decl) return '';
  const legacy = decl as unknown as {
    pdfUrl?: string;
    proofFile?: { url?: string; content?: string } | null;
  };
  const url = String(
    decl.proof_file?.url || legacy.proofFile?.url || legacy.pdfUrl || '',
  ).trim();
  if (url) return url;
  const contenido = String(decl.proof_file?.content || legacy.proofFile?.content || '').trim();
  if (/^data:application\/pdf;base64,/i.test(contenido)) return contenido;
  return '';
};

const pdfDeNotificacion = (n: Notificacion, clients: Client[]): string => {
  const deMetadata = typeof n.metadata?.pdfUrl === 'string' ? String(n.metadata.pdfUrl).trim() : '';
  if (deMetadata) return deMetadata;
  const cliente = clients.find((c) => String(c.ruc) === String(n.ruc));
  const periodo = periodoLimpio(n.periodo);
  if (!cliente || !periodo) return '';
  return pdfDeDeclaracion(declaracionDe(cliente, periodo));
};

const Vacio: React.FC<{ titulo: string; detalle: string; children?: React.ReactNode }> = ({
  titulo,
  detalle,
  children,
}) => (
  <div className="flex flex-col items-center gap-3 p-10 text-center">
    <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-400">
      <Inbox className="h-5 w-5" />
    </div>
    <div className="text-sm font-semibold text-slate-200">{titulo}</div>
    <p className="max-w-xl text-xs text-slate-400">{detalle}</p>
    {children}
  </div>
);

const EstadoCelda: React.FC<{ aviso?: Notificacion }> = ({ aviso }) => {
  if (!aviso) {
    return <span className="text-[11px] text-slate-500">Sin aviso</span>;
  }
  return (
    <div className="flex flex-col gap-0.5">
      <span className={`inline-flex w-fit items-center rounded border px-2 py-0.5 text-[11px] font-semibold ${claseEstado(aviso)}`}>
        {etiquetaEstado(aviso)}
      </span>
      <span className="text-[10px] text-slate-500">{fechaCorta(aviso.created_at)}</span>
    </div>
  );
};

export const NotificacionesScreen: React.FC<NotificacionesScreenProps> = ({ navigate, clients, embedded = false, initialTab }) => {
  const [notificaciones, setNotificaciones] = useState<Notificacion[]>([]);
  const [canales, setCanales] = useState<EstadoCanales | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>(initialTab || 'bandeja');
  const [telInputs, setTelInputs] = useState<Record<string, string>>({});
  const [guardandoTel, setGuardandoTel] = useState<string | null>(null);
  const [telRecienGuardados, setTelRecienGuardados] = useState<string[]>([]);
  const [cargaMasiva, setCargaMasiva] = useState('');
  const [cargandoMasivo, setCargandoMasivo] = useState(false);
  const [guardadosSesion, setGuardadosSesion] = useState(0);
  const [errorGuardado, setErrorGuardado] = useState<string | null>(null);
  const updateClientStore = useAppStore((s) => s.updateClient);

  // Bandeja
  const [filtroCanal, setFiltroCanal] = useState<FiltroCanal>('todos');
  const [filtroEstado, setFiltroEstado] = useState<FiltroEstado>('todos');
  const [filtroPeriodo, setFiltroPeriodo] = useState<string>('todos');
  const [busqueda, setBusqueda] = useState('');

  // Por período
  const [periodoSeleccionado, setPeriodoSeleccionado] = useState('');
  const [vistaPeriodo, setVistaPeriodo] = useState<VistaPeriodo>('todos');
  const [busquedaPeriodo, setBusquedaPeriodo] = useState('');

  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const avisar = useCallback((texto: string) => {
    setFeedback(texto);
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    feedbackTimer.current = setTimeout(() => setFeedback(null), 5000);
  }, []);
  useEffect(() => () => {
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
  }, []);

  const cargarNotificaciones = useCallback(async (silencioso = false) => {
    if (!silencioso) setLoading(true);
    setErrorCarga(null);
    try {
      const filas = await listarNotificaciones(LIMITE_NOTIFICACIONES);
      setNotificaciones(filas);
      setCanales(await cargarEstadoCanales());
    } catch (e) {
      setErrorCarga(mensajeDeError(e));
    } finally {
      if (!silencioso) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void cargarNotificaciones();
  }, [cargarNotificaciones]);

  // ── KPIs ────────────────────────────────────────────────────────────────
  const conteos = useMemo(() => {
    const porAprobar = notificaciones.filter((n) => esPorAprobar(n)).length;
    const enCola = notificaciones.filter((n) => n.estado === 'pendiente').length;
    const porEnviar = notificaciones.filter((n) => esProgramadaPorEnviar(n)).length;
    const enviadas = notificaciones.filter((n) => n.estado === 'enviado').length;
    const fallidas = notificaciones.filter((n) => n.estado === 'fallido').length;
    return { porAprobar, enCola, porEnviar, enviadas, fallidas };
  }, [notificaciones]);

  const periodosDeBandeja = useMemo(() => {
    const set = new Set<string>();
    notificaciones.forEach((n) => {
      const p = periodoLimpio(n.periodo);
      if (p) set.add(p);
    });
    return Array.from(set).sort().reverse();
  }, [notificaciones]);

  const bandejaFiltrada = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return notificaciones.filter((n) => {
      if (filtroCanal !== 'todos' && n.canal !== filtroCanal) return false;
      if (filtroEstado === 'por_aprobar') {
        if (!esPorAprobar(n)) return false;
      } else if (filtroEstado !== 'todos' && n.estado !== filtroEstado) {
        return false;
      }
      if (filtroPeriodo !== 'todos' && periodoLimpio(n.periodo) !== filtroPeriodo) return false;
      if (q) {
        const texto = `${n.cliente_nombre || ''} ${n.ruc || ''} ${n.destinatario || ''} ${n.asunto || ''}`.toLowerCase();
        if (!texto.includes(q)) return false;
      }
      return true;
    });
  }, [notificaciones, filtroCanal, filtroEstado, filtroPeriodo, busqueda]);

  const avisosDePago = useMemo(
    () => notificaciones.filter((n) => n.canal === 'nota' && n.tipo === 'pago'),
    [notificaciones],
  );
  const pagosPendientes = useMemo(
    () => avisosDePago.filter((n) => n.estado === 'pendiente').length,
    [avisosDePago],
  );

  // ── Tab «Por período» ──────────────────────────────────────────────────
  const clientesActivos = useMemo(() => clients.filter(esClienteActivo), [clients]);

  const periodos = useMemo(() => {
    const set = new Set<string>();
    clients.forEach((c) => {
      (c.declarations || []).forEach((d) => {
        const p = String(d.period || '').split(':')[0].trim();
        if (/^\d{4}-\d{2}$/.test(p)) set.add(p);
      });
    });
    notificaciones.forEach((n) => {
      const p = periodoLimpio(n.periodo);
      if (/^\d{4}-\d{2}$/.test(p)) set.add(p);
    });
    return Array.from(set).sort().reverse();
  }, [clients, notificaciones]);

  useEffect(() => {
    if (!periodoSeleccionado && periodos.length > 0) {
      setPeriodoSeleccionado(periodos[0]);
    }
  }, [periodoSeleccionado, periodos]);

  /** Última notificación de tipo `declaracion` por cliente y canal en el período elegido. */
  const avisosPorCliente = useMemo(() => {
    const mapa = new Map<string, Notificacion>();
    if (!periodoSeleccionado) return mapa;
    notificaciones.forEach((n) => {
      if (n.tipo !== 'declaracion' || n.canal === 'nota') return;
      if (periodoLimpio(n.periodo) !== periodoSeleccionado) return;
      const clave = `${n.ruc}|${n.canal}`;
      const previo = mapa.get(clave);
      const ts = new Date(n.created_at).getTime();
      const tsPrevio = previo ? new Date(previo.created_at).getTime() : -1;
      if (!previo || ts >= tsPrevio) mapa.set(clave, n);
    });
    return mapa;
  }, [notificaciones, periodoSeleccionado]);

  interface FilaPeriodo {
    client: Client;
    declaracion?: Declaration;
    pdf: string;
    tel: string;
    email: string;
    avisoWhatsApp?: Notificacion;
    avisoEmail?: Notificacion;
  }

  const filasPeriodo = useMemo<FilaPeriodo[]>(() => {
    if (!periodoSeleccionado) return [];
    const q = busquedaPeriodo.trim().toLowerCase();
    return clientesActivos
      .map((client) => {
        const declaracion = declaracionDe(client, periodoSeleccionado);
        return {
          client,
          declaracion,
          pdf: pdfDeDeclaracion(declaracion),
          tel: telefonoDe(client),
          email: emailDe(client),
          avisoWhatsApp: avisosPorCliente.get(`${client.ruc}|whatsapp`),
          avisoEmail: avisosPorCliente.get(`${client.ruc}|email`),
        };
      })
      .filter((f) => {
        if (vistaPeriodo === 'declarados' && !f.declaracion) return false;
        if (vistaPeriodo === 'sin_declarar' && f.declaracion) return false;
        if (q && !`${f.client.name || ''} ${f.client.ruc || ''}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => String(a.client.name || '').localeCompare(String(b.client.name || ''), 'es'));
  }, [clientesActivos, periodoSeleccionado, busquedaPeriodo, vistaPeriodo, avisosPorCliente]);

  /** Para avisar una declaración hace falta declaración + comprobante (igual que el bot). */
  const declaradosConPdf = useMemo(
    () => filasPeriodo.filter((f) => Boolean(f.declaracion) && Boolean(f.pdf)),
    [filasPeriodo],
  );

  const faltanWhatsApp = useMemo(
    () => declaradosConPdf.filter((f) => !f.avisoWhatsApp && Boolean(f.tel)),
    [declaradosConPdf],
  );
  const faltanEmail = useMemo(
    () => declaradosConPdf.filter((f) => !f.avisoEmail && Boolean(f.email)),
    [declaradosConPdf],
  );
  const sinTelefono = useMemo(
    () => declaradosConPdf.filter((f) => !f.avisoWhatsApp && !f.tel).length,
    [declaradosConPdf],
  );
  const sinCorreo = useMemo(
    () => declaradosConPdf.filter((f) => !f.avisoEmail && !f.email).length,
    [declaradosConPdf],
  );
  const declaradosSinPdf = useMemo(
    () => filasPeriodo.filter((f) => Boolean(f.declaracion) && !f.pdf).length,
    [filasPeriodo],
  );

  // ── Acciones ───────────────────────────────────────────────────────────
  const parchearLocal = useCallback((id: string, parche: Partial<Notificacion>) => {
    setNotificaciones((prev) => prev.map((n) => (n.id === id ? { ...n, ...parche } : n)));
  }, []);

  const ejecutarAccion = async (
    id: string,
    accion: 'aprobar' | 'reintentar' | 'cancelar' | 'marcar_enviada',
  ) => {
    const actual = notificaciones.find((n) => n.id === id);
    setBusyId(id);
    try {
      if (accion === 'aprobar') {
        await aprobarNotificacion(id);
        parchearLocal(id, {
          estado: 'pendiente',
          programada_para: null,
          error: null,
          metadata: { ...(actual?.metadata || {}), pendienteAprobacion: false },
        });
        avisar('Aprobada: queda en la cola para que el bot la envíe.');
      } else if (accion === 'reintentar') {
        await reintentarNotificacion(id);
        parchearLocal(id, { estado: 'pendiente', programada_para: null, error: null });
        avisar('Reintento programado: vuelve a la cola del bot.');
      } else if (accion === 'cancelar') {
        await actualizarEstado(id, 'cancelado');
        parchearLocal(id, { estado: 'cancelado' });
        avisar('Notificación cancelada.');
      } else {
        await actualizarEstado(id, 'enviado');
        parchearLocal(id, { estado: 'enviado', enviada_en: new Date().toISOString() });
        avisar('Marcada como enviada.');
      }
      void cargarNotificaciones(true);
    } catch (e) {
      avisar(`No se pudo actualizar: ${mensajeDeError(e)}`);
    } finally {
      setBusyId(null);
    }
  };

  const encolar = async (canal: 'whatsapp' | 'email') => {
    if (!periodoSeleccionado) {
      avisar('Elegí primero un período.');
      return;
    }
    const objetivos = canal === 'whatsapp' ? faltanWhatsApp : faltanEmail;
    const sinContacto = canal === 'whatsapp' ? sinTelefono : sinCorreo;
    if (!objetivos.length) {
      avisar(
        `No hay a quién encolar por ${canal === 'whatsapp' ? 'WhatsApp' : 'correo'}: los declarados del período ya tienen aviso` +
          (sinContacto ? ` o les falta el contacto (${sinContacto}).` : '.'),
      );
      return;
    }
    setBusyId(`encolar-${canal}`);
    try {
      // 23-dic-2026 · cuerpo con la PLANTILLA A editable (un solo lugar)
      const filas = await Promise.all(objetivos.map(async ({ client, pdf }) => {
        const { asunto } = plantilla('declaracion', client, periodoSeleccionado, honorariosDeCliente(client));
        const cuerpo = await cuerpoDeclaracionEditable(client, periodoSeleccionado);
        return {
          ruc: client.ruc,
          cliente_nombre: client.name || '',
          canal,
          tipo: 'declaracion' as const,
          destinatario: canal === 'email' ? emailDe(client) : telefonoDe(client),
          asunto,
          cuerpo,
          periodo: periodoSeleccionado,
          metadata: {
            source: 'web_notificaciones',
            // El bot baja el PDF del historial del cliente si esto viene vacío;
            // guardar un data URI base64 en metadata inflaría la fila sin ganar nada.
            pdfUrl: /^https?:\/\//i.test(pdf) ? pdf : null,
          } as Record<string, unknown>,
        };
      }));
      const creadas = await crearNotificaciones(filas);
      await cargarNotificaciones(true);
      avisar(
        `Se encolaron ${creadas} avisos por ${canal === 'whatsapp' ? 'WhatsApp' : 'correo'} para ${nombrePeriodo(periodoSeleccionado)}.` +
          (sinContacto ? ` ${sinContacto} declarados quedaron fuera por no tener contacto.` : ''),
      );
    } catch (e) {
      avisar(`No se pudo encolar: ${mensajeDeError(e)}`);
    } finally {
      setBusyId(null);
    }
  };

  /**
   * Declaraciones listas para enviar que NO llegan a la cola porque al cliente
   * le falta el teléfono. Es la razón número uno de «declaro y no aparece en el
   * menú de WhatsApp»: sin número no hay a dónde mandar. Acá se carga el número
   * y se encola en el mismo paso.
   */
  interface FilaSinTelefono {
    client: Client;
    decl: Declaration;
    periodo: string;
    pdf: string;
  }

  const faltanTelefono = useMemo<FilaSinTelefono[]>(() => {
    // Sólo los últimos meses: no tiene sentido cargar el teléfono para una
    // declaración de hace un año (esas se mandan a mano desde «Por período»).
    const hace3Meses = new Date();
    hace3Meses.setMonth(hace3Meses.getMonth() - 3);
    const limite = `${hace3Meses.getFullYear()}-${String(hace3Meses.getMonth() + 1).padStart(2, '0')}`;
    const normalizarPeriodo = (p?: string | null): string => {
      const m = String(p || '').trim().match(/^(\d{4})-(\d{1,2})/);
      return m ? `${m[1]}-${String(Number(m[2])).padStart(2, '0')}` : String(p || '').slice(0, 7);
    };
    const yaAvisado = new Set(
      notificaciones
        .filter((n) => n.tipo === 'declaracion' && n.canal === 'whatsapp')
        .map((n) => `${n.ruc}|${periodoLimpio(n.periodo)}`),
    );
    const filas: FilaSinTelefono[] = [];
    for (const client of clients) {
      if (!esClienteActivo(client)) continue;
      if (telefonoDe(client)) continue;
      if (telRecienGuardados.includes(client.ruc)) continue;
      const declsIva = (client.declarations || []).filter((d) => {
        const tipo = String((d as unknown as { type?: string }).type || 'IVA').toUpperCase();
        if (tipo !== 'IVA') return false;
        if (normalizarPeriodo(d.period) < limite) return false;
        const contenido = String(d.proof_file?.content || '');
        return Boolean(d.proof_file?.url) || contenido.length > 200;
      });
      if (!declsIva.length) continue;
      declsIva.sort((a, b) => String(b.period || '').localeCompare(String(a.period || '')));
      const decl = declsIva[0];
      const periodo = periodoLimpio(decl.period);
      if (!periodo) continue;
      if (yaAvisado.has(`${client.ruc}|${periodo}`)) continue;
      filas.push({ client, decl, periodo, pdf: pdfDeDeclaracion(decl) });
    }
    filas.sort((a, b) => b.periodo.localeCompare(a.periodo));
    return filas;
  }, [clients, notificaciones, telRecienGuardados]);

  const guardarTelefonoYEncolar = async (fila: FilaSinTelefono) => {
    const ruc = fila.client.ruc;
    const escrito = String(telInputs[ruc] || '').trim();
    const digitos = escrito.replace(/\D/g, '');
    let tel = '';
    if (digitos.length === 10 && digitos.startsWith('0')) tel = `593${digitos.slice(1)}`;
    else if (digitos.length === 9) tel = `593${digitos}`;
    else if (digitos.length === 12 && digitos.startsWith('593')) tel = digitos;
    if (!tel) {
      avisar('Teléfono inválido: escribí 09XXXXXXXX (10 dígitos) o 5939XXXXXXXX.');
      return;
    }
    setGuardandoTel(ruc);
    try {
      const resultado = await guardarTelefonoEnFicha(fila.client, escrito);
      if (!resultado.ok) {
        avisar(`No se pudo guardar el teléfono: ${resultado.error || ''}`);
        return;
      }
      const { asunto } = plantilla('declaracion', fila.client, fila.periodo, honorariosDeCliente(fila.client));
      const cuerpo = await cuerpoDeclaracionEditable(fila.client, fila.periodo);
      await crearNotificaciones([
        {
          ruc,
          cliente_nombre: fila.client.name || '',
          canal: 'whatsapp',
          tipo: 'declaracion',
          destinatario: tel,
          asunto,
          cuerpo,
          periodo: fila.periodo,
          metadata: {
            source: 'web_notificaciones_telefono',
            pdfUrl: /^https?:\/\//i.test(fila.pdf) ? fila.pdf : null,
          },
        },
      ]);
      setTelRecienGuardados((prev) => [...prev, ruc]);
      await cargarNotificaciones(true);
      avisar(
        `Teléfono guardado para ${fila.client.name}. El bot envía el comprobante en menos de un minuto.`,
      );
    } catch (e) {
      avisar(`No se pudo guardar el teléfono: ${mensajeDeError(e)}`);
    } finally {
      setGuardandoTel(null);
    }
  };

  /**
   * Carga rápida: el usuario pega líneas «RUC o NOMBRE ; teléfono» (o tabulado
   * desde Excel). Se busca la declaración pendiente, se guarda el celular en la
   * ficha y se encola el aviso (con honorarios, si están definidos) en un paso.
   */
  const guardarTelefonosEnLote = async () => {
    const lineas = cargaMasiva
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lineas.length) {
      avisar('Pegá al menos una línea con RUC/nombre y teléfono.');
      return;
    }
    setCargandoMasivo(true);
    try {
      let guardados = 0;
      let encolados = 0;
      const noEncontrados: string[] = [];
      for (const linea of lineas) {
        const nums = (linea.match(/\d[\d\s-]{6,}/g) || []).map((n) => n.replace(/\D/g, ''));
        const rucCandidato = nums.find((n) => n.length === 13) || '';
        const telCrudo =
          [...nums].reverse().find((n) => n.length >= 9 && n.length <= 11) || '';
        let tel = '';
        if (telCrudo.length === 10 && telCrudo.startsWith('0')) tel = `593${telCrudo.slice(1)}`;
        else if (telCrudo.length === 9) tel = `593${telCrudo}`;
        else if (telCrudo.length === 11 && telCrudo.startsWith('593')) tel = telCrudo;
        if (!tel) {
          noEncontrados.push(linea);
          continue;
        }
        const nombreBuscado = normalizarTexto(linea.replace(/[\d;,\t|]/g, ' '));
        const palabras = nombreBuscado.split(' ').filter((w) => w.length > 2);
        const fila = faltanTelefono.find((f) => {
          if (rucCandidato && f.client.ruc === rucCandidato) return true;
          const nombre = normalizarTexto(String(f.client.name || f.client.tradeName || ''));
          return palabras.length > 0 && palabras.every((w) => nombre.includes(w));
        });
        if (!fila) {
          noEncontrados.push(linea);
          continue;
        }
        const actuales = Array.isArray(fila.client.phones)
          ? fila.client.phones.filter((p) => String(p || '').replace(/\D/g, '').length >= 9)
          : [];
        const celularLocal = tel.startsWith('593') ? `0${tel.slice(3)}` : tel;
        const { error } = await supabase
          .from('clients')
          .update({ phones: Array.from(new Set([...actuales, celularLocal])) })
          .eq('id', fila.client.id);
        if (error) {
          noEncontrados.push(linea);
          continue;
        }
        guardados++;
        const { asunto } = plantilla(
          'declaracion',
          fila.client,
          fila.periodo,
          honorariosDeCliente(fila.client),
        );
        const cuerpo = await cuerpoDeclaracionEditable(fila.client, fila.periodo);
        await crearNotificaciones([
          {
            ruc: fila.client.ruc,
            cliente_nombre: fila.client.name || '',
            canal: 'whatsapp',
            tipo: 'declaracion',
            destinatario: tel,
            asunto,
            cuerpo,
            periodo: fila.periodo,
            metadata: {
              source: 'web_carga_masiva_telefonos',
              pdfUrl: /^https?:\/\//i.test(fila.pdf) ? fila.pdf : null,
            },
          },
        ]);
        encolados++;
        setTelRecienGuardados((prev) => [...prev, fila.client.ruc]);
      }
      await cargarNotificaciones(true);
      avisar(
        `Guardados ${guardados} teléfonos y encolados ${encolados} avisos.` +
          (noEncontrados.length
            ? ` No pude con: ${noEncontrados.slice(0, 3).join(' | ')}${noEncontrados.length > 3 ? ' …' : ''}`
            : ''),
      );
      setCargaMasiva('');
    } catch (e) {
      avisar(`No se pudo guardar la lista: ${mensajeDeError(e)}`);
    } finally {
      setCargandoMasivo(false);
    }
  };

  /**
   * «Solo teléfono»: TODOS los clientes activos sin número, sin importar si
   * tienen declaraciones pendientes o no (semestrales, anuales, PDFs viejos,
   * negocios cerrados). Acá sólo se registra el número: NO se encola nada.
   */
  const clientesSinTelefono = useMemo(() => {
    const filas = clients
      .filter(
        (c) =>
          esClienteActivo(c) &&
          !telefonoDe(c) &&
          !telRecienGuardados.includes(c.ruc),
      )
      .map((client) => {
        const decls = (client.declarations || [])
          .slice()
          .sort((a, b) => String(b.period || '').localeCompare(String(a.period || '')));
        const ult = decls[0];
        return {
          client,
          ultimoPeriodo: ult ? periodoLimpio(ult.period) : '',
          ultimoTipo: ult ? String((ult as unknown as { type?: string }).type || 'IVA') : '',
          totalDeclaraciones: decls.length,
        };
      });
    filas.sort(
      (a, b) =>
        a.ultimoPeriodo.localeCompare(b.ultimoPeriodo) ||
        a.client.name.localeCompare(b.client.name),
    );
    return filas;
  }, [clients, telRecienGuardados]);

  const normalizarTelEcuador = (escrito: string): string => {
    const digitos = String(escrito || '').replace(/\D/g, '');
    if (digitos.length === 10 && digitos.startsWith('0')) return `593${digitos.slice(1)}`;
    if (digitos.length === 9) return `593${digitos}`;
    if (digitos.length === 12 && digitos.startsWith('593')) return digitos;
    return '';
  };

  /** Guarda el número en la ficha. NO encola ni envía nada. */
  /**
   * Guarda el número en la ficha de forma confiable:
   * 1) API local del bot (service key → no depende de la RLS). Si Supabase está
   *    lento, el bot lo deja en cola local y lo sincroniza solo.
   * 2) Si el bot no está disponible, se intenta Supabase directo.
   * Devuelve el error para mostrarlo (antes fallaba en silencio y parecía que
   * «se borraba todo»).
   */
  const guardarTelefonoEnFicha = async (
    client: Client,
    escrito: string,
  ): Promise<{ ok: boolean; pendiente?: boolean; error?: string }> => {
    const tel = normalizarTelEcuador(escrito);
    if (!tel) return { ok: false, error: 'Teléfono inválido: 09XXXXXXXX o 5939XXXXXXXX.' };
    for (const base of ['http://127.0.0.1:3901', 'http://localhost:3901']) {
      try {
        const res = await fetch(`${base}/clientes/telefono`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ruc: client.ruc, telefono: tel }),
          signal: AbortSignal.timeout(20000),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          phones?: string[];
          pendiente?: boolean;
          error?: string;
        } | null;
        if (res.ok && data?.ok) {
          const phones = Array.isArray(data.phones) && data.phones.length ? data.phones : [tel];
          updateClientStore(client.id, { phones });
          return { ok: true, pendiente: Boolean(data.pendiente) };
        }
        if (res.status === 400 || res.status === 404) {
          return { ok: false, error: data?.error || 'El cliente no existe en la base.' };
        }
      } catch {
        // El bot no está disponible: se prueba Supabase directo.
      }
    }
    try {
      const actuales = Array.isArray(client.phones)
        ? client.phones.filter((p) => String(p || '').replace(/\D/g, '').length >= 9)
        : [];
      const digitos = escrito.replace(/\D/g, '');
      const local = digitos.length === 10 && digitos.startsWith('0') ? digitos : `0${tel.slice(3)}`;
      const phones = Array.from(new Set([...actuales, local]));
      const { error } = await supabase
        .from('clients')
        .update({ phones })
        .eq('id', client.id);
      if (error) return { ok: false, error: error.message };
      updateClientStore(client.id, { phones });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: mensajeDeError(e) };
    }
  };

  const guardarSoloTelefono = async (client: Client, escritoRaw: string) => {
    const escrito = String(escritoRaw || '').trim();
    setGuardandoTel(client.ruc);
    setErrorGuardado(null);
    try {
      const resultado = await guardarTelefonoEnFicha(client, escrito);
      if (!resultado.ok) {
        setErrorGuardado(
          `${client.name || client.ruc}: ${resultado.error || 'no se pudo guardar'}`,
        );
        avisar(`No se pudo guardar: ${client.name}. ${resultado.error || ''}`);
        return;
      }
      setTelRecienGuardados((prev) => [...prev, client.ruc]);
      setTelInputs((prev) => ({ ...prev, [client.ruc]: '' }));
      setGuardadosSesion((n) => n + 1);
      avisar(
        resultado.pendiente
          ? `Teléfono guardado (local) para ${client.name}. Se sincroniza solo cuando Supabase responda. NO se envió nada.`
          : `Teléfono guardado para ${client.name}. NO se envió ningún mensaje.`,
      );
    } finally {
      setGuardandoTel(null);
    }
  };

  /** Carga rápida de números que sólo se guardan (no se encola nada). */
  const guardarSoloTelefonosEnLote = async () => {
    const lineas = cargaMasiva
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lineas.length) {
      avisar('Pegá al menos una línea con RUC/nombre y teléfono.');
      return;
    }
    setCargandoMasivo(true);
    try {
      let guardados = 0;
      const noEncontrados: string[] = [];
      for (const linea of lineas) {
        const nums = (linea.match(/\d[\d\s-]{6,}/g) || []).map((n) => n.replace(/\D/g, ''));
        const rucCandidato = nums.find((n) => n.length === 13) || '';
        const telCrudo =
          [...nums].reverse().find((n) => n.length >= 9 && n.length <= 11) || '';
        const tel = normalizarTelEcuador(telCrudo);
        if (!tel) {
          noEncontrados.push(linea);
          continue;
        }
        const nombreBuscado = normalizarTexto(linea.replace(/[\d;,\t|]/g, ' '));
        const palabras = nombreBuscado.split(' ').filter((w) => w.length > 2);
        const fila = clientesSinTelefono.find((f) => {
          if (rucCandidato && f.client.ruc === rucCandidato) return true;
          const nombre = normalizarTexto(String(f.client.name || f.client.tradeName || ''));
          return palabras.length > 0 && palabras.every((w) => nombre.includes(w));
        });
        if (!fila) {
          noEncontrados.push(linea);
          continue;
        }
        const resultado = await guardarTelefonoEnFicha(fila.client, telCrudo);
        if (!resultado.ok) {
          noEncontrados.push(linea);
          continue;
        }
        guardados++;
        setGuardadosSesion((n) => n + 1);
        setTelRecienGuardados((prev) => [...prev, fila.client.ruc]);
      }
      avisar(
        `Guardados ${guardados} teléfonos. NO se envió nada.` +
          (noEncontrados.length
            ? ` No pude con: ${noEncontrados.slice(0, 3).join(' | ')}`
            : ''),
      );
      setCargaMasiva('');
    } catch (e) {
      avisar(`No se pudo guardar: ${mensajeDeError(e)}`);
    } finally {
      setCargandoMasivo(false);
    }
  };

  const limpiarFiltros = () => {
    setFiltroCanal('todos');
    setFiltroEstado('todos');
    setFiltroPeriodo('todos');
    setBusqueda('');
  };

  const hayFiltrosActivos =
    filtroCanal !== 'todos' || filtroEstado !== 'todos' || filtroPeriodo !== 'todos' || busqueda.trim() !== '';

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <div className={embedded ? 'space-y-5' : 'mx-auto max-w-6xl space-y-6 p-4 md:p-6'}>
      {/* Cabecera (oculta al incrustarse en WhatsApp) */}
      {!embedded && (
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/10 bg-slate-900/75 p-5 shadow-xl backdrop-blur">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-emerald-400/30 bg-emerald-500/15 text-emerald-300">
            <Bell className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-white">Notificaciones</h1>
            <p className="text-xs text-slate-400">
              Estado real de los avisos por correo y WhatsApp: qué espera aprobación, qué está en cola, qué falló y qué falta enviar.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {feedback && (
            <span className="max-w-md rounded-lg border border-emerald-400/30 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-300">
              {feedback}
            </span>
          )}
          <button
            onClick={() => void cargarNotificaciones()}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
        </div>
      </div>
      )}

      {errorCarga && (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
          No se pudo leer la tabla <span className="font-mono">notifications</span>: {errorCarga}
          {' '}La sesión debe estar iniciada (RLS sólo deja leer al rol autenticado).
        </div>
      )}

      {/* Por qué una declaración "no aparece" en la cola de WhatsApp */}
      {faltanTelefono.length > 0 && (
        <button
          onClick={() => setTab('telefono')}
          className="flex w-full items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-left text-xs text-amber-200 hover:bg-amber-500/15"
        >
          <span>
            ⚠️ <strong>{faltanTelefono.length}</strong> declaración(es) ya presentada(s) y con PDF no se
            pueden enviar por WhatsApp: al cliente le falta el teléfono. Cargalo y se envía solo.
          </span>
          <span className="shrink-0 rounded-lg bg-amber-400 px-3 py-1.5 text-[11px] font-bold text-slate-950">
            Cargar teléfonos
          </span>
        </button>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {[
          { label: 'Por aprobar', value: conteos.porAprobar, color: 'text-amber-300' },
          { label: 'En cola (pendiente)', value: conteos.enCola, color: 'text-sky-300' },
          { label: 'Por enviar', value: conteos.porEnviar, color: 'text-amber-300' },
          { label: 'Enviadas', value: conteos.enviadas, color: 'text-emerald-300' },
          { label: 'Fallidas', value: conteos.fallidas, color: 'text-rose-300' },
        ].map((k) => (
          <div key={k.label} className="rounded-xl border border-white/10 bg-slate-900/50 p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-slate-400">{k.label}</div>
            <div className={`mt-1 text-2xl font-extrabold ${k.color}`}>{k.value}</div>
          </div>
        ))}
      </div>

      {/* Estado de los canales (lo publica el bot cada 5 min en files/notif_canales_estado) */}
      <div className="grid gap-3 md:grid-cols-2">
        <div
          className={`rounded-2xl border p-4 ${
            canales?.whatsapp?.operativo
              ? 'border-emerald-500/30 bg-emerald-500/10'
              : 'border-amber-500/30 bg-amber-500/10'
          }`}
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <MessageCircle className="h-4 w-4" />
            WhatsApp {canales?.whatsapp?.operativo ? 'conectado' : 'sin conexión'}
          </div>
          <p className="mt-1 text-xs text-slate-300">
            {canales?.whatsapp?.detalle ||
              'El bot publica el estado de la sesión al conectarse.'}
          </p>
        </div>
        <div
          className={`rounded-2xl border p-4 ${
            canales?.email?.operativo
              ? 'border-emerald-500/30 bg-emerald-500/10'
              : 'border-rose-500/30 bg-rose-500/10'
          }`}
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Mail className="h-4 w-4" />
            Correo {canales?.email?.operativo ? 'operativo' : 'no operativo'}
          </div>
          <p className="mt-1 text-xs text-slate-300">
            {canales?.email?.motivo || 'Sin datos del bot todavía.'}
            {!canales?.email?.operativo
              ? ' — los avisos de correo no salen hasta que el dominio esté verificado en Resend (Panel de Resend → Domains).'
              : ''}
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => setTab('bandeja')}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold ${
            tab === 'bandeja' ? 'bg-amber-400 text-slate-950' : 'border border-white/10 bg-slate-900/60 text-slate-300 hover:bg-white/5'
          }`}
        >
          <Inbox className="h-3.5 w-3.5" />
          Bandeja ({notificaciones.length})
        </button>
        <button
          onClick={() => setTab('periodo')}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold ${
            tab === 'periodo' ? 'bg-amber-400 text-slate-950' : 'border border-white/10 bg-slate-900/60 text-slate-300 hover:bg-white/5'
          }`}
        >
          <FileText className="h-3.5 w-3.5" />
          Por período
        </button>
        <button
          onClick={() => setTab('pagos')}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold ${
            tab === 'pagos' ? 'bg-amber-400 text-slate-950' : 'border border-white/10 bg-slate-900/60 text-slate-300 hover:bg-white/5'
          }`}
        >
          <Wallet className="h-3.5 w-3.5" />
          Pagos{pagosPendientes > 0 ? ` (${pagosPendientes})` : ''}
        </button>
        <button
          onClick={() => setTab('telefono')}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold ${
            tab === 'telefono'
              ? 'bg-amber-400 text-slate-950'
              : 'border border-amber-500/30 bg-amber-500/10 text-amber-200 hover:bg-amber-500/15'
          }`}
        >
          <MessageCircle className="h-3.5 w-3.5" />
          Falta teléfono{faltanTelefono.length > 0 ? ` (${faltanTelefono.length})` : ''}
        </button>
        <button
          onClick={() => setTab('solo-telefono')}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold ${
            tab === 'solo-telefono'
              ? 'bg-sky-400 text-slate-950'
              : 'border border-sky-500/30 bg-sky-500/10 text-sky-200 hover:bg-sky-500/15'
          }`}
        >
          <Phone className="h-3.5 w-3.5" />
          Solo teléfono{clientesSinTelefono.length > 0 ? ` (${clientesSinTelefono.length})` : ''}
        </button>
      </div>

      {/* ─────────────────────────── BANDEJA ─────────────────────────── */}
      {tab === 'bandeja' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                placeholder="Buscar por cliente o RUC"
                className="w-56 rounded-lg border border-white/10 bg-slate-900/60 py-1.5 pl-8 pr-3 text-xs text-slate-200 placeholder:text-slate-500 focus:border-emerald-400/40 focus:outline-none"
              />
            </div>
            <select
              value={filtroPeriodo}
              onChange={(e) => setFiltroPeriodo(e.target.value)}
              className="rounded-lg border border-white/10 bg-slate-900/60 px-3 py-1.5 text-xs text-slate-200 focus:border-emerald-400/40 focus:outline-none"
            >
              <option value="todos">Todos los períodos</option>
              {periodosDeBandeja.map((p) => (
                <option key={p} value={p}>{nombrePeriodo(p)}</option>
              ))}
            </select>
            {hayFiltrosActivos && (
              <button
                onClick={limpiarFiltros}
                className="rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-slate-400 hover:text-white"
              >
                Limpiar filtros
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {CANALES.map(({ valor, etiqueta }) => (
              <button
                key={valor}
                onClick={() => setFiltroCanal(valor)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  filtroCanal === valor ? 'bg-white/15 text-white' : 'bg-white/5 text-slate-400 hover:text-white'
                }`}
              >
                {etiqueta}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {ESTADOS.map(({ valor, etiqueta }) => (
              <button
                key={valor}
                onClick={() => setFiltroEstado(valor)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  filtroEstado === valor ? 'bg-white/15 text-white' : 'bg-white/5 text-slate-400 hover:text-white'
                }`}
              >
                {etiqueta}
              </button>
            ))}
          </div>

          <div className="overflow-hidden rounded-2xl border border-white/10 bg-slate-900/60">
            {bandejaFiltrada.length === 0 ? (
              notificaciones.length === 0 ? (
                <Vacio
                  titulo="La bandeja está vacía"
                  detalle="Cuando declares desde la extensión o el bot reciba un comprobante, la notificación aparece acá para que la revises o la apruebes. También podés preparar los avisos a mano desde «Por período»."
                >
                  <button
                    onClick={() => setTab('periodo')}
                    className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                  >
                    Ir a «Por período»
                  </button>
                </Vacio>
              ) : (
                <Vacio
                  titulo="No hay notificaciones con esos filtros"
                  detalle="Probá con otro canal, otro estado u otro período; la bandeja sí tiene movimientos."
                >
                  <button
                    onClick={limpiarFiltros}
                    className="rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10"
                  >
                    Limpiar filtros
                  </button>
                </Vacio>
              )
            ) : (
              <div className="divide-y divide-white/5">
                {bandejaFiltrada.map((n) => {
                  const pdf = pdfDeNotificacion(n, clients);
                  const porAprobar = esPorAprobar(n);
                  const enCurso = n.estado !== 'enviado' && n.estado !== 'cancelado';
                  return (
                    <div key={n.id} className="p-4 hover:bg-white/[0.02]">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-white">{n.cliente_nombre || n.ruc}</span>
                            <span className="rounded bg-white/5 px-2 py-0.5 font-mono text-[11px] text-slate-300">{n.ruc}</span>
                            <span className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-0.5 text-[11px] text-slate-300">
                              <IconoCanal canal={n.canal} className="h-3 w-3" />
                              {etiquetaCanal(n.canal)}
                            </span>
                            <span className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${claseEstado(n)}`}>
                              {etiquetaEstado(n)}
                            </span>
                            {n.periodo && (
                              <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                                {nombrePeriodo(periodoLimpio(n.periodo))}
                              </span>
                            )}
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                            <span className="truncate">{n.destinatario || 'Sin destinatario'}</span>
                            {n.asunto && <span className="text-slate-300">{n.asunto}</span>}
                          </div>
                          {n.cuerpo && (
                            <p className="mt-1 line-clamp-2 whitespace-pre-line text-xs text-slate-400">{n.cuerpo}</p>
                          )}
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                            <span>Creada {fechaCorta(n.created_at)}</span>
                            {n.programada_para && <span>Programada {fechaCorta(n.programada_para)}</span>}
                            {n.enviada_en && <span className="text-emerald-400/80">Enviada {fechaCorta(n.enviada_en)}</span>}
                          </div>
                          {n.error && <div className="mt-1 text-xs text-rose-400">Error: {n.error}</div>}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {pdf && (
                            <a
                              href={pdf}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/10"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                              PDF
                            </a>
                          )}
                          {(porAprobar || n.estado === 'programado') && (
                            <button
                              onClick={() => void ejecutarAccion(n.id, 'aprobar')}
                              disabled={busyId === n.id}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                            >
                              <Send className="h-3.5 w-3.5" />
                              {porAprobar ? 'Aprobar y enviar' : 'Enviar ahora'}
                            </button>
                          )}
                          {n.estado === 'fallido' && (
                            <button
                              onClick={() => void ejecutarAccion(n.id, 'reintentar')}
                              disabled={busyId === n.id}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                            >
                              <Send className="h-3.5 w-3.5" />
                              Reintentar
                            </button>
                          )}
                          {n.estado === 'pendiente' && (
                            <span className="inline-flex items-center gap-1 text-xs text-sky-300">
                              <Clock className="h-3.5 w-3.5" />
                              En cola
                            </span>
                          )}
                          {enCurso && (
                            <button
                              onClick={() => void ejecutarAccion(n.id, 'marcar_enviada')}
                              disabled={busyId === n.id}
                              title="Marcar enviada a mano"
                              className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-emerald-300"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {enCurso && (
                            <button
                              onClick={() => void ejecutarAccion(n.id, 'cancelar')}
                              disabled={busyId === n.id}
                              title="Cancelar"
                              className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-rose-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ───────────────────────── POR PERÍODO ───────────────────────── */}
      {tab === 'periodo' && (
        <div className="space-y-3">
          {periodos.length === 0 ? (
            <div className="overflow-hidden rounded-2xl border border-white/10 bg-slate-900/60">
              <Vacio
                titulo="Todavía no hay períodos declarados"
                detalle="Este tab se arma con las declaraciones del historial de cada cliente. Cuando declares un mes, acá vas a ver quién tiene comprobante, quién tiene teléfono/correo y a quién falta avisarle."
              >
                <button
                  onClick={() => navigate('declaraciones')}
                  className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                >
                  Ir a Declaraciones
                </button>
              </Vacio>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={periodoSeleccionado}
                  onChange={(e) => setPeriodoSeleccionado(e.target.value)}
                  className="rounded-lg border border-white/10 bg-slate-900/60 px-3 py-2 text-xs font-semibold text-slate-200 focus:border-emerald-400/40 focus:outline-none"
                >
                  {periodos.map((p) => (
                    <option key={p} value={p}>{nombrePeriodo(p)}</option>
                  ))}
                </select>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                  <input
                    value={busquedaPeriodo}
                    onChange={(e) => setBusquedaPeriodo(e.target.value)}
                    placeholder="Buscar cliente o RUC"
                    className="w-52 rounded-lg border border-white/10 bg-slate-900/60 py-1.5 pl-8 pr-3 text-xs text-slate-200 placeholder:text-slate-500 focus:border-emerald-400/40 focus:outline-none"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {([
                    ['todos', 'Todos'],
                    ['declarados', 'Declararon'],
                    ['sin_declarar', 'Sin declarar'],
                  ] as Array<[VistaPeriodo, string]>).map(([valor, etiqueta]) => (
                    <button
                      key={valor}
                      onClick={() => setVistaPeriodo(valor)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                        vistaPeriodo === valor ? 'bg-white/15 text-white' : 'bg-white/5 text-slate-400 hover:text-white'
                      }`}
                    >
                      {etiqueta}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-slate-900/60 p-4">
                <div className="text-xs text-slate-400">
                  <span className="font-semibold text-white">{filasPeriodo.length}</span> clientes en la vista ·{' '}
                  <span className="font-semibold text-emerald-300">{declaradosConPdf.length}</span> declarados con PDF ·{' '}
                  faltan <span className="font-semibold text-amber-300">{faltanWhatsApp.length}</span> WhatsApp y{' '}
                  <span className="font-semibold text-amber-300">{faltanEmail.length}</span> correo
                  {faltanWhatsApp.length + faltanEmail.length > 0 &&
                    ' (los que ya tienen aviso o no declararon quedan fuera)'}
                  <div className="mt-1 text-[10px] text-slate-500">
                    Sólo se encola lo que está en la vista actual: los filtros y la búsqueda también achican el lote.
                  </div>
                  <div className="mt-2 grid max-w-md gap-1.5 sm:grid-cols-3">
                    {[
                      {
                        label: 'Con PDF real',
                        hechos: declaradosConPdf.length,
                        color: 'bg-emerald-500',
                      },
                      {
                        label: 'Avisados WA',
                        hechos: declaradosConPdf.filter((f) => Boolean(f.avisoWhatsApp)).length,
                        color: 'bg-sky-500',
                      },
                      {
                        label: 'Entregados',
                        hechos: declaradosConPdf.filter((f) =>
                          Boolean(
                            (f.avisoWhatsApp?.metadata as Record<string, unknown> | undefined)
                              ?.entregadoEn,
                          ),
                        ).length,
                        color: 'bg-violet-500',
                      },
                    ].map((b) => {
                      const total = filasPeriodo.length || 1;
                      const pct = Math.round((b.hechos / total) * 100);
                      return (
                        <div key={b.label}>
                          <div className="flex justify-between text-[10px] text-slate-400">
                            <span>{b.label}</span>
                            <span className="font-mono">
                              {b.hechos}/{filasPeriodo.length}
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
                  <button
                    onClick={() => void encolar('whatsapp')}
                    disabled={busyId === 'encolar-whatsapp'}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                  >
                    <MessageCircle className="h-4 w-4" />
                    Encolar WhatsApp a los que faltan ({faltanWhatsApp.length})
                  </button>
                  <button
                    onClick={() => void encolar('email')}
                    disabled={busyId === 'encolar-email'}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/10 px-3.5 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                  >
                    <Mail className="h-4 w-4" />
                    Encolar correo a los que faltan ({faltanEmail.length})
                  </button>
                </div>
              </div>

              {(sinTelefono > 0 || sinCorreo > 0 || declaradosSinPdf > 0) && (
                <div className="rounded-2xl border border-amber-500/25 bg-amber-500/5 px-4 py-2.5 text-[11px] text-amber-300/90">
                  Avisos que no se pueden encolar:{' '}
                  {declaradosSinPdf > 0 && <>{declaradosSinPdf} declarados sin comprobante PDF · </>}
                  {sinTelefono > 0 && <>{sinTelefono} sin teléfono · </>}
                  {sinCorreo > 0 && <>{sinCorreo} sin correo</>}
                  . Completá esos datos en la ficha del cliente.
                </div>
              )}

              <div className="overflow-hidden rounded-2xl border border-white/10 bg-slate-900/60">
                <div className="max-h-[560px] overflow-auto">
                  <table className="w-full min-w-[900px] text-left text-sm">
                    <thead className="sticky top-0 z-10 bg-[#0b1326] text-[10px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="px-4 py-3 font-semibold">Cliente</th>
                        <th className="px-3 py-3 font-semibold">Declaración</th>
                        <th className="px-3 py-3 font-semibold">PDF</th>
                        <th className="px-3 py-3 font-semibold">Teléfono</th>
                        <th className="px-3 py-3 font-semibold">Correo</th>
                        <th className="px-3 py-3 font-semibold">WhatsApp</th>
                        <th className="px-3 py-3 font-semibold">Correo</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {filasPeriodo.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-400">
                            No hay clientes con esa búsqueda o vista en el período.
                          </td>
                        </tr>
                      ) : (
                        filasPeriodo.map((f) => (
                          <tr key={f.client.id || f.client.ruc} className="hover:bg-white/[0.02]">
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-white">{f.client.name || '—'}</div>
                              <div className="font-mono text-[11px] text-slate-400">{f.client.ruc}</div>
                            </td>
                            <td className="px-3 py-2.5">
                              {f.declaracion ? (
                                <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                                  Sí
                                </span>
                              ) : (
                                <span className="rounded border border-slate-500/35 bg-slate-500/10 px-2 py-0.5 text-[11px] font-semibold text-slate-400">
                                  No
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5">
                              {f.pdf ? (
                                <a
                                  href={f.pdf}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-300 hover:underline"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                  Ver PDF
                                </a>
                              ) : (
                                <span className="text-[11px] text-amber-300/80">Sin PDF</span>
                              )}
                            </td>
                            <td className="px-3 py-2.5">
                              {f.tel ? (
                                <span className="font-mono text-[11px] text-slate-300">{f.tel}</span>
                              ) : (
                                <span className="text-[11px] text-amber-300/80">Sin teléfono</span>
                              )}
                            </td>
                            <td className="max-w-[190px] px-3 py-2.5">
                              {f.email ? (
                                <span className="block truncate text-[11px] text-slate-300" title={f.email}>{f.email}</span>
                              ) : (
                                <span className="text-[11px] text-amber-300/80">Sin correo</span>
                              )}
                            </td>
                            <td className="px-3 py-2.5"><EstadoCelda aviso={f.avisoWhatsApp} /></td>
                            <td className="px-3 py-2.5"><EstadoCelda aviso={f.avisoEmail} /></td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ──────────────────────────── PAGOS ──────────────────────────── */}
      {tab === 'pagos' && (
        <div className="overflow-hidden rounded-2xl border border-white/10 bg-slate-900/60">
          {avisosDePago.length === 0 ? (
            <Vacio
              titulo="No hay avisos de pago todavía"
              detalle="Cuando un cliente manda su comprobante por WhatsApp, el bot lo lee con IA y registra acá el aviso de pago (canal «nota», tipo «pago»). Revisalo y marcalo como revisado para que no siga pendiente."
            />
          ) : (
            <div className="divide-y divide-white/5">
              {avisosDePago.map((n) => (
                <div key={n.id} className="p-4 hover:bg-white/[0.02]">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-white">{n.cliente_nombre || n.destinatario || n.ruc}</span>
                        <span className="rounded bg-white/5 px-2 py-0.5 font-mono text-[11px] text-slate-300">{n.ruc}</span>
                        <span className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${claseEstado(n)}`}>
                          {etiquetaEstado(n)}
                        </span>
                        {n.periodo && (
                          <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                            {nombrePeriodo(periodoLimpio(n.periodo))}
                          </span>
                        )}
                      </div>
                      {n.asunto && <div className="mt-1 text-xs text-slate-300">{n.asunto}</div>}
                      <p className="mt-1 whitespace-pre-line text-xs text-slate-400">{n.cuerpo}</p>
                      <div className="mt-1.5 text-[11px] text-slate-500">
                        Registrado {fechaCorta(n.created_at)}
                        {n.destinatario ? ` · ${n.destinatario}` : ''}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        onClick={() => navigate('cobranza')}
                        className="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/10"
                      >
                        Ir a Cobranza
                      </button>
                      {n.estado === 'pendiente' && (
                        <button
                          onClick={() => void ejecutarAccion(n.id, 'marcar_enviada')}
                          disabled={busyId === n.id}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Marcar revisado
                        </button>
                      )}
                      {n.estado === 'pendiente' && (
                        <button
                          onClick={() => void ejecutarAccion(n.id, 'cancelar')}
                          disabled={busyId === n.id}
                          title="Cancelar aviso"
                          className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-rose-300 disabled:opacity-50"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ─────────────────────── FALTA TELÉFONO ─────────────────────── */}
      {tab === 'telefono' && (
        <div className="space-y-3">
          <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-100">
            Estas declaraciones <strong>ya están presentadas y tienen PDF</strong>, pero no se pueden enviar
            por WhatsApp porque al cliente le falta el teléfono. Escribí el número: se guarda en la ficha y
            se encola el aviso en el mismo paso, y el bot lo manda en menos de un minuto.
          </div>

          <div className="rounded-2xl border border-white/10 bg-slate-900/60 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-white">Carga rápida (Excel / lista)</div>
                <p className="mt-1 max-w-xl text-xs text-slate-400">
                  Pegá una línea por cliente con{' '}
                  <span className="font-mono text-slate-200">RUC; teléfono</span> o{' '}
                  <span className="font-mono text-slate-200">NOMBRE; teléfono</span>. Se guarda el número y
                  se encola el aviso con comprobante y cobro de honorarios.
                </p>
              </div>
              <button
                onClick={() => void guardarTelefonosEnLote()}
                disabled={cargandoMasivo || !cargaMasiva.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {cargandoMasivo ? 'Guardando…' : 'Guardar y encolar'}
              </button>
            </div>
            <textarea
              value={cargaMasiva}
              onChange={(e) => setCargaMasiva(e.target.value)}
              rows={4}
              placeholder={'0705397206001; 0987654321\nRAMON PACHECO; 0987654321'}
              className="mt-3 w-full rounded-lg border border-white/10 bg-slate-950/60 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-emerald-400/40 focus:outline-none"
            />
          </div>
          {faltanTelefono.length === 0 ? (
            <div className="overflow-hidden rounded-2xl border border-white/10 bg-slate-900/60">
              <Vacio
                titulo="No falta ningún teléfono"
                detalle="Todas las declaraciones con PDF ya tienen teléfono cargado o ya tienen aviso por WhatsApp. Cuando declares un cliente sin teléfono, aparece acá."
              />
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-white/10 bg-slate-900/60">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/10 text-[11px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5">Cliente</th>
                    <th className="px-3 py-2.5">Período</th>
                    <th className="px-3 py-2.5">Comprobante</th>
                    <th className="px-3 py-2.5">WhatsApp del cliente</th>
                    <th className="px-3 py-2.5" />
                  </tr>
                </thead>
                <tbody>
                  {faltanTelefono.map((f) => (
                    <tr
                      key={`${f.client.ruc}|${f.periodo}`}
                      className="border-b border-white/5 hover:bg-white/[0.02]"
                    >
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-white">{f.client.name}</div>
                        <div className="font-mono text-[11px] text-slate-400">{f.client.ruc}</div>
                      </td>
                      <td className="px-3 py-2.5 text-slate-200">{nombrePeriodo(f.periodo)}</td>
                      <td className="px-3 py-2.5">
                        {f.pdf ? (
                          <a
                            href={f.pdf}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-slate-200 hover:bg-white/10"
                          >
                            <ExternalLink className="h-3 w-3" />
                            Ver PDF
                          </a>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <input
                          value={telInputs[f.client.ruc] || ''}
                          onChange={(e) =>
                            setTelInputs((prev) => ({ ...prev, [f.client.ruc]: e.target.value }))
                          }
                          placeholder="09XXXXXXXX"
                          inputMode="tel"
                          className="w-36 rounded-lg border border-white/10 bg-slate-950/60 px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400/40 focus:outline-none"
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <button
                          onClick={() => void guardarTelefonoYEncolar(f)}
                          disabled={guardandoTel === f.client.ruc}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                        >
                          <Send className="h-3.5 w-3.5" />
                          {guardandoTel === f.client.ruc ? 'Guardando…' : 'Guardar y enviar'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ─────────────────── SOLO TELÉFONO (no envía nada) ─────────────────── */}
      {tab === 'solo-telefono' && (
        <div className="space-y-3">
          <div className="rounded-2xl border border-sky-500/30 bg-sky-500/10 p-4 text-xs text-sky-100">
            Clientes <strong>sin teléfono en la ficha</strong> —incluye semestrales, anuales, PDFs
            viejos y negocios cerrados—. Acá sólo se <strong>guarda el número</strong>: no se encola
            ni se envía nada. Cuando quieras avisar algo, usá WhatsApp → «Avisos del período».
          </div>
          {(guardadosSesion > 0 || errorGuardado) && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {guardadosSesion > 0 && (
                <span className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 font-bold text-emerald-300">
                  ✅ {guardadosSesion} guardado(s) en esta sesión
                </span>
              )}
              {errorGuardado && (
                <span className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-rose-300">
                  ⚠ {errorGuardado}
                </span>
              )}
              <span className="text-slate-500">
                Si Supabase está lento, el número queda en cola local del bot y se sincroniza
                solo: no se pierde.
              </span>
            </div>
          )}

          <div className="rounded-2xl border border-white/10 bg-slate-900/60 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-white">Carga rápida (sólo guardar)</div>
                <p className="mt-1 max-w-xl text-xs text-slate-400">
                  Pegá una línea por cliente con{' '}
                  <span className="font-mono text-slate-200">RUC; teléfono</span> o{' '}
                  <span className="font-mono text-slate-200">NOMBRE; teléfono</span>. Se guardan en la
                  ficha y no se envía ningún mensaje.
                </p>
              </div>
              <button
                onClick={() => void guardarSoloTelefonosEnLote()}
                disabled={cargandoMasivo || !cargaMasiva.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-400 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-300 disabled:opacity-50"
              >
                <Phone className="h-3.5 w-3.5" />
                {cargandoMasivo ? 'Guardando…' : 'Guardar teléfonos (sin enviar)'}
              </button>
            </div>
            <textarea
              value={cargaMasiva}
              onChange={(e) => setCargaMasiva(e.target.value)}
              rows={4}
              placeholder={'0705397206001; 0987654321\nRAMON PACHECO; 0987654321'}
              className="mt-3 w-full rounded-lg border border-white/10 bg-slate-950/60 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-400/40 focus:outline-none"
            />
          </div>

          {clientesSinTelefono.length === 0 ? (
            <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/10 p-4 text-xs text-emerald-200">
              Todos los clientes activos ya tienen teléfono cargado.
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-white/10 bg-slate-900/60">
              <table className="w-full text-left text-xs">
                <thead className="bg-white/5 text-[10px] uppercase tracking-wide text-slate-400">
                  <tr>
                    <th className="px-3 py-2">Cliente</th>
                    <th className="px-3 py-2">RUC</th>
                    <th className="px-3 py-2">Última declaración</th>
                    <th className="px-3 py-2">Teléfono</th>
                    <th className="px-3 py-2 text-right">Acción</th>
                  </tr>
                </thead>
                <tbody>
                  {clientesSinTelefono.map((f) => (
                    <tr key={f.client.ruc} className="border-t border-white/5">
                      <td className="px-3 py-2 text-slate-200">{f.client.name}</td>
                      <td className="px-3 py-2 font-mono text-[10px] text-slate-400">
                        {f.client.ruc}
                      </td>
                      <td className="px-3 py-2 font-mono text-[10px] text-slate-400">
                        {f.ultimoPeriodo
                          ? `${f.ultimoTipo} ${f.ultimoPeriodo}`
                          : 'sin declaraciones'}
                      </td>
                      <td className="px-3 py-2">
                        <input
                          value={telInputs[f.client.ruc] || ''}
                          onChange={(e) =>
                            setTelInputs((prev) => ({
                              ...prev,
                              [f.client.ruc]: e.target.value,
                            }))
                          }
                          placeholder="09XXXXXXXX"
                          className="w-32 rounded-lg border border-white/10 bg-slate-950/60 px-2 py-1 font-mono text-[11px] text-white placeholder:text-slate-500 focus:border-sky-400/40 focus:outline-none"
                        />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          onClick={() =>
                            void guardarSoloTelefono(f.client, telInputs[f.client.ruc] || '')
                          }
                          disabled={guardandoTel === f.client.ruc}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-bold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
                        >
                          {guardandoTel === f.client.ruc ? 'Guardando…' : 'Guardar'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
