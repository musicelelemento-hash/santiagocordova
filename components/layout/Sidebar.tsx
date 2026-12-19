import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import InstallAppButton from './InstallAppButton';
import { LogOut, RefreshCw, Check, Cloud, WifiOff, AlertCircle, Zap, ArrowRightLeft, ChevronLeft, ChevronRight, Search, X, UserPlus } from 'lucide-react';
import { Screen, Theme } from '../../types';
import { SystemPulse } from './SystemPulse';

interface NavItem {
    screen: Screen;
    icon: React.ElementType;
    label: string;
    count?: number;
    onHover?: () => void;
    onClick?: () => void;
    isSubItem?: boolean;   // renders indented under group parent
    groupLabel?: string;   // shows a non-clickable parent header before this item
    subLabel?: string;     // legacy mini-label
}

interface SidebarProps {
    onNavigate: (screen: Screen) => void;
    activeScreen: Screen;
    navItems: NavItem[];
    onQuickManagement: () => void;
    onNewClient?: () => void;
    onLogout: () => void;
    cloudStatus: 'idle' | 'loading' | 'saving' | 'saved' | 'error' | 'offline';
    /** Motivo real del último fallo de guardado en la nube (se muestra como tooltip). */
    cloudErrorMessage?: string;
    onManualSave?: () => void;
    userName?: string;
    role?: string;
    sessionCode?: string;
    theme?: Theme;
    isCollapsed?: boolean;
    onToggleCollapse?: () => void;
}

// Groupings for nav items following Stitch Nueva Luz 3.0 Architecture
// 22-nov-2026: «Lo esencial» arriba. Con el menú simple (por defecto) sólo se ve
// ese grupo; «Más herramientas» muestra el resto (App.tsx → MENU_ESENCIAL).
export const NAV_GROUPS: { label: string; screens: string[] }[] = [
    { label: 'Lo esencial', screens: ['hoy', 'bucle', 'declaraciones', 'clients', 'cobranza', 'whatsapp', 'notificaciones', 'tasks', 'firmas', 'mas_herramientas'] },
    { label: 'Facturación SC (interna)', screens: ['sri_facturacion', 'caja_chica'] },
    { label: 'Ventas & Servicios', screens: ['facturadores', 'cotizaciones'] },
    { label: 'Operaciones Tributarias', screens: ['devoluciones_iva', 'home'] },
    { label: 'Clientes nuevos', screens: ['crm_pipeline', 'web_orders'] },
    { label: 'Sistema & Auditoría', screens: ['reports', 'migracion_zifact', 'audit_log', 'settings', 'services'] },
];

/** Descripción corta para el tooltip: desambigua módulos de nombre parecido. */
const NAV_TITLES: Record<string, string> = {
    hoy: 'Resumen del día y prioridades',
    bucle: 'Ciclo mensual de declaraciones (y semestrales)',
    declaraciones: 'Matriz de obligaciones y avance del período',
    clients: 'Directorio y expedientes de clientes',
    cobranza: 'Honorarios, deudas, pagos y facturación',
    whatsapp: 'Envíos de PDFs, pagos y conversaciones',
    notificaciones: 'Bandeja de avisos y teléfonos pendientes',
    tasks: 'Tareas y agenda',
    firmas: 'Bóveda de firmas electrónicas .p12 de clientes',
    sri_facturacion: 'Uso interno: emitir los comprobantes de SC Tributario',
    caja_chica: 'Punto de venta y caja chica',
    facturadores: 'Ventas: facturadores electrónicos, firmas y llenado de facturas',
    cotizaciones: 'Cotizaciones de venta',
    home: 'Panel avanzado con métricas y análisis',
    crm_pipeline: 'Embudo de clientes nuevos',
    devoluciones_iva: 'Devolución de IVA: tercera edad y personas con discapacidad',
    web_orders: 'Tienda web y órdenes',
    reports: 'Reportes y analítica',
    audit_log: 'Registro de auditoría',
    settings: 'Configuración del sistema',
    services: 'Catálogo de servicios',
};

export const Sidebar: React.FC<SidebarProps> = ({
    onNavigate,
    activeScreen,
    navItems,
    onQuickManagement,
    onNewClient,
    onLogout,
    cloudStatus,
    cloudErrorMessage,
    onManualSave,
    userName,
    role,
    sessionCode,
    theme = 'dark',
    isCollapsed = false,
    onToggleCollapse
}) => {

    // Indicador deslizante del ítem activo: se mide el botón activo y se mueve con translate.
    const navRef = useRef<HTMLElement>(null);
    const [indicador, setIndicador] = useState<{ y: number; ok: boolean }>({ y: 0, ok: false });
    useLayoutEffect(() => {
        const nav = navRef.current;
        const el = nav?.querySelector<HTMLElement>('[aria-current="page"]');
        if (!nav || !el || el.dataset.firmas === '1') {
            setIndicador(prev => (prev.ok ? { ...prev, ok: false } : prev));
            return;
        }
        const y = el.offsetTop + (el.offsetHeight - 20) / 2;
        setIndicador(prev => (prev.ok && prev.y === y ? prev : { y, ok: true }));
    }, [activeScreen, isCollapsed, navItems.length]);

    const getCloudStatusIcon = () => {
        switch (cloudStatus) {
            case 'loading': case 'saving': return <RefreshCw size={14} className="animate-spin text-[#00A896]" />;
            case 'saved': return <Check size={14} className="text-[#00A896]" />;
            case 'error': return <AlertCircle size={14} className="text-rose-500" />;
            case 'offline': return <WifiOff size={14} className="text-slate-500" />;
            default: return <Cloud size={14} className="text-slate-400" />;
        }
    };

    const migracionZifactItem = navItems.find(i => i.screen === 'migracion_zifact' as any);

    // Filter out special items and group the rest
    const filteredItems = navItems.filter(i =>
        (i.screen as any) !== 'add_client' &&
        (i.screen as any) !== 'migracion_zifact' &&
        (i.screen as any) !== 'landing'
    );

    // Build grouped nav: group by NAV_GROUPS, ungrouped items go at end
    const groupedNav: { label: string; items: NavItem[] }[] = [];
    const usedScreens = new Set<string>();

    for (const group of NAV_GROUPS) {
        const items = group.screens
            .map(s => filteredItems.find(i => i.screen === s))
            .filter(Boolean) as NavItem[];
        if (items.length > 0) {
            groupedNav.push({ label: group.label, items });
            items.forEach(i => usedScreens.add(i.screen));
        }
    }

    // Any remaining items not in groups
    const remaining = filteredItems.filter(i => !usedScreens.has(i.screen));
    if (remaining.length > 0) {
        groupedNav.push({ label: 'Módulos', items: remaining });
    }

    // Buscador del menú (25+ módulos: escribir es más rápido que bajar).
    const [busqueda, setBusqueda] = useState('');
    const normalizar = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const q = normalizar(busqueda.trim());
    const gruposVisibles = useMemo(() => {
        if (!q) return groupedNav;
        return groupedNav
            .map(g => ({
                ...g,
                items: g.items.filter(i => normalizar(`${i.label} ${i.screen}`).includes(q)),
            }))
            .filter(g => g.items.length > 0);
    }, [groupedNav, q]);

    // Posición de cada ítem para la entrada escalonada.
    const ordenItems = new Map<string, number>();
    groupedNav.forEach(g => g.items.forEach(i => ordenItems.set(i.screen, ordenItems.size)));

    const renderNavButton = ({ screen, icon: Icon, label, count, isSubItem, groupLabel }: NavItem) => {
        const isActive = activeScreen === screen;
        const isDark = theme === 'dark';
        const isFirmas = screen === 'firmas';

        return (
            <React.Fragment key={screen}>
                {groupLabel && !isCollapsed && (
                    <div className="flex items-center gap-2 px-3 pt-3 pb-1">
                        <span className={`text-[9px] font-bold uppercase tracking-[0.25em] font-mono ${
                            isDark ? 'text-[#00A896]' : 'text-teal-700'
                        }`}>
                            {groupLabel}
                        </span>
                        <div className={`flex-1 h-px ${isDark ? 'bg-[#00A896]/20' : 'bg-teal-500/20'}`} />
                    </div>
                )}
                <button
                    onClick={() => onNavigate(screen)}
                    title={NAV_TITLES[screen] || (isCollapsed ? label : undefined)}
                    aria-current={isActive ? 'page' : undefined}
                    data-firmas={isFirmas ? '1' : undefined}
                    style={{ ['--i' as any]: Math.min(ordenItems.get(screen) ?? 0, 24) }}
                    className={`
                        menu-entra group relative flex items-center rounded-2xl transition-[background-color,border-color,color,box-shadow] duration-300
                        ${isCollapsed ? 'w-10 h-10 justify-center p-0' : 'px-3.5 py-2.5 gap-3 w-full'}
                        ${isSubItem && !isCollapsed ? 'ml-3 w-[calc(100%-0.75rem)] border-l border-[#00A896]/30 rounded-l-none pl-3' : ''}
                        ${isActive
                            ? isDark
                                ? 'bg-[#00A896]/12 text-white border border-[#00A896]/30 font-semibold'
                                : 'bg-slate-900 text-white border border-slate-800 shadow-md font-semibold'
                            : isDark
                                ? 'text-slate-400 hover:bg-white/5 hover:text-slate-100 border border-transparent'
                                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950 border border-transparent'
                        }
                    `}
                >
                    {/* Left Active Glow Indicator */}
                    {isActive && !isCollapsed && isFirmas && (
                        <div className={`
                            absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full
                            ${isFirmas
                                ? 'bg-gradient-to-b from-amber-400 to-[#C9A96E] shadow-[2px_0_10px_rgba(201,169,110,0.6)]'
                                : 'bg-gradient-to-b from-[#00A896] to-[#2B6AFF] shadow-[2px_0_10px_rgba(0,168,150,0.6)]'
                            }
                        `} />
                    )}

                    {/* Icon with Dynamic State Glow */}
                    <Icon
                        size={17}
                        className={`transition-[transform,color] duration-300 flex-shrink-0 ${
                            isActive 
                                ? isDark ? 'text-[#00A896] scale-110' : 'text-white scale-110' 
                                : 'group-hover:scale-110 group-hover:translate-x-0.5 group-hover:text-[#00A896]'
                        }`}
                        strokeWidth={isActive ? 2.5 : 2}
                    />

                    {/* Label */}
                    <span className={`
                        text-[12px] font-medium tracking-wide flex-1 text-left transition-all duration-300 font-sans truncate
                        ${isCollapsed ? 'opacity-0 w-0 h-0 overflow-hidden' : ''}
                    `}>
                        {label}
                    </span>

                    {/* Count badge */}
                    {count !== undefined && count > 0 && (
                        isCollapsed ? (
                            <span className="absolute top-1.5 right-1.5 w-2 h-2 bg-rose-500 rounded-full border border-slate-900 animate-pulse shadow-[0_0_8px_rgba(244,63,94,0.6)]" />
                        ) : (
                            <span className={`
                                px-2 py-0.5 rounded-full text-[9px] font-mono font-bold border transition-colors duration-300
                                ${isActive
                                    ? isDark ? 'bg-[#00A896]/20 text-[#00A896] border-[#00A896]/40' : 'bg-white text-slate-900 border-slate-200'
                                    : isDark ? 'bg-white/5 text-slate-400 border-white/10' : 'bg-slate-100 text-slate-600 border-slate-200'
                                }
                            `}>
                                {count}
                            </span>
                        )
                    )}

                    {/* Firmas neon dot */}
                    {isFirmas && !isCollapsed && (
                        <span
                            className="w-1.5 h-1.5 rounded-full bg-[#C9A96E] shrink-0 animate-pulse"
                            style={{ boxShadow: '0 0 8px rgba(201,169,110,0.9)' }}
                        />
                    )}

                    {/* Collapsed active dot */}
                    {isActive && isCollapsed && (
                        <div className="absolute bottom-1 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-[#00A896] shadow-[0_0_8px_rgba(0,168,150,0.9)]" />
                    )}
                </button>
            </React.Fragment>
        );
    };

    return (
        <aside className={`
            hidden md:flex flex-col h-screen fixed left-0 top-0 z-50 border-r
            transition-all duration-500 overflow-visible no-print
            ${isCollapsed ? 'w-[84px]' : 'w-[264px]'}
            ${theme === 'dark'
                ? 'bg-[#051424]/95 border-white/10 shadow-2xl backdrop-blur-2xl'
                : 'bg-white/95 border-slate-200 shadow-xl backdrop-blur-md'
            }
        `}>
            {/* Collapse Toggle Button */}
            {onToggleCollapse && (
                <button
                    onClick={onToggleCollapse}
                    className={`
                        absolute right-[-14px] top-8 z-[60] w-7 h-7 flex items-center justify-center
                        rounded-full border transition-all duration-300 shadow-lg hover:scale-110 active:scale-95
                        ${theme === 'dark'
                            ? 'bg-[#0b1326] border-white/15 text-slate-300 hover:text-white hover:border-[#00A896]/50'
                            : 'bg-white border-slate-300 text-slate-600 hover:text-slate-900'
                        }
                    `}
                    title={isCollapsed ? "Expandir Menú" : "Colapsar Menú"}
                >
                    {isCollapsed ? (
                        <ChevronRight size={13} strokeWidth={2.5} />
                    ) : (
                        <ChevronLeft size={13} strokeWidth={2.5} />
                    )}
                </button>
            )}

            {/* System Pulse Header */}
            <div className={`border-b transition-colors duration-500 ${
                theme === 'dark' ? 'border-white/10 bg-[#0b1326]/60' : 'border-slate-100 bg-slate-50/70'
            }`}>
                <SystemPulse
                    userName={userName}
                    role={role}
                    sessionCode={sessionCode}
                    theme={theme}
                    isCollapsed={isCollapsed}
                />
            </div>

            {/* Navigation Section */}
            <nav ref={navRef} className={`relative flex-1 overflow-y-auto py-4 no-scrollbar ${isCollapsed ? 'px-2.5 flex flex-col items-center gap-1' : 'px-3'}`}>

                {/* Píldora esmeralda que se desliza hasta el ítem activo (sólo transform/opacity) */}
                <span
                    aria-hidden="true"
                    className="menu-indicador pointer-events-none absolute left-0 top-0 w-[3px] h-5 rounded-r-full bg-[#04B17B] shadow-[2px_0_10px_rgba(4,177,123,0.6)]"
                    style={{ transform: `translateY(${indicador.y}px)`, opacity: indicador.ok ? 1 : 0 }}
                />

                {!isCollapsed && (
                    <div className="relative mb-2 px-0.5">
                        <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                        <input
                            value={busqueda}
                            onChange={(e) => setBusqueda(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Escape') setBusqueda('');
                            }}
                            placeholder="Buscar menú…"
                            aria-label="Buscar en el menú"
                            className={`w-full rounded-xl border py-2 pl-8 pr-8 text-[11px] outline-none transition-colors ${
                                theme === 'dark'
                                    ? 'border-white/10 bg-black/25 text-slate-100 placeholder:text-slate-600 focus:border-[#00A896]/40'
                                    : 'border-slate-200 bg-white text-slate-900 placeholder:text-slate-400 focus:border-teal-500/50'
                            }`}
                        />
                        {busqueda && (
                            <button
                                onClick={() => setBusqueda('')}
                                aria-label="Limpiar búsqueda"
                                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 hover:text-slate-200"
                            >
                                <X size={12} />
                            </button>
                        )}
                    </div>
                )}

                {q && gruposVisibles.length === 0 && (
                    <p className={`px-3 py-6 text-center text-[10px] ${theme === 'dark' ? 'text-slate-500' : 'text-slate-400'}`}>
                        Sin módulos para “{busqueda}”.
                    </p>
                )}

                {gruposVisibles.map((group, gIdx) => (
                    <div key={group.label} className={`${gIdx > 0 ? 'mt-4' : ''}`}>
                        {/* Group label — hidden in collapsed mode */}
                        {!isCollapsed && (
                            <div className={`flex items-center gap-2 px-2 mb-2 ${gIdx > 0 ? 'mt-4' : ''}`}>
                                <span className={`text-[9px] font-bold uppercase tracking-[0.25em] font-mono ${
                                    theme === 'dark' ? 'text-slate-500' : 'text-slate-400'
                                }`}>
                                    {group.label}
                                </span>
                                <div className={`flex-1 h-px ${theme === 'dark' ? 'bg-white/5' : 'bg-slate-200'}`} />
                            </div>
                        )}

                        {/* Group separator in collapsed mode */}
                        {isCollapsed && gIdx > 0 && (
                            <div className={`w-6 h-px mx-auto my-2 ${theme === 'dark' ? 'bg-white/10' : 'bg-slate-200'}`} />
                        )}

                        <div className={`flex flex-col gap-0.5 ${isCollapsed ? 'w-full items-center' : ''}`}>
                            {group.items.map(item => renderNavButton(item))}
                        </div>
                    </div>
                ))}

                {/* Quick Actions Separator */}
                {!isCollapsed && (
                    <div className="mt-5 mb-2 px-2 flex items-center gap-2">
                        <span className={`text-[9px] font-bold uppercase tracking-[0.25em] font-mono ${
                            theme === 'dark' ? 'text-slate-500' : 'text-slate-400'
                        }`}>
                            Acciones rápidas
                        </span>
                        <div className={`flex-1 h-px ${theme === 'dark' ? 'bg-white/5' : 'bg-slate-200'}`} />
                    </div>
                )}
                {isCollapsed && (
                    <div className={`w-6 h-px mx-auto my-2 ${theme === 'dark' ? 'bg-white/10' : 'bg-slate-200'}`} />
                )}

                <div className={`flex flex-col gap-1 ${isCollapsed ? 'w-full items-center' : ''}`}>
                    <button
                        onClick={onQuickManagement}
                        title={isCollapsed ? "Subir documentos" : "Subir documentos de clientes (SRI, comprobantes, firmas)"}
                        className={`
                            group flex items-center rounded-2xl border transition-all duration-300
                            ${isCollapsed ? 'w-10 h-10 justify-center p-0' : 'px-3.5 py-2.5 gap-3'}
                            ${theme === 'dark'
                                ? 'bg-white/5 border-white/10 text-slate-300 hover:text-white hover:bg-white/10 hover:border-[#00A896]/40'
                                : 'bg-slate-50 border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-100 hover:border-slate-300'
                            }
                        `}
                    >
                        <Zap size={15} className="transition-transform group-hover:scale-110 flex-shrink-0 text-[#00A896]" />
                        <span className={`text-[11px] font-semibold tracking-wide transition-all duration-300 font-sans ${isCollapsed ? 'opacity-0 w-0 h-0 overflow-hidden' : ''}`}>
                            Subir documentos
                        </span>
                    </button>

                    {onNewClient && (
                        <button
                            onClick={onNewClient}
                            title={isCollapsed ? "Nuevo cliente" : "Crear expediente de cliente nuevo"}
                            className={`
                                group flex items-center rounded-2xl border transition-all duration-300
                                ${isCollapsed ? 'w-10 h-10 justify-center p-0' : 'px-3.5 py-2.5 gap-3'}
                                ${theme === 'dark'
                                    ? 'bg-white/5 border-white/10 text-slate-300 hover:text-white hover:bg-white/10 hover:border-[#00A896]/40'
                                    : 'bg-slate-50 border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-100 hover:border-slate-300'
                                }
                            `}
                        >
                            <UserPlus size={15} className="transition-transform group-hover:scale-110 flex-shrink-0 text-[#00A896]" />
                            <span className={`text-[11px] font-semibold tracking-wide transition-all duration-300 font-sans ${isCollapsed ? 'opacity-0 w-0 h-0 overflow-hidden' : ''}`}>
                                Nuevo cliente
                            </span>
                        </button>
                    )}

                    {migracionZifactItem?.onClick && (
                        <button
                            onClick={migracionZifactItem.onClick}
                            title={isCollapsed ? "Migrar a Zifact" : undefined}
                            className={`
                                group flex items-center rounded-2xl border transition-all duration-300
                                ${isCollapsed ? 'w-10 h-10 justify-center p-0' : 'px-3.5 py-2.5 gap-3'}
                                ${theme === 'dark'
                                    ? 'bg-white/5 border-white/10 text-[#2B6AFF] hover:text-white hover:bg-[#2B6AFF]/15 hover:border-[#2B6AFF]/40'
                                    : 'bg-slate-50 border-slate-200 text-[#2B6AFF] hover:text-white hover:bg-[#2B6AFF] hover:border-[#2B6AFF]'
                                }
                            `}
                        >
                            <ArrowRightLeft size={15} className="transition-transform group-hover:scale-110 flex-shrink-0" />
                            <span className={`text-[11px] font-semibold tracking-wide transition-all duration-300 font-sans ${isCollapsed ? 'opacity-0 w-0 h-0 overflow-hidden' : ''}`}>
                                Migrar a Zifact
                            </span>
                        </button>
                    )}
                </div>
            </nav>

            {/* Footer: Cloud Sync & Logout */}
            <div className={`p-3 border-t transition-colors duration-500 ${
                theme === 'dark' ? 'bg-[#0b1326]/80 border-white/10' : 'bg-slate-50 border-slate-200'
            }`}>
                <div className={`flex ${isCollapsed ? 'flex-col items-center gap-2' : 'items-center gap-2'}`}>
                    {onManualSave && (
                        <button
                            onClick={onManualSave}
                            title={cloudErrorMessage
                                ? `⚠️ El último guardado NO llegó a la nube\n${cloudErrorMessage}`
                                : 'Sincronizar Manualmente con la Nube'}
                            className={`
                                flex items-center justify-center gap-2 h-9 rounded-xl border transition-all duration-300 group
                                ${isCollapsed ? 'w-10 h-10 flex-none' : 'flex-1'}
                                ${theme === 'dark'
                                    ? 'bg-white/5 border-white/10 text-slate-400 hover:text-[#00A896] hover:bg-[#00A896]/10 hover:border-[#00A896]/30'
                                    : 'bg-white border-slate-200 text-slate-600 hover:text-[#00A896] hover:border-[#00A896]/30'
                                }
                            `}
                        >
                            {getCloudStatusIcon()}
                            <span className={`text-[10px] font-bold uppercase tracking-widest font-mono group-hover:text-[#00A896] transition-all duration-300 ${isCollapsed ? 'opacity-0 w-0 h-0 overflow-hidden' : ''}`}>
                                Sync
                            </span>
                        </button>
                    )}

                    <button
                        onClick={onLogout}
                        className={`
                            w-9 h-9 flex items-center justify-center rounded-xl border transition-all duration-300
                            ${theme === 'dark'
                                ? 'bg-white/5 border-white/10 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 hover:border-rose-500/30'
                                : 'bg-white border-slate-200 text-slate-400 hover:text-rose-600 hover:border-rose-200'
                            }
                        `}
                        title="Cerrar Sesión"
                    >
                        <LogOut size={15} />
                    </button>
                </div>
            </div>
        </aside>
    );
};
