import React, { useMemo, useState, useEffect } from 'react';
import {
    KeyRound, ShieldCheck, ShieldOff, PhoneCall, AlertTriangle,
    CheckCircle2, ArrowRight, Search, FileText, Check, Copy, ExternalLink,
    List, LayoutGrid, UploadCloud, Archive, Eye, EyeOff, UserPlus, Trash2, Laptop, Shield,
    ShoppingBag, Lock, Camera, Globe, RefreshCw, Download, Cloud, Filter, ArrowUpDown, History, BellRing, X
} from 'lucide-react';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import { useAppStore } from '../store/useAppStore';
import { Client, TaxRegime } from '../types';
import { useToast } from '../context/ToastContext';
import { Modal } from '../components/ui/Modal';
import { BulkP12UploaderModal } from '../components/features/BulkP12UploaderModal';
import { FirmaRequisitosCard } from '../components/features/FirmaRequisitosCard';
import { v4 as uuidv4 } from 'uuid';
import { type Screen } from '../types';
import { downloadStoredFile } from '../services/fileService';
import { isValidRuc } from '../utils/p12Reader';
import { rolDeFirma, rolDeRespaldo, compararPorVigencia, diasParaVencer, clienteDelDirectorio } from '../utils/firmasRoles';
import { listarFichas, guardarFicha } from '../services/firmasFicha';
import { revisarAvisosDeFirmas, contarAvisosPendientes, resumenCarteraFirmas } from '../services/firmasAlertas';
import { estadoDeFirma, diasHastaVencer, mensajeRenovacion, etiquetaOrigen } from '../utils/firmasControl';
import { FirmaExpedienteModal } from '../components/features/FirmaExpedienteModal';
import { FirmaFichaModal } from '../components/features/FirmaFichaModal';

interface FirmasScreenProps {
    navigate: (screen: any, options?: any) => void;
}

type FirmasTab = 'vigentes' | 'con-ruc' | 'solo-firma' | 'sin-firma' | 'respaldos-externos';
type ViewMode = 'lineal' | 'tarjetas';
type RoleFilter = 'todos' | 'clientes' | 'externos';
type SortMode = 'vigencia' | 'nombre';

/** 18-dic: origen de la firma (¿la compró a nosotros, ya la tenía, otro lado?). */
type OrigenFirma = 'nosotros' | 'propia' | 'otro' | 'desconocido';

/** Ficha extendida (en la nube) que completa al cliente con lo que `clients` no tiene. */
interface FirmaFichaLocal {
    clave: string;
    origen_firma?: OrigenFirma;
    origen_nota?: string;
    contador_nombre?: string;
    contador_ruc?: string;
    contacto_tel?: string;
    contacto_email?: string;
    requisitos?: Record<string, boolean | undefined>;
    expediente?: { entregado?: boolean; fecha?: string };
    alerta_whatsapp?: boolean;
    alerta_email?: boolean;
    alerta_dias?: number;
    ultimo_aviso?: string | null;
    bitacora?: Array<{ cuando: string; tipo: string; nota?: string }>;
    emisor?: string;
    caducidad?: string | null;
}

interface BackupSignatureItem {
    id: string;
    titular: string;
    ruc: string;
    fileName: string;
    password?: string;
    provider?: string;
    expirationDate?: string;
    category?: string;
    savedAt?: string;
    fileContent?: string;
}

const RESUMEN_COLORES: Record<string, { bg: string; txt: string; border: string }> = {
    emerald: { bg: 'bg-emerald-500/10', txt: 'text-emerald-600 dark:text-emerald-300', border: 'border-emerald-500/25' },
    amber: { bg: 'bg-amber-500/10', txt: 'text-amber-700 dark:text-amber-300', border: 'border-amber-500/25' },
    rose: { bg: 'bg-rose-500/10', txt: 'text-rose-600 dark:text-rose-300', border: 'border-rose-500/25' },
    teal: { bg: 'bg-tertiary/10', txt: 'text-tertiary', border: 'border-tertiary/25' },
    purple: { bg: 'bg-purple-500/10', txt: 'text-purple-600 dark:text-purple-300', border: 'border-purple-500/25' },
    slate: { bg: 'bg-foreground/5', txt: 'text-on-surface-variant', border: 'border-foreground/10' },
    sky: { bg: 'bg-sky-500/10', txt: 'text-sky-600 dark:text-sky-300', border: 'border-sky-500/25' },
};

const ResumenCard: React.FC<{ label: string; valor: number; color: keyof typeof RESUMEN_COLORES; onClick?: () => void }> = ({ label, valor, color, onClick }) => {
    const c = RESUMEN_COLORES[color] || RESUMEN_COLORES.slate;
    return (
        <button
            type="button"
            onClick={onClick}
            className={`flex flex-col items-start gap-0.5 rounded-2xl border ${c.border} ${c.bg} px-4 py-3 text-left transition-all hover:brightness-105 active:scale-[0.98] cursor-pointer`}
        >
            <span className={`text-2xl font-black font-mono leading-none ${c.txt}`}>{valor}</span>
            <span className="text-[9px] font-bold uppercase tracking-wider text-on-surface-variant">{label}</span>
        </button>
    );
};

export const FirmasScreen: React.FC<FirmasScreenProps> = ({ navigate }) => {
    const { clients, addClient, updateClient } = useAppStore();
    const { toast } = useToast();
    const [tab, setTab] = useState<FirmasTab>('vigentes');
    const [viewMode, setViewMode] = useState<ViewMode>('lineal');
    const [searchTerm, setSearchTerm] = useState<string>('');
    const [isBulkModalOpen, setIsBulkModalOpen] = useState<boolean>(false);
    const [whatsAppPrompt, setWhatsAppPrompt] = useState<{ clientName: string; phone: string; message: string } | null>(null);
    const [visiblePasswords, setVisiblePasswords] = useState<{ [id: string]: boolean }>({});
    const [copiedId, setCopiedId] = useState<string | null>(null);
    const [backupSignatures, setBackupSignatures] = useState<BackupSignatureItem[]>([]);
    const [selectedProvider, setSelectedProvider] = useState<string>('all');
    // 18-dic-2026: separar clientes nuestros de externos y ordenar por vigencia.
    const [roleFilter, setRoleFilter] = useState<RoleFilter>('todos');
    const [sortMode, setSortMode] = useState<SortMode>('vigencia');
    /** Firma a la que se le está revisando la checklist de requisitos. */
    const [requisitosDe, setRequisitosDe] = useState<{
        clave: string; nombre: string; ruc?: string; esClienteNuestro: boolean;
    } | null>(null);

    // ── 18-dic: fichas extendidas (contador, origen, alertas, bitácora) ──
    const [fichas, setFichas] = useState<Record<string, FirmaFichaLocal>>({});
    /** Firma cuya ficha se está editando (modal). */
    const [fichaEditando, setFichaEditando] = useState<{
        clave: string; nombre: string; ruc?: string; esClienteNuestro: boolean; origenDefault?: string; caducidad?: string;
    } | null>(null);
    /** Datos del expediente a imprimir. */
    const [expedienteDatos, setExpedienteDatos] = useState<import('../components/features/FirmaExpedienteModal').ExpedienteDatos | null>(null);
    /** (tipos) ExpedienteDatos se importa dinámicamente para no cargar el modal siempre. */
    /** Lista: clientes nuestros que declaran y NO tienen firma activa (o no la tramitamos). */
    const [sinFirmaModo, setSinFirmaModo] = useState<'sin' | 'vencidas'>('sin');
    /** Avisos automáticos pendientes de revisar (fichas con check y cerca de vencer). */
    const [avisosPendientes, setAvisosPendientes] = useState<number>(0);
    const [revisandoAvisos, setRevisandoAvisos] = useState<boolean>(false);
    /** Reporte de la cartera (markdown) para ver/copiar. */
    const [reporteVisible, setReporteVisible] = useState<string | null>(null);
    const { systemSettings } = useAppStore();

    // Estado para incorporación interactiva de firma desde Bóveda de Respaldos
    const [convertingItem, setConvertingItem] = useState<BackupSignatureItem | null>(null);
    const [convertDestination, setConvertDestination] = useState<'system_only' | 'catalogo' | 'declaraciones'>('catalogo');
    const [convertManualRuc, setConvertManualRuc] = useState<string>('');

    // Cargar Bóveda de Respaldos de Clientes Esporádicos / Externos
    useEffect(() => {
        const loadBackups = () => {
            try {
                const stored: BackupSignatureItem[] = JSON.parse(localStorage.getItem('sri_backup_signatures') || '[]');
                // Limpiar automáticamente cualquier firma cuyo RUC pertenezca a un cliente activo del directorio
                // y sanitizar RUCs inválidos (ej: marcas de tiempo capturadas erróneamente)
                const cleaned = stored
                    .map(b => {
                        if (b.ruc && !isValidRuc(b.ruc)) {
                            return { ...b, ruc: '' };
                        }
                        return b;
                    })
                    .filter(b => {
                        if (!b.ruc) return true;
                        return !clients.some(c => !c.isDeleted && c.isActive && c.ruc.trim() === b.ruc.trim());
                    });
                if (cleaned.length !== stored.length || JSON.stringify(cleaned) !== JSON.stringify(stored)) {
                    localStorage.setItem('sri_backup_signatures', JSON.stringify(cleaned));
                }
                setBackupSignatures(cleaned);
            } catch (err) {
                console.error("Error loading backup signatures:", err);
            }
        };
        loadBackups();
    }, [isBulkModalOpen, clients]);

    // 18-dic: traer las fichas extendidas de la nube (contador, origen, alertas, bitácora).
    useEffect(() => {
        let vivo = true;
        listarFichas().then(lista => {
            if (!vivo) return;
            const mapa: Record<string, FirmaFichaLocal> = {};
            lista.forEach(f => { mapa[f.clave] = f as FirmaFichaLocal; });
            setFichas(mapa);
        }).catch(() => { /* sin nube: queda vacío, no rompe la pantalla */ });
        return () => { vivo = false; };
    }, [isBulkModalOpen]);

    // 18-dic: al abrir, contar los avisos automáticos pendientes (no envía todavía).
    useEffect(() => {
        contarAvisosPendientes().then(n => setAvisosPendientes(n)).catch(() => {});
    }, [fichas, isBulkModalOpen]);

    /** Revisa y envía los avisos automáticos configurados (WhatsApp cola + email Resend). */
    const handleRevisarAvisos = async () => {
        setRevisandoAvisos(true);
        try {
            const res = await revisarAvisosDeFirmas({
                resendApiKey: systemSettings?.resendApiKey,
                resendFrom: systemSettings?.resendSenderEmail || 'facturacion@santiagocordova.com',
            });
            const total = res.whatsapp + res.email;
            if (total > 0) {
                toast.success(`Avisos enviados/encolados: ${res.whatsapp} WhatsApp, ${res.email} correo${res.fallidos ? ` (${res.fallidos} falló)` : ''}.`);
            } else if (res.fallidos > 0) {
                toast.error(`No se pudo enviar ${res.fallidos} aviso(s). Revisa la configuración de envío.`);
            } else {
                toast.info('No hay avisos pendientes hoy.');
            }
            setAvisosPendientes(await contarAvisosPendientes());
        } catch {
            toast.error('No se pudieron revisar los avisos.');
        } finally {
            setRevisandoAvisos(false);
        }
    };

    /** Reporte de la cartera (en vez de Excel) — texto markdown para copiar. */
    const handleReporteCartera = () => {
        const entradas = signatureData.withSignature.map(c => {
            const f = fichaDe(c.ruc);
            return {
                titular: c.name,
                ruc: c.ruc,
                caducidad: formatExpiry(c.signatureExpirationDate),
                origen: etiquetaOrigen(f?.origen_firma),
                contador: f?.contador_nombre,
                contacto: f?.contacto_tel || f?.contacto_email,
                estado: estadoDeFirma(c),
            };
        });
        setReporteVisible(resumenCarteraFirmas(entradas));
    };

    const fichaDe = (ruc?: string, backupId?: string): FirmaFichaLocal | undefined => {
        if (backupId && fichas[`bk:${backupId}`]) return fichas[`bk:${backupId}`];
        if (ruc && fichas[`ruc:${ruc.trim()}`]) return fichas[`ruc:${ruc.trim()}`];
        return undefined;
    };

    /** Guarda el parche de ficha (la nube manda; si falla, queda local). */
    const guardarFichaParcial = async (clave: string, parche: Partial<FirmaFichaLocal>) => {
        const actual = fichas[clave] || { clave };
        const nueva = { ...actual, ...parche, clave } as FirmaFichaLocal;
        setFichas(prev => ({ ...prev, [clave]: nueva }));
        const res = await guardarFicha(nueva as any);
        if (!res.enNube) toast.info('Guardado localmente; se subirá a la nube cuando haya conexión.');
    };

    /** Registra un evento en la bitácora de la firma. */
    const registrarEvento = async (clave: string, tipo: string, nota?: string) => {
        const actual = fichas[clave] || { clave };
        const evento = { cuando: new Date().toISOString(), tipo, nota };
        const nueva = { ...actual, clave, bitacora: [...(actual.bitacora || []), evento] } as FirmaFichaLocal;
        setFichas(prev => ({ ...prev, [clave]: nueva }));
        const res = await guardarFicha(nueva as any);
        if (!res.enNube) toast.info('Bitácora guardada localmente; se subirá a la nube cuando haya conexión.');
    };

    /** Checks de alerta automática (WhatsApp / email) por firma. */
    const alternarAlerta = async (clave: string, canal: 'whatsapp' | 'email') => {
        const actual = fichas[clave] || { clave };
        const campo = canal === 'whatsapp' ? 'alerta_whatsapp' : 'alerta_email';
        await guardarFichaParcial(clave, { [campo]: !actual[campo] } as Partial<FirmaFichaLocal>);
    };

    const signatureData = useMemo(() => {
        const q = searchTerm.toLowerCase().trim();
        const active = clients.filter(c => {
            if (c.isDeleted || !c.isActive) return false;
            if (selectedProvider !== 'all') {
                const prov = c.signatureProvider?.toLowerCase() || '';
                if (!prov.includes(selectedProvider.toLowerCase())) return false;
            }
            if (!q) return true;
            const matchName = c.name.toLowerCase().includes(q) || (c.tradeName && c.tradeName.toLowerCase().includes(q));
            const matchRuc = c.ruc.includes(q);
            const matchProvider = c.signatureProvider && c.signatureProvider.toLowerCase().includes(q);
            return matchName || matchRuc || matchProvider;
        });

        const getDaysLeft = (expirationDate?: string): number | null => diasParaVencer(expirationDate);

        // 18-dic-2026: rol de la firma (cliente nuestro vs externo).
        const conRol = active.map(c => ({ c, rol: rolDeFirma(c, true) }));
        const filtradosPorRol = conRol.filter(({ rol }) =>
            roleFilter === 'todos' ? true : roleFilter === 'clientes' ? rol === 'cliente' : rol !== 'cliente'
        ).map(x => x.c);

        const withSignature = filtradosPorRol
            .filter(c => c.signatureFile)
            .sort(sortMode === 'vigencia'
                ? (a, b) => compararPorVigencia({ expiration: a.signatureExpirationDate }, { expiration: b.signatureExpirationDate })
                : (a, b) => a.name.localeCompare(b.name));

        const withoutSignature = filtradosPorRol
            .filter(c => !c.signatureFile)
            .sort((a, b) => a.name.localeCompare(b.name));

        const expired = withSignature.filter(c => {
            const d = getDaysLeft(c.signatureExpirationDate);
            return d !== null && d < 0;
        });
        const expiringSoon = withSignature.filter(c => {
            const d = getDaysLeft(c.signatureExpirationDate);
            return d !== null && d >= 0 && d <= 30;
        });
        const ok = withSignature.filter(c => {
            const d = getDaysLeft(c.signatureExpirationDate);
            return d === null || d > 30;
        });

        // Clientes que DECLARAMOS: su firma no es externa. (regla pedida el 18-dic)
        const conRuc = withSignature.filter(c => rolDeFirma(c, true) === 'cliente');
        const soloFirma = withSignature.filter(c => rolDeFirma(c, true) !== 'cliente');

        // Agrupado para el cuerpo de la tabla: caducadas, vencen ≤30d, vigentes.
        const gruposVigencia = [
            { key: 'caducadas', label: 'Caducadas', tone: 'rose', items: expired },
            { key: 'vencen', label: 'Vencen en ≤30 días', tone: 'amber', items: expiringSoon },
            { key: 'vigentes', label: 'Vigentes', tone: 'emerald', items: ok },
        ].filter(g => g.items.length > 0);

        return { withSignature, withoutSignature, conRuc, soloFirma, getDaysLeft, expired, expiringSoon, ok, gruposVigencia };
    }, [clients, searchTerm, selectedProvider, roleFilter, sortMode]);

    /**
     * 19-dic-2026: la tabla de firmas se filtra según la pestaña activa.
     * 'con-ruc' (Clientes nuestros) → sólo clientes que declaran; 'solo-firma'
     * (Externas) → sólo las que no son clientes nuestros. Antes ambas pestañas
     * no mostraban nada (o lo mismo que «Clientes Activos»).
     */
    const filasFirmas = useMemo(() => {
        if (tab === 'con-ruc') return signatureData.conRuc;
        if (tab === 'solo-firma') return signatureData.soloFirma;
        return signatureData.withSignature;
    }, [tab, signatureData]);

    const filteredBackupSignatures = useMemo(() => {
        // 1. Desduplicar el arreglo por RUC + Caducidad (o Titular + Nombre de archivo)
        const uniqueMap = new Map<string, BackupSignatureItem>();
        
        backupSignatures.forEach(item => {
            const rucClean = item.ruc ? item.ruc.trim() : '';
            const key = rucClean ? `${rucClean}_${item.expirationDate || ''}` : `${item.titular.toLowerCase().trim()}_${item.fileName}`;
            
            if (!uniqueMap.has(key) || (!uniqueMap.get(key)?.password && item.password)) {
                uniqueMap.set(key, item);
            }
        });

        const uniqueList = Array.from(uniqueMap.values());

        // 2. Excluir de «Externas» a cualquiera que YA SEA CLIENTE del directorio
        //    (activo) — por RUC O por nombre (19-dic-2026: pedido del usuario:
        //    las firmas cuyo nombre NO esté en el menú Clientes se marcan como
        //    externas; las que sí coinciden con un cliente no son externas).
        const externalOnly = uniqueList.filter(b => {
            const activos = clients.filter(c => !c.isDeleted && c.isActive);
            const cliente = clienteDelDirectorio({ ruc: b.ruc, titular: b.titular }, activos);
            if (!cliente) return true;                 // no está en Clientes → externa
            const declara = cliente.requiresDeclarations !== false && cliente.clientType !== 'solo_plan';
            return !declara;                            // está en Clientes pero no declara → sigue externa
        });

        // 3. Filtro de búsqueda
        const q = searchTerm.toLowerCase().trim();
        const porBusqueda = !q ? externalOnly : externalOnly.filter(b =>
            b.titular.toLowerCase().includes(q) ||
            b.ruc.includes(q) ||
            (b.category && b.category.toLowerCase().includes(q)) ||
            (b.provider && b.provider.toLowerCase().includes(q))
        );

        // 4. Orden por vigencia (la que vence antes, arriba; las sin fecha al final).
        return [...porBusqueda].sort(sortMode === 'vigencia'
            ? (a, b) => compararPorVigencia({ expiration: a.expirationDate }, { expiration: b.expirationDate })
            : (a, b) => a.titular.localeCompare(b.titular));
    }, [backupSignatures, clients, searchTerm, sortMode]);

    /**
     * 18-dic-2026: la bóveda se parte en tres para no mezclar peras con manzanas:
     *   · clientes nuestros (que declaran) — NO son externos
     *   · externos con RUC — emitibles
     *   · externos sin RUC — solo custodia
     */
    const gruposRespaldos = useMemo(() => {
        const conRuc: BackupSignatureItem[] = [];
        const sinRuc: BackupSignatureItem[] = [];
        filteredBackupSignatures.forEach(item => {
            (rolDeRespaldo(item) === 'externo_ruc' ? conRuc : sinRuc).push(item);
        });
        return { conRuc, sinRuc };
    }, [filteredBackupSignatures]);

    const facturadorClients = useMemo(() => {
        const q = searchTerm.toLowerCase().trim();
        return clients.filter(c => {
            if (c.isDeleted || !c.isActive || !c.facturadorConfig) return false;
            if (!q) return true;
            return c.name.toLowerCase().includes(q) || 
                   c.ruc.includes(q) || 
                   (c.tradeName && c.tradeName.toLowerCase().includes(q)) ||
                   c.facturadorConfig?.programName?.toLowerCase().includes(q);
        });
    }, [clients, searchTerm]);

    const togglePasswordVisibility = (id: string) => {
        setVisiblePasswords(prev => ({ ...prev, [id]: !prev[id] }));
    };

    const handleCopyPassword = (id: string, passwordText?: string) => {
        if (!passwordText) return;
        navigator.clipboard.writeText(passwordText);
        setCopiedId(id);
        toast.success("Contraseña copiada al portapapeles");
        setTimeout(() => setCopiedId(null), 2000);
    };

    const handleDeleteBackupItem = (id: string) => {
        const updated = backupSignatures.filter(b => b.id !== id);
        setBackupSignatures(updated);
        localStorage.setItem('sri_backup_signatures', JSON.stringify(updated));
        toast.success("Firma de respaldo eliminada");
    };

    const handleOpenConvertModal = (item: BackupSignatureItem) => {
        setConvertingItem(item);
        setConvertDestination('catalogo');
        setConvertManualRuc(item.ruc && isValidRuc(item.ruc) ? item.ruc.trim() : '');
    };

    const handleConfirmConvert = async () => {
        if (!convertingItem) return;
        const rucClean = convertManualRuc.trim().replace(/\D/g, '');

        if (convertDestination === 'declaraciones') {
            if (!isValidRuc(rucClean)) {
                toast.error("Para suscribir a Declaraciones SRI se requiere un RUC válido de 13 dígitos terminado en 001.");
                return;
            }
        }

        const existing = clients.find(c => !c.isDeleted && c.ruc.trim() === rucClean && rucClean.length >= 10);
        if (existing) {
            toast.error(`El cliente ${existing.name} (${existing.ruc}) ya existe en tu directorio activo.`);
            return;
        }

        const isSystem = convertDestination === 'system_only';
        const isDecl = convertDestination === 'declaraciones';
        const isCat = convertDestination === 'catalogo';

        const clientType: 'completo' | 'solo_plan' = isSystem ? 'solo_plan' : 'completo';
        const requiresDeclarations = isDecl;

        const categoryNote = isSystem
            ? 'Categoría: Facturador Electrónico (Ecuafact / SRI / Zifact) — Sin declaraciones'
            : isCat
            ? 'Categoría: Catálogo General de Clientes — Solo custodia de firma y trámites'
            : 'Categoría: Cliente Contable Completo — Suscrito a Declaraciones SRI';

        const newClient: Client = {
            id: uuidv4(),
            name: convertingItem.titular,
            ruc: rucClean || (convertingItem.ruc && isValidRuc(convertingItem.ruc) ? convertingItem.ruc : ''),
            sriPassword: '',
            email: '',
            phones: [],
            declarations: [],
            clientType,
            requiresDeclarations,
            notes: `${categoryNote}\nConvertido desde Bóveda de Respaldos (${convertingItem.category || 'Venta Esporádica'}).\nEmisor: ${convertingItem.provider || 'N/A'}`,
            isActive: true,
            regime: TaxRegime.General,
            address: '',
            electronicSignaturePassword: convertingItem.password,
            signatureExpirationDate: convertingItem.expirationDate,
            signatureProvider: convertingItem.provider,
            taxProfile: {
                ivaFrequency: isDecl ? 'Mensual' : 'Ninguno',
                requiresAnnualRenta: isDecl,
                requiresAnexosGastos: false,
                hasActiveDevolucionIva: false,
                hasActiveElderlyDevolucionIva: false,
                requiresIce: false,
                requiresAnexoPvp: false
            }
        };

        await addClient(newClient);
        handleDeleteBackupItem(convertingItem.id);

        const destLabel = isSystem 
            ? 'Facturador Electrónico' 
            : isCat 
            ? 'Catálogo de Clientes' 
            : 'Cliente Contable con Declaraciones SRI';
        toast.success(`🎉 ${convertingItem.titular} incorporado como ${destLabel}.`);
        setConvertingItem(null);
    };

    const formatExpiry = (date?: string) => {
        if (!date) return '—';
        const d = new Date(date);
        return isNaN(d.getTime()) ? date : format(d, "d MMM yyyy", { locale: es });
    };

    return (
        <div className="space-y-6 animate-in fade-in duration-300 pb-24 font-sans">

            {/* ── HERO: cabecera limpia + acciones (18-dic: rediseño visual) ── */}
            <div className="relative overflow-hidden rounded-[2rem] border border-slate-200 bg-white shadow-[0_10px_30px_-18px_rgba(15,23,42,0.25)] backdrop-blur-2xl dark:border-foreground/10 dark:bg-surface-low">
                <div className="absolute inset-y-0 left-0 w-1.5 bg-gradient-to-b from-tertiary via-primary to-purple-500" />
                <div className="absolute inset-0 bg-[radial-gradient(120%_120%_at_100%_0%,rgba(4,177,123,0.08),transparent_55%)] dark:hidden" />
                <div className="absolute top-0 right-0 h-56 w-56 rounded-full bg-tertiary/10 blur-3xl pointer-events-none" />

                <div className="relative z-10 flex flex-col gap-6 p-6 md:flex-row md:items-center md:justify-between md:p-8">
                    <div className="flex items-center gap-4">
                        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-tertiary to-primary text-white shadow-lg shadow-tertiary/30">
                            <KeyRound size={26} strokeWidth={2.2} />
                        </div>
                        <div>
                            <div className="mb-1 flex items-center gap-2">
                                <span className="h-1.5 w-1.5 rounded-full bg-tertiary animate-pulse" />
                                <span className="text-[9px] font-bold uppercase tracking-[0.3em] text-tertiary">Firmas electrónicas · control</span>
                            </div>
                            <h1 className="text-2xl font-black tracking-tight text-on-surface font-display sm:text-3xl">
                                Firmas (.p12)
                            </h1>
                            <p className="mt-1 text-xs font-medium text-on-surface-variant">
                                Cada firma en su lugar: tus clientes, las externas, su vigencia y de dónde salieron.
                            </p>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            onClick={() => setIsBulkModalOpen(true)}
                            className="flex items-center gap-2 rounded-2xl bg-gradient-to-r from-tertiary to-emerald-500 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-white shadow-lg shadow-tertiary/25 transition-all hover:brightness-110 active:scale-95"
                        >
                            <UploadCloud size={16} /> Subir firmas
                        </button>
                        <button
                            onClick={handleRevisarAvisos}
                            disabled={revisandoAvisos}
                            className="relative flex items-center gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-amber-700 transition-all hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-300"
                            title="Envía/encola los avisos automáticos de renovación configurados en cada ficha"
                        >
                            {revisandoAvisos ? <RefreshCw size={15} className="animate-spin" /> : <BellRing size={15} />}
                            Revisar avisos
                            {avisosPendientes > 0 && (
                                <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-black text-white">
                                    {avisosPendientes}
                                </span>
                            )}
                        </button>
                        <button
                            onClick={handleReporteCartera}
                            className="flex items-center gap-2 rounded-2xl border border-primary/30 bg-primary/10 px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-primary transition-all hover:bg-primary/20"
                            title="Genera un reporte de la cartera de firmas"
                        >
                            <FileText size={15} /> Reporte
                        </button>
                    </div>
                </div>
            </div>

            {/* ── TARJETAS DE RESUMEN (una mirada) ── */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7">
                <ResumenCard label="Válidas" valor={signatureData.ok.length} color="emerald" onClick={() => { setTab('vigentes'); setRoleFilter('todos'); }} />
                <ResumenCard label="Por vencer ≤30d" valor={signatureData.expiringSoon.length} color="amber" onClick={() => { setTab('vigentes'); setRoleFilter('todos'); setSortMode('vigencia'); }} />
                <ResumenCard label="Caducadas" valor={signatureData.expired.length} color="rose" onClick={() => { setTab('sin-firma'); setSinFirmaModo('vencidas'); }} />
                <ResumenCard label="Clientes nuestros" valor={signatureData.conRuc.length} color="teal" onClick={() => { setTab('con-ruc'); setRoleFilter('todos'); }} />
                <ResumenCard label="Externas" valor={backupSignatures.length} color="purple" onClick={() => setTab('respaldos-externos')} />
                <ResumenCard label="Sin firma" valor={signatureData.withoutSignature.filter(c => (c.requiresDeclarations !== false && c.clientType !== 'solo_plan')).length} color="slate" onClick={() => { setTab('sin-firma'); setSinFirmaModo('sin'); }} />
                <ResumenCard label="Avisos listos" valor={avisosPendientes} color="sky" onClick={handleRevisarAvisos} />
            </div>

            {/* 18-dic: Filtro por rol + orden por vigencia */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-foreground/10 bg-surface-low px-4 py-3">
                <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[9px] font-bold uppercase tracking-widest text-on-surface-variant">Ver:</span>
                    {([
                        { id: 'todos' as RoleFilter, label: 'Todos' },
                        { id: 'clientes' as RoleFilter, label: 'Clientes nuestros' },
                        { id: 'externos' as RoleFilter, label: 'Externas' },
                    ]).map(opt => (
                        <button
                            key={opt.id}
                            onClick={() => setRoleFilter(opt.id)}
                            className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider border transition-all cursor-pointer ${
                                roleFilter === opt.id
                                    ? 'bg-foreground/15 text-on-surface border-foreground/20'
                                    : 'text-on-surface-variant border-foreground/10 hover:text-on-surface'
                            }`}
                        >
                            {opt.label}
                        </button>
                    ))}
                </div>
                <div className="flex items-center gap-2">
                    <span className="text-[9px] font-bold uppercase tracking-widest text-on-surface-variant flex items-center gap-1">
                        <ArrowUpDown size={12} /> Ordenar:
                    </span>
                    <button
                        onClick={() => setSortMode('vigencia')}
                        className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider border transition-all cursor-pointer ${
                            sortMode === 'vigencia'
                                ? 'bg-tertiary/15 text-tertiary border-tertiary/30'
                                : 'text-on-surface-variant border-foreground/10 hover:text-on-surface'
                        }`}
                    >
                        Por vigencia (urge)
                    </button>
                    <button
                        onClick={() => setSortMode('nombre')}
                        className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider border transition-all cursor-pointer ${
                            sortMode === 'nombre'
                                ? 'bg-tertiary/15 text-tertiary border-tertiary/30'
                                : 'text-on-surface-variant border-foreground/10 hover:text-on-surface'
                        }`}
                    >
                        Por nombre (A-Z)
                    </button>
                </div>
            </div>

            {/* ── BARRA DE BÚSQUEDA, PESTAÑAS Y SWITCHER DE VISTA (Stitch Obsidian Luxury) ── */}
            <div className="sticky top-0 z-30 -mx-1 rounded-2xl border border-slate-200 bg-white/90 px-3 py-3 shadow-[0_8px_24px_-20px_rgba(15,23,42,0.4)] backdrop-blur-xl flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4 dark:border-foreground/10 dark:bg-surface/90">
                <div className="flex flex-wrap items-center gap-3">
                    {/* Pestañas de Estado */}
                    <div className="flex items-center gap-1.5 bg-surface-lowest p-1.5 rounded-2xl border border-foreground/10 w-fit max-w-full overflow-x-auto no-scrollbar">
                        <button
                            onClick={() => { setTab('vigentes'); setRoleFilter('todos'); }}
                            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all duration-300 cursor-pointer ${
                                tab === 'vigentes'
                                    ? 'bg-foreground/15 text-on-surface shadow-lg border border-foreground/20'
                                    : 'text-on-surface-variant hover:text-on-surface'
                            }`}
                        >
                            <ShieldCheck size={14} className={tab === 'vigentes' ? 'text-tertiary' : ''} />
                            <span>Clientes Activos</span>
                            <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold ${tab === 'vigentes' ? 'bg-tertiary/20 text-tertiary border border-tertiary/30' : 'bg-foreground/10 text-on-surface-variant'}`}>
                                {signatureData.withSignature.length}
                            </span>
                        </button>
                        <button
                            onClick={() => { setTab('con-ruc'); setRoleFilter('todos'); }}
                            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all duration-300 cursor-pointer ${
                                tab === 'con-ruc'
                                    ? 'bg-tertiary/20 text-tertiary shadow-lg border border-tertiary/30'
                                    : 'text-on-surface-variant hover:text-on-surface'
                            }`}
                        >
                            <Laptop size={14} className={tab === 'con-ruc' ? 'text-tertiary' : ''} />
                            <span>Clientes nuestros</span>
                            <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold ${tab === 'con-ruc' ? 'bg-tertiary text-white' : 'bg-foreground/10 text-on-surface-variant'}`}>
                                {signatureData.conRuc.length}
                            </span>
                        </button>
                        <button
                            onClick={() => { setTab('solo-firma'); setRoleFilter('todos'); }}
                            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all duration-300 cursor-pointer ${
                                tab === 'solo-firma'
                                    ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 shadow-lg border border-amber-500/30'
                                    : 'text-on-surface-variant hover:text-on-surface'
                            }`}
                        >
                            <Shield size={14} />
                            <span>Externas / Solo Firma</span>
                            <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold ${tab === 'solo-firma' ? 'bg-amber-500 text-white' : 'bg-foreground/10 text-on-surface-variant'}`}>
                                {signatureData.soloFirma.length}
                            </span>
                        </button>
                        <button
                            onClick={() => { setTab('sin-firma'); setRoleFilter('todos'); }}
                            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all duration-300 cursor-pointer ${
                                tab === 'sin-firma'
                                    ? 'bg-rose-500/20 text-rose-600 dark:text-rose-300 shadow-lg border border-rose-500/30'
                                    : 'text-on-surface-variant hover:text-on-surface'
                            }`}
                        >
                            <ShieldOff size={14} />
                            <span>Sin Firma</span>
                            {signatureData.withoutSignature.length > 0 && (
                                <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold ${tab === 'sin-firma' ? 'bg-rose-500 text-white' : 'bg-rose-500/20 text-rose-400'}`}>
                                    {signatureData.withoutSignature.length}
                                </span>
                            )}
                        </button>
                        <button
                            onClick={() => setTab('respaldos-externos')}
                            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all duration-300 cursor-pointer ${
                                tab === 'respaldos-externos'
                                    ? 'bg-purple-500/20 text-purple-600 dark:text-purple-200 shadow-lg border border-purple-500/30'
                                    : 'text-on-surface-variant hover:text-on-surface'
                            }`}
                        >
                            <Archive size={14} />
                            <span>Respaldos & Ventas</span>
                            <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold ${tab === 'respaldos-externos' ? 'bg-purple-500 text-white' : 'bg-purple-500/20 text-purple-600 dark:text-purple-300'}`}>
                                {filteredBackupSignatures.length}
                            </span>
                        </button>
                    </div>

                    {/* SELECTOR DE MODO DE VISTA */}
                    {(tab !== 'respaldos-externos') && (
                        <div className="flex items-center gap-1 bg-surface-lowest p-1 rounded-2xl border border-foreground/10">
                            <button
                                onClick={() => setViewMode('lineal')}
                                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer ${
                                    viewMode === 'lineal'
                                        ? 'bg-foreground/15 text-on-surface shadow-md border border-foreground/20'
                                        : 'text-on-surface-variant hover:text-on-surface'
                                }`}
                                title="Vista Lineal Minimalista (Tabla Limpia)"
                            >
                                <List size={14} />
                                <span>Lineal</span>
                            </button>
                            <button
                                onClick={() => setViewMode('tarjetas')}
                                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer ${
                                    viewMode === 'tarjetas'
                                        ? 'bg-foreground/15 text-on-surface shadow-md border border-foreground/20'
                                        : 'text-on-surface-variant hover:text-on-surface'
                                }`}
                                title="Vista Tarjetas (Cuadros Ejecutivos)"
                            >
                                <LayoutGrid size={14} />
                                <span>Tarjetas</span>
                            </button>
                        </div>
                    )}
                </div>

                <div className="flex items-center gap-3">
                    {/* Filtro por Emisor / Proveedor */}
                    <div className="relative">
                        <select
                            value={selectedProvider}
                            onChange={(e) => setSelectedProvider(e.target.value)}
                            className="appearance-none pl-8 pr-8 py-2 bg-surface-lowest border border-foreground/10 rounded-2xl text-xs text-on-surface focus:border-tertiary/50 transition-all outline-none cursor-pointer font-mono"
                        >
                            <option value="all" className="bg-surface-low text-on-surface">Todos los Emisores</option>
                            <option value="Security Data" className="bg-surface-low text-on-surface">Security Data</option>
                            <option value="ANF" className="bg-surface-low text-on-surface">ANF AC</option>
                            <option value="Banco Central" className="bg-surface-low text-on-surface">Banco Central (BCE)</option>
                            <option value="UANATACA" className="bg-surface-low text-on-surface">UANATACA</option>
                            <option value="Consejo de la Judicatura" className="bg-surface-low text-on-surface">Consejo Judicatura</option>
                        </select>
                        <Filter size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-on-surface-variant pointer-events-none" />
                    </div>

                    {/* Buscador de Clientes / RUC / Entidad */}
                    <div className="relative min-w-[220px] sm:w-72">
                        <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-on-surface-variant" />
                        <input
                            autoComplete="off" data-lpignore="true" data-1p-ignore
                            type="text"
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            placeholder="BUSCAR TITULAR O RUC..."
                            className="w-full pl-9 pr-4 py-2 bg-surface-lowest border border-foreground/10 rounded-2xl text-xs text-on-surface placeholder-on-surface-variant focus:border-tertiary/50 transition-all outline-none font-mono"
                        />
                    </div>
                </div>
            </div>

            {/* ── TAB 1: CLIENTES ACTIVOS VIGENTES / POR CADUCIDAD (también 'con-ruc' y 'solo-firma') ── */}
            {(tab === 'vigentes' || tab === 'con-ruc' || tab === 'solo-firma') && (
                <div className="space-y-6">
                    {(signatureData.expired.length > 0 || signatureData.expiringSoon.length > 0) && (
                        <div className="flex items-center gap-3 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/25 shadow-lg">
                            <AlertTriangle size={18} className="text-amber-400 shrink-0" />
                            <p className="text-xs text-amber-800 dark:text-amber-200 font-medium font-sans">
                                {signatureData.expired.length > 0 && <strong className="text-rose-400">{signatureData.expired.length} firma(s) caducada(s). </strong>}
                                {signatureData.expiringSoon.length > 0 && <strong className="text-amber-700 dark:text-amber-300">{signatureData.expiringSoon.length} firma(s) vencen en ≤30 días. </strong>}
                                Haz clic en WhatsApp para notificar la renovación al cliente.
                            </p>
                        </div>
                    )}

                    {filasFirmas.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-20 gap-4 text-center">
                            <div className="p-6 rounded-3xl bg-foreground/5 border border-foreground/10">
                                <KeyRound size={32} className="text-on-surface-variant" />
                            </div>
                            <p className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">No se encontraron firmas para esta búsqueda.</p>
                            {(searchTerm.trim() || selectedProvider !== 'all') && (
                                <button
                                    onClick={() => { setSearchTerm(''); setSelectedProvider('all'); }}
                                    className="px-4 py-2 rounded-xl bg-tertiary/15 hover:bg-tertiary/25 text-tertiary text-[11px] font-bold uppercase border border-tertiary/30 cursor-pointer"
                                >
                                    Limpiar filtros y ver todas
                                </button>
                            )}
                        </div>
                    ) : (
                        viewMode === 'lineal' ? (
                            /* VISTA LINEAL MINIMALISTA (TABLA ULTRA LIMPIA EN OBSIDIANA) */
                            <div className="glass-card-premium rounded-[2.5rem] overflow-hidden">
                                <div className="overflow-x-auto">
                                    <table className="w-full text-left border-collapse">
                                        <thead>
                                            <tr className="border-b border-foreground/10 bg-surface-lowest text-[10px] font-bold text-on-surface-variant uppercase tracking-widest">
                                                <th className="py-4 px-5 text-center w-12">#</th>
                                                <th className="py-4 px-5">Titular / RUC</th>
                                                <th className="py-4 px-5">Emisor de Certificado</th>
                                                <th className="py-4 px-5">Contraseña .p12</th>
                                                <th className="py-4 px-5">Caducidad</th>
                                                <th className="py-4 px-5 text-center">Estado</th>
                                                <th className="py-4 px-5 text-right">Acciones</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-foreground/5 text-xs">
                                            {/* 18-dic: en orden «Por vigencia (urge)» se agrupa por caducidad.
                                                La cabecera se intercala antes de la primera fila de cada grupo. */}
                                            {filasFirmas.flatMap((client, idx) => {
                                                const daysLeft = signatureData.getDaysLeft(client.signatureExpirationDate);
                                                const isExpired = daysLeft !== null && daysLeft < 0;
                                                const isExpiringSoon = daysLeft !== null && daysLeft >= 0 && daysLeft <= 30;
                                                const pwdVisible = visiblePasswords[client.id];
                                                const isCopied = copiedId === client.id;
                                                const esCliente = rolDeFirma(client, true) === 'cliente';
                                                const grupoKey = isExpired ? 'caducadas' : isExpiringSoon ? 'vencen' : 'vigentes';
                                                const grupoPrevioKey = idx > 0
                                                    ? (() => {
                                                        const prev = filasFirmas[idx - 1].signatureExpirationDate;
                                                        const pd = signatureData.getDaysLeft(prev);
                                                        return pd !== null && pd < 0 ? 'caducadas' : (pd !== null && pd >= 0 && pd <= 30 ? 'vencen' : 'vigentes');
                                                    })()
                                                    : null;

                                                const out: React.ReactNode[] = [];
                                                if (sortMode === 'vigencia' && grupoKey !== grupoPrevioKey) {
                                                    out.push(
                                                        <tr key={`grupo-${grupoKey}`}>
                                                            <td colSpan={7} className={`py-2 px-5 text-[9.5px] font-black uppercase tracking-widest ${
                                                                grupoKey === 'caducadas'
                                                                    ? 'text-rose-600 dark:text-rose-400 bg-rose-500/5'
                                                                    : grupoKey === 'vencen'
                                                                    ? 'text-amber-700 dark:text-amber-400 bg-amber-500/5'
                                                                    : 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/5'
                                                            }`}>
                                                                {grupoKey === 'caducadas' ? 'Caducadas' : grupoKey === 'vencen' ? 'Vencen en ≤30 días' : 'Vigentes'}
                                                                {' · '}{signatureData.gruposVigencia.find(g => g.key === grupoKey)?.items.length ?? 0} firma(s)
                                                            </td>
                                                        </tr>
                                                    );
                                                }

                                                out.push(
                                                    <tr key={client.id} className="hover:bg-foreground/5 transition-colors group">
                                                        <td className="py-4 px-5 text-center font-bold text-on-surface-variant">{idx + 1}</td>
                                                        <td className="py-4 px-5">
                                                            <button
                                                                onClick={() => navigate('clients', { clientIdToView: client.id, initialTab: 'vault' })}
                                                                className="font-bold text-on-surface hover:text-tertiary transition-colors uppercase tracking-tight text-left block font-display text-sm cursor-pointer"
                                                            >
                                                                {client.name}
                                                            </button>
                                                            <div className="flex items-center gap-2 mt-0.5">
                                                                <span className="text-[10px] text-on-surface-variant font-bold font-mono">{client.ruc}</span>
                                                                {/* 18-dic: etiqueta de rol para no confundir cliente nuestro con externo */}
                                                                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider border ${
                                                                    esCliente
                                                                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-600 dark:text-emerald-300'
                                                                        : 'bg-purple-500/15 border-purple-500/30 text-purple-600 dark:text-purple-300'
                                                                }`} title={esCliente ? 'Cliente al que le declaras' : 'Firma externa (no le declaras)'}>
                                                                    {esCliente ? <ShieldCheck size={9} /> : <Archive size={9} />}
                                                                    {esCliente ? 'Cliente nuestro' : 'Externa'}
                                                                </span>
                                                                {client.facturadorConfig && (
                                                                    <button
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            navigate('facturadores', { searchTerm: client.ruc });
                                                                        }}
                                                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-tertiary/15 hover:bg-tertiary/25 border border-tertiary/30 text-tertiary text-[9px] font-bold uppercase tracking-wider transition-all cursor-pointer"
                                                                        title={`Cliente con Facturador: ${client.facturadorConfig.programName}. Clic para ver.`}
                                                                    >
                                                                        <ShoppingBag size={9} /> Facturador
                                                                    </button>
                                                                )}
                                                                {(() => {
                                                                    const f = fichaDe(client.ruc);
                                                                    if (!f?.origen_firma || f.origen_firma === 'desconocido') return null;
                                                                    return (
                                                                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider border ${
                                                                            f.origen_firma === 'nosotros'
                                                                                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-600 dark:text-emerald-300'
                                                                                : 'bg-purple-500/15 border-purple-500/30 text-purple-600 dark:text-purple-300'
                                                                        }`} title="Origen de la firma">
                                                                            {etiquetaOrigen(f.origen_firma)}
                                                                        </span>
                                                                    );
                                                                })()}
                                                            </div>
                                                            {/* 18-dic: checklist de requisitos */}
                                                            <button
                                                                onClick={() => setRequisitosDe({
                                                                    clave: client.ruc || client.id,
                                                                    nombre: client.name,
                                                                    ruc: client.ruc,
                                                                    esClienteNuestro: esCliente,
                                                                })}
                                                                className="mt-1 inline-flex items-center gap-1 text-[9.5px] font-bold text-primary hover:underline cursor-pointer"
                                                            >
                                                                <CheckCircle2 size={10} /> Requisitos
                                                            </button>
                                                        </td>
                                                        <td className="py-4 px-5 text-on-surface-variant">
                                                            <span className="truncate max-w-[200px] block" title={client.signatureProvider || 'SRI Standard'}>
                                                                {client.signatureProvider || 'SRI / Entidad Certificadora'}
                                                            </span>
                                                        </td>
                                                        <td className="py-4 px-5">
                                                            {client.electronicSignaturePassword ? (
                                                                <div className="inline-flex items-center gap-1.5 bg-surface-lowest px-2.5 py-1 rounded-xl border border-foreground/10">
                                                                    <span className="font-bold text-tertiary min-w-[70px]">
                                                                        {pwdVisible ? client.electronicSignaturePassword : '••••••••'}
                                                                    </span>
                                                                    <button
                                                                        onClick={() => togglePasswordVisibility(client.id)}
                                                                        className="p-1 hover:text-on-surface text-on-surface-variant transition-colors cursor-pointer"
                                                                        title="Ver / Ocultar"
                                                                    >
                                                                        {pwdVisible ? <EyeOff size={12} /> : <Eye size={12} />}
                                                                    </button>
                                                                    <button
                                                                        onClick={() => handleCopyPassword(client.id, client.electronicSignaturePassword)}
                                                                        className="p-1 hover:text-tertiary text-on-surface-variant transition-colors cursor-pointer"
                                                                        title="Copiar clave"
                                                                    >
                                                                        {isCopied ? <Check size={12} className="text-tertiary" /> : <Copy size={12} />}
                                                                    </button>
                                                                </div>
                                                            ) : (
                                                                <span className="text-on-surface-variant italic text-[11px]">Sin clave</span>
                                                            )}
                                                        </td>
                                                        <td className="py-4 px-5 font-bold text-on-surface">
                                                            {formatExpiry(client.signatureExpirationDate)}
                                                        </td>
                                                        <td className="py-4 px-5 text-center">
                                                            {isExpired ? (
                                                                <span className="px-2.5 py-1 rounded-full text-[9px] font-bold uppercase tracking-wider bg-rose-500/20 text-rose-600 dark:text-rose-300 border border-rose-500/40">
                                                                    Caducada ({Math.abs(daysLeft!)}d)
                                                                </span>
                                                            ) : isExpiringSoon ? (
                                                                <span className="px-2.5 py-1 rounded-full text-[9px] font-bold uppercase tracking-wider bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/40">
                                                                    Vence en {daysLeft}d
                                                                </span>
                                                            ) : (
                                                                <span className="px-2.5 py-1 rounded-full text-[9px] font-bold uppercase tracking-wider bg-tertiary/20 text-tertiary border border-tertiary/40 shadow-[0_0_6px_rgba(0,168,150,0.3)]">
                                                                    Válida / Activa
                                                                </span>
                                                            )}
                                                        </td>
                                                        <td className="py-4 px-5 text-right space-x-2">
                                                            {client.signatureFile && (
                                                                <button
                                                                    onClick={() => downloadStoredFile(client.signatureFile)}
                                                                    className="px-3 py-1.5 rounded-xl bg-tertiary/15 hover:bg-tertiary/25 text-tertiary text-[10px] font-bold uppercase transition-all border border-tertiary/30 inline-flex items-center gap-1 shadow-sm cursor-pointer"
                                                                    title="Descargar archivo Firma Electrónica (.p12)"
                                                                >
                                                                    <UploadCloud size={12} className="rotate-180" /> Descargar .p12
                                                                </button>
                                                            )}
                                                            <button
                                                                onClick={() => {
                                                                    const pObj = client.phones?.[0];
                                                                    const phone = typeof pObj === 'object' ? (pObj as any).number || '' : (pObj || '');
                                                                    const msg = `Estimado(a) *${client.name}*, le saludamos de SantiagoCórdova.com. Le recordamos que su Firma Electrónica (.p12) vence el *${formatExpiry(client.signatureExpirationDate)}*. Por favor comuníquese para renovar su certificado a tiempo.`;
                                                                    setWhatsAppPrompt({ clientName: client.name, phone, message: msg });
                                                                }}
                                                                className="px-3 py-1.5 rounded-xl bg-tertiary/15 hover:bg-tertiary/25 text-tertiary text-[10px] font-bold uppercase transition-all border border-tertiary/30 inline-flex items-center gap-1 cursor-pointer"
                                                            >
                                                                <PhoneCall size={12} /> WhatsApp
                                                            </button>
                                                            <button
                                                                onClick={() => navigate('clients', { clientIdToView: client.id, initialTab: 'vault' })}
                                                                className="px-3 py-1.5 rounded-xl bg-foreground/5 hover:bg-foreground/10 text-on-surface-variant hover:text-on-surface text-[10px] font-bold uppercase transition-all inline-flex items-center gap-1 border border-foreground/10 cursor-pointer"
                                                            >
                                                                <ExternalLink size={12} /> Bóveda
                                                            </button>
                                                            <button
                                                                onClick={() => setFichaEditando({ clave: `ruc:${client.ruc}`, nombre: client.name, ruc: client.ruc, esClienteNuestro: esCliente, caducidad: client.signatureExpirationDate })}
                                                                className="px-3 py-1.5 rounded-xl bg-primary/10 hover:bg-primary/20 text-primary text-[10px] font-bold uppercase transition-all inline-flex items-center gap-1 border border-primary/30 cursor-pointer"
                                                                title="Ficha: origen, contador, contacto, alertas y bitácora"
                                                            >
                                                                <History size={12} /> Ficha
                                                            </button>
                                                            <button
                                                                onClick={() => {
                                                                    const f: FirmaFichaLocal = fichaDe(client.ruc) || { clave: 'ruc:' + client.ruc };
                                                                    setExpedienteDatos({
                                                                        titular: client.name,
                                                                        ruc: client.ruc,
                                                                        emisor: client.signatureProvider,
                                                                        caducidad: formatExpiry(client.signatureExpirationDate),
                                                                        clave: client.electronicSignaturePassword,
                                                                        origenFirma: etiquetaOrigen(f.origen_firma),
                                                                        origenNota: f.origen_nota,
                                                                        contadorNombre: f.contador_nombre,
                                                                        telefono: f.contacto_tel || (typeof client.phones?.[0] === 'string' ? (client.phones?.[0] as string) : (client.phones?.[0] as any)?.number),
                                                                        email: f.contacto_email || client.email,
                                                                        requisitos: f.requisitos,
                                                                        bitacora: f.bitacora,
                                                                        generadoEl: new Date().toISOString(),
                                                                    });
                                                                }}
                                                                className="px-3 py-1.5 rounded-xl bg-primary/10 hover:bg-primary/20 text-primary text-[10px] font-bold uppercase transition-all inline-flex items-center gap-1 border border-primary/30 cursor-pointer"
                                                                title="Abrir el expediente imprimible"
                                                            >
                                                                <FileText size={12} /> Expediente
                                                            </button>
                                                        </td>
                                                    </tr>
                                                );
                                                return out;
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        ) : (
                            /* VISTA TARJETAS (FORMATO CERTIFICADO OFICIAL) */
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                                {filasFirmas.map((client) => {
                                    const daysLeft = signatureData.getDaysLeft(client.signatureExpirationDate);
                                    const isExpired = daysLeft !== null && daysLeft < 0;
                                    const isExpiringSoon = daysLeft !== null && daysLeft >= 0 && daysLeft <= 30;

                                    return (
                                        <div
                                            key={client.id}
                                            className={`glass-card-premium p-6 rounded-[2.5rem] border transition-all duration-300 flex flex-col justify-between gap-4 ${
                                                isExpired
                                                    ? 'border-rose-500/40 shadow-[0_0_25px_rgba(244,63,94,0.15)]'
                                                    : isExpiringSoon
                                                    ? 'border-amber-400/40 shadow-[0_0_25px_rgba(251,191,36,0.15)]'
                                                    : 'border-foreground/10 hover:border-tertiary/40'
                                            }`}
                                        >
                                            <div className="space-y-3">
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="text-[9px] font-bold uppercase tracking-widest text-on-surface-variant">Verificación .p12</span>
                                                    {isExpired ? (
                                                        <span className="px-2.5 py-0.5 rounded-full text-[9px] font-bold uppercase bg-rose-500/20 text-rose-600 dark:text-rose-300 border border-rose-500/40">Caducada</span>
                                                    ) : isExpiringSoon ? (
                                                        <span className="px-2.5 py-0.5 rounded-full text-[9px] font-bold uppercase bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/40">Vence en {daysLeft}d</span>
                                                    ) : (
                                                        <span className="px-2.5 py-0.5 rounded-full text-[9px] font-bold uppercase bg-tertiary/20 text-tertiary border border-tertiary/40">Válida / Activa</span>
                                                    )}
                                                </div>

                                                <div>
                                                    <h3 className="text-base font-black text-on-surface uppercase tracking-tight font-display line-clamp-1">{client.name}</h3>
                                                    <div className="flex items-center gap-2 mt-0.5">
                                                        <span className="text-xs font-mono font-bold text-on-surface-variant">{client.ruc}</span>
                                                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider border ${
                                                            rolDeFirma(client, true) === 'cliente'
                                                                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-600 dark:text-emerald-300'
                                                                : 'bg-purple-500/15 border-purple-500/30 text-purple-600 dark:text-purple-300'
                                                        }`}>
                                                            {rolDeFirma(client, true) === 'cliente' ? 'Cliente nuestro' : 'Externa'}
                                                        </span>
                                                        {client.facturadorConfig && (
                                                            <button
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    navigate('facturadores', { searchTerm: client.ruc });
                                                                }}
                                                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-tertiary/15 hover:bg-tertiary/25 border border-tertiary/30 text-tertiary text-[9px] font-bold uppercase tracking-wider transition-all cursor-pointer"
                                                                title={`Cliente con Facturador: ${client.facturadorConfig.programName}. Clic para ver.`}
                                                            >
                                                                <ShoppingBag size={8} /> Facturador
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>

                                                <div className="p-3 rounded-2xl bg-surface-lowest border border-foreground/5 space-y-1.5 text-xs">
                                                    <div className="flex justify-between text-on-surface-variant">
                                                        <span>Caducidad:</span>
                                                        <strong className="text-on-surface">{formatExpiry(client.signatureExpirationDate)}</strong>
                                                    </div>
                                                    <div className="flex justify-between text-on-surface-variant">
                                                        <span>Emisor:</span>
                                                        <strong className="text-tertiary truncate max-w-[140px]">{client.signatureProvider || 'SRI Standard'}</strong>
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="flex items-center gap-2 pt-2 border-t border-foreground/5">
                                                {client.signatureFile && (
                                                    <button
                                                        onClick={() => downloadStoredFile(client.signatureFile)}
                                                        className="py-2 px-3 rounded-xl bg-tertiary/15 hover:bg-tertiary/25 text-tertiary text-xs font-bold uppercase transition-all text-center flex items-center justify-center gap-1.5 border border-tertiary/30 shadow-sm cursor-pointer"
                                                        title="Descargar Firma Electrónica (.p12)"
                                                    >
                                                        <UploadCloud size={14} className="rotate-180" /> Descargar .p12
                                                    </button>
                                                )}
                                                <button
                                                    onClick={() => navigate('clients', { clientIdToView: client.id, initialTab: 'vault' })}
                                                    className="flex-1 py-2 rounded-xl bg-foreground/5 hover:bg-foreground/10 text-on-surface text-xs font-bold uppercase transition-all text-center border border-foreground/10 cursor-pointer"
                                                >
                                                    Ir a Bóveda
                                                </button>
                                                <button
                                                    onClick={() => setRequisitosDe({
                                                        clave: client.ruc || client.id,
                                                        nombre: client.name,
                                                        ruc: client.ruc,
                                                        esClienteNuestro: rolDeFirma(client, true) === 'cliente',
                                                    })}
                                                    className="py-2 px-3 rounded-xl bg-primary/10 hover:bg-primary/20 text-primary text-xs font-bold uppercase transition-all border border-primary/30 flex items-center justify-center gap-1 cursor-pointer"
                                                    title="Checklist de requisitos para facturar"
                                                >
                                                    <CheckCircle2 size={13} />
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )
                    )}
                </div>
            )}

            {/* ── TAB 2: CLIENTES SIN FIRMA ACTIVA (18-dic: declarantes, con su origen) ── */}
            {tab === 'sin-firma' && (
                <div className="glass-card-premium rounded-[2.5rem] p-6 md:p-8 space-y-6">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                            <h3 className="text-base font-black text-on-surface font-display">Clientes que declaras — control de firma</h3>
                            <p className="text-xs text-on-surface-variant font-sans mt-0.5">
                                Quiénes <strong className="text-on-surface">no tienen firma activa</strong>, la tienen <strong className="text-on-surface">vencida</strong> o <strong className="text-on-surface">no la tramitamos nosotros</strong>.
                                Aquí se marca de dónde salió cada firma.
                            </p>
                        </div>
                        <div className="flex items-center gap-1.5 bg-surface-lowest p-1.5 rounded-2xl border border-foreground/10 w-fit">
                            <button
                                onClick={() => setSinFirmaModo('sin')}
                                className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer ${
                                    sinFirmaModo === 'sin' ? 'bg-rose-500/20 text-rose-600 dark:text-rose-300 border border-rose-500/30' : 'text-on-surface-variant hover:text-on-surface'
                                }`}
                            >
                                Sin firma ({signatureData.withoutSignature.filter(c => (c.requiresDeclarations !== false && c.clientType !== 'solo_plan')).length})
                            </button>
                            <button
                                onClick={() => setSinFirmaModo('vencidas')}
                                className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer ${
                                    sinFirmaModo === 'vencidas' ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30' : 'text-on-surface-variant hover:text-on-surface'
                                }`}
                            >
                                Vencidas / sin copia ({signatureData.expired.filter(c => (c.requiresDeclarations !== false && c.clientType !== 'solo_plan')).length})
                            </button>
                        </div>
                    </div>

                    {(() => {
                        const declarantes = signatureData.withoutSignature.filter(c => (c.requiresDeclarations !== false && c.clientType !== 'solo_plan'));
                        const vencidas = signatureData.expired.filter(c => (c.requiresDeclarations !== false && c.clientType !== 'solo_plan'));
                        const lista = (sinFirmaModo === 'sin' ? declarantes : vencidas).sort((a, b) => a.name.localeCompare(b.name));

                        if (lista.length === 0) {
                            return (
                                <div className="rounded-2xl border border-dashed border-foreground/15 px-6 py-10 text-center text-xs text-on-surface-variant">
                                    {sinFirmaModo === 'sin'
                                        ? 'Todos tus clientes declarantes tienen una firma registrada. 👌'
                                        : 'No hay firmas vencidas de clientes declarantes.'}
                                </div>
                            );
                        }

                        return (
                            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                                {lista.map((client) => {
                                    const ficha = fichaDe(client.ruc);
                                    const dias = diasHastaVencer(client.signatureExpirationDate);
                                    const vencida = sinFirmaModo === 'vencidas' && dias !== null && dias < 0;
                                    const origen = ficha?.origen_firma || 'desconocido';
                                    return (
                                        <div key={client.id} className={`p-4 rounded-2xl border transition-all flex flex-col gap-3 shadow-md ${
                                            vencida ? 'bg-amber-500/10 border-amber-500/30' : 'bg-surface-lowest border-foreground/10 hover:border-foreground/20'
                                        }`}>
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="min-w-0">
                                                    <p className="text-xs font-bold text-on-surface uppercase tracking-tight font-display truncate">{client.name}</p>
                                                    <p className="text-[10px] font-mono text-on-surface-variant">{client.ruc}</p>
                                                </div>
                                                <span className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider border ${
                                                    origen === 'nosotros'
                                                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-600 dark:text-emerald-300'
                                                        : origen === 'propia' || origen === 'otro'
                                                        ? 'bg-purple-500/15 border-purple-500/30 text-purple-600 dark:text-purple-300'
                                                        : 'bg-amber-500/15 border-amber-500/30 text-amber-700 dark:text-amber-300'
                                                }`} title="Origen de la firma">
                                                    {etiquetaOrigen(origen)}
                                                </span>
                                            </div>
                                            {vencida && (
                                                <p className="text-[10px] text-amber-700 dark:text-amber-300 font-mono">
                                                    Caducada {dias !== null ? `hace ${Math.abs(dias)}d` : ''} · {formatExpiry(client.signatureExpirationDate)}
                                                </p>
                                            )}
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <button
                                                    onClick={() => navigate('clients', { clientIdToView: client.id, initialTab: 'vault' })}
                                                    className="px-3 py-1.5 rounded-xl bg-tertiary/15 hover:bg-tertiary/25 text-tertiary border border-tertiary/30 text-[10px] font-bold uppercase transition-all cursor-pointer"
                                                >
                                                    Cargar firma
                                                </button>
                                                {vencida && (
                                                    <button
                                                        onClick={() => {
                                                            const pObj = client.phones?.[0];
                                                            const phone = typeof pObj === 'object' ? (pObj as any).number || '' : (pObj || '');
                                                            setWhatsAppPrompt({ clientName: client.name, phone, message: mensajeRenovacion(client.name, formatExpiry(client.signatureExpirationDate)) });
                                                        }}
                                                        className="px-3 py-1.5 rounded-xl bg-tertiary/15 hover:bg-tertiary/25 text-tertiary border border-tertiary/30 text-[10px] font-bold uppercase transition-all cursor-pointer"
                                                    >
                                                        Avisar
                                                    </button>
                                                )}
                                                <button
                                                    onClick={() => setFichaEditando({
                                                        clave: `ruc:${client.ruc}`,
                                                        nombre: client.name,
                                                        ruc: client.ruc,
                                                        esClienteNuestro: true,
                                                        caducidad: client.signatureExpirationDate,
                                                    })}
                                                    className="px-3 py-1.5 rounded-xl bg-primary/10 hover:bg-primary/20 text-primary border border-primary/30 text-[10px] font-bold uppercase transition-all cursor-pointer"
                                                >
                                                    Origen / Ficha
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        );
                    })()}
                </div>
            )}

            {/* ── TAB 3: BÓVEDA DE RESPALDOS & CLIENTES EXTERNOS (Stitch Obsidian Luxury) ── */}
            {tab === 'respaldos-externos' && (
                <div className="space-y-6">
                    <div className="p-5 rounded-[2.5rem] bg-purple-500/10 border border-purple-500/20 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                        <div>
                            <span className="px-2.5 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-widest bg-purple-500/20 text-purple-600 dark:text-purple-300 border border-purple-500/30">
                                Bóveda General de Clientes Esporádicos y Ventas Externas
                            </span>
                            <h3 className="text-base font-black text-on-surface mt-1 font-display">Firmas de Sistemas, Facturadores y Ventas Ocasionales</h3>
                            <p className="text-xs text-on-surface-variant leading-relaxed font-sans mt-0.5">
                                Aquí se respaldan las firmas de clientes que no llevan contabilidad mensual contigo (ej: solo venta de sistema Ecuafact o firma ocasional). Puedes convertirlos a cliente activo en 1 clic.
                            </p>
                        </div>
                    </div>

                    {filteredBackupSignatures.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-20 gap-4 text-center bg-surface-low rounded-[2.5rem] border border-foreground/10">
                            <div className="p-6 rounded-3xl bg-foreground/5 border border-foreground/10">
                                <Archive size={36} className="text-on-surface-variant" />
                            </div>
                            <p className="text-sm font-bold text-on-surface-variant">No hay firmas guardadas en la Bóveda de Respaldos Externos.</p>
                            <p className="text-xs text-on-surface-variant max-w-sm font-sans">Al usar el Subidor Masivo, puedes seleccionar "Bóveda de Respaldos" para guardar firmas de clientes ocasionales.</p>
                        </div>
                    ) : (
                        <>
                            {/* 18-dic: externas separadas en CON RUC (factura) y SIN RUC (solo custodia) */}
                            {([
                                { titulo: 'Externas CON RUC (con RUC válido)', detalle: 'Pueden emitir comprobantes: sirven para facturar.', items: gruposRespaldos.conRuc, tone: 'purple' },
                                { titulo: 'Externas SIN RUC (solo custodia)', detalle: 'Sin RUC válido: se guardan en bóveda, no facturan hasta completarlo.', items: gruposRespaldos.sinRuc, tone: 'sky' },
                            ]).filter(g => g.items.length > 0).map(grupo => (
                        <div key={grupo.titulo} className="glass-card-premium rounded-[2.5rem] overflow-hidden">
                            <div className="px-5 pt-4 pb-2 flex items-center gap-2">
                                <span className={`px-2.5 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-widest border ${
                                    grupo.tone === 'purple'
                                        ? 'bg-purple-500/15 border-purple-500/30 text-purple-600 dark:text-purple-300'
                                        : 'bg-sky-500/15 border-sky-500/30 text-sky-600 dark:text-sky-300'
                                }`}>{grupo.titulo}</span>
                                <span className="text-[10px] text-on-surface-variant">{grupo.detalle} ({grupo.items.length})</span>
                            </div>
                            <div className="overflow-x-auto">
                                <table className="w-full text-left border-collapse">
                                    <thead>
                                        <tr className="border-b border-foreground/10 bg-surface-lowest text-[10px] font-bold text-on-surface-variant uppercase tracking-widest">
                                            <th className="py-4 px-5 text-center w-12">#</th>
                                            <th className="py-4 px-5">Titular / RUC</th>
                                            <th className="py-4 px-5">Categoría de Servicio</th>
                                            <th className="py-4 px-5">Contraseña .p12</th>
                                            <th className="py-4 px-5">Caducidad</th>
                                            <th className="py-4 px-5 text-right">Acciones</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-foreground/5 text-xs">
                                        {grupo.items.map((item, idx) => {
                                            const pwdVisible = visiblePasswords[item.id];
                                            const isCopied = copiedId === item.id;
                                            const dias = diasParaVencer(item.expirationDate);
                                            const vencida = dias !== null && dias < 0;
                                            const porVencer = dias !== null && dias >= 0 && dias <= 30;

                                            return (
                                                <tr key={item.id} className="hover:bg-foreground/5 transition-colors">
                                                    <td className="py-4 px-5 text-center font-bold text-on-surface-variant">{idx + 1}</td>
                                                    <td className="py-4 px-5">
                                                        <span className="font-bold text-on-surface uppercase tracking-tight block text-sm font-display">{item.titular}</span>
                                                        <span className="mt-0.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider border bg-purple-500/15 border-purple-500/30 text-purple-600 dark:text-purple-300">
                                                            <Archive size={9} /> Externa
                                                        </span>
                                                        <span className="text-[10px] text-on-surface-variant font-bold block">{item.ruc || 'Sin RUC registrado'}</span>
                                                        <span className="text-[9px] text-on-surface-variant block font-mono">{item.fileName}</span>
                                                        {(() => {
                                                            const ficha = fichaDe(item.ruc, item.id);
                                                            const origen = ficha?.origen_firma || 'desconocido';
                                                            return (
                                                                <span
                                                                    className={`mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider border ${
                                                                        origen === 'nosotros'
                                                                            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-600 dark:text-emerald-300'
                                                                            : origen === 'propia' || origen === 'otro'
                                                                            ? 'bg-purple-500/15 border-purple-500/30 text-purple-600 dark:text-purple-300'
                                                                            : 'bg-amber-500/15 border-amber-500/30 text-amber-700 dark:text-amber-300'
                                                                    }`}
                                                                >
                                                                    {etiquetaOrigen(origen)}
                                                                    {ficha?.contador_nombre ? ` · ${ficha.contador_nombre}` : ''}
                                                                </span>
                                                            );
                                                        })()}
                                                        <div className="mt-1 flex items-center gap-2 flex-wrap">
                                                            <button
                                                                onClick={() => setRequisitosDe({
                                                                    clave: item.ruc || item.id,
                                                                    nombre: item.titular,
                                                                    ruc: item.ruc,
                                                                    esClienteNuestro: false,
                                                                })}
                                                                className="inline-flex items-center gap-1 text-[9.5px] font-bold text-primary hover:underline cursor-pointer"
                                                            >
                                                                <CheckCircle2 size={10} /> Requisitos
                                                            </button>
                                                            <button
                                                                onClick={() => setFichaEditando({
                                                                    clave: `bk:${item.id}`,
                                                                    nombre: item.titular,
                                                                    ruc: item.ruc,
                                                                    esClienteNuestro: false,
                                                                    caducidad: item.expirationDate,
                                                                })}
                                                                className="inline-flex items-center gap-1 text-[9.5px] font-bold text-primary hover:underline cursor-pointer"
                                                            >
                                                                <History size={10} /> Ficha / bitácora
                                                            </button>
                                                        </div>
                                                    </td>
                                                    <td className="py-4 px-5">
                                                        <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold uppercase bg-purple-500/20 text-purple-600 dark:text-purple-300 border border-purple-500/30 inline-flex items-center gap-1">
                                                            <Shield size={12} /> {item.category || 'Venta Esporádica'}
                                                        </span>
                                                    </td>
                                                    <td className="py-4 px-5">
                                                        {item.password ? (
                                                            <div className="inline-flex items-center gap-1.5 bg-surface-lowest px-2.5 py-1 rounded-xl border border-foreground/10">
                                                                <span className="font-bold text-purple-600 dark:text-purple-300 min-w-[70px]">
                                                                    {pwdVisible ? item.password : '••••••••'}
                                                                </span>
                                                                <button
                                                                    onClick={() => togglePasswordVisibility(item.id)}
                                                                    className="p-1 hover:text-on-surface text-on-surface-variant transition-colors cursor-pointer"
                                                                    title="Ver / Ocultar"
                                                                >
                                                                    {pwdVisible ? <EyeOff size={12} /> : <Eye size={12} />}
                                                                </button>
                                                                <button
                                                                    onClick={() => handleCopyPassword(item.id, item.password)}
                                                                    className="p-1 hover:text-purple-400 text-on-surface-variant transition-colors cursor-pointer"
                                                                    title="Copiar clave"
                                                                >
                                                                    {isCopied ? <Check size={12} className="text-purple-400" /> : <Copy size={12} />}
                                                                </button>
                                                            </div>
                                                        ) : (
                                                            <span className="text-on-surface-variant italic text-[11px]">Sin clave</span>
                                                        )}
                                                    </td>
                                                    <td className="py-4 px-5">
                                                        <span className={`font-bold ${vencida ? 'text-rose-600 dark:text-rose-400' : porVencer ? 'text-amber-600 dark:text-amber-300' : 'text-on-surface'}`}>
                                                            {formatExpiry(item.expirationDate)}
                                                        </span>
                                                        {dias !== null && (
                                                            <span className="block text-[9px] text-on-surface-variant">
                                                                {vencida ? `Caducó hace ${Math.abs(dias)}d` : `Vence en ${dias}d`}
                                                            </span>
                                                        )}
                                                    </td>
                                                    <td className="py-4 px-5 text-right space-x-2">
                                                        {(item.fileContent || (item as any).signatureFile) && (
                                                            <button
                                                                onClick={() => downloadStoredFile((item as any).signatureFile || { name: item.fileName || `${item.titular}_firma.p12`, content: item.fileContent, type: 'p12' })}
                                                                className="px-3 py-1.5 rounded-xl bg-purple-500/20 hover:bg-purple-500/30 text-purple-600 dark:text-purple-300 text-[10px] font-bold uppercase transition-all border border-purple-500/40 inline-flex items-center gap-1 shadow-sm cursor-pointer"
                                                                title="Descargar archivo Firma Electrónica (.p12)"
                                                            >
                                                                <UploadCloud size={12} className="rotate-180" /> Descargar .p12
                                                            </button>
                                                        )}
                                                        <button
                                                            onClick={() => handleOpenConvertModal(item)}
                                                            className="px-3 py-1.5 rounded-xl bg-tertiary/15 hover:bg-tertiary/25 text-tertiary text-[10px] font-bold uppercase transition-all border border-tertiary/30 inline-flex items-center gap-1 cursor-pointer"
                                                            title="Incorporar firma al sistema (Facturador, Catálogo o Declaraciones)"
                                                        >
                                                            <UserPlus size={12} /> Incorporar Firma
                                                        </button>
                                                        <button
                                                            onClick={() => {
                                                                const f: FirmaFichaLocal = fichaDe(item.ruc, item.id) || { clave: 'bk:' + item.id };
                                                                setExpedienteDatos({
                                                                    titular: item.titular,
                                                                    ruc: item.ruc,
                                                                    emisor: item.provider,
                                                                    caducidad: formatExpiry(item.expirationDate),
                                                                    clave: item.password,
                                                                    origenFirma: etiquetaOrigen(f.origen_firma),
                                                                    origenNota: f.origen_nota,
                                                                    contadorNombre: f.contador_nombre,
                                                                    telefono: f.contacto_tel,
                                                                    email: f.contacto_email,
                                                                    requisitos: f.requisitos,
                                                                    bitacora: f.bitacora,
                                                                    generadoEl: new Date().toISOString(),
                                                                });
                                                            }}
                                                            className="px-3 py-1.5 rounded-xl bg-primary/10 hover:bg-primary/20 text-primary text-[10px] font-bold uppercase transition-all border border-primary/30 inline-flex items-center gap-1 cursor-pointer"
                                                            title="Abrir el expediente imprimible"
                                                        >
                                                            <FileText size={12} /> Expediente
                                                        </button>
                                                        <button
                                                            onClick={() => handleDeleteBackupItem(item.id)}
                                                            className="p-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 transition-all cursor-pointer border border-rose-500/20"
                                                            title="Eliminar de Bóveda de Respaldos"
                                                        >
                                                            <Trash2 size={13} />
                                                        </button>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                            ))}
                        </>
                    )}
                </div>
            )}

            {/* ── MODAL SUBIDOR MASIVO ── */}
            <BulkP12UploaderModal
                isOpen={isBulkModalOpen}
                onClose={() => setIsBulkModalOpen(false)}
            />

            {/* ── MODAL WHATSAPP NOTIFICACIÓN (Stitch Obsidian Luxury) ── */}
            {whatsAppPrompt && (
                <Modal isOpen={true} onClose={() => setWhatsAppPrompt(null)} title="💬 Enviar Recordatorio por WhatsApp" size="md">
                    <div className="space-y-4 p-4 text-on-surface">
                        <p className="text-xs text-on-surface-variant font-sans">
                            Enviarás un mensaje directo al cliente <strong className="text-on-surface">{whatsAppPrompt.clientName}</strong> sobre la caducidad de su firma electrónica:
                        </p>

                        <div className="p-4 rounded-2xl bg-surface-lowest border border-foreground/10 text-xs font-mono text-tertiary whitespace-pre-wrap">
                            {whatsAppPrompt.message}
                        </div>

                        <div className="flex justify-end gap-3 pt-2">
                            <button
                                onClick={() => setWhatsAppPrompt(null)}
                                className="px-4 py-2 rounded-xl bg-foreground/5 hover:bg-foreground/10 text-on-surface-variant text-xs font-bold cursor-pointer border border-foreground/10"
                            >
                                Cancelar
                            </button>
                            <a
                                href={`https://wa.me/${whatsAppPrompt.phone ? whatsAppPrompt.phone.replace(/\D/g, '') : ''}?text=${encodeURIComponent(whatsAppPrompt.message)}`}
                                target="_blank"
                                rel="noreferrer"
                                onClick={() => setWhatsAppPrompt(null)}
                                className="px-5 py-2 rounded-xl bg-gradient-to-r from-tertiary to-green-600 hover:from-tertiary hover:to-green-500 text-white font-bold text-xs uppercase tracking-wider shadow-lg shadow-tertiary/25 flex items-center gap-1.5 border border-foreground/10 cursor-pointer"
                            >
                                <PhoneCall size={14} /> Abrir WhatsApp
                            </a>
                        </div>
                    </div>
                </Modal>
            )}

            {/* ── MODAL INCORPORAR FIRMA DESDE BÓVEDA (Stitch Obsidian Luxury) ── */}
            {convertingItem && (
                <Modal isOpen={true} onClose={() => setConvertingItem(null)} title="📂 Incorporar Firma al Sistema" size="md">
                    <div className="space-y-5 p-4 text-on-surface">
                        <div className="p-4 rounded-2xl bg-surface-lowest border border-foreground/10 space-y-2">
                            <div className="flex items-center justify-between">
                                <span className="text-[10px] font-bold text-tertiary uppercase tracking-wider">Titular de la Firma</span>
                                <span className="text-[10px] font-mono text-on-surface-variant">{formatExpiry(convertingItem.expirationDate)}</span>
                            </div>
                            <h4 className="text-base font-black text-on-surface uppercase tracking-tight font-display">{convertingItem.titular}</h4>
                            <p className="text-[10px] text-on-surface-variant font-mono truncate">{convertingItem.fileName} · Emisor: {convertingItem.provider || 'N/A'}</p>
                        </div>

                        {/* RUC Input */}
                        <div className="space-y-1.5">
                            <label className="text-[11px] font-bold text-on-surface-variant uppercase tracking-wider block">
                                RUC del Contribuyente (13 dígitos)
                            </label>
                            <input
                                type="text"
                                value={convertManualRuc}
                                onChange={(e) => setConvertManualRuc(e.target.value)}
                                placeholder="Ej: 0706534088001 (o dejar vacío si no se conoce)"
                                className="w-full px-3.5 py-2 rounded-xl bg-surface-lowest border border-foreground/15 text-xs text-on-surface font-mono placeholder:text-on-surface-variant/40 outline-none focus:border-tertiary/60"
                            />
                            {convertManualRuc && !isValidRuc(convertManualRuc) && (
                                <p className="text-[10px] text-amber-400 font-mono">
                                    ⚠️ El RUC ingresado no cumple con el formato tributario oficial de Ecuador (13 dígitos terminado en 001).
                                </p>
                            )}
                        </div>

                        {/* Selector de Destino */}
                        <div className="space-y-2">
                            <label className="text-[11px] font-bold text-on-surface-variant uppercase tracking-wider block">
                                Selecciona el destino en el sistema:
                            </label>
                            
                            <div className="space-y-2">
                                <div
                                    onClick={() => setConvertDestination('system_only')}
                                    className={`p-3.5 rounded-2xl border transition-all cursor-pointer flex items-start gap-3 ${
                                        convertDestination === 'system_only'
                                            ? 'bg-cyan-500/15 border-cyan-400 shadow-sm'
                                            : 'bg-surface-lowest border-foreground/10 hover:border-foreground/20'
                                    }`}
                                >
                                    <div className="p-2 rounded-xl bg-cyan-500/20 text-cyan-300 shrink-0">
                                        <Laptop size={18} />
                                    </div>
                                    <div>
                                        <p className="text-xs font-black text-on-surface">💻 Vincular a Facturador Electrónico</p>
                                        <p className="text-[10px] text-on-surface-variant leading-relaxed mt-0.5">
                                            Para emisión de comprobantes en sistemas (Ecuafact, SRI Emisión, Talonario). <strong>No genera declaraciones periódicas en el SRI.</strong>
                                        </p>
                                    </div>
                                </div>

                                <div
                                    onClick={() => setConvertDestination('catalogo')}
                                    className={`p-3.5 rounded-2xl border transition-all cursor-pointer flex items-start gap-3 ${
                                        convertDestination === 'catalogo'
                                            ? 'bg-purple-500/15 border-purple-400 shadow-sm'
                                            : 'bg-surface-lowest border-foreground/10 hover:border-foreground/20'
                                    }`}
                                >
                                    <div className="p-2 rounded-xl bg-purple-500/20 text-purple-300 shrink-0">
                                        <Shield size={18} />
                                    </div>
                                    <div>
                                        <p className="text-xs font-black text-on-surface">👤 Agregar a Catálogo de Clientes</p>
                                        <p className="text-[10px] text-on-surface-variant leading-relaxed mt-0.5">
                                            Directorio general para trámites y custodia de firma. <strong>No genera declaraciones mensuales en el SRI.</strong>
                                        </p>
                                    </div>
                                </div>

                                <div
                                    onClick={() => setConvertDestination('declaraciones')}
                                    className={`p-3.5 rounded-2xl border transition-all cursor-pointer flex items-start gap-3 ${
                                        convertDestination === 'declaraciones'
                                            ? 'bg-teal-500/15 border-teal-400 shadow-sm'
                                            : 'bg-surface-lowest border-foreground/10 hover:border-foreground/20'
                                    }`}
                                >
                                    <div className="p-2 rounded-xl bg-teal-500/20 text-teal-300 shrink-0">
                                        <UserPlus size={18} />
                                    </div>
                                    <div>
                                        <p className="text-xs font-black text-on-surface">📊 Suscribir a Declaraciones SRI</p>
                                        <p className="text-[10px] text-on-surface-variant leading-relaxed mt-0.5">
                                            Cliente contable completo. <strong>Genera obligaciones periódicas de IVA y Renta en el calendario tributario.</strong> Requiere RUC válido.
                                        </p>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div className="flex justify-end gap-3 pt-3 border-t border-foreground/10">
                            <button
                                onClick={() => setConvertingItem(null)}
                                className="px-4 py-2 rounded-xl bg-foreground/5 hover:bg-foreground/10 text-on-surface-variant text-xs font-bold cursor-pointer border border-foreground/10"
                            >
                                Cancelar
                            </button>
                            <button
                                onClick={handleConfirmConvert}
                                className="px-5 py-2 rounded-xl bg-gradient-to-r from-tertiary to-teal-600 hover:from-tertiary hover:to-teal-500 text-white font-bold text-xs uppercase tracking-wider shadow-lg shadow-tertiary/25 flex items-center gap-1.5 border border-foreground/10 cursor-pointer"
                            >
                                <Check size={14} /> Incorporar al Sistema
                            </button>
                        </div>
                    </div>
                </Modal>
            )}

            {/* ── 18-dic: checklist de requisitos (solo si se abrió) ── */}
            {requisitosDe && (
                <FirmaRequisitosCard
                    clave={requisitosDe.clave}
                    nombre={requisitosDe.nombre}
                    ruc={requisitosDe.ruc}
                    esClienteNuestro={requisitosDe.esClienteNuestro}
                    onClose={() => setRequisitosDe(null)}
                />
            )}

            {/* ── 18-dic: ficha extendida (origen, contador, contacto, alertas, bitácora) ── */}
            {fichaEditando && (
                <FirmaFichaModal
                    clave={fichaEditando.clave}
                    nombre={fichaEditando.nombre}
                    ruc={fichaEditando.ruc}
                    esClienteNuestro={fichaEditando.esClienteNuestro}
                    caducidad={fichaEditando.caducidad}
                    ficha={fichas[fichaEditando.clave]}
                    onGuardar={async (parche, evento) => {
                        const clar = fichaEditando.clave;
                        const actual = fichas[clar] || { clave: clar };
                        const nueva = { ...actual, ...parche, clave: clar } as FirmaFichaLocal;
                        if (evento) {
                            nueva.bitacora = [...(actual.bitacora || []), { cuando: new Date().toISOString(), tipo: evento.tipo, nota: evento.nota }];
                        }
                        setFichas(prev => ({ ...prev, [clar]: nueva }));
                        const res = await guardarFicha(nueva as any);
                        toast.success(res.enNube
                            ? 'Ficha guardada en la nube.'
                            : 'Ficha guardada localmente; se subirá a la nube cuando haya conexión.');
                    }}
                    onVerExpediente={() => {
                        const clar = fichaEditando.clave;
                        const f = fichas[clar] || {};
                        const telefonoCliente = clients.find(c => c.ruc === fichaEditando.ruc)?.phones?.[0];
                        setExpedienteDatos({
                            titular: fichaEditando.nombre,
                            ruc: fichaEditando.ruc,
                            caducidad: formatExpiry(fichaEditando.caducidad),
                            emisor: f.emisor,
                            clave: fichaEditando.esClienteNuestro
                                ? clients.find(c => c.ruc === fichaEditando.ruc)?.electronicSignaturePassword
                                : undefined,
                            origenFirma: etiquetaOrigen(f.origen_firma),
                            origenNota: f.origen_nota,
                            contadorNombre: f.contador_nombre,
                            telefono: f.contacto_tel || (typeof telefonoCliente === 'string' ? telefonoCliente : (telefonoCliente as any)?.number),
                            email: clients.find(c => c.ruc === fichaEditando.ruc)?.email,
                            requisitos: f.requisitos,
                            bitacora: f.bitacora,
                            generadoEl: new Date().toISOString(),
                        });
                    }}
                    onCerrar={() => setFichaEditando(null)}
                />
            )}

            {/* ── 18-dic: expediente imprimible ── */}
            <FirmaExpedienteModal datos={expedienteDatos} onClose={() => setExpedienteDatos(null)} />

            {/* ── 18-dic: reporte de cartera (texto/markdown, sin Excel) ── */}
            {reporteVisible && (
                <div className="fixed inset-0 z-[9998] flex items-start justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-sm">
                    <div className="w-full max-w-2xl rounded-3xl border border-foreground/10 bg-surface p-6 text-on-surface shadow-2xl">
                        <div className="flex items-start justify-between gap-2">
                            <div>
                                <h3 className="text-sm font-black uppercase tracking-widest text-tertiary">Reporte de cartera de firmas</h3>
                                <p className="text-[11px] text-on-surface-variant mt-0.5">Listo para copiar (markdown) o imprimir.</p>
                            </div>
                            <button type="button" onClick={() => setReporteVisible(null)} aria-label="Cerrar" className="rounded-xl border border-foreground/10 p-2 text-on-surface-variant hover:text-foreground">
                                <X size={15} />
                            </button>
                        </div>
                        <pre className="mt-3 max-h-[60vh] overflow-auto rounded-2xl border border-foreground/10 bg-surface-lowest p-4 text-[11px] leading-relaxed text-on-surface whitespace-pre-wrap font-mono">
{reporteVisible}
                        </pre>
                        <div className="mt-3 flex items-center justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => { navigator.clipboard.writeText(reporteVisible); toast.success('Reporte copiado.'); }}
                                className="inline-flex items-center gap-1.5 rounded-xl bg-tertiary px-4 py-2 text-[11px] font-black uppercase tracking-wider text-white shadow-md"
                            >
                                <Check size={13} /> Copiar
                            </button>
                            <button
                                type="button"
                                onClick={() => { try { window.print(); } catch { /* sin print */ } }}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-foreground/10 px-4 py-2 text-[11px] font-bold text-on-surface-variant"
                            >
                                Imprimir
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ── DOCK FLOTANTE PRO (Stitch Obsidian Luxury) ── */}
            <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 bg-surface-low backdrop-blur-2xl border border-foreground/15 rounded-3xl p-2.5 shadow-[0_20px_50px_rgba(0,0,0,0.8)] flex items-center gap-3 text-on-surface transition-all duration-300">
                {/* Buscador Rápido Flotante */}
                <div className="relative flex items-center">
                    <Search size={14} className="absolute left-3 text-on-surface-variant" />
                    <input
                        autoComplete="off" data-lpignore="true" data-1p-ignore
                        type="text"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        placeholder="BUSCAR TITULAR O RUC..."
                        className="pl-8 pr-3 py-1.5 bg-surface-lowest border border-foreground/10 rounded-2xl text-xs text-on-surface placeholder-on-surface-variant focus:outline-none focus:border-tertiary/50 w-44 sm:w-56 font-mono"
                    />
                </div>

                <div className="h-6 w-px bg-foreground/10 hidden sm:block" />

                {/* Botón Subida Masiva Rápida */}
                <button
                    onClick={() => setIsBulkModalOpen(true)}
                    className="px-4 py-2 rounded-2xl bg-gradient-to-r from-tertiary to-tertiary hover:from-tertiary hover:to-tertiary text-white text-xs font-bold uppercase tracking-wider shadow-lg shadow-tertiary/25 flex items-center gap-1.5 shrink-0 transition-all active:scale-95 border border-foreground/10 cursor-pointer"
                >
                    <UploadCloud size={14} />
                    <span className="hidden md:inline">Subida Masiva (.p12)</span>
                    <span className="md:hidden">Subir</span>
                </button>

                <div className="h-6 w-px bg-foreground/10" />

                {/* Botones de Navegación Rápida Arriba / Abajo */}
                <div className="flex items-center gap-1">
                    <button
                        onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                        className="p-2 rounded-xl bg-foreground/5 hover:bg-foreground/15 text-on-surface-variant transition-all active:scale-90 cursor-pointer border border-foreground/5"
                        title="Ir arriba de la página"
                    >
                        <ArrowRight size={14} className="-rotate-90" />
                    </button>
                    <button
                        onClick={() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' })}
                        className="p-2 rounded-xl bg-foreground/5 hover:bg-foreground/15 text-on-surface-variant transition-all active:scale-90 cursor-pointer border border-foreground/5"
                        title="Ir al final de la página"
                    >
                        <ArrowRight size={14} className="rotate-90" />
                    </button>
                </div>
            </div>
        </div>
    );
};
