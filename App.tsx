import React, { useState, useEffect, useRef, useMemo, Suspense } from 'react';
import {
  Home, Users, LayoutGrid, Kanban, Box, KeyRound, ShoppingBag,
  FileSpreadsheet, Key, Coins, Wallet, BarChart, FileText, CheckCircle,
  CalendarDays, ShoppingCart, Globe, Settings, History, ArrowRightLeft,
  Search, Sun, Moon, Zap, X, ArrowRight, Menu, TrendingUp, Copy, Check,
  UserPlus, Pin, Bot, Activity,
  Bell, ExternalLink, MoreHorizontal, Rocket, MessageCircle } from 'lucide-react';
import { Logo } from './Logo';
import { Clock } from './components/ui/Clock';
import { NotificationBell } from './components/layout/NotificationBell';
import { Sidebar } from './components/layout/Sidebar';
import { MobileNavBar } from './components/layout/MobileNavBar';
import { MobileDrawer } from './components/layout/MobileDrawer';
import { useLocalStorage } from './hooks/useLocalStorage';
import { Client, Task, Screen, Theme, ClientFilter, PublicUser, TaxRegime, Declaration, DeclarationStatus } from './types';
import { loadDataFromSheet, syncDataToSheet } from './services/sheetApi';
import { Modal } from './components/ui/Modal';
import { ToastProvider } from './context/ToastContext';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { useAppStore } from './store/useAppStore';
import { getClientIvaFrequency } from './services/sri';
import { getClientUndeclaredSummary } from './services/complianceEngine';
import { authService } from './services/authService';
import { sendFullClientsMatrixToExtension } from './services/extensionBridge';
import { recordScreenVisit, getMostUsedScreens, getDefaultStartScreen, setDefaultStartScreen } from './services/usageStatsService';
import type { Session } from '@supabase/supabase-js';

// Pantallas internas válidas para deep-linking (?screen=). 'scanner' se excluye por no tener renderer propio.
const VALID_SCREENS: Screen[] = ['hoy', 'crecer', 'home', 'telegram_bot', 'whatsapp', 'notificaciones', 'clients', 'declaraciones', 'bucle', 'tasks', 'reports', 'settings', 'cobranza', 'calendar', 'web_orders', 'audit_log', 'sri_facturacion', 'migracion_zifact', 'firmas', 'facturadores', 'cotizaciones', 'caja_chica', 'crm_pipeline'];

// Lazy-loaded heavy modules & admin screens
const CrecerScreen = React.lazy(() => import('./screens/CrecerScreen').then(m => ({ default: m.CrecerScreen })));
const HoyScreen = React.lazy(() => import('./screens/HoyScreen').then(m => ({ default: m.HoyScreen })));
const AdminDashboardScreen = React.lazy(() => import('./screens/AdminDashboardScreen').then(m => ({ default: m.AdminDashboardScreen })));
const ClientsScreen = React.lazy(() => import('./screens/ClientsScreen').then(m => ({ default: m.ClientsScreen })));
const LoopDeclaracionesScreen = React.lazy(() => import('./screens/LoopDeclaracionesScreen').then(m => ({ default: m.LoopDeclaracionesScreen })));
const ReportsScreen = React.lazy(() => import('./screens/ReportsScreen').then(m => ({ default: m.ReportsScreen })));
const SettingsScreen = React.lazy(() => import('./screens/SettingsScreen').then(m => ({ default: m.SettingsScreen })));
const CobranzaScreen = React.lazy(() => import('./screens/CobranzaScreen').then(m => ({ default: m.CobranzaScreen })));
const CalendarScreen = React.lazy(() => import('./screens/CalendarScreen').then(m => ({ default: m.CalendarScreen })));
const WebOrdersScreen = React.lazy(() => import('./screens/WebOrdersScreen').then(m => ({ default: m.WebOrdersScreen })));
const TasksScreen = React.lazy(() => import('./screens/TasksScreen').then(m => ({ default: m.TasksScreen })));
const LoginScreen = React.lazy(() => import('./screens/LoginScreen').then(m => ({ default: m.LoginScreen })));
const ServicesPage = React.lazy(() => import('./screens/ServicesPage').then(m => ({ default: m.ServicesPage })));
const ClientPortalScreen = React.lazy(() => import('./screens/ClientPortalScreen').then(m => ({ default: m.ClientPortalScreen })));
const MusicPage = React.lazy(() => import('./screens/MusicPage').then(m => ({ default: m.MusicPage })));
const LandingLujoPage = React.lazy(() => import('./screens/LandingLujoPage').then(m => ({ default: m.LandingLujoPage })));
import { entrarAlSriSinDeclarar, publicarEstadoMes } from './services/extensionBridge';
const AuditLogScreen = React.lazy(() => import('./screens/AuditLogScreen').then(m => ({ default: m.AuditLogScreen })));
const FacturacionSriScreen = React.lazy(() => import('./screens/FacturacionSriScreen').then(m => ({ default: m.FacturacionSriScreen })));
const FirmasScreen = React.lazy(() => import('./screens/FirmasScreen').then(m => ({ default: m.FirmasScreen })));
const FacturadoresScreen = React.lazy(() => import('./screens/FacturadoresScreen').then(m => ({ default: m.FacturadoresScreen })));
const CotizacionesScreen = React.lazy(() => import('./screens/CotizacionesScreen').then(m => ({ default: m.CotizacionesScreen })));
const CajaChicaScreen = React.lazy(() => import('./screens/CajaChicaScreen').then(m => ({ default: m.CajaChicaScreen })));
const CrmPipelineScreen = React.lazy(() => import('./screens/CrmPipelineScreen').then(m => ({ default: m.CrmPipelineScreen })));
const TelegramBotScreen = React.lazy(() => import('./screens/TelegramBotScreen').then(m => ({ default: m.TelegramBotScreen })));
const WhatsAppScreen = React.lazy(() => import('./screens/WhatsAppScreen').then(m => ({ default: m.WhatsAppScreen })));
const NotificacionesScreen = React.lazy(() => import('./screens/NotificacionesScreen').then(m => ({ default: m.NotificacionesScreen })));
const AdaptadorConvert = React.lazy(() => import('./components/features/AdaptadorConvert').then(m => ({ default: m.AdaptadorConvert })));
const GlobalUploadModal = React.lazy(() => import('./components/features/GlobalUploadModal').then(m => ({ default: m.GlobalUploadModal })));
const SalesComboModal = React.lazy(() => import('./components/features/SalesComboModal').then(m => ({ default: m.SalesComboModal })));
const SuggestionBox = React.lazy(() => import('./components/features/SuggestionBox'));
const CommandPalette = React.lazy(() => import('./components/CommandPalette').then(m => ({ default: m.CommandPalette })));
const GlobalNewClientModal = React.lazy(() => import('./components/features/GlobalNewClientModal').then(m => ({ default: m.GlobalNewClientModal })));
const ClientDetailView = React.lazy(() => import('./components/features/ClientDetailView').then(m => ({ default: m.ClientDetailView })));

const ScreenLoader = () => (
  <div className="flex flex-col items-center justify-center min-h-[300px] w-full py-16">
    <div className="w-8 h-8 border-2 border-primary/20 border-t-primary rounded-full animate-spin mb-3" />
    <span className="text-[11px] font-bold uppercase tracking-widest text-slate-400">Cargando módulo...</span>
  </div>
);


type AppState = 'landing' | 'login' | 'dashboard' | 'services' | 'client_portal' | 'music';

const BUILD_BADGE = (() => {
    try {
        const v = (process.env as any).VITE_APP_VERSION;
        if (!v) return null;
        const d = new Date(v);
        return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    } catch { return null; }
})();
const App: React.FC = () => {
  const {
    clients, setClients,
    webOrders, setWebOrders,
    sriCredentials, setSriCredentials,
    serviceFees, setServiceFees,
    reminderConfig, setReminderConfig,
    isLoaded: isStoreLoaded,
    loadFromDB,
    syncFromFirebase,
    syncFromSheets,
    updateClient,
    cloudStatus: storeCloudStatus,
    cloudErrorMessage,
    sinClientesDeLaNube,
  } = useAppStore();

  // 📅 Publicar el resumen del mes a la extensión (la línea del popup usa estos números).
useEffect(() => {
    if (!Array.isArray(clients) || clients.length === 0) return;
    const t = setTimeout(() => {
        try {
            const rawMes = Number(localStorage.getItem('selected_period_month') || '');
            const rawAnio = Number(localStorage.getItem('selected_period_year') || '');
            const ref = new Date();
            const y = Number.isFinite(rawAnio) && rawAnio > 2000 ? rawAnio : (ref.getMonth() === 0 ? ref.getFullYear() - 1 : ref.getFullYear());
            const m0 = Number.isFinite(rawMes) && rawMes >= 0 && rawMes <= 11 ? rawMes : (ref.getMonth() === 0 ? 11 : ref.getMonth() - 1);
            const periodo = `${y}-${String(m0 + 1).padStart(2, '0')}`;
            const mensuales = clients.filter((c: any) => {
                if (!c || c.isDeleted || c.isActive === false) return false;
                if (c.clientType === 'solo_plan' || c.requiresDeclarations === false) return false;
                try { return getClientIvaFrequency(c) === 'Mensual'; } catch { return false; }
            });
            const delPeriodo = (c: any) => (Array.isArray(c.declarations) ? c.declarations : [])
                .filter((d: any) => String((d && d.period) || '').split(':')[0].trim() === periodo);
            const conComp = mensuales.filter((c: any) => delPeriodo(c).some((d: any) => {
                const pf: any = d && d.proof_file;
                return !!(pf && (pf.url || pf.name || pf.bucketPath));
            })).length;
            const enviado = ['Enviada', 'Pagada', 'enviada', 'pagada', 'completado'];
            const pendientes = mensuales.filter((c: any) => {
                const ds = delPeriodo(c);
                const tieneProof = ds.some((d: any) => { const pf: any = d && d.proof_file; return !!(pf && (pf.url || pf.name || pf.bucketPath)); });
                const tieneEnviada = ds.some((d: any) => enviado.includes(String((d && d.status) || '')));
                return !tieneProof && !tieneEnviada;
            }).length;
            const errores = mensuales.filter((c: any) => {
                const est = (c.taxProfile && c.taxProfile.sriCredencial && c.taxProfile.sriCredencial.estado) || '';
                return !!est && est !== 'ok';
            }).length;
            // 🧾 ATS pendientes: sociedades con IVA declarado del período que
            // todavía no tienen el ATS de ese mes (ni declaración ni anexo subido).
            const esSoc = (c: any) => String((c && c.ruc) || '').replace(/\D/g, '')[2] === '9';
            const atsDetalle = mensuales
                .filter((c: any) => esSoc(c))
                .filter((c: any) => {
                    const ds = delPeriodo(c);
                    const tieneIva = ds.some((d: any) => String((d && d.type) || 'IVA') === 'IVA');
                    const tieneAts = ds.some((d: any) => String((d && d.type) || '') === 'ATS');
                    const anexos = (c.taxProfile && c.taxProfile.anexos) || {};
                    return tieneIva && !tieneAts && !anexos[periodo];
                })
                .map((c: any) => ({ ruc: String(c.ruc), name: String(c.name || ''), periodo }));
            publicarEstadoMes({ periodo, pendientes, conComprobante: conComp, errores, atsPendientes: atsDetalle.length, atsDetalle, total: mensuales.length });
        } catch { /* el resumen no debe romper la app */ }
    }, 900);
    return () => clearTimeout(t);
}, [clients]);

const [appState, setAppState] = useState<AppState>(() => {
    const path = window.location.pathname;
    // Prioridad Absoluta: El acceso al raíz (/) siempre muestra la página pública
    if (path === '/' || path === '' || path === '/index.html') return 'landing';

    // Las rutas privadas arrancan en 'login'; la sesión real se restaura
    // de forma asíncrona en el effect de autenticación.
    if (path === '/admin' || path === '/dashboard' || path === '/login') return 'login';
    if (path === '/services') return 'services';
    if (path === '/musica' || path === '/music') return 'music';
    if (path === '/portal') return 'login';
    return 'landing';
  });

  // ── Sesión real de Supabase Auth (reemplaza el flag falso de localStorage) ──
  const [session, setSession] = useState<Session | null>(null);

  useEffect(() => {
    let active = true;
    authService.getSession().then((s) => {
      if (!active) return;
      setSession(s);
      const path = window.location.pathname;
      if (path === '/admin' || path === '/dashboard' || path === '/login') {
        setAppState(s ? 'dashboard' : 'login');
      }
    });
    const sub = authService.onAuthStateChange((s) => {
      if (active) setSession(s);
    });
    return () => { active = false; sub.unsubscribe(); };
  }, []);

  const [activeScreen, setActiveScreen] = useState<Screen>(() => {
    const p = window.location.pathname;
    if (p !== '/dashboard' && p !== '/admin') return 'home';
    const s = new URLSearchParams(window.location.search).get('screen') as Screen | null;
    if (s && VALID_SCREENS.includes(s)) return s;
    const defaultScreen = getDefaultStartScreen();
    return defaultScreen && VALID_SCREENS.includes(defaultScreen) ? defaultScreen : 'hoy';
  });
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useLocalStorage<boolean>('sc_sidebar_collapsed', false);
  // Menú simple (22-nov-2026): por defecto sólo «Lo esencial»; «Más herramientas» abre el resto.
  const [menuCompleto, setMenuCompleto] = useLocalStorage<boolean>('sc_menu_completo', false);
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);

  // Sincronizar appState con la URL del navegador
  useEffect(() => {
    const path = window.location.pathname;
    let targetPath = '/';

    if (appState === 'landing') targetPath = '/';
    else if (appState === 'login') targetPath = '/dashboard';
    else if (appState === 'dashboard') targetPath = `/dashboard?screen=${activeScreen}`;
    else if (appState === 'services') targetPath = '/services';
    else if (appState === 'client_portal') targetPath = '/portal';
    else if (appState === 'music') targetPath = '/musica';

    if (path + window.location.search !== targetPath) {
      window.history.pushState({ appState }, '', targetPath);
    }
  }, [appState, activeScreen]);

  // Manejar navegación atrás/adelante del navegador
  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const path = window.location.pathname;

      if (path === '/' || path === '' || path === '/index.html') {
        setAppState('landing');
      } else if (path === '/admin' || path === '/dashboard' || path === '/login') {
        setAppState(session ? 'dashboard' : 'login');
        if (session) {
          const s = new URLSearchParams(window.location.search).get('screen') as Screen | null;
          const defaultScreen = getDefaultStartScreen();
          setActiveScreen(s && VALID_SCREENS.includes(s) ? s : defaultScreen);
        }
      } else if (path === '/services') {
        setAppState('services');
      } else if (path === '/musica' || path === '/music') {
        setAppState('music');
      } else if (path === '/portal') {
        setAppState('login');
      } else {
        setAppState('landing');
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [session]);

  const [publicUser, setPublicUser] = useState<PublicUser | null>(null);
  const [loggedClient, setLoggedClient] = useState<Client | null>(null);
  const [theme, setTheme] = useLocalStorage<Theme>('theme', 'dark');
  const [previousScreen, setPreviousScreen] = useState<Screen | null>(null);
  const [globalSearchQuery, setGlobalSearchQuery] = useState('');
  const [isGlobalDropdownOpen, setIsGlobalDropdownOpen] = useState(false);
  const [copiedRucHeader, setCopiedRucHeader] = useState<string | null>(null);
  const globalSearchRef = useRef<HTMLDivElement>(null);

  const handleCopyRucHeader = (e: React.MouseEvent, ruc: string) => {
    e.stopPropagation();
    navigator.clipboard.writeText(ruc);
    setCopiedRucHeader(ruc);
    setTimeout(() => setCopiedRucHeader(null), 1800);
  };

  const globalSearchResults = useMemo(() => {
    if (!globalSearchQuery.trim()) return [];
    const query = globalSearchQuery.toLowerCase().trim();

    // 1. Smart Tag: r: (Tax Regime)
    if (query.startsWith('r:')) {
      const targetRegime = query.substring(2).trim();
      return clients.filter(c => !c.isDeleted && c.isActive && (
        (targetRegime.includes('pop') && c.regime === TaxRegime.RimpeNegocioPopular) ||
        (targetRegime.includes('emp') && c.regime === TaxRegime.RimpeEmprendedor) ||
        (targetRegime.includes('gen') && c.regime === TaxRegime.General)
      )).slice(0, 8);
    }

    // 2. Smart Tag: v: (Vencidos / Overdue)
    if (query.startsWith('v:')) {
      const targetStatus = query.substring(2).trim();
      if (targetStatus.includes('ven') || targetStatus.includes('pen')) {
        const today = new Date();
        return clients.filter(c => !c.isDeleted && c.isActive && 
          getClientUndeclaredSummary(c, today).overduePeriodsCount > 0
        ).slice(0, 8);
      }
    }

    // 3. Smart Tag: d: (9th Digit of RUC)
    if (query.startsWith('d:')) {
      const digit = query.substring(2).trim();
      if (digit.length === 1 && /^\d$/.test(digit)) {
        return clients.filter(c => !c.isDeleted && c.isActive && c.ruc[8] === digit).slice(0, 8);
      }
    }

    // 4. Smart Tag: n: (Client Notes)
    if (query.startsWith('n:')) {
      const searchTerm = query.substring(2).trim();
      return clients.filter(c => !c.isDeleted && c.isActive && 
        c.notes && c.notes.toLowerCase().includes(searchTerm)
      ).slice(0, 8);
    }

    // Normal Search (Unordered multi-token & accent-insensitive)
    const normTokens = query
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .split(/\s+/)
      .filter(Boolean);

    return clients.filter(c => {
      if (c.isDeleted) return false;
      const haystack = `${c.name} ${c.tradeName || ''} ${c.ruc} ${c.notes || ''}`
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
      return normTokens.every(tok => haystack.includes(tok));
    }).slice(0, 8);
  }, [clients, globalSearchQuery]);

  const recentClients = useMemo(() => {
    try {
      const recentRaw = localStorage.getItem('sc_pro_recent_searches');
      const recentIds: string[] = recentRaw ? JSON.parse(recentRaw) : [];
      return recentIds
        .map(id => clients.find(c => c.id === id))
        .filter((c): c is Client => !!c && !c.isDeleted);
    } catch (e) {
      return [];
    }
  }, [clients, isGlobalDropdownOpen]);

  const handleSelectClient = (client: Client) => {
    try {
      const recentRaw = localStorage.getItem('sc_pro_recent_searches');
      let recent: string[] = recentRaw ? JSON.parse(recentRaw) : [];
      recent = recent.filter(id => id !== client.id);
      recent.unshift(client.id);
      recent = recent.slice(0, 3);
      localStorage.setItem('sc_pro_recent_searches', JSON.stringify(recent));
    } catch (e) {
      console.warn("Failed to save recent search:", e);
    }

    navigate('clients', { clientIdToView: client.id });
    setGlobalSearchQuery('');
    setIsGlobalDropdownOpen(false);
  };

  const highlightText = (text: string, query: string) => {
    if (!query) return <span>{text}</span>;
    const escapedQuery = query.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
    const parts = text.split(new RegExp(`(${escapedQuery})`, 'gi'));
    return (
      <span>
        {parts.map((part, i) => 
          part.toLowerCase() === query.toLowerCase() 
            ? <strong key={i} className="text-primary font-black">{part}</strong>
            : part
        )}
      </span>
    );
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (globalSearchRef.current && !globalSearchRef.current.contains(event.target as Node)) {
        setIsGlobalDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const [showSplash, setShowSplash] = useState(true);

  const [clientFilter, setClientFilter] = useState<ClientFilter | null>(null);
  const [taskFilter, setTaskFilter] = useState<{ clientId?: string; taskId?: string } | null>(null);
  const [initialClientData, setInitialClientData] = useState<Partial<Client> | null>(null);
  const [initialTaskData, setInitialTaskData] = useState<Partial<Task> | null>(null);
  const [clientToView, setClientToView] = useState<Client | null>(null);
  const [sriInvoiceClientId, setSriInvoiceClientId] = useState<string | null>(null);
  const [sriInvoiceAmount, setSriInvoiceAmount] = useState<number | null>(null);
  const [sriInvoiceDescription, setSriInvoiceDescription] = useState<string | null>(null);
  const [sriInvoicePeriod, setSriInvoicePeriod] = useState<string | null>(null);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isGlobalNewClientOpen, setIsGlobalNewClientOpen] = useState(false);
  const [defaultStartScreen, setDefaultStartScreenState] = useState<Screen>(() => getDefaultStartScreen());

  // 📱 Tablet: el sidebar completo (264 px) come demasiado ancho; arranca como riel.
  const __autoRielHecho = React.useRef(false);
  React.useEffect(() => {
    if (__autoRielHecho.current) return;
    __autoRielHecho.current = true;
    try {
      if (window.innerWidth < 1180 && window.innerWidth >= 768) setIsSidebarCollapsed(true);
    } catch { /* sin window no pasa nada */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (appState === 'dashboard' && activeScreen) {
      recordScreenVisit(activeScreen);
    }
  }, [activeScreen, appState]);

  const handleToggleDefaultStartScreen = () => {
    const next = defaultStartScreen === activeScreen ? 'home' : activeScreen;
    setDefaultStartScreen(next);
    setDefaultStartScreenState(next);
  };

  const topScreens = useMemo(() => {
    return getMostUsedScreens(4).filter(s => s.screen !== activeScreen);
  }, [activeScreen]);

  const [isDataLoaded, setIsDataLoaded] = useState(false);
  const [cloudStatus, setCloudStatus] = useState<'idle' | 'loading' | 'saving' | 'saved' | 'error' | 'offline'>('idle');
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Carga inicial desde IndexedDB (vía Store) + Firebase Sync
  useEffect(() => {
    if (!isStoreLoaded) {
      loadFromDB();
    }
  }, [isStoreLoaded, loadFromDB]);

  useEffect(() => {
    let unsubscribe: () => void;
    if (isStoreLoaded) {
      unsubscribe = syncFromFirebase() as any;
    }
    return () => unsubscribe?.();
  }, [isStoreLoaded, syncFromFirebase]);

  // Firebase + IndexedDB son ahora el Storage Principal.
  // Sheets funcionará como Respaldo de Emergencia (Doble Nube).
  useEffect(() => {
    const checkAndRestore = async () => {
      if ((appState === 'dashboard' || appState === 'client_portal') && !isDataLoaded && isStoreLoaded) {
        setIsDataLoaded(true); // Bloqueo inmediato para evitar re-ejecución

        // Si no hay nada o solo está el demo, intentamos el respaldo de Sheets
        const isActuallyEmpty = clients.length === 0 || (clients.length === 1 && clients[0].ruc === '0702706813001');

        if (isActuallyEmpty) {
          console.log("🛠️ Capa Doble Nube: Intentando recuperación automática...");
          setCloudStatus('loading');
          try {
            await syncFromSheets();
            setCloudStatus('idle');
          } catch (e) {
            console.warn("⚠️ Capa Doble Nube failed:", e);
            setCloudStatus('offline');
          }
        } else {
          setCloudStatus('idle');
        }
      }
    };
    checkAndRestore();
  }, [appState, isStoreLoaded, isDataLoaded]);

  // Sincronización a la nube (Refactorizada para permitir manual)
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [isSalesModalOpen, setIsSalesModalOpen] = useState(false);

  useEffect(() => {
    const handleOpenSales = () => setIsSalesModalOpen(true);
    window.addEventListener('open-sales-modal', handleOpenSales);
    return () => window.removeEventListener('open-sales-modal', handleOpenSales);
  }, []);

  // Escuchar actualizaciones automáticas enviadas desde la Extensión de Chrome (SRI & Ecuafact)
  useEffect(() => {
    const handleExtensionSyncMessage = (event: MessageEvent) => {
      if (event.data && event.data.source === 'SC_PRO_EXTENSION' && event.data.type === 'SRI_PASSWORD_UPDATED_SYNC') {
        const { ruc, newPassword } = event.data.data || {};
        if (!ruc || !newPassword) return;

        const targetClient = clients.find(c => c.ruc === ruc);
        if (targetClient) {
          const updatedFacturador = {
            ...targetClient.facturadorConfig,
            programName: targetClient.facturadorConfig?.programName || 'ECUAFACT',
            username: targetClient.ruc,
            password: newPassword,
            documentCount: targetClient.facturadorConfig?.documentCount ?? 60,
            documentStatus: targetClient.facturadorConfig?.documentStatus || 'Prepago'
          };

          updateClient(targetClient.id, {
            sriPassword: newPassword,
            facturadorConfig: updatedFacturador
          });

          console.log(`🎉 [Extension Auto-Sync] Cliente ${targetClient.name} actualizado con nueva clave SRI/Ecuafact.`);
        }
      }

      if (event.data && event.data.source === 'SC_PRO_EXTENSION' && event.data.type === 'SRI_DECLARATION_COMPLETED_SYNC') {
        const { ruc, period, pdf, metrics } = event.data.data || {};
        if (!ruc) return;

        const cleanRuc = ruc.replace(/\D/g, '');
        const targetClient = clients.find(c => c.ruc.replace(/\D/g, '') === cleanRuc);
        if (targetClient) {
          // Derivar el período por defecto del mes anterior (evita hardcodear un mes concreto)
          const now = new Date();
          const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
          const defaultPeriod = `${prevMonth.getFullYear()}-${String(prevMonth.getMonth() + 1).padStart(2, '0')}`;
          const targetPeriod = (period && period !== 'AUTO') ? period : defaultPeriod;
          const existingHistory = Array.isArray(targetClient.declarations) ? targetClient.declarations : [];
          
          const newDecl: Declaration = {
            period: targetPeriod,
            type: 'IVA',
            status: DeclarationStatus.Enviada,
            is_paid: false, // Queda PENDIENTE el pago por petición explícita del usuario
            declaredAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            proof_file: pdf ? {
              name: `Declaracion_IVA_${targetPeriod}.pdf`,
              size: 102400,
              type: 'pdf',
              content: pdf,
              lastModified: Date.now()
            } : undefined
          };

          const updatedHistory = [newDecl, ...existingHistory.filter(d => d.period !== targetPeriod)];
          updateClient(targetClient.id, { declarations: updatedHistory });

          console.log(`🏆 [Extension Auto-Sync] Declaración de ${targetClient.name} (${targetPeriod}) registrada automáticamente como ENVIADA (PENDIENTE DE PAGO).`);
        }
      }
    };

    window.addEventListener('message', handleExtensionSyncMessage);
    return () => window.removeEventListener('message', handleExtensionSyncMessage);
  }, [clients, updateClient]);

  // Transmitir Matriz Completa a la Extensión de Chrome y localStorage
  useEffect(() => {
    if (clients && clients.length > 0) {
      try {
        localStorage.setItem('sc_clients_history', JSON.stringify(clients));
        window.postMessage({
          source: 'SC_PRO_DASHBOARD',
          type: 'SRI_FULL_MATRIX_DATA',
          data: clients
        }, window.location.origin);
      } catch (e) {
        console.warn("Error transmitiendo matriz:", e);
      }
    }
  }, [clients]);

  const saveData = async () => {
    if (cloudStatus === 'loading') return;

    // PROTECCIÓN: No sobreescribir la nube si no hay clientes cargados (evita borrar el respaldo accidentalmente)
    if (clients.length === 0) {
      console.warn("Sincronización cancelada: No hay clientes para guardar.");
      return;
    }

    setCloudStatus('saving');
    try {
      const payload = { clients, serviceFees, reminderConfig, webOrders, sriCredentials };
      await syncDataToSheet(payload);
      setCloudStatus('saved');
    } catch (error) {
      setCloudStatus('offline');
    }
  };

  const handleManualSave = () => {
    saveData();
    if (clients && clients.length > 0) {
      sendFullClientsMatrixToExtension(clients);
    }
  };

  // Sincronización automática a la nube (Solo si hay datos para proteger el respaldo)
  useEffect(() => {
    if (appState !== 'dashboard' || !isDataLoaded || cloudStatus === 'loading' || clients.length === 0) return;
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    saveTimeoutRef.current = setTimeout(saveData, 5000);
    return () => { if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current); };
  }, [clients, serviceFees, reminderConfig, webOrders, sriCredentials, appState, isDataLoaded]);

  const toggleTheme = () => setTheme(prev => prev === 'light' ? 'dark' : 'light');

  // El indicador de sync refleja los DOS caminos de guardado: el respaldo de
  // Sheets (estado local de App) y las escrituras a Supabase (store). Si la
  // nube rechazó un guardado, se ve en rojo con el motivo real en el tooltip.
  const syncStatusForUi: 'idle' | 'loading' | 'saving' | 'saved' | 'error' | 'offline' =
    cloudStatus === 'loading' || cloudStatus === 'saving' ? cloudStatus
      : cloudStatus === 'error' || storeCloudStatus === 'error' ? 'error'
        : cloudStatus !== 'idle' ? cloudStatus
          : storeCloudStatus;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isK = e.key === 'k' || e.key === 'K' || e.code === 'KeyK';
      if ((e.metaKey || e.ctrlKey) && isK) {
        e.preventDefault();
        e.stopPropagation();
        setIsCommandPaletteOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, []);

  const handleCommandAction = (action: string, payload?: any) => {
    if (action === 'view_client') {
      setClientToView(payload);
      setActiveScreen('clients');
    } else if (action === 'sync') {
      handleManualSave();
    } else if (action === 'new_client') {
      setInitialClientData({});
      setActiveScreen('clients');
    } else if (action === 'logout') {
      setShowLogoutConfirm(true);
    }
  };

  const navigate = (screen: Screen, options: any = {}) => {
    if ((screen as string) === 'mas_herramientas') {
      setMenuCompleto(v => !v);
      return;
    }
    // 'services' es una página pública de nivel superior, no un módulo del dashboard.
    // Desde el menú interno se abre el catálogo; con sesión activa se vuelve al panel vía "Administración".
    if (screen === 'services') {
      setAppState('services');
      return;
    }

    // Si estamos navegando a un cliente específico desde otra pantalla, guardamos la actual como "previous"
    if (options.clientIdToView && activeScreen !== screen) {
      setPreviousScreen(activeScreen);
    } else if (!options.clientIdToView) {
      // Si es una navegación normal de menú, limpiamos el historial de "atrás" específico
      setPreviousScreen(null);
    }

    // Guardamos tab temporal en window para usarlo en el renderScreen
    if (options.initialTab) {
        (window as any).__TEMP_INITIAL_TAB__ = options.initialTab;
    } else {
        delete (window as any).__TEMP_INITIAL_TAB__;
    }

    if (options.searchTerm) {
        (window as any).__TEMP_FACTURADORES_SEARCH__ = options.searchTerm;
    } else {
        delete (window as any).__TEMP_FACTURADORES_SEARCH__;
    }

    setActiveScreen(screen);
    setClientFilter(options.clientFilter || null);
    setTaskFilter(options.taskFilter || null);
    setInitialClientData(options.initialClientData || null);
    setInitialTaskData(options.initialTaskData || null);
    
    if (screen === 'sri_facturacion') {
      setSriInvoiceClientId(options.clientId || null);
      setSriInvoiceAmount(options.amount || null);
      setSriInvoiceDescription(options.description || null);
      setSriInvoicePeriod(options.initialPeriod || null);
    }
    
    if (options.clientIdToView) {
      const client = clients.find(c => c.id === options.clientIdToView);
      setClientToView(client || null);
    } else {
      setClientToView(null);
    }
  };

  const handleLogoutConfirm = () => {
    authService.signOut().catch(() => {});
    localStorage.removeItem('sc_pro_admin_session');
    setAppState('landing');
    setShowLogoutConfirm(false);
    setLoggedClient(null);
  };

  const handleLoginSuccess = (role: 'admin' | 'client', clientData?: Client) => {
    if (role === 'admin') {
      // La sesión real ya quedó establecida por Supabase Auth (onAuthStateChange)
      setAppState('dashboard');
      setShowSplash(true);
    } else if (role === 'client' && clientData) {
      setLoggedClient(clientData);
      setAppState('client_portal');
    }
  };

  const renderScreen = () => {
    switch (activeScreen) {
      case 'hoy': return <HoyScreen navigate={navigate} />;
      case 'crecer': return <CrecerScreen />;
      case 'home': return (<><AdminDashboardScreen navigate={navigate} theme={theme === 'dark' ? 'dark' : 'light'} />{BUILD_BADGE && (<div className="fixed bottom-1 right-2 z-[9998] rounded bg-black/40 px-1.5 py-0.5 font-mono text-[8px] text-slate-500 pointer-events-none" title="Versión del build cargado">build {BUILD_BADGE}</div>)}</>);
      case 'telegram_bot': return <TelegramBotScreen navigate={navigate} theme={theme === 'dark' ? 'dark' : 'light'} />;
      case 'clients': return (
        <ClientsScreen 
          initialFilter={clientFilter || { activeGroupTab: 'all' }} 
          navigate={navigate} 
          initialClientData={initialClientData} 
          clearInitialClientData={() => setInitialClientData(null)} 
          clientToView={clientToView} 
          clearClientToView={() => {
            setClientToView(null);
            if (previousScreen) {
              setActiveScreen(previousScreen);
              setPreviousScreen(null);
            }
          }} 
          initialTab={(window as any).__TEMP_INITIAL_TAB__}
          globalSearchTerm={globalSearchQuery}
          setGlobalSearchTerm={setGlobalSearchQuery}
        />
      );
      case 'declaraciones': return (
        <ClientsScreen 
          initialFilter={{ activeGroupTab: 'matrix', ...(clientFilter || {}) }} 
          navigate={navigate} 
          initialClientData={initialClientData} 
          clearInitialClientData={() => setInitialClientData(null)} 
          clientToView={clientToView} 
          clearClientToView={() => {
            setClientToView(null);
            if (previousScreen) {
              setActiveScreen(previousScreen);
              setPreviousScreen(null);
            }
          }} 
          initialTab={(window as any).__TEMP_INITIAL_TAB__}
          globalSearchTerm={globalSearchQuery}
          setGlobalSearchTerm={setGlobalSearchQuery}
        />
      );
      case 'bucle': return <LoopDeclaracionesScreen navigate={navigate} theme={theme === 'dark' ? 'dark' : 'light'} />;
      case 'whatsapp': return <WhatsAppScreen navigate={navigate} clients={clients} />;
      case 'notificaciones': return <NotificacionesScreen navigate={navigate} clients={clients} />;
      case 'calendar': return <CalendarScreen navigate={navigate} />;
      case 'reports': return <ReportsScreen navigate={navigate} />;
      case 'cobranza': return <CobranzaScreen navigate={navigate} />;
      case 'web_orders': return <WebOrdersScreen navigate={navigate} />;
      case 'tasks': return <TasksScreen navigate={navigate} taskFilter={taskFilter} clearTaskFilter={() => setTaskFilter(null)} initialTaskData={initialTaskData} clearInitialTaskData={() => setInitialTaskData(null)} />;
      case 'settings': return <SettingsScreen navigate={navigate} />;
      case 'audit_log': return <AuditLogScreen />;
      case 'sri_facturacion': return (
        <FacturacionSriScreen 
          initialClientId={sriInvoiceClientId}
          initialAmount={sriInvoiceAmount}
          initialDescription={sriInvoiceDescription}
          initialPeriod={sriInvoicePeriod}
          onClearInitialData={() => {
            setSriInvoiceClientId(null);
            setSriInvoiceAmount(null);
            setSriInvoiceDescription(null);
            setSriInvoicePeriod(null);
          }}
        />
      );
      case 'firmas': return <FirmasScreen navigate={navigate} />;
      case 'facturadores': {
        const term = (window as any).__TEMP_FACTURADORES_SEARCH__ || '';
        delete (window as any).__TEMP_FACTURADORES_SEARCH__;
        return <FacturadoresScreen navigate={navigate} initialSearchTerm={term} />;
      }
      case 'cotizaciones': return <CotizacionesScreen navigate={navigate} />;
      case 'caja_chica': return <CajaChicaScreen navigate={navigate} />;
      case 'crm_pipeline': return <CrmPipelineScreen navigate={navigate} />;
      case 'migracion_zifact': return <AdaptadorConvert />;
      default: return <AdminDashboardScreen navigate={navigate} />;
    }
  };

  // Badge real de mora: total de períodos vencidos sin declarar/pagar entre clientes activos
  const pendingDeclarationsCount = useMemo(() => {
    return clients
      .filter(c => !c.isDeleted && (c.isActive ?? true))
      .reduce((acc, c) => acc + getClientUndeclaredSummary(c).overduePeriodsCount, 0);
  }, [clients]);

  const todosLosItems = ([
    { screen: 'hoy', icon: Sun, label: 'Hoy' },
    { screen: 'crecer', icon: Rocket, label: 'Crecer' },
    { screen: 'home', icon: Home, label: 'Panel completo' },
    { screen: 'telegram_bot', icon: Bot, label: 'Baku' },
    { screen: 'whatsapp', icon: MessageCircle, label: 'WhatsApp' },
    { screen: 'notificaciones', icon: Bell, label: 'Notificaciones' },
    { screen: 'declaraciones', icon: LayoutGrid, label: 'Declaraciones SRI', count: pendingDeclarationsCount },
    { screen: 'bucle', icon: Activity, label: 'Bucle Mensual' },
    { screen: 'clients', icon: Users, label: 'Directorio Clientes' },
    { screen: 'firmas', icon: KeyRound, label: 'Firmas Electrónicas' },
    { screen: 'crm_pipeline', icon: Kanban, label: 'CRM Embudo' },
    { screen: 'facturadores', icon: ShoppingBag, label: 'Facturadores & Llenado' },
    { screen: 'cotizaciones', icon: FileSpreadsheet, label: 'Cotizaciones' },
    { screen: 'caja_chica', icon: Wallet, label: 'Caja Chica TPV' },
    { screen: 'cobranza', icon: BarChart, label: 'Cobranza' },
    { screen: 'reports', icon: TrendingUp, label: 'Reportes IA' },
    { screen: 'sri_facturacion', icon: FileText, label: 'Facturador' },
    { screen: 'tasks', icon: CheckCircle, label: 'Tareas' },
        { screen: 'web_orders', icon: ShoppingCart, label: 'Tienda' },
    { screen: 'services', icon: Globe, label: 'Servicios' },
    { screen: 'settings', icon: Settings, label: 'Ajustes' },
    { screen: 'audit_log', icon: History, label: 'Auditoría' },
    { screen: 'migracion_zifact', icon: ArrowRightLeft, label: 'Conversor Excel', onClick: () => navigate('migracion_zifact') },
    { screen: 'landing', icon: Globe, label: 'Sitio Público' },
  ] as any[]);
  const MENU_ESENCIAL = ['hoy', 'crecer', 'declaraciones', 'clients', 'cobranza', 'firmas', 'tasks', 'telegram_bot', 'whatsapp', 'notificaciones'];
  const navItems = ([
    ...(menuCompleto ? todosLosItems : todosLosItems.filter(i => MENU_ESENCIAL.includes(i.screen))),
    { screen: 'mas_herramientas', icon: MoreHorizontal, label: menuCompleto ? 'Menú simple' : `Más herramientas (${todosLosItems.length - MENU_ESENCIAL.length})` },
  ] as any[]);

  if (appState === 'services') return (
    <Suspense fallback={<ScreenLoader />}>
      <ServicesPage
        onAdminAccess={() => (session ? setAppState('dashboard') : setAppState('login'))}
        onSubmitOrder={(o) => setWebOrders(p => [...p, o])}
        onNavigateToHome={() => setAppState('landing')}
        currentUser={publicUser}
        onLogin={setPublicUser}
        onLogout={() => setPublicUser(null)}
        theme={theme}
        toggleTheme={toggleTheme}
      />
    </Suspense>
  );

  if (appState === 'landing') return (
    <Suspense fallback={<ScreenLoader />}>
      <LandingLujoPage
        onAdminAccess={() => setAppState('login')}
        onNavigateToServices={() => setAppState('services')}
        currentUser={publicUser}
        onLogin={setPublicUser}
        onLogout={() => setPublicUser(null)}
        theme={theme}
        toggleTheme={toggleTheme}
      />
    </Suspense>
  );
  if (appState === 'login') return (
    <Suspense fallback={<ScreenLoader />}>
      <LoginScreen onSuccess={handleLoginSuccess} onBack={() => setAppState('landing')} clients={clients} />
    </Suspense>
  );
  if (appState === 'client_portal' && loggedClient) return (
    <Suspense fallback={<ScreenLoader />}>
      <ClientPortalScreen
        client={loggedClient}
        onLogout={() => { setLoggedClient(null); setAppState('landing'); }}
        serviceFees={serviceFees}
        onUpdateClient={(updatedClient) => {
          setLoggedClient(updatedClient);
          // Persistir el cambio a la nube además de actualizar el estado local
          updateClient(updatedClient.id, updatedClient);
        }}
      />
    </Suspense>
  );
  if (appState === 'music') return (
    <Suspense fallback={<ScreenLoader />}>
      <MusicPage onBack={() => setAppState('landing')} />
    </Suspense>
  );

  // â”€â”€ Modo Ventana Independiente (Pop-out Window para expediente de cliente) â”€â”€
  const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const isStandaloneClient = searchParams?.get('standalone') === 'true';
  const standaloneClientId = searchParams?.get('clientId') || searchParams?.get('clientIdToView');

  if (isStandaloneClient && standaloneClientId) {
    const targetClient = clients.find(c => c.id === standaloneClientId);
    return (
      <ToastProvider>
        <div className={`font-body w-screen h-screen flex flex-col ${theme === 'dark' ? 'bg-gradient-obsidian dark' : 'bg-slate-50'} text-slate-800 dark:text-slate-100 overflow-hidden relative`}>
          <Suspense fallback={<ScreenLoader />}>
            {targetClient ? (
              <ClientDetailView
                client={targetClient}
                onSave={(updatedClient) => updateClient(updatedClient.id, updatedClient)}
                onBack={() => window.close()}
                serviceFees={serviceFees}
                sriCredentials={sriCredentials}
                initialTab={(window as any).__TEMP_INITIAL_TAB__ || (searchParams?.get('initialTab') as any)}
              />
            ) : isStoreLoaded ? (
              <div className="flex flex-col items-center justify-center h-full p-8 text-center">
                <p className="text-sm font-bold text-slate-400 mb-4">No se encontró el expediente solicitado o fue eliminado.</p>
                <button
                  onClick={() => window.close()}
                  className="px-4 py-2 bg-[#00A896] text-white font-bold rounded-xl text-xs uppercase tracking-wider cursor-pointer"
                >
                  Cerrar Ventana
                </button>
              </div>
            ) : (
              <ScreenLoader />
            )}
          </Suspense>
        </div>
      </ToastProvider>
    );
  }

  return (
    <ToastProvider>
      <div className={`font-body min-h-screen flex ${theme === 'dark' ? 'bg-gradient-obsidian dark' : 'bg-slate-50'} text-slate-800 dark:text-slate-100 transition-colors duration-500 relative overflow-hidden`}>
        {/* Decorative background elements - Enhanced for Dark Elite */}
        <div className="absolute top-0 right-0 w-[800px] h-[800px] bg-gradient-to-bl from-sky-500/15 via-primary/5 to-transparent blur-[150px] -z-10 animate-aurora pointer-events-none"></div>
        <div className="absolute bottom-0 left-0 w-[600px] h-[600px] bg-gradient-to-tr from-emerald-500/10 via-sky-600/5 to-transparent blur-[120px] -z-10 animate-aurora pointer-events-none"></div>
        
        {/* Subtle texture for premium feel */}
        <div className={`absolute inset-0 opacity-[0.04] pointer-events-none bg-noise-animated -z-20 ${theme === 'dark' ? 'invert' : ''}`}></div>

        <Sidebar
          onNavigate={(screen) => {
            if (screen === 'landing' as any) setAppState('landing');
            else navigate(screen as Screen);
          }}
          activeScreen={activeScreen}
          navItems={navItems}
          onQuickManagement={() => setIsUploadModalOpen(true)}
          onOpenSalesModal={() => setIsSalesModalOpen(true)}
          onLogout={() => setShowLogoutConfirm(true)}
          cloudStatus={syncStatusForUi}
          cloudErrorMessage={cloudErrorMessage}
          onManualSave={handleManualSave}
          userName="Santiago Cordova"
          role="ADMINISTRADOR"
          sessionCode="SC-PRO-SESSION"
          theme={theme}
          isCollapsed={isSidebarCollapsed || !!clientToView}
          onToggleCollapse={() => setIsSidebarCollapsed(prev => !prev)}
        />

        {/* Mobile Header Único (menú + título + acciones) */}
        <header className="md:hidden fixed top-0 left-0 right-0 z-50 flex items-center justify-between gap-2 px-4 py-2.5 glass-zen border-b border-white/20 shadow-xl no-print">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              onClick={() => setIsMobileDrawerOpen(true)}
              aria-label="Abrir menú de módulos"
              className="w-9 h-9 shrink-0 flex items-center justify-center rounded-xl border border-slate-200 dark:border-white/10 bg-white/5 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:border-[#00A896]/40 transition-all active:scale-95"
            >
              <Menu size={18} />
            </button>
            <div className="w-7 h-7 rounded-lg bg-gradient-to-tr from-sky-600 to-emerald-500 p-[1.5px] shrink-0">
              <div className="w-full h-full rounded-[8px] bg-white dark:bg-[#0b1326] flex items-center justify-center">
                <Logo className="w-4 h-4 text-sky-600 dark:text-white" />
              </div>
            </div>
            <span className="font-display font-bold text-sm tracking-wide truncate max-w-[36vw] text-slate-800 dark:text-white">
              {activeScreen === 'home' ? 'Centro de Control' : (navItems.find(i => i.screen === activeScreen)?.label ?? '')}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button onClick={() => setIsUploadModalOpen(true)} aria-label="Gestión inmediata" className="w-8 h-8 flex items-center justify-center rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-500 hover:scale-110 active:scale-95 transition-transform shadow-[0_0_15px_rgba(245,158,11,0.15)]">
              <Zap size={14} className="fill-current" />
            </button>
            <div className="scale-75 origin-right">
              <NotificationBell clients={clients} navigate={navigate} />
            </div>
            <button onClick={toggleTheme} aria-label="Cambiar tema" className="w-8 h-8 flex items-center justify-center rounded-full bg-white/10 dark:bg-slate-800/40 border border-slate-200 dark:border-white/10 text-sky-600 dark:text-yellow-400 shadow-lg hover:scale-110 active:scale-95 transition-transform">
              {theme === 'dark' ? <Sun size={14} fill="currentColor" /> : <Moon size={14} fill="currentColor" />}
            </button>
          </div>
        </header>
        <MobileDrawer
          isOpen={isMobileDrawerOpen}
          onClose={() => setIsMobileDrawerOpen(false)}
          navItems={navItems}
          activeScreen={activeScreen}
          onNavigate={(s) => {
            // «Más herramientas» sólo despliega el menú: el cajón sigue abierto.
            if (s !== 'mas_herramientas') setIsMobileDrawerOpen(false);
            navigate(s as Screen);
          }}
        />
        <div className={`flex-1 flex flex-col min-w-0 relative z-10 transition-all duration-500 ${(isSidebarCollapsed || !!clientToView) ? 'md:pl-[84px]' : 'md:pl-[280px]'}`}>
          <header className="panel-barra hidden md:flex items-center justify-between p-5 px-10 bg-white/90 dark:bg-[#051424]/90 backdrop-blur-2xl border-b border-slate-200/80 dark:border-white/10 relative z-30 transition-all duration-500 no-print">
            <div className="flex items-center gap-3">
              <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white capitalize font-display">
                {activeScreen === 'home' ? 'Centro de Control' : (navItems.find(i => i.screen === activeScreen)?.label ?? activeScreen.replace('_', ' '))}
              </h1>
              <button
                onClick={handleToggleDefaultStartScreen}
                className={`p-1.5 px-2.5 rounded-xl border transition-all text-xs flex items-center gap-1.5 font-mono cursor-pointer ${
                  defaultStartScreen === activeScreen
                    ? 'bg-amber-500/15 text-amber-500 border-amber-500/30 font-bold shadow-sm'
                    : 'bg-slate-100 dark:bg-white/5 text-slate-400 hover:text-slate-200 border-transparent hover:border-slate-200 dark:hover:border-white/10'
                }`}
                title={defaultStartScreen === activeScreen ? 'Pantalla de inicio predeterminada actual' : 'Fijar esta pantalla como inicio automático'}
              >
                <Pin size={12} className={defaultStartScreen === activeScreen ? 'fill-amber-500 text-amber-500 rotate-45' : ''} />
                <span className="hidden lg:inline text-[10px]">
                  {defaultStartScreen === activeScreen ? 'Inicio Activo' : 'Fijar Inicio'}
                </span>
              </button>
            </div>

            {/* Universal Search Bar (Stitch High-Tech Glass) */}
            <div className="relative w-80 group max-w-md no-print">
                <div className="absolute inset-y-0 left-4 flex items-center pointer-events-none z-10">
                    <Search className="text-slate-400 group-focus-within:text-[#00A896] transition-colors" size={15} />
                </div>
                <input 
                    type="text"
                    placeholder="Buscar por RUC o cliente..."
                    value={globalSearchQuery}
                    onChange={(e) => {
                        setGlobalSearchQuery(e.target.value);
                        setIsGlobalDropdownOpen(true);
                    }}
                    onFocus={() => setIsGlobalDropdownOpen(true)}
            onKeyDown={(e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (globalSearchQuery.trim() && globalSearchResults.length) handleSelectClient(globalSearchResults[0]);
                    return;
                }
                if (e.key === 'Escape') { setIsGlobalDropdownOpen(false); return; }
            }}
                    className="w-full pl-10 pr-10 py-2.5 bg-slate-100 dark:bg-black/40 border border-slate-200/80 dark:border-white/10 rounded-2xl text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:ring-2 focus:ring-[#00A896]/20 focus:border-[#00A896] transition-all font-mono tracking-wider"
                />
            {globalSearchQuery ? (
                <button 
                    onClick={() => {
                        setGlobalSearchQuery('');
                        setIsGlobalDropdownOpen(false);
                    }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1 hover:bg-slate-200 dark:hover:bg-white/10 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-all z-10"
                >
                    <X size={12} />
                </button>
            ) : (
                <kbd 
                    onClick={() => {
                        setIsGlobalDropdownOpen(false);
                        setIsCommandPaletteOpen(true);
                    }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 hidden sm:inline-flex items-center gap-0.5 px-1.5 py-0.5 bg-slate-200 dark:bg-white/10 text-slate-500 dark:text-slate-400 rounded text-[9px] font-mono leading-none border border-slate-300 dark:border-white/5 shadow-sm select-none cursor-pointer z-10 hover:bg-slate-300 dark:hover:bg-white/20 transition-all"
                    title="Atajo de Teclado"
                >
                    Ctrl+K
                </kbd>
            )}

            {/* Floating Results Dropdown */}
            {isGlobalDropdownOpen && (
                <div 
                    ref={globalSearchRef}
                    className="absolute top-full left-0 right-0 mt-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 rounded-2xl shadow-2xl overflow-hidden z-[400] max-h-[26rem] overflow-y-auto no-scrollbar animate-in fade-in slide-in-from-top-2 duration-300"
                >
                    {globalSearchQuery ? (
                        globalSearchResults.length > 0 ? (
                            <div className="p-2 space-y-1">
                                {globalSearchResults.map((c) => (
                                    <button
                                        key={c.id}
                                        onClick={() => handleSelectClient(c)}
                                        className="w-full text-left px-4 py-3 rounded-xl hover:bg-slate-50 dark:hover:bg-white/5 transition-all flex items-center justify-between group/item"
                                    >
                                        <div className="flex flex-col min-w-0 pr-2">
                                            <div className="flex items-center gap-1.5 min-w-0">
                                                <span className="text-xs font-black text-slate-800 dark:text-slate-200 uppercase tracking-wide group-hover/item:text-primary transition-colors truncate">
                                                    {highlightText(c.name, globalSearchQuery)}
                                                </span>
                                                {(c.taxProfile?.alias || c.tradeName) && (
                                                    <span className="text-[9px] font-bold font-display text-[#00A896] bg-[#00A896]/10 border border-[#00A896]/20 px-1.5 py-0.5 rounded truncate shrink-0" title={`Alias: ${c.taxProfile?.alias || c.tradeName}`}>
                                                        "{c.taxProfile?.alias || c.tradeName}"
                                                    </span>
                                                )}
                                            </div>
                                            <span className="text-[10px] font-mono font-bold text-slate-400 mt-1">
                                                RUC: {highlightText(c.ruc, globalSearchQuery)}
                                            </span>
                                        </div>
                                        <div className="flex items-center gap-2 shrink-0">
                                            <span
                                                role="button"
                                                tabIndex={0}
                                                onClick={(e) => handleCopyRucHeader(e, c.ruc)}
                                                className={`px-2 py-0.5 rounded-lg text-[10px] font-mono font-bold transition-all border flex items-center gap-1 cursor-pointer z-10 ${
                                                    copiedRucHeader === c.ruc
                                                        ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40 shadow-sm'
                                                        : 'bg-slate-200/80 dark:bg-white/5 hover:bg-[#00A896]/20 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border-slate-300/80 dark:border-white/10'
                                                }`}
                                                title={`Copiar RUC: ${c.ruc}`}
                                            >
                                                {copiedRucHeader === c.ruc ? (
                                                    <>
                                                        <Check size={11} className="text-emerald-400" />
                                                        <span>¡COPIADO!</span>
                                                    </>
                                                ) : (
                                                    <>
                                                        <Copy size={11} className="text-[#00A896]" />
                                                        <span>COPIAR</span>
                                                    </>
                                                )}
                                            </span>
                                            <span
                                                role="button"
                                                tabIndex={0}
                                                data-entrar-sri
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    if (entrarAlSriSinDeclarar(c)) {
                                                        setIsGlobalDropdownOpen(false); setGlobalSearchQuery('');
                                                    }
                                                }}
                                                className="px-2 py-0.5 rounded-lg text-[10px] font-mono font-bold border flex items-center gap-1 cursor-pointer bg-[#00A896]/10 text-[#00A896] border-[#00A896]/30 hover:bg-[#00A896]/20"
                                                title="Entrar al SRI con este cliente (solo perfil)"
                                            >
                                                <ExternalLink size={11} />
                                                <span>ENTRAR</span>
                                            </span>
                                            <ArrowRight size={12} className="text-slate-400 group-hover/item:text-primary group-hover/item:translate-x-1 transition-all" />
                                        </div>
                                    </button>
                                ))}
                            </div>
                        ) : (
                            <div className="px-5 py-6 text-center text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest">
                                Sin Resultados
                            </div>
                        )
                    ) : (
                        <div className="flex flex-col divide-y divide-slate-200 dark:divide-white/5 bg-slate-50/50 dark:bg-slate-900/50">
                            {recentClients.length > 0 && (
                                <div className="p-4 space-y-2">
                                    <span className="text-[9px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-[0.2em] mb-1.5 block">Búsquedas Recientes</span>
                                    <div className="grid grid-cols-1 gap-1">
                                        {recentClients.map((c) => (
                                            <button
                                                key={c.id}
                                                onClick={() => handleSelectClient(c)}
                                                className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-white/5 transition-all flex items-center justify-between group/recent text-xs"
                                            >
                                                <div className="flex flex-col min-w-0 pr-2">
                                                    <div className="flex items-center gap-1.5 min-w-0">
                                                        <span className="font-bold text-slate-700 dark:text-slate-300 group-hover/recent:text-primary transition-all uppercase truncate max-w-[220px]">
                                                            {c.name}
                                                        </span>
                                                        {(c.taxProfile?.alias || c.tradeName) && (
                                                            <span className="text-[9px] font-bold font-display text-[#00A896] bg-[#00A896]/10 border border-[#00A896]/20 px-1.5 py-0.5 rounded truncate shrink-0" title={`Alias: ${c.taxProfile?.alias || c.tradeName}`}>
                                                                "{c.taxProfile?.alias || c.tradeName}"
                                                            </span>
                                                        )}
                                                    </div>
                                                    <span className="text-[9px] font-mono text-slate-400 mt-0.5">RUC: {c.ruc}</span>
                                                </div>
                                                <div className="flex items-center gap-2 shrink-0">
                                                    <span
                                                        role="button"
                                                        tabIndex={0}
                                                        onClick={(e) => handleCopyRucHeader(e, c.ruc)}
                                                        className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold transition-all border flex items-center gap-1 cursor-pointer z-10 ${
                                                            copiedRucHeader === c.ruc
                                                                ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40'
                                                                : 'bg-slate-200/80 dark:bg-white/5 hover:bg-[#00A896]/20 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border-slate-300/80 dark:border-white/10'
                                                        }`}
                                                        title={`Copiar RUC: ${c.ruc}`}
                                                    >
                                                        {copiedRucHeader === c.ruc ? (
                                                            <>
                                                                <Check size={10} className="text-emerald-400" />
                                                                <span>COPIADO</span>
                                                            </>
                                                        ) : (
                                                            <>
                                                                <Copy size={10} className="text-[#00A896]" />
                                                                <span>COPIAR</span>
                                                            </>
                                                        )}
                                                    </span>
                                                    <ArrowRight size={10} className="text-slate-400 group-hover/recent:text-primary group-hover/recent:translate-x-1 transition-all" />
                                                </div>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                            <div className="p-4 space-y-3">
                                <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-white/5">
                                    <span className="text-[9px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-[0.2em]">Guía de Búsqueda Rápida</span>
                                    <button 
                                        onClick={() => {
                                            setGlobalSearchQuery('r:');
                                            setIsGlobalDropdownOpen(true);
                                        }}
                                        className="text-[9px] font-mono text-primary font-bold hover:underline"
                                    >
                                        Probar tags
                                    </button>
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                    {[
                                        { tag: 'r: rimpe', desc: 'Régimen RIMPE' },
                                        { tag: 'v: vencido', desc: 'Vencidos / Deuda' },
                                        { tag: 'd: 9', desc: '9no Dígito del RUC' },
                                        { tag: 'Ctrl + K', desc: 'Comandos Pro', isKbd: true }
                                    ].map((item, idx) => (
                                        <button
                                            key={idx}
                                            onClick={() => {
                                                if (item.isKbd) {
                                                    setIsGlobalDropdownOpen(false);
                                                    setIsCommandPaletteOpen(true);
                                                } else {
                                                    setGlobalSearchQuery(item.tag);
                                                }
                                            }}
                                            className="flex items-center justify-between p-2 rounded-xl bg-white dark:bg-white/5 border border-slate-200/60 dark:border-white/5 hover:border-primary/40 transition-all text-left group/guide"
                                        >
                                            <span className="text-[10px] font-semibold text-slate-600 dark:text-slate-400 truncate mr-1">
                                                {item.desc}
                                            </span>
                                            <span className={`px-2 py-0.5 rounded text-[10px] font-mono border transition-all ${
                                                item.isKbd 
                                                    ? 'bg-slate-200 dark:bg-white/10 text-slate-500 dark:text-slate-400 border-slate-300 dark:border-white/5' 
                                                    : 'bg-primary/10 text-primary border-primary/20 group-hover/guide:bg-primary group-hover/guide:text-white'
                                            }`}>
                                                {item.tag}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            )}
            </div>

            <div className="flex items-center space-x-4">
              <button
                onClick={() => setIsGlobalNewClientOpen(true)}
                className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-gradient-to-r from-[#00A896] to-emerald-600 hover:from-[#00A896]/90 hover:to-emerald-500 text-white font-premium font-bold text-xs uppercase tracking-wider shadow-lg shadow-emerald-500/20 hover:shadow-emerald-500/30 active:scale-95 transition-all cursor-pointer group"
                title="Crear o dar de alta un nuevo cliente (Atajo global)"
              >
                <UserPlus size={15} className="group-hover:rotate-12 transition-transform" />
                <span className="hidden sm:inline">Nuevo Cliente</span>
              </button>

              {topScreens.length > 0 && (
                <div className="hidden xl:flex items-center gap-1 bg-slate-100 dark:bg-white/5 p-1 rounded-2xl border border-slate-200/60 dark:border-white/5">
                  <span className="text-[9px] font-mono font-bold text-slate-400 px-2 uppercase tracking-wider">Top:</span>
                  {topScreens.map(s => {
                    const item = navItems.find(i => i.screen === s.screen);
                    if (!item) return null;
                    const Icon = item.icon;
                    return (
                      <button
                        key={s.screen}
                        onClick={() => navigate(s.screen)}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-xl text-[10px] font-bold text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-white/10 transition-all cursor-pointer"
                        title={`Usado ${s.count} veces`}
                      >
                        <Icon size={12} className="text-[#00A896]" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              <NotificationBell clients={clients} navigate={navigate} />

              <div className="flex items-center bg-white/40 dark:bg-slate-800/40 p-1.5 rounded-2xl border border-white/20 dark:border-white/10 shadow-lg group">
                <button
                  onClick={toggleTheme}
                  className={`p-2.5 rounded-xl transition-all duration-500 ${theme === 'dark' ? 'bg-slate-700 text-yellow-400' : 'bg-white text-sky-600 shadow-xl'}`}
                >
                  {theme === 'dark' ? <Sun size={20} fill="currentColor" /> : <Moon size={20} fill="currentColor" />}
                </button>
              </div>

              <div className="h-8 w-[1px] bg-white/10 mx-2"></div>

              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-sky-600 to-emerald-500 p-0.5 shadow-lg">
                  <div className="w-full h-full rounded-[9px] bg-slate-900 flex items-center justify-center overflow-hidden">
                    <Logo className="w-5 h-5 text-white" />
                  </div>
                </div>
              </div>
            </div>
          </header>

          <main className="flex-grow px-4 pt-20 pb-[calc(7.5rem+env(safe-area-inset-bottom))] sm:pt-6 sm:p-6 sm:px-10 sm:pb-32 overflow-y-auto w-full relative no-scrollbar">
            <ErrorBoundary>
              <div
                key={activeScreen}
                className="max-w-[1600px] mx-auto animate-in fade-in slide-in-from-bottom-5 duration-700"
                onPointerMove={(e) => {
                  if (e.pointerType !== 'mouse') return;
                  const card = (e.target as HTMLElement).closest<HTMLElement>('.panel-tarjeta, .panel-tarjeta-plana');
                  if (!card) return;
                  const r = card.getBoundingClientRect();
                  card.style.setProperty('--cx', `${e.clientX - r.left}px`);
                  card.style.setProperty('--cy', `${e.clientY - r.top}px`);
                }}
              >
                {/* 24-nov-2026: si no llegó ningún cliente, se dice y se ofrece reintentar
                    (antes se mostraban clientes de EJEMPLO como si fueran reales). */}
                {sinClientesDeLaNube && clients.length === 0 && (
                  <div role="alert" className="mx-4 sm:mx-6 mt-4 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-300 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 px-4 py-3 text-[14px] text-amber-900 dark:text-amber-100">
                    <span className="flex-1 min-w-[200px]"><b>No pude traer tus clientes de la nube.</b> Puede ser la conexión. Tus datos no se tocaron.</span>
                    <button
                      type="button"
                      onClick={() => { useAppStore.setState({ sinClientesDeLaNube: false }); loadFromDB(); }}
                      className="rounded-xl bg-amber-500 hover:bg-amber-600 px-4 py-2 text-[13px] font-bold text-white transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                    >Reintentar</button>
                  </div>
                )}
                <Suspense fallback={<ScreenLoader />}>
                  {renderScreen()}
                </Suspense>
              </div>
            </ErrorBoundary>
            {!clientToView && (
              <div className="no-print">
                <MobileNavBar
                  navItems={navItems}
                  activeScreen={activeScreen}
                  onOpenMenu={() => setIsMobileDrawerOpen(true)}
                  onNavigate={(s) => {
                    if (s === 'landing' as any) setAppState('landing');
                    else navigate(s as Screen);
                  }}
                />
              </div>
            )}
          </main>
        </div>
        <Modal isOpen={showLogoutConfirm} onClose={() => setShowLogoutConfirm(false)} title="Cerrar Sesión">
          <div className="text-center p-4">
            <h4 className="text-lg font-bold mb-6">¿Desea salir del panel?</h4>
            <div className="flex space-x-3">
              <button onClick={() => setShowLogoutConfirm(false)} className="flex-1 px-4 py-2 bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg">Cancelar</button>
              <button onClick={() => toggleTheme()} className="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-sky-500 transition-all border border-slate-200 dark:border-slate-700 shadow-sm">
                {theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
              </button>
              <button onClick={handleLogoutConfirm} className="flex-1 px-4 py-2 bg-red-600 text-white rounded-lg font-bold">Sí, Salir</button>
            </div>
          </div>
        </Modal>
        <Suspense fallback={null}>
          <GlobalNewClientModal
            isOpen={isGlobalNewClientOpen}
            onClose={() => setIsGlobalNewClientOpen(false)}
            onClientCreated={(client) => {
              navigate('clients', { clientIdToView: client.id });
            }}
          />
          <GlobalUploadModal
            isOpen={isUploadModalOpen}
            onClose={() => setIsUploadModalOpen(false)}
          />
          <SalesComboModal
            isOpen={isSalesModalOpen}
            onClose={() => setIsSalesModalOpen(false)}
            onEmitSriInvoice={(client, description, amount) => {
              setIsSalesModalOpen(false);
              setSriInvoiceClientId(client.id);
              setSriInvoiceDescription(description);
              setSriInvoiceAmount(amount);
              navigate('sri_facturacion');
            }}
          />
          <CommandPalette 
            isOpen={isCommandPaletteOpen}
            onClose={() => setIsCommandPaletteOpen(false)}
            clients={clients}
            onNavigate={(screen) => navigate(screen as Screen)}
            onAction={handleCommandAction}
          />
          <SuggestionBox />
        </Suspense>
      </div>
    </ToastProvider>
  );
};

export default App;
