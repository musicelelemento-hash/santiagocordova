
import React, { useMemo, useState, useRef, useEffect, useCallback } from 'react';
import { CountUp } from '../lujo/LujoWidgets';
import { createPortal } from 'react-dom';
import * as LucideIcons from 'lucide-react';
import { Client, DeclarationStatus, IvaFrequency, Declaration, TaxRegime, TaxObligationType } from '../../types';
import { formatPeriodForDisplay, getPeriod, getDueDateForPeriod, downloadStoredFile, isSriPasswordUpdated } from '../../services/sri';
import { signPublicStorageUrl, openStoredFileInNewTab } from '../../services/fileService';
import { format, subMonths, startOfMonth, endOfMonth, isPast, subYears } from 'date-fns';
import { es } from 'date-fns/locale';
import { descargarAnexoIceXml, descargarAnexoIceZip } from '../../utils/iceXml';
import { atsDesdeCompras, descargarAts } from '../../utils/atsXml';
import { SupplierCatalogService } from '../../services/supplierCatalogService';
import { entrarAlSriSinDeclarar, subirAnexoIceAlSri } from '../../services/extensionBridge';
import { arePeriodsEqual, getClientCompliance, getObligationsForPeriod, isPeriodBeforeClientStart, estadoAlCobrar, estadoDelMes } from '../../services/complianceEngine';
import { refrescarAvisosNotificados } from '../../services/avisosNotificados';
export { arePeriodsEqual };
import { useToast } from '../../context/ToastContext';
import { openClientInNewWindow } from '../../utils/windowManager';
import { RegimenBadge } from '../ui/RegimenBadge';
import { etiquetaRegimenCorta, esCompania, regimenDelCliente } from '../../utils/regimenes';

import { SriCampaignWidget } from './SriCampaignWidget';
import { SalaDeEnvio } from './SalaDeEnvio';
import { getNinthDigit } from '../../services/sri';

import { db } from '../../services/db';
import { useAppStore } from '../../store/useAppStore';
import { getClientServiceFee, isCourtesyClient, getClientAdvanceInfo } from '../../services/clientService';
import { UnifiedStorageService } from '../../services/unifiedStorageService';
import { SupabaseService } from '../../services/supabaseClientService';
import { sendBatchDeclarationToExtension, listenForDeclarationCompleted, sendToSRIExtension, sendDirectLoginToExtension, sendFullClientsMatrixToExtension, parsePeriodToWorkflowPeriod } from '../../services/extensionBridge';

export function getP12RemainingDays(client: Client): number | null {
    if (!client.signatureExpirationDate) return null;
    const expDate = new Date(client.signatureExpirationDate);
    if (isNaN(expDate.getTime())) return null;
    const now = new Date();
    const diffTime = expDate.getTime() - now.getTime();
    return Math.ceil(diffTime / (1000 * 60 * 60 * 24));
}

export function getClientPastYearDebts(client: Client, selectedYear: number): Declaration[] {
    if (isCourtesyClient(client)) return [];
    const decls = client.declarations || [];
    return decls.filter(d => {
        const p = d.period || '';
        const match = p.match(/\b(20\d{2})\b/);
        if (!match) return false;
        const yr = parseInt(match[1], 10);
        if (yr >= selectedYear) return false;
        const isPaid = d.is_paid || d.status === DeclarationStatus.Pagada || !!d.is_advance;
        return !isPaid;
    });
}

type MatrixMode = 'IVA' | 'RENTA';

// Período objetivo del lote enviado a la extensión: el mes calendario anterior
// (mismo criterio que usa la extensión en auto_batch_period/workflowPeriod).
// Solo los clientes cuyo clientStartPeriod ya pasó deben entrar a la cola.
function targetPeriodForDeclaration(type: 'mensual' | 'semestral' | 'renta'): string {
    const now = new Date();
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const y = prev.getFullYear();
    const m = prev.getMonth() + 1;
    if (type === 'renta') return String(y);
    if (type === 'semestral') return `${y}-S${m <= 6 ? 1 : 2}`;
    return `${y}-${String(m).padStart(2, '0')}`;
}

/** Datos del anexo ICE de un cliente para un período (para los botones de la matriz). */
const datosIceDeCliente = (client: Client, period: string) => {
    const tp = (client.taxProfile as any) || {};
    const limpio = String(period).split(':')[0];
    const [anio, mes] = limpio.split('-').map(Number);
    const productos = tp.ice_ventas?.[limpio]?.productos;
    return {
        ruc: client.ruc,
        nombre: client.name,
        anio,
        mes,
        productos: Array.isArray(productos) && productos.length
            ? productos
            : [{
                codProdICE: tp.ice_config?.codProdICE || '3031-053-049147-013-000750-66-593-000012',
                tipoIdCliente: tp.ice_config?.tipoIdCliente || 'F',
                idCliente: tp.ice_config?.idCliente || '9999999999999',
                tipoVentaICE: tp.ice_config?.tipoVentaICE || '1',
            }],
    };
};

/** ¿Mostrar las descargas del anexo ICE en esta celda? */
const muestraBotonesIce = (client: Client, obType: string, obLabel?: string): boolean => {
    // Sólo el ANEXO: la declaración de ICE se hace en la web, el anexo no.
    if (obType !== 'ANEXO' && obType !== 'ANEXO_ICE') return false;
    if (obLabel && /ice/i.test(obLabel)) return true;
    return llevaIce(client);
};


/** ¿El anexo de ese período ya se presentó? Entonces no se ofrecen las descargas. */
const anexoYaPresentado = (client: Client, period: string): boolean => {
    const anexos = (client.taxProfile as any)?.ice_anexos || {};
    return Boolean(anexos[String(period).split(':')[0]]);
};

/** ¿Este cliente lleva anexo ICE? */
const llevaIce = (client: Client): boolean => {
    const tp = (client.taxProfile as any) || {};
    return Boolean(tp.ice_config) || Object.keys(tp.ice_ventas || {}).length > 0;
};

export function formatDeclarationInvoiceDescription(period: string, obType: TaxObligationType = 'IVA'): { description: string; fiscalPeriod: string } {
    const monthNames = [
        'ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO',
        'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'
    ];
    
    let monthName = '';
    let year = new Date().getFullYear().toString();

    const yyyymmMatch = period.match(/(\d{4})-(\d{2})/);
    if (yyyymmMatch) {
        year = yyyymmMatch[1];
        const mNum = parseInt(yyyymmMatch[2], 10);
        if (mNum >= 1 && mNum <= 12) {
            monthName = monthNames[mNum - 1];
        }
    } else if (period.includes('S1') || period.includes('1S') || period.endsWith('-06')) {
        const yMatch = period.match(/\b(20\d{2})\b/);
        if (yMatch) year = yMatch[1];
        monthName = '1er SEMESTRE';
    } else if (period.includes('S2') || period.includes('2S') || period.endsWith('-12')) {
        const yMatch = period.match(/\b(20\d{2})\b/);
        if (yMatch) year = yMatch[1];
        monthName = '2do SEMESTRE';
    } else {
        const yMatch = period.match(/\b(20\d{2})\b/);
        if (yMatch) year = yMatch[1];
        for (const m of monthNames) {
            if (period.toUpperCase().includes(m)) {
                monthName = m;
                break;
            }
        }
        if (!monthName) monthName = period.toUpperCase();
    }

    const typeLabel = obType === 'RENTA' ? 'DECLARACION RENTA' : 'DECLARACION IVA';
    const description = `${typeLabel} ${monthName} ${year}`.trim();
    const fiscalPeriod = monthName || 'JULIO';

    return { description, fiscalPeriod };
}

interface TaxComplianceMatrixProps {
    clients: Client[];
    onViewClient: (client: Client) => void;
    onUploadReceipt: (client: Client, period: string, type: TaxObligationType) => void;
    onPreviewReceipt: (client: Client, declaration: Declaration) => void;
    onTogglePayment?: (client: Client, period: string, type: TaxObligationType | TaxObligationType[], isPaid: boolean) => void;
    onTogglePriority?: (client: Client, period: string, type: TaxObligationType, isPriority: boolean) => void;
    onNavigateToBilling?: (clientRuc: string, period?: string, description?: string) => void;
    theme?: 'light' | 'dark';
    initialMode?: MatrixMode;
}

export const TaxComplianceMatrix: React.FC<TaxComplianceMatrixProps> = ({ 
    clients, 
    onViewClient, 
    onUploadReceipt, 
    onPreviewReceipt,
    onTogglePayment,
    onTogglePriority,
    onNavigateToBilling,
    theme = 'dark',
    initialMode = 'IVA'
}) => {
    const { toast } = useToast();

    /** ATS de una celda: arma XML + ZIP listo para subir (no es comprobante). */
    const descargarAtsDeCelda = async (cliente: Client, periodoSel: string) => {
        try {
            const audit = SupplierCatalogService.getClientPurchases(cliente, periodoSel);
            const facturas = audit?.invoices || [];
            const ventas: any = (cliente.taxProfile as any)?.ventasPorPeriodo?.[periodoSel] || null;
            const ventasBase = Number(ventas?.total) || 0;
            const atsRazonSocial = String((cliente.taxProfile as any)?.atsRazonSocial || '').trim();
            const { datos, faltantes } = atsDesdeCompras({ ruc: cliente.ruc, name: cliente.name }, periodoSel, facturas, { ventasBase, razonSocial: atsRazonSocial || undefined });
            if (faltantes.length) {
                toast.error(`Faltan ${faltantes.length} claves de acceso en las compras: completá los comprobantes antes del ATS.`);
                return;
            }
            await descargarAts(datos);
            toast.success(facturas.length ? `ATS ${periodoSel} descargado (XML + ZIP para subir).` : `ATS ${periodoSel} descargado SIN compras (mes en cero).`);
        } catch (e: any) {
            toast.error(`No se pudo armar el ATS: ${e?.message || e}`);
        }
    };
    const { serviceFees } = useAppStore();
    const [frequency, setFrequency] = useState<IvaFrequency>('Mensual');
    const [matrixMode, setMatrixMode] = useState<MatrixMode>(initialMode);
    const [selectedYear, setSelectedYear] = useState(() => new Date().getFullYear());
    const [copiedRuc, setCopiedRuc] = useState<string | null>(null);
    const [copiedKey, setCopiedKey] = useState<string | null>(null);
    const [isWorkspaceMode, setIsWorkspaceMode] = useState(false);
    const [filterPastYearDebts, setFilterPastYearDebts] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    /** Filtro por régimen en la matriz (19-dic-2026): todos / Popular / Emprendedor / General */
    const [regimeFiltro, setRegimeFiltro] = useState<'todos' | 'popular' | 'emprendedor' | 'general'>('todos');
    const [densityMode, setDensityMode] = useState<'compact' | 'detailed'>(() => {
        return (localStorage.getItem('sc_matrix_density') as 'compact' | 'detailed') || 'compact';
    });

    const [viewLayout, setViewLayout] = useState<'cards' | 'matrix'>(() => {
        if (typeof window !== 'undefined' && window.innerWidth < 1024) return 'cards';
        return (localStorage.getItem('sc_matrix_layout') as 'cards' | 'matrix') || 'matrix';
    });

    React.useEffect(() => {
        const handleResize = () => {
            if (window.innerWidth < 1024) {
                setViewLayout('cards');
            }
        };
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    // 23-dic-2026 · «Avisado» = `notifications`. Se carga una vez y se relee
    // cuando se abre la matriz (estadoDelMes lo consulta en memoria).
    const [avisosVersion, setAvisosVersion] = React.useState(0);
    React.useEffect(() => {
        let vivo = true;
        void refrescarAvisosNotificados().then(() => { if (vivo) setAvisosVersion(v => v + 1); });
        return () => { vivo = false; };
    }, []);

    const handleToggleDensity = (mode: 'compact' | 'detailed') => {
        setDensityMode(mode);
        localStorage.setItem('sc_matrix_density', mode);
    };

    const [highlightedRuc, setHighlightedRuc] = useState<string | null>(() => {
        return sessionStorage.getItem('matrix_highlight_ruc') || null;
    });

    React.useEffect(() => {
        const checkHighlight = () => {
            const h = sessionStorage.getItem('matrix_highlight_ruc');
            if (h) {
                setHighlightedRuc(h);
                const timer = setTimeout(() => {
                    setHighlightedRuc(null);
                    sessionStorage.removeItem('matrix_highlight_ruc');
                }, 5000);
                return () => clearTimeout(timer);
            }
        };
        checkHighlight();
    }, []);

    // Floating Command Dock Scroll & Opacity Tracking (imperativo vía ref: evita re-renderizar la matriz completa en cada scroll)
    const commandDockRef = useRef<HTMLDivElement>(null);
    const [isDockPastHeader, setIsDockPastHeader] = useState(false);

    // ELITE RPA: Escuchar sincronización de declaraciones en bucle y actualizar estado en tiempo real
    React.useEffect(() => {
        const cleanup = listenForDeclarationCompleted((data: any) => {
            if (data && data.ruc) {
                const freshClients = useAppStore.getState().clients;
                const freshClient = freshClients.find(c => c.ruc.replace(/\D/g, '') === data.ruc.replace(/\D/g, ''));
                if (freshClient) {
                    const period = data.period && data.period !== 'AUTO' ? data.period : format(subMonths(new Date(), 1), 'yyyy-MM');
                    const decType = (data.type || (period.includes('ANEXO') ? 'ANEXO' : (period.length === 4 ? 'RENTA' : 'IVA'))).toUpperCase();
                    const existingDecls = freshClient.declarations || [];

                    const cloudProof = data.proof_file || (data.pdfUrl ? {
                        name: `Declaracion_${decType}_${freshClient.ruc}_${period}.pdf`,
                        type: 'pdf',
                        size: 0,
                        lastModified: Date.now(),
                        url: data.pdfUrl,
                        content: null,
                        metadata: { period, uploadedAt: new Date().toISOString() }
                    } : null);

                    const filtered = existingDecls.filter(d => !arePeriodsEqual(d.period, period));
                    const updatedDecls = [
                        ...filtered,
                        {
                            period,
                            type: decType as any,
                            status: DeclarationStatus.Enviada,
                            proof_file: cloudProof,
                            declaredAt: new Date().toISOString(),
                            updatedAt: new Date().toISOString()
                        }
                    ];

                    useAppStore.getState().updateClient(freshClient.id, { declarations: updatedDecls });
                    toast.success(`✅ Declaración ${period} de ${freshClient.name} sincronizada y comprobante guardado.`);
                }
            }
        });
        return cleanup;
    }, [toast]);

    React.useEffect(() => {
        const handleScroll = () => {
            const mainEl = document.querySelector('main');
            const currentScroll = Math.max(
                window.scrollY || 0,
                document.documentElement?.scrollTop || 0,
                mainEl ? mainEl.scrollTop : 0
            );
            setIsDockPastHeader(currentScroll >= 100);
            const dockEl = commandDockRef.current;
            if (dockEl) {
                let nextOpacity = 0;
                if (currentScroll >= 360) {
                    nextOpacity = 1;
                } else if (currentScroll >= 100) {
                    // Entre encabezado y fila 3/4 (100px a 360px)
                    nextOpacity = 0.15 + ((currentScroll - 100) / 260) * 0.85;
                }
                dockEl.style.opacity = String(nextOpacity);
            }
        };

        window.addEventListener('scroll', handleScroll, { passive: true });
        document.addEventListener('scroll', handleScroll, { passive: true });
        const mainEl = document.querySelector('main');
        if (mainEl) {
            mainEl.addEventListener('scroll', handleScroll, { passive: true });
        }

        handleScroll();

        return () => {
            window.removeEventListener('scroll', handleScroll);
            document.removeEventListener('scroll', handleScroll);
            if (mainEl) {
                mainEl.removeEventListener('scroll', handleScroll);
            }
        };
    }, []);
    
    // SRI Authorized Invoices History
    const [sriHistory, setSriHistory] = useState<any[]>([]);
    const [modalTab, setModalTab] = useState<'declaracion' | 'factura' | 'respaldos'>('declaracion');
    const [isUploadingProof, setIsUploadingProof] = useState(false);
    const [isOptimizingStorage, setIsOptimizingStorage] = useState(false);
    const [activeCellModal, setActiveCellModal] = useState<{
        client: Client;
        period: string;
        declaration: Declaration;
        obType: TaxObligationType;
        realInvoice: any | null;
    } | null>(null);

    const [pendingCellModal, setPendingCellModal] = useState<{
        client: Client;
        period: string;
        obType: TaxObligationType;
        obLabel: string;
    } | null>(null);

    // URL de la vista previa (Cloudflare/Supabase Storage firmado o Blob URL de base64)
    const [previewPdfUrl, setPreviewPdfUrl] = useState<string | null>(null);
    useEffect(() => {
        let active = true;
        let createdBlob: string | null = null;
        const file = activeCellModal?.declaration?.proof_file;

        if (file?.url) {
            setPreviewPdfUrl(null);
            signPublicStorageUrl(file.url).then((u) => {
                if (active) setPreviewPdfUrl(u || file.url || null);
            }).catch(() => {
                if (active) setPreviewPdfUrl(file.url || null);
            });
        } else if (file?.content) {
            try {
                let cleanB64 = file.content;
                if (cleanB64.includes(',')) cleanB64 = cleanB64.split(',')[1];
                cleanB64 = cleanB64.replace(/\s/g, '');
                const byteChars = atob(cleanB64);
                const byteNumbers = new Uint8Array(byteChars.length);
                for (let i = 0; i < byteChars.length; i++) {
                    byteNumbers[i] = byteChars.charCodeAt(i);
                }
                const blob = new Blob([byteNumbers], { type: 'application/pdf' });
                createdBlob = URL.createObjectURL(blob);
                if (active) setPreviewPdfUrl(createdBlob);
            } catch (err) {
                console.warn('Error al decodificar PDF base64:', err);
                if (active) setPreviewPdfUrl(null);
            }
        } else {
            setPreviewPdfUrl(null);
        }

        return () => {
            active = false;
            if (createdBlob) {
                URL.revokeObjectURL(createdBlob);
            }
        };
    }, [activeCellModal]);

    const handleUploadProofPdf = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file || !activeCellModal) return;
        if (file.type !== 'application/pdf' && !file.name.endsWith('.pdf')) {
            toast.error("Por favor seleccione un archivo PDF válido");
            return;
        }

        setIsUploadingProof(true);
        toast.info("Subiendo comprobante al almacenamiento en la nube (Cloudflare R2 / Supabase Storage)...");

        try {
            const periodStr = activeCellModal.period;
            const mainObType = (activeCellModal.obType || activeCellModal.declaration?.type || (periodStr.includes('ANEXO') ? 'ANEXO' : (periodStr.length === 4 ? 'RENTA' : 'IVA'))).toUpperCase();
            const fileName = `Declaracion_${mainObType}_${activeCellModal.client.ruc}_${periodStr}.pdf`;

            // Subir directamente a la nube (R2 / Supabase Storage bucket)
            const storedFile = await UnifiedStorageService.uploadFile(
                file,
                fileName,
                'declaraciones',
                {
                    period: periodStr,
                    uploadedAt: new Date().toISOString()
                }
            );

            // Solo nullear content si ya existe una URL en la nube (R2/Supabase Storage).
            // Si cayó a fallback Base64, preservamos el contenido para no perder el PDF.
            const cloudStoredFile = {
                ...storedFile,
                content: storedFile.url ? null : storedFile.content
            };

            const existingDecls = activeCellModal.client.declarations || [];
            const declIndex = existingDecls.findIndex(d => 
                arePeriodsEqual(d.period, periodStr) && 
                ((d.type || '').toUpperCase() === mainObType || (!d.type && (mainObType === 'IVA' || mainObType === 'RENTA' || mainObType === 'ANEXO')))
            );

            let updatedDecls: Declaration[];
            if (declIndex >= 0) {
                updatedDecls = existingDecls.map((d, idx) => {
                    if (idx === declIndex) {
                        return {
                            ...d,
                            type: mainObType as TaxObligationType,
                            status: DeclarationStatus.Enviada,
                            proof_file: cloudStoredFile,
                            declaredAt: d.declaredAt || new Date().toISOString(),
                            updatedAt: new Date().toISOString()
                        };
                    }
                    return d;
                });
            } else {
                updatedDecls = [
                    ...existingDecls,
                    {
                        period: periodStr,
                        type: mainObType as TaxObligationType,
                        status: DeclarationStatus.Enviada,
                        proof_file: cloudStoredFile,
                        declaredAt: new Date().toISOString(),
                        updatedAt: new Date().toISOString()
                    }
                ];
            }

            // Actualizar en store y Supabase
            await useAppStore.getState().updateClient(activeCellModal.client.id, { declarations: updatedDecls });

            // Actualizar modal activo
            const updatedDecl = updatedDecls.find(d => 
                arePeriodsEqual(d.period, periodStr) && 
                ((d.type || '').toUpperCase() === mainObType || !d.type)
            ) || updatedDecls[0];

            setActiveCellModal({
                ...activeCellModal,
                client: { ...activeCellModal.client, declarations: updatedDecls },
                declaration: updatedDecl
            });

            toast.success("✅ Comprobante PDF almacenado en la nube con éxito. Base de datos optimizada.");
        } catch (err: any) {
            console.error("Error al subir comprobante a la nube:", err);
            toast.error("Error al subir archivo a la nube: " + (err.message || "Fallo de conexión"));
        } finally {
            setIsUploadingProof(false);
        }
    };

    const handleOptimizeSupabaseStorage = async () => {
        setIsOptimizingStorage(true);
        toast.info("Escaneando declaraciones con base64 para migrar a Cloud Storage y reducir gastos de Supabase...");

        let migratedCount = 0;
        let bytesSaved = 0;

        try {
            for (const client of clients) {
                let clientModified = false;
                const updatedDeclarations = (client.declarations || []).map((d) => {
                    if (d.proof_file && d.proof_file.content && !d.proof_file.url) {
                        clientModified = true;
                        migratedCount++;
                        bytesSaved += d.proof_file.size || d.proof_file.content.length;
                        return d;
                    }
                    return d;
                });

                if (clientModified) {
                    for (let i = 0; i < updatedDeclarations.length; i++) {
                        const decl = updatedDeclarations[i];
                        if (decl.proof_file && decl.proof_file.content && !decl.proof_file.url) {
                            try {
                                const fileName = decl.proof_file.name || `Declaracion_${decl.type || 'IVA'}_${client.ruc}_${decl.period}.pdf`;
                                const cloudFile = await UnifiedStorageService.uploadFile(
                                    decl.proof_file.content,
                                    fileName,
                                    'declaraciones',
                                    decl.proof_file.metadata
                                );
                                updatedDeclarations[i] = {
                                    ...decl,
                                    proof_file: {
                                        ...cloudFile,
                                        content: cloudFile.url ? null : (cloudFile.content || decl.proof_file.content)
                                    }
                                };
                            } catch (uploadErr) {
                                console.warn("Fallo al migrar declaración a la nube:", decl.period, uploadErr);
                            }
                        }
                    }

                    await useAppStore.getState().updateClient(client.id, { declarations: updatedDeclarations });
                }
            }

            const mbSaved = (bytesSaved / (1024 * 1024)).toFixed(2);
            if (migratedCount > 0) {
                toast.success(`🎉 ¡Optimización completada! ${migratedCount} comprobantes migrados a Cloud Storage. ${mbSaved} MB liberados de Supabase.`);
            } else {
                toast.info("✨ Todas tus declaraciones ya se encuentran 100% optimizadas en la nube. Cero gasto extra en Supabase.");
            }
        } catch (err: any) {
            console.error("Error en optimización de almacenamiento:", err);
            toast.error("Error durante la optimización: " + err.message);
        } finally {
            setIsOptimizingStorage(false);
        }
    };

    React.useEffect(() => {
        const loadHistory = async () => {
            try {
                const stored = (await db.getLocal('sc_sri_comprobantes_history')) || JSON.parse(localStorage.getItem('sc_sri_comprobantes_history') || '[]');
                setSriHistory(Array.isArray(stored) ? stored : []);
            } catch (err) {
                console.error('Error loading SRI history in matrix:', err);
            }
        };
        loadHistory();
    }, []);



    const findRealInvoice = (clientRuc: string, d?: Declaration, periodKey?: string) => {
        if (!sriHistory || sriHistory.length === 0) return null;
        const cleanRuc = clientRuc.replace(/\D/g, '');
        
        // 1. Direct match by secuencial if recorded in declaration
        const declSec = (d as any)?.invoice_secuencial || (d?.transactionId?.startsWith('001-') ? d.transactionId : null);
        if (declSec) {
            const found = sriHistory.find(h => h.estado === 'Autorizado' && (h.secuencial === declSec || h.secuencial?.endsWith(declSec)));
            if (found) return found;
        }

        const targetPeriodStr = (periodKey || d?.period || '').toUpperCase();
        if (!targetPeriodStr) return null;

        const monthNames = [
            'ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO',
            'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'
        ];

        let targetMonthName = '';
        let targetYear = '';

        const yyyymmMatch = targetPeriodStr.match(/(\d{4})-(\d{2})/);
        if (yyyymmMatch) {
            targetYear = yyyymmMatch[1];
            const mNum = parseInt(yyyymmMatch[2], 10);
            if (mNum >= 1 && mNum <= 12) {
                targetMonthName = monthNames[mNum - 1];
            }
        } else {
            const yearMatch = targetPeriodStr.match(/\b(20\d{2})\b/);
            if (yearMatch) targetYear = yearMatch[1];

            for (const m of monthNames) {
                if (targetPeriodStr.includes(m)) {
                    targetMonthName = m;
                    break;
                }
            }
        }

        // 2. Match by client RUC AND specific month/year period in authorized invoices
        const matches = sriHistory.filter(h => {
            if (h.estado !== 'Autorizado' || (h.tipo && h.tipo !== 'factura')) return false;
            const rucMatch = (h.rucReceptor?.replace(/\D/g, '') === cleanRuc);
            if (!rucMatch) return false;

            const invPeriod = (h.periodo || '').toUpperCase();
            if (invPeriod && (invPeriod === targetPeriodStr || (targetMonthName && invPeriod.includes(targetMonthName)))) {
                return true;
            }

            const invDesc = (
                (h.descripcion || '') + ' ' + 
                (Array.isArray(h.detalles) ? h.detalles.map((det: any) => det.descripcion || '').join(' ') : '') + ' ' +
                (h.periodoFiscal || '')
            ).toUpperCase();

            if (targetMonthName && targetYear) {
                return invDesc.includes(targetMonthName) && invDesc.includes(targetYear);
            } else if (targetMonthName) {
                return invDesc.includes(targetMonthName);
            } else if (targetPeriodStr) {
                return invDesc.includes(targetPeriodStr);
            }

            return false;
        });

        if (matches.length === 0) return null;
        matches.sort((a, b) => new Date(b.fechaEmision || 0).getTime() - new Date(a.fechaEmision || 0).getTime());
        return matches[0];
    };

    const printRideFromInvoice = (comprobante: any, clientObj: Client) => {
        const printWindow = window.open('', '_blank');
        if (!printWindow) {
            alert('Por favor, permita las ventanas emergentes (popups) para imprimir el RIDE.');
            return;
        }
        const emisorRuc = localStorage.getItem('sc_emisor_ruc') || '0705787745001';
        const emisorRazon = localStorage.getItem('sc_emisor_razon_social') || 'CORDOVA RAMIREZ ROBERTO SANTIAGO';
        const emisorComercial = localStorage.getItem('sc_emisor_nombre_comercial') || 'SC TRIBUTARIO';
        const emisorDir = localStorage.getItem('sc_emisor_dir_matriz') || 'PASAJE, EL ORO';

        printWindow.document.write(`
            <!DOCTYPE html>
            <html lang="es">
            <head>
                <title>RIDE_Factura_${comprobante.secuencial}</title>
                <meta charset="utf-8" />
                <style>
                    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@500;700&family=Manrope:wght@700;800;900&display=swap');
                    @page { size: A4 portrait; margin: 10mm 12mm 12mm 12mm; }
                    * { box-sizing: border-box; }
                    body { font-family: 'Inter', sans-serif; font-size: 9.5px; color: #0f172a; margin: 20px; background: #fff; line-height: 1.4; }
                    .ride-top-accent { height: 4px; width: 100%; background: linear-gradient(90deg, #2B6AFF 0%, #6366F1 50%, #04B17B 100%); border-radius: 4px 4px 0 0; margin-bottom: 15px; }
                    .grid-container { display: grid; grid-template-columns: 1.15fr 1fr; gap: 16px; margin-bottom: 16px; }
                    .emisor-title { font-family: 'Manrope', sans-serif; font-size: 17px; font-weight: 900; color: #0f172a; margin-bottom: 6px; }
                    .auth-box { border: 1.5px solid #0f172a; border-radius: 14px; padding: 14px; background: #f8fafc; }
                    .auth-doc-type { font-family: 'Manrope', sans-serif; font-size: 15px; font-weight: 900; color: #0f172a; margin: 2px 0 4px 0; }
                    .auth-secuencial { font-family: 'JetBrains Mono', monospace; font-size: 12px; font-weight: 700; color: #2b6aff; margin-bottom: 8px; }
                    .receptor-box { border: 1px solid #cbd5e1; border-radius: 12px; padding: 12px 14px; margin-bottom: 16px; display: grid; grid-template-columns: 1.3fr 1fr; gap: 8px; background: #fafafa; }
                    .items-table { width: 100%; border-collapse: separate; border-spacing: 0; margin-bottom: 16px; border: 1px solid #cbd5e1; border-radius: 12px; overflow: hidden; }
                    .items-table th { background: #0f172a; color: #fff; font-family: 'Manrope', sans-serif; font-size: 8px; font-weight: 800; padding: 8px 10px; text-transform: uppercase; }
                    .items-table td { padding: 8px 10px; border-bottom: 1px solid #f1f5f9; border-right: 1px solid #f1f5f9; font-size: 9.5px; }
                    .totals-box { border: 1.5px solid #0f172a; border-radius: 14px; padding: 12px 14px; background: #f8fafc; }
                    .totals-table { width: 100%; border-collapse: collapse; }
                    .totals-table td { padding: 4px 2px; border-bottom: 1px dashed #e2e8f0; font-size: 9px; }
                    .totals-table tr.total-row { background: #0f172a; color: #fff; font-weight: 800; }
                    .totals-table tr.total-row td { color: #fff; padding: 8px 6px; font-family: 'Manrope', sans-serif; }
                    @media print { .no-print { display: none !important; } body { margin: 0; } }
                </style>
            </head>
            <body>
                <div class="no-print" style="background: #0f172a; padding: 12px 20px; margin: -20px -20px 20px -20px; display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #2b6aff;">
                    <div style="color: white; font-family: 'Manrope', sans-serif; font-size: 11px; font-weight: 800;">📄 COMPROBANTE AUTORIZADO SRI</div>
                    <div style="display: flex; gap: 10px;">
                        <button onclick="window.print()" style="background: #2b6aff; color: white; border: none; padding: 8px 16px; border-radius: 8px; font-size: 10px; font-weight: 800; cursor: pointer;">📥 Descargar PDF / Imprimir</button>
                        <button onclick="window.close()" style="background: #334155; color: white; border: none; padding: 8px 14px; border-radius: 8px; font-size: 10px; font-weight: 800; cursor: pointer;">Cerrar</button>
                    </div>
                </div>
                <div class="ride-top-accent"></div>
                <div class="grid-container">
                    <div>
                        <div class="emisor-title">${emisorComercial}</div>
                        <div style="font-weight: 800; text-transform: uppercase; margin-bottom: 4px;">${emisorRazon}</div>
                        <div><strong>Dirección Matriz:</strong> ${emisorDir}</div>
                        <div><strong>OBLIGADO A LLEVAR CONTABILIDAD:</strong> NO</div>
                        <div style="font-size: 8.5px; font-weight: 800; color: #1e293b; text-transform: uppercase; margin-top: 6px; padding: 4px 8px; background: #f1f5f9; border-left: 3px solid #04b17b; border-radius: 4px; display: inline-block;">CONTRIBUYENTE NEGOCIO POPULAR - RÉGIMEN RIMPE</div>
                    </div>
                    <div class="auth-box">
                        <div>R.U.C.: <span style="font-family: 'JetBrains Mono', monospace; font-weight: 700;">${emisorRuc}</span></div>
                        <div class="auth-doc-type">FACTURA</div>
                        <div class="auth-secuencial">No. 001-001-${comprobante.secuencial}</div>
                        <div style="font-size: 8.5px; word-break: break-all; margin-top: 6px;"><strong>AUTORIZACIÓN:</strong> ${comprobante.claveAcceso}</div>
                        <div style="font-size: 8.5px; margin-top: 4px;"><strong>FECHA:</strong> ${comprobante.fechaEmision}</div>
                    </div>
                </div>
                <div class="receptor-box">
                    <div><strong>Razón Social:</strong> <div style="font-weight: 700; text-transform: uppercase;">${clientObj.tradeName || clientObj.name}</div></div>
                    <div><strong>RUC / Cédula:</strong> <div style="font-family: 'JetBrains Mono', monospace; font-weight: 700;">${clientObj.ruc}</div></div>
                </div>
                <table class="items-table">
                    <thead><tr><th>Código</th><th style="text-align: center;">Cant.</th><th>Descripción</th><th style="text-align: right;">P. Unitario</th><th style="text-align: right;">Total</th></tr></thead>
                    <tbody><tr><td style="font-family: 'JetBrains Mono', monospace;">001</td><td style="text-align: center;">1.00</td><td style="text-transform: uppercase;">Servicios Contables Profesionales</td><td style="text-align: right; font-family: 'JetBrains Mono', monospace;">$${Number(comprobante.total || 0).toFixed(2)}</td><td style="text-align: right; font-family: 'JetBrains Mono', monospace; font-weight: 700;">$${Number(comprobante.total || 0).toFixed(2)}</td></tr></tbody>
                </table>
                <div style="display: grid; grid-template-columns: 1.15fr 1fr; gap: 16px;">
                    <div></div>
                    <div class="totals-box">
                        <table class="totals-table">
                            <tr><td>SUBTOTAL SIN IMPUESTOS</td><td style="text-align: right; font-family: 'JetBrains Mono', monospace;">$${Number(comprobante.total || 0).toFixed(2)}</td></tr>
                            <tr class="total-row"><td>VALOR TOTAL</td><td style="text-align: right; font-family: 'JetBrains Mono', monospace;">$${Number(comprobante.total || 0).toFixed(2)}</td></tr>
                        </table>
                    </div>
                </div>
                <script>window.onload = function() { setTimeout(function() { window.print(); }, 350); };</script>
            </body>
            </html>
        `);
        printWindow.document.close();
    };
    
    // Period, Alphabetical & Color Priority Sorting State
    const [sortPeriod, setSortPeriod] = useState<string | null>(null);
    const [sortDirection, setSortDirection] = useState<'missing_first' | 'completed_first' | null>(null);
    const [selectedDigitFilter, setSelectedDigitFilter] = useState<number | null>(null);
    const [sortOption, setSortOption] = useState<'9th_digit' | 'alphabetical' | 'color_orange' | 'color_red' | 'color_green' | 'color_priority'>('9th_digit');

    // Helper: Saludo dinámico según horario local (Buen día, Buenas tardes, Buenas noches)
    const getTimeBasedGreeting = (): string => {
        const hour = new Date().getHours();
        if (hour >= 5 && hour < 12) return '¡Buen día!';
        if (hour >= 12 && hour < 19) return '¡Buenas tardes!';
        return '¡Buenas noches!';
    };

    // Alternar estado de Notificado WhatsApp manualmente
    const handleToggleWhatsAppNotification = (client: Client, period: string, obType: string, decl?: Declaration) => {
        const freshClient = useAppStore.getState().clients.find(c => c.id === client.id) || client;
        const declarations = freshClient.declarations || [];
        const existingDecl = decl || findDeclarationForOb(declarations, period, obType);
        
        const nowIso = new Date().toISOString();
        const currentNotified = !!(existingDecl?.isNotifiedWhatsApp || decl?.isNotifiedWhatsApp);
        const newNotifiedStatus = !currentNotified;

        let updatedDeclarations: Declaration[];
        if (existingDecl) {
            updatedDeclarations = declarations.map(d => {
                const isMatch = (existingDecl && d === existingDecl) || 
                    ((arePeriodsEqual(d.period, period) || d.period === period) && 
                     (d.type === obType || (!d.type && (obType === 'IVA' || obType === 'RENTA'))));
                if (isMatch) {
                    return {
                        ...d,
                        isNotifiedWhatsApp: newNotifiedStatus,
                        notifiedWhatsAppAt: newNotifiedStatus ? nowIso : undefined,
                        updatedAt: nowIso
                    };
                }
                return d;
            });
        } else {
            updatedDeclarations = [
                ...declarations,
                {
                    period,
                    type: obType as TaxObligationType,
                    status: DeclarationStatus.Enviada,
                    isNotifiedWhatsApp: true,
                    notifiedWhatsAppAt: nowIso,
                    updatedAt: nowIso
                }
            ];
        }

        useAppStore.getState().updateClient(client.id, { declarations: updatedDeclarations });

        if (activeCellModal && activeCellModal.client.id === client.id) {
            const updatedDecl = updatedDeclarations.find(d => Boolean(findDeclarationForOb([d], period, obType))) || {
                ...activeCellModal.declaration,
                isNotifiedWhatsApp: newNotifiedStatus,
                notifiedWhatsAppAt: newNotifiedStatus ? nowIso : undefined,
                updatedAt: nowIso
            };
            setActiveCellModal({
                ...activeCellModal,
                client: { ...freshClient, declarations: updatedDeclarations },
                declaration: updatedDecl
            });
        }

        if (newNotifiedStatus) {
            toast.success(`Declaración de ${client.tradeName || client.name} marcada como NOTIFICADA`);
        } else {
            toast.info(`Declaración de ${client.tradeName || client.name} marcada como PENDIENTE de notificar`);
        }
    };

    const [postUploadModal, setPostUploadModal] = useState<{
        client: Client;
        period: string;
        obType: TaxObligationType;
        declaration: Declaration;
    } | null>(null);

    // Enviar WhatsApp directo con Saludo Automático por Horario y Mensajería Dinámica por Etapa (1: Envío Comprobante, 2: Recordatorio Cobro, 3+: Seguimiento)
    const handleSendWhatsAppNotification = (client: Client, period: string, obType: string, decl?: Declaration) => {
        const phone = (client.phones && client.phones.length > 0 && client.phones[0]) ? client.phones[0] : '';
        const greeting = getTimeBasedGreeting();
        const clientName = client.tradeName || client.name;
        const displayPeriod = formatPeriodForDisplay(period);
        const currentCount = decl?.notificationCount || 0;
        const isCourtesy = isCourtesyClient(client, period);
        const advanceInfo = getClientAdvanceInfo(client, serviceFees);
        const isAdvance = advanceInfo.isPeriodAdvance(period) || (!!decl?.is_advance && !!decl?.is_paid);
        const isPaid = decl?.status === DeclarationStatus.Pagada || !!decl?.is_paid || isCourtesy || isAdvance;

        const fee = client.fee_structure?.monthly || client.customServiceFee || 15;

        let messageText = '';
        if (currentCount === 0 || !decl?.isNotifiedWhatsApp) {
            // ETAPA 1: Notificación Inicial (Envío de Comprobante)
            const extraNote = isCourtesy ? ' (Modalidad Cortesía)' : isAdvance ? ' (Cubierto con su Pago Adelantado)' : '';
            messageText = `${greeting} Estimado/a ${clientName}, le confirmo que su declaración de ${obType} correspondiente al período ${displayPeriod} ha sido realizada y procesada exitosamente en el SRI${extraNote}. Le adjunto el comprobante oficial. Saludos cordiales, SC Tributario.`;
        } else if (isCourtesy || isAdvance || isPaid) {
            // Reenvío de Comprobante (Sin mensajes de cobro indebidos)
            messageText = `${greeting} Estimado/a ${clientName}, le comparto nuevamente el comprobante oficial de su declaración de ${obType} correspondiente al período ${displayPeriod}. Saludos cordiales, SC Tributario.`;
        } else if (currentCount === 1) {
            // ETAPA 2: Primer Recordatorio de Pago / Cobro
            messageText = `${greeting} Estimado/a ${clientName}, le recordamos amablemente que mantenemos pendiente el pago de honorarios por su declaración de ${obType} (${displayPeriod}) por un valor de $${fee}. Quedamos atentos a su comprobante de transferencia. Saludos cordiales, SC Tributario.`;
        } else {
            // ETAPA 3+: Seguimiento Insistente de Pago
            messageText = `${greeting} Estimado/a ${clientName}, nos comunicamos para darle seguimiento al saldo pendiente de $${fee} por su declaración de ${obType} (${displayPeriod}). Le agradecemos enormemente su colaboración enviándonos el comprobante de transferencia a la brevedad posible. Saludos cordiales, SC Tributario.`;
        }
        
        let cleanPhone = phone.replace(/\D/g, '');
        if (cleanPhone.startsWith('09')) cleanPhone = '593' + cleanPhone.substring(1);
        if (!cleanPhone.startsWith('593') && cleanPhone.length === 9) cleanPhone = '593' + cleanPhone;

        const whatsappUrl = cleanPhone 
            ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(messageText)}`
            : `https://wa.me/?text=${encodeURIComponent(messageText)}`;

        window.open(whatsappUrl, '_blank');

        // Actualizar el estado de notificación e incrementar el contador de notificaciones
        const freshClient = useAppStore.getState().clients.find(c => c.id === client.id) || client;
        const declarations = freshClient.declarations || [];
        const existingDecl = decl || findDeclarationForOb(declarations, period, obType);
        const nowIso = new Date().toISOString();
        const nextCount = currentCount + 1;

        let updatedDeclarations: Declaration[];
        if (existingDecl) {
            updatedDeclarations = declarations.map(d => {
                const isMatch = (existingDecl && d === existingDecl) || 
                    ((arePeriodsEqual(d.period, period) || d.period === period) && 
                     (d.type === obType || (!d.type && (obType === 'IVA' || obType === 'RENTA'))));
                if (isMatch) {
                    return {
                        ...d,
                        isNotifiedWhatsApp: true,
                        notifiedWhatsAppAt: nowIso,
                        notificationCount: nextCount,
                        updatedAt: nowIso
                    };
                }
                return d;
            });
        } else {
            updatedDeclarations = [
                ...declarations,
                {
                    period,
                    type: obType as TaxObligationType,
                    status: DeclarationStatus.Enviada,
                    isNotifiedWhatsApp: true,
                    notifiedWhatsAppAt: nowIso,
                    notificationCount: 1,
                    updatedAt: nowIso
                }
            ];
        }

        useAppStore.getState().updateClient(client.id, { declarations: updatedDeclarations });

        if (activeCellModal && activeCellModal.client.id === client.id) {
            const updatedDecl = updatedDeclarations.find(d => Boolean(findDeclarationForOb([d], period, obType))) || {
                ...activeCellModal.declaration,
                isNotifiedWhatsApp: true,
                notifiedWhatsAppAt: nowIso,
                notificationCount: nextCount,
                updatedAt: nowIso
            };
            setActiveCellModal({
                ...activeCellModal,
                client: { ...freshClient, declarations: updatedDeclarations },
                declaration: updatedDecl
            });
        }

        toast.success(`Notificación Etapa ${nextCount} enviada a ${clientName}`);
    };

    // Sync mode when navigating between matrix/renta tabs
    React.useEffect(() => {
        setMatrixMode(initialMode);
    }, [initialMode]);

    const handleCopyRuc = (ruc: string, clientName: string) => {
        navigator.clipboard.writeText(ruc).then(() => {
            setCopiedRuc(ruc);
            toast.success(`RUC de ${clientName} copiado al portapapeles`);
            setTimeout(() => setCopiedRuc(null), 2000);
        }).catch(() => {
            // Fallback for older browsers
            const ta = document.createElement('textarea');
            ta.value = ruc;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            setCopiedRuc(ruc);
            toast.success(`RUC de ${clientName} copiado`);
            setTimeout(() => setCopiedRuc(null), 2000);
        });
    };

    const handleCopyKey = (password: string, clientId: string, clientName: string) => {
        navigator.clipboard.writeText(password).then(() => {
            setCopiedKey(clientId);
            toast.success(`Clave SRI de ${clientName} copiada`);
            setTimeout(() => setCopiedKey(null), 2000);
        }).catch(() => {
            setCopiedKey(clientId);
            setTimeout(() => setCopiedKey(null), 2000);
        });
    };

    // Estable entre renders: sin esto, los useMemo de periods/filteredClients se recalculan en cada render
    const today = useMemo(() => new Date(), []);

    // Generar periodos a mostrar
    const periods = useMemo(() => {
        const result: string[] = [];
        const currentYear = today.getFullYear();
        const currentMonth = today.getMonth() + 1; // 1-12

        if (matrixMode === 'RENTA') {
            // Renta: mostrar 3 años fiscales (año anterior, anteanterior, uno más atrás)
            for (let i = 1; i <= 3; i++) {
                result.push((currentYear - i).toString());
            }
            return result;
        }

        if (frequency === 'Mensual') {
            // El mensual solo habilita hasta el mes anterior
            let maxMonth: number;
            if (selectedYear === currentYear) {
                maxMonth = currentMonth - 1;
                if (maxMonth < 1) maxMonth = 0; // Enero: sin meses del año actual
            } else {
                maxMonth = 12;
            }
            for (let m = maxMonth; m >= 1; m--) {
                const monthStr = m < 10 ? `0${m}` : `${m}`;
                result.push(`${selectedYear}-${monthStr}`);
            }
        } else if (frequency === 'Semestral') {
            // Mostrar 3 semestres hacia atrás desde el actual
            const currentSemester = currentMonth <= 6 ? 1 : 2;

            const semList: string[] = [];
            let yr = currentYear;
            let sem = currentSemester;

            const totalNeeded = 3;
            while (semList.length < totalNeeded) {
                sem -= 1;
                if (sem < 1) { sem = 2; yr -= 1; }
                semList.push(`${yr}-S${sem}`);
            }

            const s1Enabled = currentSemester === 1 && currentMonth >= 6;
            const s2Enabled = currentSemester === 2 && currentMonth >= 12;
            if (s1Enabled || s2Enabled) {
                result.push(`${currentYear}-S${currentSemester}`);
            }
            result.push(...semList);
        }
        return result;
    }, [frequency, matrixMode, selectedYear, today]);

    const findDeclarationForOb = (clientDeclarations: Declaration[], period: string, obType: string) => {
        return clientDeclarations.find(dh => {
            let targetPeriod = period;
            if (obType === 'ICE') {
                targetPeriod = `${period}:ICE`;
            } else if (obType === 'ANEXO') {
                if (matrixMode === 'RENTA') {
                    targetPeriod = `${period}:GAP`;
                } else {
                    targetPeriod = `${period}:ANEXO_ICE`;
                }
            } else if (obType === 'PVP') {
                targetPeriod = `${period}:PVP`;
            } else if (obType === 'DEVOLUCION') {
                targetPeriod = `${period}:DEV`;
            }
            const matchPeriod = dh.period === targetPeriod || dh.period === period || arePeriodsEqual(dh.period, targetPeriod) || arePeriodsEqual(dh.period, period) || dh.period === targetPeriod.replace(':', '-');
            const matchType = dh.type === obType || (!dh.type && (obType === 'IVA' || obType === 'RENTA'));
            return matchPeriod && matchType;
        });
    };

    // ── Exportar la matriz a Excel (21-nov-2026) ─────────────────────────────
    // Lo mismo que se ve en pantalla (filtros, modo y año), con las MISMAS reglas
    // de las celdas: declarado = comprobante, Enviada o Pagada (cobrar no es
    // declarar); vencido = venció y no está declarado. xlsx se carga a pedido.
    const exportarExcel = async () => {
        try {
            const xlsx = await import('xlsx');
            const columnasPeriodo = periods.map((p) => formatPeriodForDisplay(p));
            const resumen = periods.map(() => ({ conObligacion: 0, declarados: 0, conComprobante: 0, pendientes: 0, vencidos: 0 }));
            const filas: (string | number)[][] = [[
                'N°', 'Cliente', 'RUC', '9.º dígito', 'Régimen', 'Frecuencia IVA', ...columnasPeriodo, 'Pendientes', 'Vencidos',
            ]];

            filteredClients.forEach((client, n) => {
                let pendientes = 0;
                let vencidos = 0;
                const celdas = periods.map((p, i) => {
                    if (isPeriodBeforeClientStart(client, p)) return 'No aplica';
                    const obligaciones = getObligationsForPeriod(client, p);
                    if (obligaciones.length === 0) return '—';
                    const partes = obligaciones.map((ob) => {
                        const d = findDeclarationForOb(client.declarations || [], p, ob.type);
                        const conPdf = !!d?.proof_file;
                        const declarado = conPdf || d?.status === DeclarationStatus.Enviada || d?.status === DeclarationStatus.Pagada;
                        const cobrado = !!d?.is_paid || d?.status === DeclarationStatus.Pagada;
                        const vencido = !declarado && isPast(getDueDateForPeriod(client, p) || new Date());
                        resumen[i].conObligacion++;
                        if (declarado) resumen[i].declarados++;
                        if (conPdf) resumen[i].conComprobante++;
                        if (!declarado) {
                            if (vencido) { resumen[i].vencidos++; vencidos++; } else { resumen[i].pendientes++; pendientes++; }
                        }
                        const estado = declarado ? (conPdf ? 'Declarado' : 'Enviado sin PDF') : (vencido ? 'VENCIDO' : 'Pendiente');
                        const texto = `${estado} · ${cobrado ? 'cobrado' : 'por cobrar'}`;
                        return obligaciones.length > 1 ? `${ob.type}: ${texto}` : texto;
                    });
                    return partes.join(' / ');
                });
                filas.push([
                    n + 1,
                    client.name,
                    client.ruc,
                    getNinthDigit(client.ruc),
                    String(client.regime || ''),
                    String(client.taxProfile?.ivaFrequency || ''),
                    ...celdas,
                    pendientes,
                    vencidos,
                ]);
            });

            const hojaMatriz = xlsx.utils.aoa_to_sheet(filas);
            hojaMatriz['!cols'] = [{ wch: 5 }, { wch: 38 }, { wch: 15 }, { wch: 9 }, { wch: 22 }, { wch: 14 }, ...periods.map(() => ({ wch: 26 })), { wch: 11 }, { wch: 10 }];
            hojaMatriz['!freeze'] = { xSplit: 2, ySplit: 1 } as any;

            const hojaResumen = xlsx.utils.aoa_to_sheet([
                ['Período', 'Con obligación', 'Declarados', 'Con comprobante', 'Pendientes', 'Vencidos', '% declarado'],
                ...periods.map((p, i) => {
                    const r = resumen[i];
                    return [formatPeriodForDisplay(p), r.conObligacion, r.declarados, r.conComprobante, r.pendientes, r.vencidos,
                        r.conObligacion ? Math.round((r.declarados / r.conObligacion) * 100) + '%' : '—'];
                }),
                [],
                [`Exportado el ${format(new Date(), "d 'de' MMMM 'de' yyyy, HH:mm", { locale: es })} · ${filteredClients.length} clientes · modo ${matrixMode} · año ${selectedYear}`],
            ]);
            hojaResumen['!cols'] = [{ wch: 18 }, { wch: 15 }, { wch: 12 }, { wch: 16 }, { wch: 12 }, { wch: 10 }, { wch: 12 }];

            const libro = xlsx.utils.book_new();
            xlsx.utils.book_append_sheet(libro, hojaMatriz, 'Matriz');
            xlsx.utils.book_append_sheet(libro, hojaResumen, 'Resumen');
            xlsx.writeFile(libro, `Matriz_${matrixMode}_${selectedYear}_${format(new Date(), 'yyyy-MM-dd')}.xlsx`);
            toast.success(`Matriz exportada: ${filteredClients.length} clientes`);
        } catch (err: any) {
            console.error('Exportar matriz a Excel:', err);
            toast.error(`No se pudo exportar la matriz: ${err?.message || err}`);
        }
    };

    // Check if client has uploaded all proofs for the displayed matrix periods
    const isClientCompletedForPeriod = (client: Client, p: string) => {
        if (isPeriodBeforeClientStart(client, p)) return true;
        const obligations = getObligationsForPeriod(client, p);
        if (obligations.length === 0) return true;
        const declarations = client.declarations || [];
        return obligations.every(ob => {
            const d = findDeclarationForOb(declarations, p, ob.type);
            return d && (d.status === DeclarationStatus.Enviada || d.status === DeclarationStatus.Pagada || !!d.proof_file) && d.proof_file;
        });
    };

    const isClientUpToDate = (client: Client) => {
        return periods.every(p => isClientCompletedForPeriod(client, p));
    };

    const getClientOldestPendingPeriod = useCallback((client: Client): string | null => {
        // Orden cronológico estricto: el más antiguo primero (ej. 2026-05 antes que 2026-08)
        const sortedPeriods = [...periods].sort((a, b) => a.localeCompare(b));
        for (const p of sortedPeriods) {
            if (isPeriodBeforeClientStart(client, p)) continue;
            const obligations = getObligationsForPeriod(client, p);
            if (obligations.length === 0) continue;
            const declarations = client.declarations || [];
            const isMissing = obligations.some(ob => {
                const d = findDeclarationForOb(declarations, p, ob.type);
                // 21-dic-2026 · mismo criterio que estadoDelMes (fuente única)
                const isDone = estadoDelMes(client, p).declarado;
                return !isDone;
            });
            if (isMissing) return p;
        }
        return null;
    }, [periods]);

    // Período del anexo ICE que falta subir: el primero cuyo ANEXO no tiene comprobante.
    const periodoAnexoIcePendiente = (client: Client): string | null => {
        const ordenados = [...periods].sort((a, b) => a.localeCompare(b));
        const decls = client.declarations || [];
        const anexos = (client.taxProfile as any)?.ice_anexos || {};
        for (const p of ordenados) {
            if (isPeriodBeforeClientStart(client, p)) continue;
            const obs = getObligationsForPeriod(client, p);
            const obAnexo = obs.find((ob) => ob.type === 'ANEXO' || ob.type === 'ANEXO_ICE');
            if (!obAnexo) continue;
            const esIce = /ice/i.test(obAnexo.label || '') || llevaIce(client);
            if (!esIce) continue;
            const hecho = Boolean(anexos[p]);
            if (!hecho) return p;
        }
        // Si no hay obligación ANEXO marcada pero el cliente lleva ICE en los
        // datos (config o ventas), igual ofrecemos el mes que toca.
        if (llevaIce(client)) {
            const hoy = new Date();
            const prev = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
            const mes = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
            if (!anexos[mes]) return mes;
        }
        return null;
    };

    const getClientPendingPeriods = useCallback((client: Client): string[] => {
        const sortedPeriods = [...periods].sort((a, b) => a.localeCompare(b));
        const missing: string[] = [];
        for (const p of sortedPeriods) {
            if (isPeriodBeforeClientStart(client, p)) continue;
            const obligations = getObligationsForPeriod(client, p);
            if (obligations.length === 0) continue;
            const declarations = client.declarations || [];
            const hasMissing = obligations.some(ob => {
                const d = findDeclarationForOb(declarations, p, ob.type);
                const isDone = estadoDelMes(client, p).declarado;
                return !isDone;
            });
            if (hasMissing) missing.push(p);
        }
        return missing;
    }, [periods]);

    const handleOpenSriPortal = (client: Client, e?: React.MouseEvent, specificPeriod?: string) => {
        if (e) e.stopPropagation();

        const oldestPending = getClientOldestPendingPeriod(client);
        const targetP = specificPeriod || oldestPending || periods[0] || '';

        try {
            const credentialsPayload = {
                ruc: client.ruc,
                password: client.sriPassword || '',
                name: client.name,
                period: targetP,
                timestamp: Date.now()
            };
            localStorage.setItem('sri_active_credentials', JSON.stringify(credentialsPayload));

            if (client.sriPassword) {
                navigator.clipboard.writeText(`${client.ruc}\t${client.sriPassword}`);
            } else {
                navigator.clipboard.writeText(client.ruc);
            }
        } catch (err) {
            console.error("Error setting active SRI credentials:", err);
        }

        sendToSRIExtension(client, targetP);

        const periodLabel = targetP ? formatPeriodForDisplay(targetP).replace('IVA ', '') : 'período activo';
        toast.success(
            `🔑 Credenciales de ${client.name} enviadas a Nueva Luz 3.0 para ${periodLabel}${oldestPending && !specificPeriod ? ' (Período más antiguo pendiente)' : ''}. RUC: ${client.ruc} ${client.sriPassword ? '· Clave lista' : ''}`
        );

        window.open("https://srienlinea.sri.gob.ec/sri-en-linea/inicio/NAT", "_blank");
    };

    const handleDirectSriSession = (client: Client, e?: React.MouseEvent) => {
        if (e) e.stopPropagation();
        if (!client.sriPassword) {
            toast.warning(`El cliente ${client.name} no posee clave SRI registrada para iniciar sesión.`);
            return;
        }
        sendDirectLoginToExtension(client);
        toast.success(`🌐 Abriendo perfil del SRI de ${client.name} (${client.ruc}) en modo sesión directa.`);
    };

    const handleLaunchMultiMonthBacklog = (client: Client, specificList?: string[]) => {
        const pendings = specificList && specificList.length > 0 ? specificList : getClientPendingPeriods(client);
        if (pendings.length === 0) {
            toast.info(`No hay períodos pendientes para ${client.name}.`);
            return;
        }

        // Orden cronológico estricto: el más antiguo primero para arrastrar crédito tributario (casillero 601)
        const sortedPendings = [...pendings].sort((a, b) => a.localeCompare(b));
        const oldest = sortedPendings[0];

        // Construir la cola en cadena para la extensión
        const batchQueue = sortedPendings.map(period => ({
            ruc: client.ruc,
            password: client.sriPassword || '',
            name: `${client.name} (${period})`,
            period: period
        }));

        const oldestPeriodWorkflow = parsePeriodToWorkflowPeriod(oldest);

        // Enviar a la extensión vía puente
        const payload = {
            source: 'SC_PRO_DASHBOARD',
            type: 'SRI_START_BATCH_DECLARATION',
            data: {
                clients: batchQueue,
                mode: 'declare',
                targetPeriod: oldest,
                workflowPeriod: oldestPeriodWorkflow ? { year: oldestPeriodWorkflow.year, monthIndex: oldestPeriodWorkflow.monthIndex } : undefined,
                timestamp: Date.now(),
                portalAlreadyOpened: true
            }
        };

        window.postMessage(payload, "*");
        localStorage.setItem('sc_batch_declaration_queue', JSON.stringify(payload.data));

        // Preparar credenciales activas del primer periodo
        try {
            const credentialsPayload = {
                ruc: client.ruc,
                password: client.sriPassword || '',
                name: client.name,
                period: oldest,
                timestamp: Date.now()
            };
            localStorage.setItem('sri_active_credentials', JSON.stringify(credentialsPayload));
            if (client.sriPassword) {
                navigator.clipboard.writeText(`${client.ruc}\t${client.sriPassword}`);
            }
        } catch (e) {}

        toast.success(
            `🚀 Iniciando resolución en cadena de ${sortedPendings.length} meses (${sortedPendings.join(' ➔ ')}) para ${client.name}. Primero: ${oldest}.`
        );

        window.open("https://srienlinea.sri.gob.ec/sri-en-linea/inicio/NAT", "_blank");
    };

    const handleSortByPeriod = (p: string) => {
        if (sortPeriod === p) {
            if (sortDirection === 'missing_first') {
                setSortDirection('completed_first');
            } else if (sortDirection === 'completed_first') {
                setSortPeriod(null);
                setSortDirection(null);
            }
        } else {
            setSortPeriod(p);
            setSortDirection('missing_first');
        }
    };

    const filteredClients = useMemo(() => {
        const hasPriorityDeclaration = (c: Client) => {
            return (c.declarations || []).some(d => d.isPriority && d.status === DeclarationStatus.Pendiente);
        };

        return clients.filter(c => {
            if (c.requiresDeclarations === false || c.clientType === 'solo_plan') {
                return false;
            }

            if (filterPastYearDebts) {
                const pastDebts = getClientPastYearDebts(c, selectedYear);
                if (pastDebts.length === 0) return false;
            }

            if (selectedDigitFilter !== null) {
                const digit = getNinthDigit(c.ruc);
                if (digit !== selectedDigitFilter) return false;
            }

            if (searchTerm.trim()) {
                const q = searchTerm.toLowerCase().trim();
                const matchName = c.name.toLowerCase().includes(q) || (c.tradeName && c.tradeName.toLowerCase().includes(q));
                const matchRuc = c.ruc.includes(q);
                if (!matchName && !matchRuc) return false;
            }

            // 19-dic-2026: filtro por régimen (Popular / Emprendedor / General)
            if (regimeFiltro !== 'todos') {
                if (regimenDelCliente(c).key !== regimeFiltro) return false;
            }

            const clientFreq = c.taxProfile?.ivaFrequency ||
                (c.regime === TaxRegime.RimpeEmprendedor ? 'Semestral' :
                 c.regime === TaxRegime.RimpeNegocioPopular ? 'Ninguno' : 'Mensual');

            const isActive = !c.isDeleted && c.isActive;

            if (matrixMode === 'RENTA') {
                const hasRenta = c.taxProfile?.requiresAnnualRenta ||
                    c.regime === TaxRegime.RimpeEmprendedor ||
                    c.regime === TaxRegime.RimpeNegocioPopular ||
                    c.regime === TaxRegime.General;
                return isActive && hasRenta;
            }

            if (matrixMode === 'IVA') {
                return isActive && clientFreq === frequency;
            }

            return isActive;
        }).sort((a, b) => {
            const priorityA = hasPriorityDeclaration(a);
            const priorityB = hasPriorityDeclaration(b);
            if (priorityA !== priorityB) {
                return priorityA ? -1 : 1;
            }

            // Group by Frequency when searching
            if (searchTerm.trim() && matrixMode === 'IVA') {
                const getFreqWeight = (c: Client) => {
                    const freq = c.taxProfile?.ivaFrequency || (c.regime === TaxRegime.RimpeEmprendedor ? 'Semestral' : c.regime === TaxRegime.RimpeNegocioPopular ? 'Ninguno' : 'Mensual');
                    return freq === 'Mensual' ? 1 : freq === 'Semestral' ? 2 : 3;
                };
                const fwA = getFreqWeight(a);
                const fwB = getFreqWeight(b);
                if (fwA !== fwB) return fwA - fwB;
            }

            // Custom Period Sorting
            if (sortPeriod && sortDirection) {
                const isCompletedA = isClientCompletedForPeriod(a, sortPeriod);
                const isCompletedB = isClientCompletedForPeriod(b, sortPeriod);
                
                if (isCompletedA !== isCompletedB) {
                    if (sortDirection === 'missing_first') {
                        return isCompletedA ? 1 : -1;
                    } else {
                        return isCompletedA ? -1 : 1;
                    }
                }
            }

            if (isWorkspaceMode) {
                const upToDateA = isClientUpToDate(a);
                const upToDateB = isClientUpToDate(b);
                if (upToDateA !== upToDateB) {
                    return upToDateA ? 1 : -1;
                }
            }

            // Ordenamiento por Semáforo / Color del Cliente (Naranja, Rojo, Verde)
            if (sortOption.startsWith('color_')) {
                const getWeight = (c: Client) => {
                    const comp = getClientCompliance(c, today, (frequency === 'Ninguno' ? 'all' : frequency) as any);
                    const color = comp.overallColor;
                    if (sortOption === 'color_orange') {
                        if (color === 'orange') return 1;
                        if (color === 'red') return 2;
                        if (color === 'yellow') return 3;
                        if (color === 'green') return 4;
                        return 5;
                    }
                    if (sortOption === 'color_red') {
                        if (color === 'red') return 1;
                        if (color === 'orange') return 2;
                        if (color === 'yellow') return 3;
                        if (color === 'green') return 4;
                        return 5;
                    }
                    if (sortOption === 'color_green') {
                        if (color === 'green') return 1;
                        if (color === 'orange') return 2;
                        if (color === 'yellow') return 3;
                        if (color === 'red') return 4;
                        return 5;
                    }
                    if (sortOption === 'color_priority') {
                        const prio: Record<string, number> = { red: 1, orange: 2, yellow: 3, green: 4, gray: 5 };
                        return prio[color] || 5;
                    }
                    return 5;
                };

                const weightA = getWeight(a);
                const weightB = getWeight(b);
                if (weightA !== weightB) {
                    return weightA - weightB;
                }
            }

            if (sortOption === 'alphabetical') {
                const nameA = a.tradeName || a.name;
                const nameB = b.tradeName || b.name;
                return nameA.localeCompare(nameB);
            }

            const digitA = parseInt(a.ruc[8], 10) === 0 ? 10 : parseInt(a.ruc[8], 10);
            const digitB = parseInt(b.ruc[8], 10) === 0 ? 10 : parseInt(b.ruc[8], 10);
            return digitA - digitB || (a.tradeName || a.name).localeCompare(b.tradeName || b.name);
        });
    }, [clients, frequency, matrixMode, isWorkspaceMode, filterPastYearDebts, selectedYear, periods, sortPeriod, sortDirection, selectedDigitFilter, sortOption, searchTerm, regimeFiltro]);

    const alternativeFrequencyMatches = useMemo(() => {
        if (!searchTerm.trim() || matrixMode !== 'IVA') return { count: 0, targetFreq: null as IvaFrequency | null };
        const q = searchTerm.toLowerCase().trim();
        const otherFreq: IvaFrequency = frequency === 'Mensual' ? 'Semestral' : 'Mensual';
        const matches = clients.filter(c => {
            if (c.requiresDeclarations === false || c.clientType === 'solo_plan' || !c.isActive || c.isDeleted) return false;
            const matchName = c.name.toLowerCase().includes(q) || (c.tradeName && c.tradeName.toLowerCase().includes(q));
            const matchRuc = c.ruc.includes(q);
            if (!matchName && !matchRuc) return false;
            const cFreq = c.taxProfile?.ivaFrequency || (c.regime === TaxRegime.RimpeEmprendedor ? 'Semestral' : c.regime === TaxRegime.RimpeNegocioPopular ? 'Ninguno' : 'Mensual');
            return cFreq === otherFreq;
        });
        return { count: matches.length, targetFreq: otherFreq, clients: matches };
    }, [clients, searchTerm, matrixMode, frequency]);

    const batchType = matrixMode === 'RENTA' ? 'renta' : (frequency === 'Mensual' ? 'mensual' : 'semestral');
    const batchTargetPeriod = targetPeriodForDeclaration(batchType);

    // 🛡️ Contribuyentes verdaderamente PENDIENTES de declarar para este período
    // Excluye automáticamente a los que ya tienen comprobante guardado (evita repetir desde #1 Chávez)
    const pendingBucleClients = useMemo(() => {
        return filteredClients.filter(c => {
            if (isPeriodBeforeClientStart(c, batchTargetPeriod)) return false;
            if (c.requiresDeclarations === false || c.clientType === 'solo_plan') return false;
            if (c.isActive === false || c.isDeleted) return false;
            return !isClientCompletedForPeriod(c, batchTargetPeriod);
        });
    }, [filteredClients, batchTargetPeriod, periods]);

    // Contribuyentes a los que les falta recuperar su comprobante PDF oficial
    const missingPdfBucleClients = useMemo(() => {
        return filteredClients.filter(c => {
            if (isPeriodBeforeClientStart(c, batchTargetPeriod)) return false;
            if (c.requiresDeclarations === false || c.clientType === 'solo_plan') return false;
            if (c.isActive === false || c.isDeleted) return false;
            const obligations = getObligationsForPeriod(c, batchTargetPeriod);
            if (obligations.length === 0) return false;
            const declarations = c.declarations || [];
            return obligations.some(ob => {
                const d = findDeclarationForOb(declarations, batchTargetPeriod, ob.type);
                return !d?.proof_file?.url && !d?.proof_file;
            });
        });
    }, [filteredClients, batchTargetPeriod, periods]);

    const clientsWithPastDebtsCount = useMemo(() => {
        return clients.filter(c => {
            if (c.requiresDeclarations === false || c.clientType === 'solo_plan') return false;
            return getClientPastYearDebts(c, selectedYear).length > 0;
        }).length;
    }, [clients, selectedYear]);

    const allPastYearsDebtsTotalAmount = useMemo(() => {
        let total = 0;
        clients.forEach(c => {
            if (c.requiresDeclarations === false || c.clientType === 'solo_plan') return;
            const debts = getClientPastYearDebts(c, selectedYear);
            debts.forEach(d => {
                total += getClientServiceFee(c, serviceFees, d.period);
            });
        });
        return total;
    }, [clients, selectedYear, serviceFees]);

    // Liquidar de una sola vez TODAS las deudas de años anteriores para toda la matriz
    const handleLiquidateAllPastYearsGlobal = () => {
        const clientsWithDebts = clients.filter(c => {
            if (c.requiresDeclarations === false || c.clientType === 'solo_plan') return false;
            return getClientPastYearDebts(c, selectedYear).length > 0;
        });

        if (clientsWithDebts.length === 0) {
            toast.info("No hay deudas de años anteriores pendientes por liquidar.");
            return;
        }

        let totalPeriods = 0;
        clientsWithDebts.forEach(c => {
            totalPeriods += getClientPastYearDebts(c, selectedYear).length;
        });

        const confirmMsg = `¿Desea liquidar TODAS las deudas de años anteriores de una sola vez?\n\n• Clientes: ${clientsWithDebts.length}\n• Períodos adeudados: ${totalPeriods}\n• Monto Total: $${allPastYearsDebtsTotalAmount.toFixed(2)}\n\nEsta acción marcará como pagados todos los períodos anteriores al año fiscal ${selectedYear}.`;
        if (!window.confirm(confirmMsg)) return;

        const nowIso = new Date().toISOString();
        clientsWithDebts.forEach(client => {
            const debts = getClientPastYearDebts(client, selectedYear);
            const freshClient = clients.find(c => c.id === client.id) || client;
            let updatedHistory = [...(freshClient.declarations || [])];

            debts.forEach(pastDecl => {
                const idx = updatedHistory.findIndex(dh => dh.period === pastDecl.period && (dh.type || 'IVA') === (pastDecl.type || 'IVA'));
                if (idx !== -1) {
                    updatedHistory[idx] = {
                        ...updatedHistory[idx],
                        is_paid: true,
                        paidAt: nowIso,
                        status: estadoAlCobrar(updatedHistory[idx]),
                        updatedAt: nowIso
                    };
                } else {
                    updatedHistory.push({
                        ...pastDecl,
                        is_paid: true,
                        paidAt: nowIso,
                        status: estadoAlCobrar(pastDecl),
                        updatedAt: nowIso
                    });
                }
                if (onTogglePayment) {
                    onTogglePayment(client, pastDecl.period, (pastDecl.type as any) || 'IVA', true);
                }
            });

            useAppStore.getState().updateClient(freshClient.id, { declarations: updatedHistory });
        });

        toast.success(`🎉 Se liquidaron con éxito ${totalPeriods} períodos de años anteriores en ${clientsWithDebts.length} clientes ($${allPastYearsDebtsTotalAmount.toFixed(2)}) de una sola vez.`);
    };

    // ── SUPER DOCK DE COMPROBANTES MASIVOS & SELECCIÓN ──
    const [selectedClientIds, setSelectedClientIds] = useState<string[]>([]);
    const isAllSelected = filteredClients.length > 0 && selectedClientIds.length === filteredClients.length;

    const handleToggleSelectAll = () => {
        if (isAllSelected) {
            setSelectedClientIds([]);
        } else {
            setSelectedClientIds(filteredClients.map(c => c.id));
        }
    };

    const handleToggleSelectClient = (clientId: string) => {
        setSelectedClientIds(prev =>
            prev.includes(clientId) ? prev.filter(id => id !== clientId) : [...prev, clientId]
        );
    };

    const handleBulkPrint = async () => {
        const selectedClientsList = clients.filter(c => selectedClientIds.includes(c.id));
        if (selectedClientsList.length === 0) {
            toast.info("Seleccione al menos un cliente para imprimir.");
            return;
        }

        const proofList: { clientName: string; ruc: string; period: string; url?: string; hasPdf: boolean }[] = [];
        const activePeriod = periods[0] || '';
        const mainObType = matrixMode === 'RENTA' ? 'RENTA' : 'IVA';

        selectedClientsList.forEach(client => {
            const decls = client.declarations || [];
            const d = findDeclarationForOb(decls, activePeriod, mainObType);
            if (d?.proof_file) {
                proofList.push({
                    clientName: client.tradeName || client.name,
                    ruc: client.ruc,
                    period: d.period || activePeriod,
                    url: d.proof_file.url || undefined,
                    hasPdf: true
                });
            }
        });

        if (proofList.length === 0) {
            toast.warning("Ninguno de los clientes seleccionados posee un archivo PDF de comprobante en el periodo seleccionado.");
            return;
        }

        const printWin = window.open('', '_blank');
        if (!printWin) {
            toast.error("Por favor, permita las ventanas emergentes en su navegador.");
            return;
        }

        // Buckets privados: firmar las URLs públicas antes de imprimir
        const resolvedProofs = await Promise.all(proofList.map(async (item) =>
            item.url ? { ...item, url: await signPublicStorageUrl(item.url) } : item
        ));

        printWin.document.write(`
            <!DOCTYPE html>
            <html lang="es">
            <head>
                <title>Lote_Impresion_Comprobantes_SRI</title>
                <meta charset="utf-8" />
                <style>
                    body { font-family: 'Inter', system-ui, sans-serif; background: #0f172a; color: white; margin: 0; padding: 24px; }
                    .header { display: flex; justify-content: space-between; align-items: center; background: #1e293b; padding: 16px 24px; border-radius: 16px; border: 1px solid rgba(255,255,255,0.1); margin-bottom: 24px; }
                    .title { font-size: 18px; font-weight: 900; }
                    .subtitle { font-size: 11px; color: #94a3b8; margin-top: 2px; }
                    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(350px, 1fr)); gap: 16px; }
                    .card { background: #1e293b; border: 1px solid rgba(255,255,255,0.1); border-radius: 16px; padding: 16px; display: flex; flex-direction: column; justify-content: space-between; }
                    .client-name { font-size: 14px; font-weight: 800; color: #38bdf8; }
                    .meta { font-size: 11px; color: #94a3b8; margin-top: 4px; font-family: monospace; }
                    .btn { background: #2563eb; color: white; border: none; padding: 8px 16px; border-radius: 10px; font-size: 11px; font-weight: 800; cursor: pointer; text-decoration: none; display: inline-block; text-align: center; }
                    .btn-green { background: #10b981; }
                    iframe { width: 100%; height: 320px; border: 1px solid rgba(255,255,255,0.1); border-radius: 12px; margin: 12px 0; background: #fff; }
                    @media print { .no-print { display: none !important; } }
                </style>
            </head>
            <body>
                <div class="header no-print">
                    <div>
                        <div class="title">🖨️ Lote de Impresión - Comprobantes SRI</div>
                        <div class="subtitle">${resolvedProofs.length} Comprobantes Listos de Supabase Storage</div>
                    </div>
                    <div style="display: flex; gap: 10px;">
                        <button onclick="window.print()" class="btn btn-green">🖨️ Imprimir Todo</button>
                        <button onclick="window.close()" class="btn" style="background:#475569;">Cerrar</button>
                    </div>
                </div>
                <div class="grid">
                    ${resolvedProofs.map(item => `
                        <div class="card">
                            <div>
                                <div class="client-name">${item.clientName}</div>
                                <div class="meta">RUC: ${item.ruc} | Periodo: ${item.period}</div>
                                ${item.url ? `<iframe src="${item.url}"></iframe>` : '<div style="padding:15px; background:#0f172a; border-radius:8px; font-size:11px; text-align:center;">Comprobante registrado sin URL directa de Storage</div>'}
                            </div>
                            ${item.url ? `<a href="${item.url}" target="_blank" class="btn">Abrir PDF Original</a>` : ''}
                        </div>
                    `).join('')}
                </div>
            </body>
            </html>
        `);

        toast.success(`Abriendo lote de ${proofList.length} comprobantes para impresión.`);
    };

    const handleBulkDownload = async () => {
        const selectedClientsList = clients.filter(c => selectedClientIds.includes(c.id));
        if (selectedClientsList.length === 0) {
            toast.info("Seleccione al menos un cliente.");
            return;
        }

        const activePeriod = periods[0] || '';
        const mainObType = matrixMode === 'RENTA' ? 'RENTA' : 'IVA';
        let count = 0;

        for (const client of selectedClientsList) {
            const decls = client.declarations || [];
            const d = findDeclarationForOb(decls, activePeriod, mainObType);
            if (d?.proof_file) {
                const fileName = `Declaracion_${mainObType}_${client.ruc}_${d.period || activePeriod}.pdf`;
                const ok = await downloadStoredFile(d.proof_file, fileName);
                if (ok) count++;
            }
        }

        if (count > 0) {
            toast.success(`📥 ${count} comprobantes descargados correctamente.`);
        } else {
            toast.warning("No se encontraron archivos PDF de comprobantes en los clientes seleccionados para este periodo.");
        }
    };

    const handleBulkMarkNotified = async () => {
        const selectedClientsList = clients.filter(c => selectedClientIds.includes(c.id));
        if (selectedClientsList.length === 0) {
            toast.info("Seleccione al menos un cliente.");
            return;
        }

        const activePeriod = periods[0] || '';
        const mainObType = matrixMode === 'RENTA' ? 'RENTA' : 'IVA';
        const nowIso = new Date().toISOString();

        for (const client of selectedClientsList) {
            const decls = client.declarations || [];
            const existingDecl = findDeclarationForOb(decls, activePeriod, mainObType);

            let updatedDecls: Declaration[];
            if (existingDecl) {
                updatedDecls = decls.map(d => {
                    if (arePeriodsEqual(d.period, activePeriod) && (d.type === mainObType || !d.type)) {
                        return {
                            ...d,
                            isNotifiedWhatsApp: true,
                            notifiedWhatsAppAt: nowIso,
                            notificationCount: (d.notificationCount || 0) + 1,
                            updatedAt: nowIso
                        };
                    }
                    return d;
                });
            } else {
                updatedDecls = [
                    ...decls,
                    {
                        period: activePeriod,
                        type: mainObType as TaxObligationType,
                        status: DeclarationStatus.Enviada,
                        isNotifiedWhatsApp: true,
                        notifiedWhatsAppAt: nowIso,
                        notificationCount: 1,
                        updatedAt: nowIso
                    }
                ];
            }
            await useAppStore.getState().updateClient(client.id, { declarations: updatedDecls });
        }

        toast.success(`✅ ${selectedClientsList.length} clientes marcados como NOTIFICADOS.`);
    };

    // Abre la sala de envío, que atiende de a uno.
    //
    // Antes esto llamaba a `window.open` una vez por cliente seleccionado, en
    // el mismo tick. El navegador deja pasar dos o tres y bloquea el resto SIN
    // avisar — y el código marcaba a los veintisiete como notificados igual.
    // O sea: los clientes quedaban registrados como avisados sin haber
    // recibido nada, que es la peor forma posible de fallar.
    const handleBulkWhatsAppNotify = () => {
        if (selectedClientIds.length === 0) {
            toast.info("Seleccione al menos un cliente.");
            return;
        }
        setSalaAbierta(true);
    };

    const [salaAbierta, setSalaAbierta] = useState(false);

    const totalFiltered = filteredClients.length;
    const activePeriodForKpi = periods[0] || '';
    const mainObTypeForKpi = matrixMode === 'RENTA' ? 'RENTA' : 'IVA';

    const compliantClientsCount = useMemo(() => {
        return filteredClients.filter(c => isClientUpToDate(c)).length;
    }, [filteredClients, periods]);

    const complianceRate = totalFiltered > 0 ? Math.round((compliantClientsCount / totalFiltered) * 100) : 100;

    const pendingDeclarationsCount = useMemo(() => {
        return filteredClients.filter(c => !isClientCompletedForPeriod(c, activePeriodForKpi)).length;
    }, [filteredClients, activePeriodForKpi]);

    const cloudStoredPdfsCount = useMemo(() => {
        let count = 0;
        filteredClients.forEach(c => {
            (c.declarations || []).forEach(d => {
                if (d.proof_file && (d.proof_file.url || d.proof_file.name)) count++;
            });
        });
        return count;
    }, [filteredClients]);

    return (
        <div className="space-y-6 animate-fade-in">
            {salaAbierta && (
                <SalaDeEnvio
                    clients={clients.filter(c => selectedClientIds.includes(c.id))}
                    period={periods[0] || ''}
                    obType={matrixMode === 'RENTA' ? 'RENTA' : 'IVA'}
                    onClose={() => setSalaAbierta(false)}
                />
            )}
            {/* Executive Stitch Glassmorphic KPI Cards */}
            <div className="panel-cascada grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {/* Card 1: Total Clientes */}
                <div className="panel-tarjeta bg-[#051424]/90 backdrop-blur-2xl border border-white/10 border-t-white/20 rounded-3xl p-5 relative overflow-hidden group hover:border-[#2B6AFF]/40 transition-all shadow-2xl">
                    <div className="absolute top-0 right-0 w-28 h-28 bg-[#2B6AFF]/10 rounded-full blur-2xl group-hover:bg-[#2B6AFF]/20 transition-all" />
                    <div className="flex justify-between items-start relative z-10">
                        <span className="text-[10px] font-bold uppercase tracking-widest text-slate-400 font-mono">Total Clientes</span>
                        <div className="p-2.5 rounded-2xl bg-[#2B6AFF]/15 border border-[#2B6AFF]/30 text-[#2B6AFF] shadow-sm">
                            <LucideIcons.Users size={16} />
                        </div>
                    </div>
                    <div className="mt-3 relative z-10 flex items-baseline gap-2">
                        <span className="text-3xl font-black text-white font-mono"><CountUp to={totalFiltered} duration={1000} /></span>
                        <span className="text-[10px] font-bold text-slate-400 font-mono">
                            {matrixMode === 'RENTA' ? 'Renta Activa' : frequency}
                        </span>
                    </div>
                    <div className="mt-2 text-[10px] font-medium text-slate-400/90 flex items-center gap-1.5 font-mono">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#00A896] shadow-[0_0_8px_rgba(0,168,150,0.8)]" />
                        <span>Portafolio fiscal en seguimiento</span>
                    </div>
                </div>

                {/* Card 2: % Al Día */}
                <div className="panel-tarjeta bg-[#051424]/90 backdrop-blur-2xl border border-white/10 border-t-white/20 rounded-3xl p-5 relative overflow-hidden group hover:border-[#00A896]/40 transition-all shadow-2xl">
                    <div className="absolute top-0 right-0 w-28 h-28 bg-[#00A896]/10 rounded-full blur-2xl group-hover:bg-[#00A896]/20 transition-all" />
                    <div className="flex justify-between items-start relative z-10">
                        <span className="text-[10px] font-bold uppercase tracking-widest text-[#00A896] font-mono">% Cumplimiento SRI</span>
                        <div className="p-2.5 rounded-2xl bg-[#00A896]/15 border border-[#00A896]/30 text-[#00A896] shadow-sm">
                            <LucideIcons.ShieldCheck size={16} />
                        </div>
                    </div>
                    <div className="mt-3 relative z-10 flex items-baseline gap-2">
                        <span className="text-3xl font-black text-[#00A896] font-mono">{complianceRate}%</span>
                        <span className="text-[10px] font-bold text-slate-400 font-mono">({compliantClientsCount} al día)</span>
                    </div>
                    <div className="mt-2 w-full bg-slate-900 rounded-full h-2 overflow-hidden border border-white/5">
                        <div 
                            className="bg-gradient-to-r from-[#00A896] to-teal-400 h-full rounded-full transition-all duration-500 shadow-[0_0_10px_rgba(0,168,150,0.4)]" 
                            style={{ width: `${complianceRate}%` }} 
                        />
                    </div>
                </div>

                {/* Card 3: Pendientes del Periodo */}
                <div className={`panel-tarjeta bg-[#051424]/90 backdrop-blur-2xl border rounded-3xl p-5 relative overflow-hidden group shadow-2xl ${
                    pendingDeclarationsCount > 0 
                        ? 'border-amber-500/40 hover:border-amber-500/60' 
                        : 'border-white/10 border-t-white/20 hover:border-[#00A896]/40'
                }`}>
                    <div className="absolute top-0 right-0 w-28 h-28 bg-amber-500/10 rounded-full blur-2xl group-hover:bg-amber-500/20 transition-all" />
                    <div className="flex justify-between items-start relative z-10">
                        <span className="text-[10px] font-bold uppercase tracking-widest text-amber-400 font-mono">Pendientes {activePeriodForKpi}</span>
                        <div className="p-2.5 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-400 shadow-sm">
                            <LucideIcons.Clock size={16} />
                        </div>
                    </div>
                    <div className="mt-3 relative z-10 flex items-baseline gap-2">
                        <span className="text-3xl font-black text-amber-400 font-mono">{pendingDeclarationsCount}</span>
                        <span className="text-[10px] font-bold text-slate-400 font-mono">por declarar</span>
                    </div>
                    <div className="mt-2 text-[10px] font-semibold text-amber-400/90 flex items-center gap-1.5 font-mono">
                        {pendingDeclarationsCount > 0 ? (
                            <>
                                <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
                                <span>Requiere acción en SRI</span>
                            </>
                        ) : (
                            <>
                                <span className="w-1.5 h-1.5 rounded-full bg-[#00A896]" />
                                <span>Periodo completamente al día</span>
                            </>
                        )}
                    </div>
                </div>

                {/* Card 4: Cloud Storage Sync (R2 / Supabase) */}
                <div className="panel-tarjeta bg-[#051424]/90 backdrop-blur-2xl border border-white/10 border-t-white/20 rounded-3xl p-5 relative overflow-hidden group hover:border-sky-500/40 transition-all shadow-2xl flex flex-col justify-between">
                    <div className="absolute top-0 right-0 w-28 h-28 bg-sky-500/10 rounded-full blur-2xl group-hover:bg-sky-500/20 transition-all" />
                    <div>
                        <div className="flex justify-between items-start relative z-10">
                            <span className="text-[10px] font-bold uppercase tracking-widest text-sky-400 font-mono">Bóveda Nube R2</span>
                            <div className="p-2.5 rounded-2xl bg-sky-500/15 border border-sky-500/30 text-sky-400 shadow-sm">
                                <LucideIcons.UploadCloud size={16} />
                            </div>
                        </div>
                        <div className="mt-3 relative z-10 flex items-baseline gap-2">
                            <span className="text-3xl font-black text-sky-400 font-mono"><CountUp to={cloudStoredPdfsCount} duration={1000} /></span>
                            <span className="text-[10px] font-bold text-slate-400 font-mono">PDFs Respaldados</span>
                        </div>
                    </div>
                    <div className="mt-2 pt-2 border-t border-white/10 flex items-center justify-between font-mono">
                        <span className="text-[9px] text-[#00A896] flex items-center gap-1.5">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#00A896] shadow-[0_0_6px_rgba(0,168,150,0.8)]" />
                            $0 Egress Cloudflare
                        </span>
                        <button
                            onClick={handleOptimizeSupabaseStorage}
                            disabled={isOptimizingStorage}
                            className="text-[9px] font-bold uppercase tracking-wider text-sky-300 hover:text-white bg-sky-500/20 hover:bg-sky-500/30 px-2.5 py-1 rounded-xl border border-sky-500/30 transition-all flex items-center gap-1 cursor-pointer"
                            title="Optimizar almacenamiento y migrar Base64 restante a la nube"
                        >
                            <LucideIcons.Sparkles size={10} />
                            <span>{isOptimizingStorage ? '...' : 'Optimizar'}</span>
                        </button>
                    </div>
                </div>
            </div>

            {/* 🎯 RUC 9th DIGIT QUICK JUMP STRIP (Calendario Oficial SRI) */}
            <div className="flex items-center gap-2 p-3 bg-[#051424]/90 backdrop-blur-2xl rounded-[2rem] border border-white/10 border-t-white/20 overflow-x-auto no-scrollbar font-mono text-xs shadow-xl no-print">
                <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 text-slate-300 font-bold uppercase tracking-wider shrink-0 text-[10px]">
                    <LucideIcons.CalendarClock size={14} className="text-[#00A896]" />
                    <span>Dígito RUC:</span>
                </div>

                <button
                    onClick={() => setSelectedDigitFilter(null)}
                    className={`px-4 py-2 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all shrink-0 cursor-pointer flex items-center gap-1.5 ${
                        selectedDigitFilter === null
                            ? 'bg-gradient-to-r from-[#00A896] to-teal-600 text-white shadow-md shadow-[#00A896]/30 font-black border border-white/20 scale-[1.02]'
                            : 'bg-white/5 text-slate-400 hover:text-white hover:bg-white/10 border border-white/5'
                    }`}
                >
                    <LucideIcons.Layers size={12} />
                    <span>Todos</span>
                    <span className="px-1.5 py-0.2 rounded-full text-[9px] bg-black/20 text-white font-mono">
                        {clients.filter(c => c.requiresDeclarations !== false && c.clientType !== 'solo_plan' && (!c.isDeleted && c.isActive)).length}
                    </span>
                </button>

                {[
                    { digit: 1, day: 10 },
                    { digit: 2, day: 12 },
                    { digit: 3, day: 14 },
                    { digit: 4, day: 16 },
                    { digit: 5, day: 18 },
                    { digit: 6, day: 20 },
                    { digit: 7, day: 22 },
                    { digit: 8, day: 24 },
                    { digit: 9, day: 26 },
                    { digit: 0, day: 28 },
                ].map(({ digit, day }) => {
                    const count = clients.filter(c => 
                        c.requiresDeclarations !== false && 
                        c.clientType !== 'solo_plan' && 
                        !c.isDeleted && 
                        c.isActive && 
                        parseInt(c.ruc[8], 10) === digit
                    ).length;

                    const isSelected = selectedDigitFilter === digit;

                    return (
                        <button
                            key={digit}
                            onClick={() => setSelectedDigitFilter(isSelected ? null : digit)}
                            className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all flex items-center gap-1.5 shrink-0 cursor-pointer ${
                                isSelected
                                    ? 'bg-gradient-to-r from-[#2B6AFF] to-indigo-600 text-white shadow-lg shadow-[#2B6AFF]/30 font-black scale-105 border border-white/20'
                                    : 'bg-white/5 text-slate-400 hover:text-white hover:bg-white/10 border border-white/5'
                            }`}
                            title={`Filtrar contribuyentes con 9no dígito ${digit} — Vencimiento SRI: Día ${day} de cada mes`}
                        >
                            <span>Díg. <strong className="text-white font-black">{digit}</strong></span>
                            <span className="text-[8px] opacity-70">({day}d)</span>
                            <span className={`px-1.5 py-0.2 rounded-full text-[9px] font-mono ${
                                isSelected ? 'bg-white/20 text-white font-black' : 'bg-black/20 text-slate-400'
                            }`}>
                                {count}
                            </span>
                        </button>
                    );
                })}
            </div>

            {/* Header / Controls (Stitch Nueva Luz 3.0) */}
            <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4 bg-[#051424]/90 backdrop-blur-2xl p-6 rounded-[2.5rem] border border-white/10 border-t-white/20 shadow-2xl relative overflow-hidden transition-all duration-500 font-sans">
                <div className="flex items-center gap-4">
                    <div className={`p-4 text-white rounded-2xl shadow-lg border border-white/10 ${
                        matrixMode === 'RENTA' 
                            ? 'bg-gradient-to-br from-amber-400 to-[#C9A96E] shadow-amber-400/25' 
                            : 'bg-gradient-to-br from-[#00A896] to-teal-600 shadow-[#00A896]/30'
                    }`}>
                        {matrixMode === 'RENTA' ? <LucideIcons.Award size={22} /> : <LucideIcons.LayoutGrid size={22} />}
                    </div>
                    <div>
                        <h2 className="text-xl font-black text-white uppercase tracking-tight font-display">
                            {matrixMode === 'RENTA' ? 'MATRIZ DE RENTA ANUAL' : 'MATRIZ FISCAL Y OBLIGACIONES'}
                        </h2>
                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-0.5 font-mono">
                            {matrixMode === 'RENTA' ? 'Impuesto a la Renta · Historial Fiscal SRI' : 'Control Integral de Respaldos y Declaraciones SRI'}
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 w-full xl:w-auto font-mono">
                    {/* Buscador Directo en Matriz */}
                    <div className="relative flex-1 min-w-[220px] sm:min-w-[280px]">
                        <LucideIcons.Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                            type="text"
                            placeholder="🔍 Buscar cliente o RUC..."
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            className="w-full pl-9 pr-8 py-2.5 bg-[#0b1326]/80 border border-white/10 rounded-2xl text-xs font-medium text-white placeholder:text-slate-500 focus:outline-none focus:border-[#00A896] transition-all font-mono shadow-inner"
                        />
                        {searchTerm && (
                            <button
                                onClick={() => setSearchTerm('')}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full bg-white/10 hover:bg-rose-500 hover:text-white text-slate-400 transition-all"
                                title="Limpiar filtro"
                            >
                                <LucideIcons.X size={10} strokeWidth={3} />
                            </button>
                        )}
                    </div>

                    {/* Filtro por régimen (19-dic-2026) */}
                    <select
                        value={regimeFiltro}
                        onChange={(e) => setRegimeFiltro(e.target.value as any)}
                        title="Filtrar por régimen tributario"
                        className="rounded-2xl border border-white/10 bg-[#0b1326]/80 px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-slate-200 outline-none"
                    >
                        <option value="todos">Todos los regímenes</option>
                        <option value="popular">RIMPE Negocio Popular</option>
                        <option value="emprendedor">RIMPE Emprendedor</option>
                        <option value="general">Régimen General</option>
                    </select>

                    {/* Botones Bucle RPA: Llenar vs Recuperar PDFs */}
                    <div className="flex items-center gap-2">
                        <button
                            onClick={() => {
                                if (pendingBucleClients.length === 0) {
                                    toast.success(`🎉 ¡Todos los contribuyentes están al día con su comprobante para ${batchTargetPeriod}! No hay declaraciones pendientes.`);
                                    return;
                                }
                                sendBatchDeclarationToExtension(pendingBucleClients, batchType, 'declare', batchTargetPeriod);
                                toast.info(`Iniciando Bucle Automático 🚀 Se han enviado ${pendingBucleClients.length} clientes pendientes a la extensión (se omitieron ${filteredClients.length - pendingBucleClients.length} ya al día).`);
                            }}
                            className={`px-4 py-2.5 rounded-2xl text-[10px] font-bold uppercase tracking-wider font-mono transition-all flex items-center gap-1.5 shadow-lg border border-white/10 active:scale-95 cursor-pointer ${
                                pendingBucleClients.length > 0
                                    ? 'bg-gradient-to-r from-[#00A896] to-teal-600 hover:from-teal-600 hover:to-emerald-600 text-white shadow-[#00A896]/20'
                                    : 'bg-emerald-950/40 text-emerald-300 border-emerald-500/30'
                            }`}
                            title={pendingBucleClients.length > 0
                                ? `Declarar solo los ${pendingBucleClients.length} clientes pendientes para ${batchTargetPeriod} (los ya declarados se omiten automáticamente)`
                                : `Todos los clientes tienen su comprobante guardado para ${batchTargetPeriod}`
                            }
                        >
                            <LucideIcons.Play size={13} fill="currentColor" />
                            <span>
                                {pendingBucleClients.length > 0
                                    ? `Declarar Pendientes (${pendingBucleClients.length})`
                                    : `✅ Al Día (${batchTargetPeriod})`}
                            </span>
                        </button>

                        <button
                            onClick={() => {
                                if (missingPdfBucleClients.length === 0) {
                                    toast.success(`🎉 ¡Todos los clientes ya tienen comprobante PDF registrado para ${batchTargetPeriod}! No hay comprobantes pendientes por recuperar.`);
                                    return;
                                }
                                sendBatchDeclarationToExtension(missingPdfBucleClients, batchType, 'recover_pdf_only', batchTargetPeriod);
                                toast.info(`Iniciando Búsqueda de Comprobantes 🔍 Se enviaron ${missingPdfBucleClients.length} clientes pendientes a la extensión.`);
                            }}
                            className="px-4 py-2.5 bg-gradient-to-r from-[#2B6AFF] to-indigo-600 hover:from-blue-600 hover:to-indigo-500 text-white rounded-2xl text-[10px] font-bold uppercase tracking-wider font-mono transition-all flex items-center gap-1.5 shadow-lg shadow-[#2B6AFF]/20 cursor-pointer border border-white/10 active:scale-95"
                            title="Buscar y descargar únicamente PDFs de comprobantes faltantes sin llenar formularios"
                        >
                            <LucideIcons.Search size={13} />
                            <span>🔍 Solo PDFs {missingPdfBucleClients.length > 0 ? `(${missingPdfBucleClients.length})` : '(0)'}</span>
                        </button>
                    </div>

                    {/* Selector de Modo de Vista (Tarjetas Móvil vs Matriz Tabla) */}
                    <div className="flex items-center p-1 bg-[#020b14]/60 rounded-2xl border border-white/10">
                        <button
                            onClick={() => {
                                setViewLayout('cards');
                                localStorage.setItem('sc_matrix_layout', 'cards');
                            }}
                            className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all flex items-center gap-1.5 cursor-pointer ${
                                viewLayout === 'cards'
                                    ? 'bg-gradient-to-r from-[#00A896] to-teal-600 text-white shadow-md shadow-[#00A896]/30 font-black'
                                    : 'text-slate-400 hover:text-white'
                            }`}
                            title="Vista Tarjetas Móviles (Zenith Mobile Cards)"
                        >
                            <LucideIcons.Smartphone size={12} />
                            <span>Tarjetas</span>
                        </button>
                        <button
                            onClick={() => {
                                setViewLayout('matrix');
                                localStorage.setItem('sc_matrix_layout', 'matrix');
                            }}
                            className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all flex items-center gap-1.5 cursor-pointer ${
                                viewLayout === 'matrix'
                                    ? 'bg-gradient-to-r from-[#00A896] to-teal-600 text-white shadow-md shadow-[#00A896]/30 font-black'
                                    : 'text-slate-400 hover:text-white'
                            }`}
                            title="Vista Matriz Completa (Tabla de Períodos)"
                        >
                            <LucideIcons.Table size={12} />
                            <span>Matriz</span>
                        </button>
                    </div>

                    {/* Selector de Densidad (Compacto vs Detallado) */}
                    <div className="flex items-center p-1 bg-[#020b14]/60 rounded-2xl border border-white/10">
                        <button
                            onClick={() => handleToggleDensity('compact')}
                            className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all flex items-center gap-1.5 cursor-pointer ${
                                densityMode === 'compact'
                                    ? 'bg-[#00A896] text-white shadow-md shadow-[#00A896]/30 font-black'
                                    : 'text-slate-400 hover:text-white'
                            }`}
                            title="Vista compacta de alta densidad (15+ clientes por pantalla)"
                        >
                            <LucideIcons.LayoutList size={12} />
                            <span>Compacto</span>
                        </button>
                        <button
                            onClick={() => handleToggleDensity('detailed')}
                            className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all flex items-center gap-1.5 cursor-pointer ${
                                densityMode === 'detailed'
                                    ? 'bg-[#00A896] text-white shadow-md shadow-[#00A896]/30 font-black'
                                    : 'text-slate-400 hover:text-white'
                            }`}
                            title="Vista detallada con tarjetas expandidas"
                        >
                            <LucideIcons.LayoutGrid size={12} />
                            <span>Detallado</span>
                        </button>
                    </div>

                    {/* Control de Ordenamiento: Dígito vs Semáforo de Colores vs Alfabético */}
                    <div className="flex flex-wrap items-center gap-1 bg-[#020b14]/60 p-1.5 rounded-2xl border border-white/10">
                        <button
                            onClick={() => setSortOption('9th_digit')}
                            className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider font-mono transition-all flex items-center gap-1.5 ${
                                sortOption === '9th_digit'
                                    ? 'bg-[#00A896] text-white shadow-md shadow-[#00A896]/30 scale-[1.02] border border-white/10'
                                    : 'text-slate-400 hover:text-white hover:bg-white/5'
                            }`}
                            title="Ordenar por Dígito RUC (Calendario SRI)"
                        >
                            <LucideIcons.Binary size={12} />
                            <span>Dígito</span>
                        </button>

                        <button
                            onClick={() => setSortOption('color_orange')}
                            className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider font-mono transition-all flex items-center gap-1.5 border ${
                                sortOption === 'color_orange'
                                    ? 'bg-orange-500 text-white border-orange-600 shadow-md shadow-orange-500/20 scale-[1.02]'
                                    : 'bg-orange-500/10 border-orange-500/20 text-orange-400 hover:bg-orange-500/20'
                            }`}
                            title="Ver Naranjas Primero (Declarado, Falta Cancelar/Cobrar)"
                        >
                            <span className="w-2 h-2 rounded-full bg-orange-400 animate-pulse" />
                            <span>Naranjas</span>
                        </button>

                        <button
                            onClick={() => setSortOption('color_red')}
                            className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider font-mono transition-all flex items-center gap-1.5 border ${
                                sortOption === 'color_red'
                                    ? 'bg-rose-600 text-white border-rose-700 shadow-md shadow-rose-500/20 scale-[1.02]'
                                    : 'bg-rose-500/10 border-rose-500/20 text-rose-400 hover:bg-rose-500/20'
                            }`}
                            title="Ver Rojos Primero (Vencidos / Urgentes)"
                        >
                            <span className="w-2 h-2 rounded-full bg-rose-400 animate-pulse" />
                            <span>Rojos</span>
                        </button>

                        <button
                            onClick={() => setSortOption('color_green')}
                            className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider font-mono transition-all flex items-center gap-1.5 border ${
                                sortOption === 'color_green'
                                    ? 'bg-[#00A896] text-white border-[#00A896] shadow-md shadow-[#00A896]/20 scale-[1.02]'
                                    : 'bg-[#00A896]/10 border-[#00A896]/20 text-[#00A896] hover:bg-[#00A896]/20'
                            }`}
                            title="Ver Verdes Primero (Al Día y Pagados)"
                        >
                            <span className="w-2 h-2 rounded-full bg-[#00A896]" />
                            <span>Verdes</span>
                        </button>

                        <button
                            onClick={() => setSortOption('alphabetical')}
                            className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wider font-mono transition-all flex items-center gap-1.5 ${
                                sortOption === 'alphabetical'
                                    ? 'bg-[#00A896] text-white shadow-md shadow-[#00A896]/20 scale-[1.02] border border-white/10'
                                    : 'text-slate-400 hover:text-white hover:bg-white/5'
                            }`}
                            title="Ordenar por Nombre Alfabético (A - Z)"
                        >
                            <LucideIcons.SortAsc size={12} />
                            <span>A-Z</span>
                        </button>
                    </div>

                    {/* Integrated Segmented Control for Mode/Frequency */}
                    <div className="flex items-center gap-1.5 bg-[#020b14]/60 p-1.5 rounded-2xl border border-white/10">
                        {[
                            { id: 'iva-mensual', label: 'IVA Mensual', mode: 'IVA' as MatrixMode, freq: 'Mensual' as IvaFrequency, icon: LucideIcons.Calendar },
                            { id: 'iva-semestral', label: 'IVA Semestral', mode: 'IVA' as MatrixMode, freq: 'Semestral' as IvaFrequency, icon: LucideIcons.CalendarRange },
                            { id: 'renta-anual', label: 'Renta Anual', mode: 'RENTA' as MatrixMode, freq: 'Ninguno' as IvaFrequency, icon: LucideIcons.Award }
                        ].map(tab => {
                            const isActive = matrixMode === tab.mode && (tab.mode === 'RENTA' || frequency === tab.freq);
                            return (
                                <button
                                    key={tab.id}
                                    onClick={() => {
                                        setMatrixMode(tab.mode);
                                        if (tab.mode === 'IVA') {
                                            setFrequency(tab.freq);
                                        }
                                    }}
                                    className={`px-4 py-2 rounded-xl text-[10px] font-bold uppercase tracking-wider font-mono transition-all duration-300 flex items-center gap-2 ${
                                        isActive 
                                            ? 'bg-gradient-to-r from-[#00A896] to-teal-600 text-white shadow-md shadow-[#00A896]/30 scale-[1.02] border border-white/10' 
                                            : 'text-slate-400 hover:text-white hover:bg-white/5'
                                    }`}
                                >
                                    <tab.icon size={12} />
                                    <span>{tab.label}</span>
                                </button>
                            );
                        })}
                    </div>

                    {/* Year Selector */}
                    {matrixMode === 'IVA' && frequency === 'Mensual' && (
                        <select
                            value={selectedYear}
                            onChange={(e) => setSelectedYear(parseInt(e.target.value, 10))}
                            className="bg-[#0b1326]/80 text-white text-[10px] font-bold font-mono uppercase tracking-wider px-3.5 py-2.5 rounded-2xl border border-white/10 outline-none cursor-pointer hover:border-white/20 transition-all shadow-sm"
                        >
                            {[today.getFullYear(), today.getFullYear() - 1].map(y => (
                                <option key={y} value={y} className="bg-slate-900 text-white">{y}</option>
                            ))}
                        </select>
                    )}

                    {/* Filtro Deudas de Años Anteriores */}
                    <button
                        onClick={() => setFilterPastYearDebts(!filterPastYearDebts)}
                        className={`px-3.5 py-2.5 rounded-2xl text-[10px] font-bold uppercase tracking-wider font-mono transition-all flex items-center gap-1.5 border shadow-sm active:scale-95 cursor-pointer ${
                            filterPastYearDebts
                                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-amber-500/10'
                                : 'bg-[#0b1326]/80 text-slate-400 border-white/10 hover:text-amber-300 hover:border-amber-500/30'
                        }`}
                        title="Filtrar clientes con declaraciones por pagar de años anteriores a este ciclo"
                    >
                        <LucideIcons.History size={12} className={filterPastYearDebts ? 'text-amber-400' : ''} />
                        <span>Años Anteriores</span>
                        {clientsWithPastDebtsCount > 0 && (
                            <span className={`px-1.5 py-0.5 rounded-full text-[9px] font-black ${
                                filterPastYearDebts ? 'bg-amber-400 text-slate-950' : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                            }`}>
                                {clientsWithPastDebtsCount}
                            </span>
                        )}
                    </button>

                    {/* Botón Global para Liquidar Años Anteriores de una sola */}
                    {clientsWithPastDebtsCount > 0 && (
                        <button
                            onClick={handleLiquidateAllPastYearsGlobal}
                            className="px-3.5 py-2.5 rounded-2xl bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:from-purple-500 hover:to-indigo-500 text-white text-[10px] font-black uppercase tracking-wider font-mono shadow-md shadow-purple-600/30 flex items-center gap-1.5 border border-white/10 active:scale-95 cursor-pointer"
                            title="Liquidar todas las deudas de años anteriores para todos los clientes de una sola vez"
                        >
                            <LucideIcons.Zap size={13} className="text-yellow-300" />
                            <span>⚡ Liquidar Años Anteriores (${allPastYearsDebtsTotalAmount.toFixed(2)}) De Una Sola</span>
                        </button>
                    )}

                    {/* Workspace desk switcher */}
                    <button
                        onClick={() => setIsWorkspaceMode(!isWorkspaceMode)}
                        className={`px-4 py-2.5 rounded-2xl text-[10px] font-bold uppercase tracking-wider font-mono transition-all flex items-center gap-2 border shadow-sm active:scale-95 ${
                            isWorkspaceMode 
                                ? 'bg-gradient-to-r from-[#00A896] to-teal-500 text-white border-[#00A896]/50 shadow-[#00A896]/20' 
                                : 'bg-[#0b1326]/80 text-slate-400 border-white/10 hover:text-white hover:border-white/20'
                        }`}
                        title="Priorizar clientes con obligaciones pendientes"
                    >
                        <LucideIcons.Briefcase size={12} />
                        <span>{isWorkspaceMode ? 'Pendientes Primero' : 'Orden Dígito'}</span>
                    </button>

                    <button 
                        onClick={() => window.print()}
                        className="p-2.5 bg-[#0b1326]/80 text-slate-400 hover:text-white rounded-2xl border border-white/10 hover:border-white/20 transition-all no-print shadow-sm"
                        title="Imprimir Reporte"
                    >
                        <LucideIcons.Printer size={16} />
                    </button>

                    <button
                        onClick={exportarExcel}
                        className="p-2.5 bg-[#0b1326]/80 text-slate-400 hover:text-[#4edea3] rounded-2xl border border-white/10 hover:border-[#04B17B]/40 transition-[color,border-color] no-print shadow-sm"
                        title="Exportar la matriz a Excel (lo que se ve en pantalla)"
                        aria-label="Exportar la matriz a Excel"
                    >
                        <LucideIcons.FileSpreadsheet size={16} />
                    </button>
                </div>
            </div>

            {/* Progress Summary mini-dashboard (Stitch Luxury Cards) */}
            <div className="panel-cascada grid grid-cols-1 md:grid-cols-4 gap-4 no-print font-mono">
                {(() => {
                    const totalClients = filteredClients.length;
                    if (totalClients === 0) return null;
                    
                    const lastPeriod = periods[0];
                    const clientsWithObligations = filteredClients.filter(c => getObligationsForPeriod(c, lastPeriod).length > 0);
                    const totalClientsCount = clientsWithObligations.length;
                    const denominator = totalClientsCount > 0 ? totalClientsCount : totalClients;
                    
                    const declaredCount = filteredClients.filter(c => c.declarations?.some(d => arePeriodsEqual(d.period, lastPeriod) && (d.status === DeclarationStatus.Enviada || d.status === DeclarationStatus.Pagada))).length;
                    const pdfCount = filteredClients.filter(c => c.declarations?.some(d => arePeriodsEqual(d.period, lastPeriod) && d.proof_file)).length;
                    
                    const efficiencyPercent = Math.round((pdfCount / Math.max(1, denominator)) * 100);

                    return (
                        <>
                            <div className="panel-tarjeta p-5 rounded-3xl border border-white/10 border-t-white/20 bg-[#051424]/90 backdrop-blur-2xl shadow-2xl flex items-center gap-4">
                                <div className="p-3 bg-[#00A896]/15 text-[#00A896] rounded-2xl border border-[#00A896]/30 shadow-sm">
                                    <LucideIcons.CheckSquare size={20} />
                                </div>
                                <div>
                                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-0.5">Declarados</p>
                                    <p className="text-2xl font-black text-white leading-none font-mono">
                                        <CountUp to={declaredCount} duration={1000} />
                                        <span className="text-xs text-slate-400 font-normal ml-1">/ {denominator}</span>
                                    </p>
                                </div>
                            </div>
                            <div className="panel-tarjeta p-5 rounded-3xl border border-white/10 border-t-white/20 bg-[#051424]/90 backdrop-blur-2xl shadow-2xl flex items-center gap-4">
                                <div className="p-3 bg-[#2B6AFF]/15 text-[#2B6AFF] rounded-2xl border border-[#2B6AFF]/30 shadow-sm">
                                    <LucideIcons.Paperclip size={20} />
                                </div>
                                <div>
                                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-0.5">Respaldos</p>
                                    <p className="text-2xl font-black text-white leading-none font-mono">
                                        <CountUp to={pdfCount} duration={1000} />
                                        <span className="text-xs text-slate-400 font-normal ml-1">/ {denominator}</span>
                                    </p>
                                </div>
                            </div>
                            <div className="panel-tarjeta md:col-span-2 p-5 rounded-3xl border border-white/10 border-t-white/20 bg-[#051424]/90 backdrop-blur-2xl shadow-2xl flex flex-col justify-center">
                                <div className="flex justify-between items-center mb-2">
                                    <div>
                                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                                            {matrixMode === 'RENTA' ? 'Eficiencia Renta' : 'Eficiencia Mensual'}
                                        </p>
                                        <p className="text-[10px] font-bold text-slate-400 mt-0.5">Ciclo {formatPeriodForDisplay(lastPeriod)}</p>
                                    </div>
                                    <span className="text-lg font-black text-[#00A896]">{efficiencyPercent}%</span>
                                </div>
                                <div className="w-full h-2.5 bg-slate-900 rounded-full overflow-hidden p-0.5 border border-white/10">
                                    <div 
                                        className="h-full rounded-full bg-gradient-to-r from-[#00A896] to-teal-400 shadow-[0_0_10px_rgba(0,168,150,0.4)] transition-all duration-1000"
                                        style={{ width: `${efficiencyPercent}%` }}
                                    ></div>
                                </div>
                            </div>
                        </>
                    );
                })()}
            </div>

            {/* Banner inteligente de sugerencia de frecuencia alternativa */}
            {alternativeFrequencyMatches.count > 0 && (
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 p-4 rounded-2xl bg-gradient-to-r from-amber-500/15 via-[#0b1326] to-transparent border border-amber-500/30 text-xs shadow-lg animate-fade-in font-mono">
                    <div className="flex items-center gap-2.5 text-amber-300 font-bold">
                        <LucideIcons.Sparkles size={16} className="text-amber-400 shrink-0 animate-pulse" />
                        <span>
                            Se {alternativeFrequencyMatches.count === 1 ? 'encontró' : 'encontraron'} <strong className="text-white font-black">{alternativeFrequencyMatches.count}</strong> {alternativeFrequencyMatches.count === 1 ? 'cliente con obligación' : 'clientes con obligación'} de <strong className="text-amber-200">IVA {alternativeFrequencyMatches.targetFreq}</strong> para tu búsqueda.
                        </span>
                    </div>
                    <button
                        onClick={() => {
                            if (alternativeFrequencyMatches.targetFreq) setFrequency(alternativeFrequencyMatches.targetFreq);
                        }}
                        className="px-4 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-600 hover:from-amber-600 hover:to-yellow-700 text-slate-950 text-[10px] font-black uppercase tracking-wider font-mono transition-all flex items-center gap-2 cursor-pointer shadow-md active:scale-95 shrink-0"
                    >
                        <span>Ver en IVA {alternativeFrequencyMatches.targetFreq}</span>
                        <LucideIcons.ArrowRight size={13} />
                    </button>
                </div>
            )}

            {/* 🚀 SUPER DOCK BAR DE ACCIONES MASIVAS (Stitch Nueva Luz 3.0) */}
            <div className="bg-gradient-to-r from-[#051424]/95 via-[#0b1326]/90 to-[#051424]/95 backdrop-blur-2xl p-5 rounded-[2.5rem] border border-white/10 border-t-white/20 shadow-2xl flex flex-wrap items-center justify-between gap-4 font-mono">
                <div className="flex items-center gap-3">
                    <button
                        onClick={handleToggleSelectAll}
                        className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white/5 hover:bg-white/10 text-white text-[10px] font-bold font-mono uppercase tracking-wider transition-all border border-white/10 cursor-pointer active:scale-95"
                    >
                        <input
                            type="checkbox"
                            checked={isAllSelected}
                            onChange={handleToggleSelectAll}
                            className="rounded accent-[#00A896] cursor-pointer w-3.5 h-3.5"
                        />
                        <span>{isAllSelected ? 'Desmarcar Todos' : 'Seleccionar Todos'} ({filteredClients.length})</span>
                    </button>
                    {selectedClientIds.length > 0 && (
                        <span className="px-4 py-2 rounded-2xl bg-[#00A896]/20 border border-[#00A896]/40 text-[#00A896] text-[10px] font-bold font-mono uppercase tracking-widest shadow-[0_0_10px_rgba(0,168,150,0.3)] animate-pulse">
                            🎯 {selectedClientIds.length} Seleccionados
                        </span>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <button
                        onClick={handleBulkPrint}
                        disabled={selectedClientIds.length === 0}
                        className={`px-4 py-2.5 rounded-2xl text-[10px] font-bold font-mono uppercase tracking-wider transition-all flex items-center gap-1.5 shadow-lg active:scale-95 border border-white/10 ${
                            selectedClientIds.length > 0
                                ? 'bg-gradient-to-r from-[#2B6AFF] to-blue-600 hover:from-blue-600 hover:to-indigo-600 text-white shadow-[#2B6AFF]/25 cursor-pointer'
                                : 'bg-slate-900/50 text-slate-500 cursor-not-allowed border-white/5'
                        }`}
                        title="Abrir lote de impresión con los PDFs de comprobante originales guardados en Supabase Storage"
                    >
                        <LucideIcons.Printer size={13} />
                        <span>🖨️ Imprimir Seleccionados</span>
                    </button>

                    <button
                        onClick={handleBulkDownload}
                        disabled={selectedClientIds.length === 0}
                        className={`px-4 py-2.5 rounded-2xl text-[10px] font-bold font-mono uppercase tracking-wider transition-all flex items-center gap-1.5 shadow-lg active:scale-95 border border-white/10 ${
                            selectedClientIds.length > 0
                                ? 'bg-gradient-to-r from-[#00A896] to-teal-600 hover:from-teal-600 hover:to-emerald-600 text-white shadow-[#00A896]/25 cursor-pointer'
                                : 'bg-slate-900/50 text-slate-500 cursor-not-allowed border-white/5'
                        }`}
                        title="Descargar comprobantes PDF reales en lote"
                    >
                        <LucideIcons.Download size={13} />
                        <span>📥 Descargar PDFs</span>
                    </button>

                    <button
                        onClick={handleBulkWhatsAppNotify}
                        disabled={selectedClientIds.length === 0}
                        className={`px-4 py-2.5 rounded-2xl text-[10px] font-bold font-mono uppercase tracking-wider transition-all flex items-center gap-1.5 shadow-lg active:scale-95 border border-white/10 ${
                            selectedClientIds.length > 0
                                ? 'bg-gradient-to-r from-emerald-500 to-green-600 hover:from-emerald-600 hover:to-green-700 text-white shadow-emerald-500/25 cursor-pointer'
                                : 'bg-slate-900/50 text-slate-500 cursor-not-allowed border-white/5'
                        }`}
                        title="Abre la sala de envío: de a uno, con el enlace al comprobante en el mensaje"
                    >
                        <LucideIcons.Send size={13} />
                        <span>💬 Notificar WhatsApp</span>
                    </button>

                    <button
                        onClick={handleBulkMarkNotified}
                        disabled={selectedClientIds.length === 0}
                        className={`px-4 py-2.5 rounded-2xl text-[10px] font-bold font-mono uppercase tracking-wider transition-all flex items-center gap-1.5 active:scale-95 ${
                            selectedClientIds.length > 0
                                ? 'bg-white/5 hover:bg-white/10 text-[#00A896] border border-[#00A896]/30 cursor-pointer shadow-sm'
                                : 'bg-slate-900/50 text-slate-500 cursor-not-allowed border border-white/5'
                        }`}
                        title="Marcar como Notificados en la plataforma"
                    >
                        <LucideIcons.CheckCheck size={13} />
                        <span>Marcar Notificados</span>
                    </button>
                </div>
            </div>

            {/* Mobile Cards vs Matrix Table View */}
            {viewLayout === 'cards' ? (
                <div className="panel-cascada grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 font-sans mb-28">
                    {/* Banner Global de Liquidación Años Anteriores */}
                    {clientsWithPastDebtsCount > 0 && (
                        <div className="col-span-full p-4 rounded-3xl bg-gradient-to-r from-purple-950/40 via-purple-900/30 to-purple-950/40 border border-purple-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xl font-mono mb-2">
                            <div className="flex items-center gap-3">
                                <div className="p-2.5 rounded-2xl bg-purple-500/20 text-purple-300 border border-purple-500/40">
                                    <LucideIcons.History size={20} />
                                </div>
                                <div>
                                    <div className="flex items-center gap-2">
                                        <span className="text-xs font-black text-purple-200 uppercase tracking-wider">Deudas de Años Anteriores ({clientsWithPastDebtsCount} clientes)</span>
                                        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-purple-500/30 text-purple-200 border border-purple-500/50">
                                            ${allPastYearsDebtsTotalAmount.toFixed(2)} total
                                        </span>
                                    </div>
                                    <p className="text-[11px] text-purple-300/80 mt-0.5">
                                        Hay obligaciones tributarias por pagar correspondientes a años anteriores a {selectedYear}.
                                    </p>
                                </div>
                            </div>
                            <button
                                onClick={handleLiquidateAllPastYearsGlobal}
                                className="px-4 py-2.5 rounded-2xl bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:from-purple-500 hover:to-indigo-500 text-white text-[11px] font-black uppercase tracking-wider font-mono shadow-md shadow-purple-600/30 flex items-center justify-center gap-2 cursor-pointer active:scale-95 transition-all shrink-0"
                                title="Liquidar todas las deudas de años anteriores para todos los clientes de una sola vez"
                            >
                                <LucideIcons.Zap size={14} className="text-yellow-300" />
                                <span>⚡ Liquidar Años Anteriores (${allPastYearsDebtsTotalAmount.toFixed(2)}) De Una Sola</span>
                            </button>
                        </div>
                    )}

                    {filteredClients.map((client) => {
                        const currentDigit = parseInt(client.ruc[8], 10);
                        const p12Days = getP12RemainingDays(client);
                        const isSelected = selectedClientIds.includes(client.id);
                        const declarations = client.declarations || [];
                        const activePeriod = periods[0];
                        const mainObType = matrixMode === 'RENTA' ? 'RENTA' : 'IVA';
                        const mainDecl = findDeclarationForOb(declarations, activePeriod, mainObType);
                        const isNotified = !!mainDecl?.isNotifiedWhatsApp;
                        const hasProof = !!mainDecl?.proof_file || mainDecl?.status === DeclarationStatus.Enviada || mainDecl?.status === DeclarationStatus.Pagada;
                        const isCourtesy = isCourtesyClient(client, activePeriod);
                        const advanceInfo = getClientAdvanceInfo(client, serviceFees);
                        const isPaid = mainDecl?.status === DeclarationStatus.Pagada || !!mainDecl?.is_paid || isCourtesy || advanceInfo.isPeriodAdvance(activePeriod);

                        return (
                            <div
                                key={client.id}
                                className={`panel-tarjeta relative rounded-3xl p-5 bg-[#051424]/90 backdrop-blur-2xl border shadow-xl flex flex-col justify-between group ${
                                    client.ruc === highlightedRuc
                                        ? 'border-[#00A896] ring-2 ring-[#00A896]/60 shadow-[0_0_25px_rgba(0,168,150,0.3)]'
                                        : 'border-white/10 hover:border-white/20'
                                }`}
                            >
                                <div>
                                    {/* Top Row: 9th Digit Badge + Client Name & Priority Star */}
                                    <div className="flex items-start justify-between gap-3 mb-3">
                                        <div className="flex items-center gap-3 min-w-0">
                                            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-[#00A896]/20 to-teal-500/10 border border-[#00A896]/30 text-[#00A896] flex flex-col items-center justify-center font-mono shrink-0 shadow-sm">
                                                <span className="text-[8px] uppercase tracking-tighter opacity-70">Díg</span>
                                                <span className="text-sm font-black leading-none">{client.ruc[8]}</span>
                                            </div>
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-1.5 min-w-0">
                                                    <h4 
                                                        onClick={() => onViewClient(client)}
                                                        className="font-bold text-sm text-white truncate hover:text-[#00A896] cursor-pointer transition-colors"
                                                        title={client.name}
                                                    >
                                                        {client.name}
                                                    </h4>
                                                    {client.isPriority && (
                                                        <LucideIcons.Star size={12} className="text-amber-400 fill-amber-400 shrink-0 drop-shadow-[0_0_6px_rgba(251,191,36,0.6)]" />
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                             e.stopPropagation();
                                                             openClientInNewWindow(client.id);
                                                        }}
                                                        className="p-1 rounded-lg text-slate-400 hover:text-[#00A896] hover:bg-[#00A896]/15 transition-all cursor-pointer shrink-0"
                                                        title="Abrir expediente en ventana aparte"
                                                    >
                                                        <LucideIcons.ExternalLink size={12} />
                                                    </button>
                                                </div>
                                                {(client.taxProfile?.alias || client.tradeName) && (
                                                    <div className="flex items-center gap-1 mt-0.5">
                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold font-display bg-[#00A896]/15 text-[#00A896] border border-[#00A896]/30 shadow-sm truncate max-w-full" title={`Alias: ${client.taxProfile?.alias || client.tradeName}`}>
                                                            <LucideIcons.Tag size={9} />
                                                            <span className="truncate">"{client.taxProfile?.alias || client.tradeName}"</span>
                                                        </span>
                                                    </div>
                                                )}
                                                {/* Etiquetas Cortesía y Adelanto */}
                                                {isCourtesy && (
                                                    <div className="flex items-center gap-1 mt-1">
                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold font-mono bg-sky-500/15 text-sky-400 border border-sky-500/30 shadow-sm" title="Cliente en modalidad Cortesía (Honorarios $0)">
                                                            <LucideIcons.Gift size={10} className="text-sky-400" />
                                                            <span>Cortesía ($0)</span>
                                                        </span>
                                                    </div>
                                                )}
                                                {!isCourtesy && advanceInfo.hasAdvance && (
                                                    <div className="flex items-center gap-1 mt-1">
                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold font-mono bg-amber-500/15 text-amber-300 border border-amber-500/30 shadow-sm" title={advanceInfo.tooltip}>
                                                            <LucideIcons.Zap size={10} className="text-amber-400" />
                                                            <span>Adelanto {advanceInfo.badgeText}</span>
                                                        </span>
                                                    </div>
                                                )}
                                                <p className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
                                                    RUC: <code className="text-slate-300">{client.ruc}</code>
                                                </p>
                                            </div>
                                        </div>

                                        {/* Checkbox for bulk actions */}
                                        <input
                                            type="checkbox"
                                            checked={isSelected}
                                            onChange={() => handleToggleSelectClient(client.id)}
                                            className="rounded accent-[#00A896] cursor-pointer w-4 h-4 mt-1 shrink-0"
                                            title="Seleccionar para lote"
                                        />
                                    </div>

                                    {/* Badges: Régimen & Firma P12 */}
                                    <div className="flex flex-wrap items-center gap-1.5 mb-3 font-mono">
                                        <RegimenBadge client={client} compacto={false} />
                                        {esCompania(client) && (
                                            <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/30 bg-violet-500/15 px-2 py-0.5 text-[8px] font-bold uppercase tracking-wider text-violet-600 dark:text-violet-300">
                                                Compañía
                                            </span>
                                        )}



                                        {/* Badge de Clave SRI Verificada / Auditoría Nueva Luz */}
                                        {(() => {
                                            const keyInfo = isSriPasswordUpdated(client);
                                            if (!client.sriPassword) return null;
                                            return (
                                                <span
                                                    title={keyInfo.tooltip}
                                                    className={`px-2 py-0.5 rounded-lg text-[8px] font-bold uppercase tracking-wider flex items-center gap-1 border ${
                                                        keyInfo.label === 'Operativa'
                                                            ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                                                            : keyInfo.label === 'Rechazada'
                                                            ? 'bg-rose-500/20 text-rose-300 border-rose-500/30 animate-pulse'
                                                            : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                                    }`}
                                                >
                                                    <span className={`w-1.5 h-1.5 rounded-full ${keyInfo.label === 'Operativa' ? 'bg-emerald-400' : 'bg-rose-400'}`} />
                                                    <span>Clave: {keyInfo.label}{keyInfo.dateStr ? ` (${keyInfo.dateStr.split(' ')[0]})` : ''}</span>
                                                </span>
                                            );
                                        })()}
                                    </div>

                                    {/* Quick 1-Tap Action Chips */}
                                    <div className="flex items-center gap-1.5 mb-4 p-2 bg-[#020b14]/70 rounded-2xl border border-white/5 font-mono text-[9px]">
                                        <button
                                            onClick={() => {
                                                navigator.clipboard.writeText(client.ruc);
                                                setCopiedRuc(client.ruc);
                                                toast.success(`RUC copiado: ${client.ruc}`);
                                                setTimeout(() => setCopiedRuc(null), 2000);
                                            }}
                                            className={`flex-1 py-1.5 px-2 rounded-xl transition-all flex items-center justify-center gap-1 border ${
                                                copiedRuc === client.ruc
                                                    ? 'bg-[#00A896]/20 border-[#00A896]/50 text-[#00A896]'
                                                    : 'bg-white/5 border-white/10 text-slate-300 hover:text-white hover:bg-white/10'
                                            }`}
                                            title="Copiar RUC"
                                        >
                                            {copiedRuc === client.ruc ? <LucideIcons.Check size={10} className="text-[#00A896]" /> : <LucideIcons.Copy size={10} />}
                                            <span>RUC</span>
                                        </button>

                                        {client.sriPassword && (
                                            <button
                                                onClick={() => handleCopyKey(client.sriPassword!, client.id, client.name)}
                                                className={`flex-1 py-1.5 px-2 rounded-xl transition-all flex items-center justify-center gap-1 border ${
                                                    copiedKey === client.id
                                                        ? 'bg-[#00A896]/20 border-[#00A896]/50 text-[#00A896]'
                                                        : 'bg-white/5 border-white/10 text-slate-300 hover:text-amber-400 hover:border-amber-400/30'
                                                }`}
                                                title="Copiar Clave SRI"
                                            >
                                                {copiedKey === client.id ? <LucideIcons.Check size={10} className="text-[#00A896]" /> : <LucideIcons.Key size={10} />}
                                                <span>Clave</span>
                                            </button>
                                        )}

                                        <button
                                            onClick={(e) => handleOpenSriPortal(client, e)}
                                            className="py-1.5 px-2.5 rounded-xl bg-white/5 border border-white/10 text-slate-300 hover:text-white hover:border-white/20 transition-all flex items-center justify-center gap-1"
                                            title="Abrir SRI en Línea para Declarar"
                                        >
                                            <LucideIcons.ExternalLink size={10} />
                                            <span>SRI</span>
                                        </button>

                                        <button
                                            onClick={(e) => handleDirectSriSession(client, e)}
                                            className="py-1.5 px-2.5 rounded-xl bg-[#2B6AFF]/15 border border-[#2B6AFF]/30 text-sky-400 hover:text-white hover:bg-[#2B6AFF]/30 transition-all flex items-center justify-center gap-1"
                                            title="Entrar al Perfil del SRI (Solo Sesión - Quedarse en el escritorio)"
                                        >
                                            <LucideIcons.Globe size={10} />
                                            <span>Perfil SRI</span>
                                        </button>

                                        {(() => {
                                            const mesAnexo = periodoAnexoIcePendiente(client);
                                            if (!mesAnexo) return null;
                                            return (
                                                <details className="relative">
                                                    <summary
                                                        className="list-none cursor-pointer py-1.5 px-2.5 rounded-xl bg-[#C9A96E]/15 border border-[#C9A96E]/35 text-[#e6d3ab] hover:bg-[#C9A96E]/30 hover:text-white transition-all flex items-center justify-center gap-1"
                                                        title={`Anexo ICE pendiente: ${mesAnexo}`}
                                                    >
                                                        <LucideIcons.Download size={10} />
                                                        <span>Anexo ICE</span>
                                                    </summary>
                                                    <div className="absolute right-0 z-[60] mt-1 w-52 rounded-xl border border-[#C9A96E]/30 bg-[#051424] p-2 shadow-2xl">
                                                        <p className="px-1 pb-1 text-[9px] font-black uppercase tracking-widest text-[#C9A96E]">
                                                            Anexo ICE · {mesAnexo}
                                                        </p>
                                                        <button
                                                            onClick={(e) => { e.stopPropagation(); void descargarAnexoIceZip(datosIceDeCliente(client, mesAnexo)); }}
                                                            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-200 hover:bg-white/5"
                                                        >
                                                            <LucideIcons.Download size={11} /> ZIP para el SRI
                                                        </button>
                                                        <button
                                                            onClick={(e) => { e.stopPropagation(); descargarAnexoIceXml(datosIceDeCliente(client, mesAnexo)); }}
                                                            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-200 hover:bg-white/5"
                                                        >
                                                            <LucideIcons.FileText size={11} /> XML para verificar
                                                        </button>
                                                        <button
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                if (!subirAnexoIceAlSri(client, mesAnexo)) {
                                                                    toast.error('Falta la clave SRI de este cliente.');
                                                                    return;
                                                                }
                                                                toast.info('Subiendo el anexo al SRI con la extensión…');
                                                            }}
                                                            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[10px] font-bold uppercase tracking-wider text-emerald-300 hover:bg-white/5"
                                                        >
                                                            <LucideIcons.UploadCloud size={11} /> Subir al SRI
                                                        </button>

                                                        <button
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                if (!entrarAlSriSinDeclarar(client)) {
                                                                    toast.error('Falta la clave SRI de este cliente.');
                                                                    return;
                                                                }
                                                                toast.info('Abriendo el perfil del cliente en el SRI…');
                                                                window.open('https://srienlinea.sri.gob.ec/sri-en-linea/inicio/NAT', '_blank');
                                                            }}
                                                            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-200 hover:bg-white/5"
                                                        >
                                                            <LucideIcons.Globe size={11} /> Abrir portal SRI
                                                        </button>
                                                    </div>
                                                </details>
                                            );
                                        })()}

                                        {hasProof && !isPaid && (
                                            <button
                                                onClick={() => handleSendWhatsAppNotification(client, activePeriod, mainObType, mainDecl)}
                                                className={`py-1.5 px-2.5 rounded-xl transition-all flex items-center justify-center gap-1 border ${
                                                    isNotified
                                                        ? 'bg-[#00A896]/15 border-[#00A896]/30 text-[#00A896]'
                                                        : 'bg-amber-500/20 border-amber-500/40 text-amber-300 animate-pulse'
                                                }`}
                                                title="Enviar WhatsApp con recordatorio"
                                            >
                                                <LucideIcons.MessageSquare size={10} />
                                                <span>WhatsApp</span>
                                            </button>
                                        )}
                                    </div>

                                    {/* Horizontal Timeline: Periods Scroller */}
                                    <div className="mb-4">
                                        <div className="flex items-center justify-between text-[9px] font-mono text-slate-400 mb-1.5 px-1">
                                            <span className="uppercase font-bold tracking-wider">Períodos Fiscales ({periods.length})</span>
                                            <span className="text-[8px] text-slate-500">Toca para gestionar</span>
                                        </div>
                                        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1">
                                            {periods.map(p => {
                                                const isBeforeStart = isPeriodBeforeClientStart(client, p);
                                                if (isBeforeStart) {
                                                    return (
                                                        <div
                                                            key={p}
                                                            className="px-2 py-1.5 rounded-xl bg-white/[0.02] border border-white/5 text-[8px] font-mono text-slate-500 shrink-0 opacity-50 text-center"
                                                            title="No Aplica (Previo a Inicio)"
                                                        >
                                                            <span>{formatPeriodForDisplay(p).replace('IVA ', '')}</span>
                                                            <div className="text-[7px] text-slate-600">N/A</div>
                                                        </div>
                                                    );
                                                }

                                                const obligations = getObligationsForPeriod(client, p);
                                                if (obligations.length === 0) {
                                                    return (
                                                        <div
                                                            key={p}
                                                            className="px-2 py-1.5 rounded-xl bg-white/[0.02] border border-white/5 text-[8px] font-mono text-slate-500 shrink-0 opacity-50 text-center"
                                                        >
                                                            <span>{formatPeriodForDisplay(p).replace('IVA ', '')}</span>
                                                            <div className="text-[7px] text-slate-600">—</div>
                                                        </div>
                                                    );
                                                }

                                                const ob = obligations[0];
                                                const d = findDeclarationForOb(declarations, p, ob.type);
                                                // 21-dic-2026 · Estado ÚNICO del período (fuente: estadoDelMes)
                                                const em = estadoDelMes(client, p);
                                                const hasCellProof = em.conPdf;
                                                const isDone = em.declarado;
                                                const isOverdue = isPast(getDueDateForPeriod(client, p) || new Date()) && !isDone;
                                                const isCellCourtesy = isCourtesyClient(client, p);
                                                const advanceFraction = advanceInfo.getPeriodAdvanceFraction(p);
                                                const isCellAdvance = !!advanceFraction || (!!d?.is_advance && !!d?.is_paid);
                                                const isCellPaid = em.pagado || isCellCourtesy || isCellAdvance;

                                                return (
                                                    <button
                                                        key={p}
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            if (hasCellProof) {
                                                                setActiveCellModal({
                                                                    client,
                                                                    period: p,
                                                                    declaration: d!,
                                                                    obType: ob.type as any,
                                                                    realInvoice: findRealInvoice(client.ruc, d, p)
                                                                });
                                                            } else {
                                                                setPendingCellModal({
                                                                    client,
                                                                    period: p,
                                                                    obType: ob.type as any,
                                                                    obLabel: ob.label || ob.type
                                                                });
                                                            }
                                                        }}
                                                        className={`px-2.5 py-1.5 rounded-xl border text-[9px] font-mono shrink-0 transition-all flex flex-col items-center gap-0.5 cursor-pointer active:scale-95 ${
                                                            isDone && isCellPaid
                                                                ? isCellCourtesy
                                                                    ? 'bg-sky-500/15 border-sky-500/35 text-sky-300 hover:bg-sky-500/25'
                                                                    : isCellAdvance
                                                                    ? 'bg-amber-500/20 border-amber-500/40 text-amber-200 hover:bg-amber-500/30'
                                                                    : 'bg-[#00A896]/20 border-[#00A896]/40 text-[#00A896] hover:bg-[#00A896]/30'
                                                                : isDone && !isCellPaid
                                                                ? 'bg-orange-500/20 border-orange-500/40 text-orange-300 hover:bg-orange-500/30 animate-pulse'
                                                                : isOverdue
                                                                ? 'bg-rose-500/20 border-rose-500/40 text-rose-300 hover:bg-rose-500/30'
                                                                : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/10'
                                                        }`}
                                                        title={`${formatPeriodForDisplay(p)}: ${
                                                            isCellCourtesy
                                                                ? 'Cortesía ($0)'
                                                                : isCellAdvance
                                                                ? `Adelanto (${advanceFraction || 'Prepagado'})`
                                                                : isDone
                                                                ? (isCellPaid ? 'Declarado y Pagado' : 'Declarado, Falta Cobrar')
                                                                : (isOverdue ? 'Vencido' : 'Pendiente')
                                                        }`}
                                                    >
                                                        <span className="font-bold text-[9px] uppercase">{formatPeriodForDisplay(p).replace('IVA ', '')}</span>
                                                        <div className="flex items-center gap-1">
                                                            {isDone ? (
                                                                isCellCourtesy ? (
                                                                    <LucideIcons.Gift size={11} strokeWidth={2.5} className="text-sky-400" />
                                                                ) : isCellAdvance ? (
                                                                    <LucideIcons.Zap size={11} strokeWidth={2.5} className="text-amber-400" />
                                                                ) : (
                                                                    <LucideIcons.ShieldCheck size={11} strokeWidth={3} className={isCellPaid ? 'text-[#00A896]' : 'text-orange-400'} />
                                                                )
                                                            ) : isOverdue ? (
                                                                <LucideIcons.AlertCircle size={11} strokeWidth={3} className="text-rose-400" />
                                                            ) : (
                                                                <LucideIcons.Upload size={10} className="text-slate-400" />
                                                            )}
                                                            <span className="text-[7px] opacity-80 uppercase">
                                                                {isCellCourtesy 
                                                                    ? 'CORTESÍA' 
                                                                    : isCellAdvance 
                                                                    ? (advanceFraction ? advanceFraction.replace(' de $', '/$') : 'ADELANTO') 
                                                                    : ob.type}
                                                            </span>
                                                        </div>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>

                                    {/* Alerta de Deuda de Años Anteriores & Liquidación en 1-Tap */}
                                    {(() => {
                                        const pastDebts = getClientPastYearDebts(client, selectedYear);
                                        if (pastDebts.length === 0) return null;
                                        const totalPastFee = pastDebts.reduce((acc, d) => acc + getClientServiceFee(client, serviceFees, d.period), 0);

                                        return (
                                            <div className="mb-4 p-3 rounded-2xl bg-amber-500/10 border border-amber-500/25 flex flex-col gap-2 font-mono">
                                                <div className="flex items-center justify-between">
                                                    <div className="flex items-center gap-1.5 text-amber-400 text-[10px] font-bold">
                                                        <LucideIcons.AlertTriangle size={12} className="shrink-0 animate-pulse" />
                                                        <span>Deuda Años Anteriores ({pastDebts.length} pend.)</span>
                                                    </div>
                                                    <span className="text-[10px] font-black text-amber-300">${totalPastFee.toFixed(2)}</span>
                                                </div>
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    {pastDebts.map(d => (
                                                        <div 
                                                            key={d.period}
                                                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-[9px] text-amber-200"
                                                        >
                                                            <span 
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    const yrMatch = d.period.match(/\b(20\d{2})\b/);
                                                                    if (yrMatch) setSelectedYear(parseInt(yrMatch[1], 10));
                                                                }}
                                                                className="font-bold cursor-pointer hover:underline"
                                                                title="Clic para cambiar el año de la matriz a este período"
                                                            >
                                                                {d.period}
                                                            </span>
                                                            <button
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    if (onTogglePayment) {
                                                                        onTogglePayment(client, d.period, (d.type as any) || 'IVA', true);
                                                                    } else {
                                                                        const nowIso = new Date().toISOString();
                                                                        const freshClient = clients.find(c => c.id === client.id) || client;
                                                                        const updatedHistory = (freshClient.declarations || []).map(dh => {
                                                                            if (dh.period === d.period && (dh.type || 'IVA') === (d.type || 'IVA')) {
                                                                                return { ...dh, is_paid: true, paidAt: nowIso, status: estadoAlCobrar(dh), updatedAt: nowIso };
                                                                            }
                                                                            return dh;
                                                                        });
                                                                        useAppStore.getState().updateClient(freshClient.id, { declarations: updatedHistory });
                                                                    }
                                                                    toast.success(`Período ${d.period} de ${client.tradeName || client.name} marcado como pagado`);
                                                                }}
                                                                className="p-0.5 text-emerald-400 hover:bg-emerald-500/30 rounded transition-colors"
                                                                title={`Marcar ${d.period} como pagado`}
                                                            >
                                                                <LucideIcons.Check size={10} />
                                                            </button>
                                                        </div>
                                                    ))}
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            const nowIso = new Date().toISOString();
                                                            const freshClient = clients.find(c => c.id === client.id) || client;
                                                            let updatedHistory = [...(freshClient.declarations || [])];

                                                            pastDebts.forEach(pastDecl => {
                                                                const idx = updatedHistory.findIndex(dh => dh.period === pastDecl.period && (dh.type || 'IVA') === (pastDecl.type || 'IVA'));
                                                                if (idx !== -1) {
                                                                    updatedHistory[idx] = {
                                                                        ...updatedHistory[idx],
                                                                        is_paid: true,
                                                                        paidAt: nowIso,
                                                                        status: estadoAlCobrar(updatedHistory[idx]),
                                                                        updatedAt: nowIso
                                                                    };
                                                                } else {
                                                                    updatedHistory.push({
                                                                        ...pastDecl,
                                                                        is_paid: true,
                                                                        paidAt: nowIso,
                                                                        status: estadoAlCobrar(pastDecl),
                                                                        updatedAt: nowIso
                                                                    });
                                                                }
                                                                if (onTogglePayment) {
                                                                    onTogglePayment(client, pastDecl.period, (pastDecl.type as any) || 'IVA', true);
                                                                }
                                                            });

                                                            useAppStore.getState().updateClient(freshClient.id, { declarations: updatedHistory });
                                                            toast.success(`Se liquidaron ${pastDebts.length} períodos de años anteriores para ${client.tradeName || client.name}`);
                                                        }}
                                                        className="px-2 py-1 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-[9px] font-bold uppercase tracking-wider shadow-sm transition-all active:scale-95 cursor-pointer"
                                                        title="Liquidar todas las deudas de años anteriores para este cliente"
                                                    >
                                                        ⚡ Liquidar ({pastDebts.length})
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })()}

                                    {/* Alerta de Períodos Atrasados Acumulados (Prelación Cronológica SRI) */}
                                    {(() => {
                                        const pendingPeriods = getClientPendingPeriods(client);
                                        if (pendingPeriods.length <= 1) return null;
                                        const oldest = pendingPeriods[0];
                                        return (
                                            <div className="mt-3 p-2.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-between gap-2 text-[10px] font-mono">
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <LucideIcons.AlertTriangle size={15} className="text-amber-400 shrink-0 animate-pulse" />
                                                    <div className="truncate">
                                                        <div className="text-amber-300 font-bold uppercase tracking-wide">
                                                            {pendingPeriods.length} meses sin declarar
                                                        </div>
                                                        <div className="text-slate-400 text-[9px] truncate">
                                                            SRI exige orden: 1° <strong className="text-amber-200">{formatPeriodForDisplay(oldest).replace('IVA ', '')}</strong>
                                                        </div>
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-1.5 shrink-0">
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            handleLaunchMultiMonthBacklog(client);
                                                        }}
                                                        className="px-2.5 py-1.5 rounded-xl bg-gradient-to-r from-rose-500 via-amber-500 to-emerald-500 hover:brightness-110 text-white font-black text-[9px] uppercase tracking-wider shrink-0 shadow-md shadow-rose-500/20 active:scale-95 transition-all flex items-center gap-1 cursor-pointer border border-white/20"
                                                        title={`Liquidar los ${pendingPeriods.length} meses en cadena cronológica con Nueva Luz 3.0`}
                                                    >
                                                        <LucideIcons.Zap size={10} fill="currentColor" className="text-yellow-300 animate-bounce" />
                                                        <span>⚡ Cadena ({pendingPeriods.length})</span>
                                                    </button>
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            handleOpenSriPortal(client, e, oldest);
                                                        }}
                                                        className="px-2.5 py-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-black text-[9px] uppercase tracking-wider shrink-0 shadow-md shadow-amber-500/20 active:scale-95 transition-all flex items-center gap-1 cursor-pointer"
                                                        title={`Declarar solo el primer período atrasado: ${oldest}`}
                                                    >
                                                        <LucideIcons.Play size={10} fill="currentColor" />
                                                        <span>1° {formatPeriodForDisplay(oldest).replace('IVA ', '')}</span>
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })()}
                                </div>

                                {/* Card Footer: Quick Actions */}
                                <div className="pt-3 border-t border-white/10 flex items-center justify-between gap-2 font-mono">
                                    <button
                                        onClick={() => {
                                            const fee = getClientServiceFee(client, serviceFees);
                                            if (onNavigateToBilling) {
                                                onNavigateToBilling(client.ruc, activePeriod, `HONORARIOS CONTABLES DECLARACION ${activePeriod}`);
                                            }
                                        }}
                                        className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-[#2B6AFF] to-indigo-600 hover:from-blue-600 hover:to-indigo-500 text-white text-[9px] font-bold uppercase tracking-wider flex items-center gap-1.5 shadow-md shadow-blue-500/20 active:scale-95 transition-all"
                                        title="Generar Factura de Honorarios SRI"
                                    >
                                        <LucideIcons.Receipt size={11} />
                                        <span>Facturar</span>
                                    </button>

                                    <button
                                        onClick={() => onViewClient(client)}
                                        className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10 text-[9px] font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all active:scale-95"
                                    >
                                        <LucideIcons.Eye size={11} />
                                        <span>Expediente</span>
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            ) : (
                /* Matrix Table */
                <div className="rounded-[2.5rem] shadow-2xl overflow-hidden overflow-x-auto custom-scrollbar border border-white/10 border-t-white/20 bg-[#051424]/90 backdrop-blur-2xl font-sans mb-28">
                    <table className="w-full min-w-[800px] text-left border-collapse">
                        <thead>
                            <tr className="bg-[#0b1326]/90 border-b border-white/10 font-mono">
                                <th className="px-3 py-4 sticky left-0 bg-[#0b1326] z-30 w-10 text-center border-r border-white/10">
                                    <input
                                        type="checkbox"
                                        checked={isAllSelected}
                                        onChange={handleToggleSelectAll}
                                        className="rounded accent-[#00A896] cursor-pointer w-3.5 h-3.5"
                                        title="Seleccionar Todos"
                                    />
                                </th>
                                <th className="px-6 py-4 text-[9px] font-bold text-slate-400 uppercase tracking-[0.2em] sticky left-10 bg-[#0b1326] z-20 w-64 border-r border-white/10">Cliente</th>
                                {periods.map(p => (
                                    <th 
                                        key={p} 
                                        className="px-4 py-4 text-[9px] font-bold text-slate-400 uppercase tracking-[0.15em] text-center border-r border-white/10 last:border-r-0 cursor-pointer hover:bg-[#051424] transition-colors select-none group/th"
                                        onClick={() => handleSortByPeriod(p)}
                                        title="Clic para agrupar (Faltantes / Listos)"
                                    >
                                        <div className="flex items-center justify-center gap-1.5 relative">
                                            <span>{formatPeriodForDisplay(p).replace('IVA ', '')}</span>
                                            <div className={`transition-all duration-200 ${sortPeriod === p ? 'opacity-100' : 'opacity-0 group-hover/th:opacity-30'}`}>
                                                <LucideIcons.ArrowDownUp 
                                                    size={12} 
                                                    className={sortPeriod === p ? (sortDirection === 'missing_first' ? 'text-rose-500' : 'text-[#00A896]') : 'text-slate-400'} 
                                                />
                                            </div>
                                        </div>
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5 font-mono text-xs">
                            {filteredClients.map((client, idx) => {
                                const currentDigit = parseInt(client.ruc[8], 10);
                                const prevClient = idx > 0 ? filteredClients[idx - 1] : null;
                                const prevDigit = prevClient ? parseInt(prevClient.ruc[8], 10) : null;
                                const isNewDigitGroup = sortOption === '9th_digit' && (idx === 0 || currentDigit !== prevDigit);
                                const isCourtesy = isCourtesyClient(client);
                                const advanceInfo = getClientAdvanceInfo(client, serviceFees);

                                return (
                                    <React.Fragment key={client.id}>
                                        {isNewDigitGroup && (
                                            <tr className="bg-[#020b14]/90 border-y border-white/10 font-mono no-print">
                                                <td colSpan={periods.length + 2} className="px-6 py-2.5">
                                                    <div className="flex items-center justify-between">
                                                        <div className="flex items-center gap-2">
                                                            <div className="w-1.5 h-1.5 rounded-full bg-[#00A896] animate-pulse shadow-[0_0_8px_rgba(0,168,150,0.8)]"></div>
                                                            <span className="text-[9px] font-bold text-slate-300 uppercase tracking-[0.15em]">
                                                                Dígito RUC <span className="font-mono text-[#00A896] font-black">{currentDigit}</span>
                                                            </span>
                                                            <span className="text-white/10 mx-1">|</span>
                                                            <span className="text-[9px] text-slate-400 font-mono tracking-wider">
                                                                Vence: Día {currentDigit === 1 ? '10' : currentDigit === 2 ? '12' : currentDigit === 3 ? '14' : currentDigit === 4 ? '16' : currentDigit === 5 ? '18' : currentDigit === 6 ? '20' : currentDigit === 7 ? '22' : currentDigit === 8 ? '24' : currentDigit === 9 ? '26' : '28'} de cada mes
                                                            </span>
                                                        </div>
                                                        <span className="text-[8px] font-bold text-slate-400 uppercase tracking-widest no-print">
                                                            {filteredClients.filter(c => parseInt(c.ruc[8], 10) === currentDigit).length} Clientes
                                                        </span>
                                                    </div>
                                                </td>
                                            </tr>
                                        )}
                                        <tr
        style={{ ['--i' as any]: Math.min(idx, 30) }}
        className={`transition-[background-color,box-shadow] duration-300 group/row border-b border-white/5 ${
        client.ruc === highlightedRuc
            ? 'bg-[#00A896]/15 ring-2 ring-[#00A896] border-[#00A896] shadow-[0_0_30px_rgba(0,168,150,0.4)] z-20 relative animate-pulse'
            : 'panel-fila hover:bg-white/[0.03]'
    }`}>
                                            <td 
                                                className="px-3 py-4 sticky left-0 bg-[#051424]/95 backdrop-blur-md z-20 border-r border-white/10 text-center"
                                                onClick={(e) => e.stopPropagation()}
                                            >
                                                <input
                                                    type="checkbox"
                                                    checked={selectedClientIds.includes(client.id)}
                                                    onChange={() => handleToggleSelectClient(client.id)}
                                                    className="rounded accent-[#00A896] cursor-pointer w-3.5 h-3.5"
                                                />
                                            </td>
                                            <td 
                                                className="px-6 py-4 sticky left-10 bg-[#051424]/95 backdrop-blur-md z-10 border-r border-white/10 group-hover/row:bg-[#0b1326]/95 transition-colors shadow-[4px_0_16px_rgba(0,0,0,0.5)]"
                                                onClick={() => onViewClient(client)}
                                            >
                                                <div className="flex items-center gap-3 cursor-pointer">
                                                    <div className="w-8 h-8 rounded-xl bg-[#00A896]/15 border border-[#00A896]/30 text-[#00A896] flex items-center justify-center font-bold text-xs font-mono group-hover/row:scale-105 transition-transform shadow-sm">
                                                        {client.ruc[8]}
                                                    </div>
                                                    <div className="flex-1 min-w-0">
                                                        <div className="flex items-center gap-1.5 min-w-0">
                                                            <h4 className="font-bold text-xs text-white truncate max-w-[170px] group-hover/row:text-[#00A896] transition-colors" title={client.name}>
                                                                {client.name}
                                                            </h4>
                                                            {client.isPriority && (
                                                                <LucideIcons.Star size={10} className="text-amber-400 fill-amber-400 shrink-0 drop-shadow-[0_0_6px_rgba(251,191,36,0.6)]" />
                                                            )}
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    openClientInNewWindow(client.id);
                                                                }}
                                                                className="p-0.5 rounded text-slate-400 hover:text-[#00A896] hover:bg-[#00A896]/15 transition-all opacity-60 hover:opacity-100 cursor-pointer shrink-0"
                                                                title="Abrir expediente en ventana aparte (sin salirte de las declaraciones)"
                                                            >
                                                                <LucideIcons.ExternalLink size={10} />
                                                            </button>
                                                        </div>
                                                        {(client.taxProfile?.alias || client.tradeName) && (
                                                            <div className="flex items-center gap-1 mt-0.5">
                                                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[9px] font-bold font-display text-[#00A896] bg-[#00A896]/10 border border-[#00A896]/20 rounded truncate max-w-[160px]" title={`Alias / Reconocimiento: ${client.taxProfile?.alias || client.tradeName}`}>
                                                                    <LucideIcons.Tag size={8} />
                                                                    <span className="truncate">"{client.taxProfile?.alias || client.tradeName}"</span>
                                                                </span>
                                                            </div>
                                                        )}
                                                        {/* Etiquetas Cortesía y Adelanto */}
                                                        {isCourtesy && (
                                                            <div className="flex items-center gap-1 mt-0.5">
                                                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[8.5px] font-bold font-mono text-sky-400 bg-sky-500/10 border border-sky-500/25 rounded-full" title="Cliente en modalidad Cortesía (Honorarios $0)">
                                                                    <LucideIcons.Gift size={8} className="text-sky-400" />
                                                                    <span>Cortesía ($0)</span>
                                                                </span>
                                                            </div>
                                                        )}
                                                        {!isCourtesy && advanceInfo.hasAdvance && (
                                                            <div className="flex items-center gap-1 mt-0.5">
                                                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[8.5px] font-bold font-mono text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-full" title={advanceInfo.tooltip}>
                                                                    <LucideIcons.Zap size={8} className="text-amber-400" />
                                                                    <span>Adelanto {advanceInfo.badgeText}</span>
                                                                </span>
                                                            </div>
                                                        )}

                                                        <div className="flex items-center gap-2 mt-0.5 font-mono">
                                                            {(() => {
                                                                const p12Days = getP12RemainingDays(client);
                                                                if (p12Days === null) {
                                                                    return (
                                                                        <span className="text-[8px] font-bold text-slate-500 flex items-center gap-0.5">
                                                                            <LucideIcons.ShieldAlert size={8} /> Sin P12
                                                                        </span>
                                                                    );
                                                                }
                                                                if (p12Days <= 0) {
                                                                    return (
                                                                        <span className="text-[8px] font-bold text-rose-400 flex items-center gap-0.5 animate-pulse">
                                                                            <LucideIcons.AlertTriangle size={8} /> P12 Vencido
                                                                        </span>
                                                                    );
                                                                }
                                                                if (p12Days <= 30) {
                                                                    return (
                                                                        <span className="text-[8px] font-bold text-amber-400 flex items-center gap-0.5">
                                                                            <LucideIcons.Clock size={8} /> P12: {p12Days}d
                                                                        </span>
                                                                    );
                                                                }
                                                                return (
                                                                    <span className="text-[8px] font-bold text-[#00A896] flex items-center gap-0.5">
                                                                        <LucideIcons.ShieldCheck size={8} /> P12: {p12Days}d
                                                                    </span>
                                                                );
                                                            })()}

                                                            <RegimenBadge client={client} compacto />
                                                            {esCompania(client) && (
                                                                <span className="text-[8px] font-bold uppercase text-violet-400">Compañía</span>
                                                            )}

                                                            {/* Telemetría Clave SRI */}
                                                            {(() => {
                                                                const keyInfo = isSriPasswordUpdated(client);
                                                                if (!client.sriPassword) return null;
                                                                return (
                                                                    <span title={keyInfo.tooltip} className="inline-flex items-center gap-1 text-[8px] font-mono">
                                                                        <span className={`w-1.5 h-1.5 rounded-full ${keyInfo.label === 'Operativa' ? 'bg-emerald-400' : 'bg-rose-400'}`} />
                                                                        <span className={keyInfo.label === 'Operativa' ? 'text-emerald-400/80' : 'text-rose-400/80'}>{keyInfo.label}</span>
                                                                    </span>
                                                                );
                                                            })()}

                                                            {/* Tag Deuda Años Anteriores */}
                                                            {(() => {
                                                                const pastDebts = getClientPastYearDebts(client, selectedYear);
                                                                if (pastDebts.length === 0) return null;
                                                                return (
                                                                    <span 
                                                                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[8px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30 cursor-pointer"
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            setFilterPastYearDebts(true);
                                                                        }}
                                                                        title={`Deuda en ${pastDebts.length} período(s) de años anteriores: ${pastDebts.map(d => d.period).join(', ')}. Clic para filtrar.`}
                                                                    >
                                                                        <LucideIcons.AlertTriangle size={8} />
                                                                        <span>{pastDebts.length} prev.</span>
                                                                    </span>
                                                                );
                                                            })()}

                                                            {/* ⚡ Badge Rezago Acumulado (Atrasos en Cadena) */}
                                                            {(() => {
                                                                const pendings = getClientPendingPeriods(client);
                                                                if (pendings.length === 0) return null;
                                                                const oldest = pendings[0];
                                                                const isMultiple = pendings.length > 1;
                                                                return (
                                                                    <span 
                                                                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[8px] font-bold border cursor-pointer transition-all ${
                                                                            isMultiple 
                                                                                ? 'bg-rose-500/20 text-rose-300 border-rose-500/40 hover:bg-rose-500/30 shadow-[0_0_10px_rgba(244,63,94,0.2)]' 
                                                                                : 'bg-amber-500/15 text-amber-300 border-amber-500/30 hover:bg-amber-500/25'
                                                                        }`}
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            if (isMultiple) {
                                                                                handleLaunchMultiMonthBacklog(client);
                                                                            } else {
                                                                                handleOpenSriPortal(client, e, oldest);
                                                                            }
                                                                        }}
                                                                        title={isMultiple 
                                                                            ? `⚡ Rezago: ${pendings.length} meses pendientes (${pendings.join(', ')}). Clic para liquidar todo en cadena cronológica con Nueva Luz 3.0.`
                                                                            : `Mes pendiente: ${oldest}. Clic para autocompletar en SRI.`
                                                                        }
                                                                    >
                                                                        <LucideIcons.Flame size={8} className={isMultiple ? "text-rose-400 animate-pulse" : "text-amber-400"} />
                                                                        <span>{pendings.length} {pendings.length === 1 ? 'atrasado' : 'rezagados'}</span>
                                                                        <span className="text-[7px] opacity-75 font-mono">1° {formatPeriodForDisplay(oldest).replace('IVA ', '')}</span>
                                                                        <LucideIcons.Play size={6} className="ml-0.5 opacity-90" />
                                                                    </span>
                                                                );
                                                            })()}
                                                        </div>

                                                        <div className="flex items-center gap-2 mt-1">
                                                            <button
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    navigator.clipboard.writeText(client.ruc);
                                                                    setCopiedRuc(client.ruc);
                                                                    toast.success(`RUC copiado: ${client.ruc}`);
                                                                    setTimeout(() => setCopiedRuc(null), 2000);
                                                                }}
                                                                className={`p-1 rounded-lg transition-all border ${
                                                                    copiedRuc === client.ruc
                                                                        ? 'bg-[#00A896]/20 border-[#00A896]/40 text-[#00A896]'
                                                                        : 'bg-white/5 border-white/10 text-slate-400 hover:text-white hover:border-white/20'
                                                                }`}
                                                                title={copiedRuc === client.ruc ? "RUC Copiado" : "Copiar RUC"}
                                                            >
                                                                {copiedRuc === client.ruc ? <LucideIcons.Check size={8} className="text-[#00A896]" strokeWidth={3} /> : <LucideIcons.Copy size={8} />}
                                                            </button>

                                                            {client.sriPassword && (
                                                                <button
                                                                    onClick={(e) => { 
                                                                        e.stopPropagation(); 
                                                                        handleCopyKey(client.sriPassword!, client.id, client.name);
                                                                    }}
                                                                    className={`p-1 rounded-lg transition-all border ${
                                                                        copiedKey === client.id
                                                                            ? 'bg-[#00A896]/20 border-[#00A896]/40 text-[#00A896]'
                                                                        : 'bg-white/5 border-white/10 text-slate-400 hover:text-[#00A896] hover:border-[#00A896]/30'
                                                                    }`}
                                                                    title={copiedKey === client.id ? "Clave Copiada" : `Copiar Clave SRI`}
                                                                >
                                                                    {copiedKey === client.id ? <LucideIcons.Check size={8} className="text-[#00A896]" strokeWidth={3} /> : <LucideIcons.Key size={8} />}
                                                                </button>
                                                            )}

                                                            <button
                                                                onClick={(e) => handleOpenSriPortal(client, e)}
                                                                className="p-1 rounded-lg border bg-white/5 border-white/10 text-slate-400 hover:text-amber-400 hover:border-amber-400/30 transition-all flex items-center justify-center"
                                                                title="Abrir SRI en Línea y Cargar Credenciales del Cliente"
                                                            >
                                                                <LucideIcons.ExternalLink size={8} />
                                                            </button>

                                                            <button
                                                                onClick={(e) => handleDirectSriSession(client, e)}
                                                                className="p-1 rounded-lg border bg-[#2B6AFF]/15 border-[#2B6AFF]/30 text-sky-400 hover:text-white hover:bg-[#2B6AFF]/30 transition-all flex items-center justify-center"
                                                                title="Entrar al Perfil del SRI (Solo Sesión - Quedarse en escritorio SRI)"
                                                            >
                                                                <LucideIcons.Globe size={8} />
                                                            </button>

                                                            {(() => {
                                                                const activePeriod = periods[0];
                                                                const clientDecls = client.declarations || [];
                                                                const mainObType = matrixMode === 'RENTA' ? 'RENTA' : 'IVA';
                                                                const mainDecl = findDeclarationForOb(clientDecls, activePeriod, mainObType);
                                                                
                                                                const hasProof = !!mainDecl?.proof_file || mainDecl?.status === DeclarationStatus.Enviada || mainDecl?.status === DeclarationStatus.Pagada;
                                                                const isCourtesy = isCourtesyClient(client, activePeriod);
                                                                const advanceInfo = getClientAdvanceInfo(client, serviceFees);
                                                                const isPaid = mainDecl?.status === DeclarationStatus.Pagada || !!mainDecl?.is_paid || isCourtesy || advanceInfo.isPeriodAdvance(activePeriod);
                                                                
                                                                if (!hasProof || isPaid) return null;

                                                                const isNotified = !!mainDecl?.isNotifiedWhatsApp;

                                                                return (
                                                                    <button
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            handleSendWhatsAppNotification(client, activePeriod, mainObType, mainDecl);
                                                                        }}
                                                                        onContextMenu={(e) => {
                                                                            e.preventDefault();
                                                                            e.stopPropagation();
                                                                            handleToggleWhatsAppNotification(client, activePeriod, mainObType, mainDecl);
                                                                        }}
                                                                        className={`p-1 rounded-lg transition-all border flex items-center justify-center ${
                                                                            isNotified
                                                                                ? 'bg-[#00A896]/15 border-[#00A896]/30 text-[#00A896] hover:bg-[#00A896]/25'
                                                                                : 'bg-amber-500/20 border-amber-500/50 text-amber-400 hover:bg-amber-500/30 animate-pulse shadow-sm shadow-amber-500/20'
                                                                        }`}
                                                                        title={
                                                                            isNotified
                                                                                ? `Notificado por WhatsApp - Esperando comprobante de pago (Clic: reenviar | Clic derecho: alternar)`
                                                                                : `⚠️ Comprobante listo - FALTANTE DE AVISAR AL CLIENTE (Clic: enviar WhatsApp con saludo ${getTimeBasedGreeting()} | Clic derecho: marcar)`
                                                                        }
                                                                    >
                                                                        {isNotified ? (
                                                                            <LucideIcons.CheckCheck size={10} strokeWidth={2.5} />
                                                                        ) : (
                                                                            <LucideIcons.BellRing size={10} strokeWidth={2.5} />
                                                                        )}
                                                                    </button>
                                                                );
                                                            })()}
                                                        </div>
                                                    </div>
                                                </div>
                                            </td>
                                            {periods.map(p => {
                                                const isBeforeStart = isPeriodBeforeClientStart(client, p);
                                                if (isBeforeStart) {
                                                    return (
                                                        <td key={p} className="px-2 py-3 border-r border-white/5 bg-[#020b14]/40 opacity-70">
                                                            <div className="flex flex-col items-center justify-center p-2 rounded-2xl border border-white/5 text-[9px] font-mono text-slate-500 text-center gap-0.5" title={`Obligaciones iniciaron en ${client.clientStartPeriod}`}>
                                                                <span className="flex items-center gap-1 text-[8px] font-bold uppercase tracking-wider text-slate-400">
                                                                    <LucideIcons.MinusCircle size={10} />
                                                                    No Aplica
                                                                </span>
                                                                <span className="text-[7px] font-medium text-slate-500 font-mono">
                                                                    Inicio {client.clientStartPeriod}
                                                                </span>
                                                            </div>
                                                        </td>
                                                    );
                                                }

                                                const obligations = getObligationsForPeriod(client, p);
                                                const declarations = client.declarations || [];

                                                return (
                                                    <td key={p} className="panel-celda px-2 py-3 border-r border-white/5 group-hover/row:bg-white/[0.01] transition-colors">
                                                        <div className="flex flex-wrap gap-1.5 items-center justify-center">
                                                            {obligations.map(ob => {
                                                                const d = findDeclarationForOb(declarations, p, ob.type);
                                                                // 21-dic-2026 · estado único del período
                                                                const em = estadoDelMes(client, p);
                                                                const hasProof = em.conPdf;
                                                                const isDone = em.declarado;
                                                                const isManualDone = false;
                                                                const isOverdue = isPast(getDueDateForPeriod(client, p) || new Date()) && !isDone;
                                                                const isTrulyInvoiced = !!findRealInvoice(client.ruc, d, p) || !!(d as any)?.invoice_secuencial;

                                                                return (
                                                                    <div 
                                                                        key={`${p}-${ob.type}`}
                                                                        className={`group/ob relative flex flex-col items-center justify-center w-14 h-14 rounded-2xl cursor-pointer transition-all duration-300 border ${
                                                                            isDone ? 'bg-gradient-to-br from-[#00A896]/30 to-teal-600/30 text-white border-[#00A896]/50 shadow-md shadow-[#00A896]/15 hover:scale-105 hover:border-[#00A896] hover:shadow-lg hover:shadow-[#00A896]/25 z-10' : 
                                                                            isManualDone ? 'bg-gradient-to-br from-amber-400/20 to-amber-500/20 text-amber-300 border-amber-500/50 shadow-md shadow-amber-500/15 hover:scale-105 hover:shadow-lg z-10 animate-pulse' :
                                                                            d?.isPriority ? 'bg-gradient-to-br from-orange-500/20 to-rose-500/20 text-orange-300 border-orange-500/50 shadow-md shadow-orange-500/15 hover:scale-105 hover:shadow-lg hover:shadow-orange-500/25 z-10 animate-pulse' :
                                                                            isOverdue ? 'bg-rose-500/15 text-rose-400 border-rose-500/30 hover:bg-rose-500/25 hover:scale-105' :
                                                                            'bg-white/5 text-slate-400 border-white/10 hover:bg-white/10 hover:border-white/20 hover:text-white hover:scale-105'
                                                                        }`}
                                                                        title={isDone ? `Ver Comprobante & Facturación de ${ob.label}` : isManualDone ? `Atención: Sin PDF de ${ob.label}. Haz click para subirlo.` : d?.isPriority ? `Prioridad Alta: Subir PDF para ${ob.label}` : `Subir PDF para ${ob.label}`}
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            if (hasProof) {
                                                                                setActiveCellModal({
                                                                                    client,
                                                                                    period: p,
                                                                                    declaration: d!,
                                                                                    obType: ob.type as any,
                                                                                    realInvoice: findRealInvoice(client.ruc, d, p)
                                                                                });
                                                                            } else {
                                                                                setPendingCellModal({
                                                                                    client,
                                                                                    period: p,
                                                                                    obType: ob.type as any,
                                                                                    obLabel: ob.label || ob.type
                                                                                });
                                                                            }
                                                                        }}
                                                                    >
                                                                        <span className={`text-[7px] font-black tracking-widest uppercase mb-0.5 font-mono ${isDone || isManualDone || d?.isPriority ? 'opacity-95 text-[#00A896]' : 'opacity-60'}`}>{ob.type}</span>

                                                                        
                                                                        
                                                                        {isDone ? (
                                                                            <LucideIcons.ShieldCheck size={14} strokeWidth={3} className="text-[#00A896] drop-shadow-[0_0_6px_rgba(0,168,150,0.6)]" />
                                                                        ) : isManualDone ? (
                                                                            <LucideIcons.AlertTriangle size={14} strokeWidth={3} className="text-amber-400 drop-shadow-sm" />
                                                                        ) : d?.isPriority ? (
                                                                            <LucideIcons.Pin size={12} strokeWidth={2.5} className="text-orange-400 rotate-45" />
                                                                        ) : isOverdue ? (
                                                                            <LucideIcons.AlertCircle size={14} strokeWidth={2.5} className="text-rose-400" />
                                                                        ) : (
                                                                            <LucideIcons.Upload size={12} strokeWidth={2} className="opacity-40 group-hover/ob:opacity-100 group-hover/ob:scale-110 transition-all text-slate-300" />
                                                                        )}

                                                                        {isTrulyInvoiced && (
                                                                            <span className="px-1 py-[1.5px] bg-[#020b14]/90 text-[#00A896] border border-[#00A896]/50 rounded text-[6px] font-black uppercase tracking-wider font-mono shadow-sm mt-0.5 leading-none">
                                                                                FACTURADO
                                                                            </span>
                                                                        )}

                                                                        {isDone ? (
                                                                            <>
                                                                            {hasProof && (
                                                                                <>
                                                                                    <button
                                                                                        onClick={(e) => {
                                                                                            e.stopPropagation();
                                                                                            if (d?.proof_file) {
                                                                                                onPreviewReceipt(client, d);
                                                                                            }
                                                                                        }}
                                                                                        className="absolute -bottom-1.5 -right-1.5 rounded-full p-1 shadow-md transition-all z-20 bg-[#051424] hover:bg-[#00A896] text-slate-300 hover:text-white border border-white/20 hover:border-[#00A896] opacity-0 group-hover/ob:opacity-100 scale-90 hover:scale-110 flex items-center justify-center shadow-[0_0_8px_rgba(0,168,150,0.4)] cursor-pointer"
                                                                                        title="Ver Comprobante Oficial (Visor)"
                                                                                    >
                                                                                        <LucideIcons.Eye size={10} strokeWidth={2.5} />
                                                                                    </button>
                                                                                    <button
                                                                                        onClick={async (e) => {
                                                                                            e.stopPropagation();
                                                                                            if (d?.proof_file) {
                                                                                                await downloadStoredFile(d.proof_file, `comprobante_${client.name}_${p}.pdf`);
                                                                                            }
                                                                                        }}
                                                                                        className="absolute -bottom-1.5 -left-1.5 rounded-full p-1 shadow-md transition-all z-20 bg-[#051424] hover:bg-[#0b1326] text-[#00A896] border border-[#00A896]/50 opacity-90 group-hover/ob:opacity-100 scale-100 hover:scale-110 flex items-center justify-center shadow-[0_0_8px_rgba(0,168,150,0.4)]"
                                                                                        title="Descargar PDF"
                                                                                    >
                                                                                        <LucideIcons.Download size={10} strokeWidth={3} />
                                                                                    </button>
                                                                                </>
                                                                            )}
                                                                            </>
                                                                        ) : (
                                                                            <button
                                                                                onClick={(e) => {
                                                                                    e.stopPropagation();
                                                                                    if (onTogglePriority) onTogglePriority(client, p, ob.type as any, !d?.isPriority);
                                                                                }}
                                                                                className={`absolute -top-1.5 -right-1.5 rounded-full p-0.5 shadow-sm transition-all z-20 ${
                                                                                    d?.isPriority 
                                                                                        ? 'bg-amber-500 text-white shadow-amber-500/20 scale-100' 
                                                                                        : 'bg-white/10 hover:bg-white/20 text-slate-400 border border-white/10 opacity-0 group-hover/ob:opacity-100 scale-90 hover:scale-110'
                                                                                }`}
                                                                                title={d?.isPriority ? "Quitar Prioridad" : "Marcar como Prioridad"}
                                                                            >
                                                                                <LucideIcons.Pin size={8} strokeWidth={4} className={d?.isPriority ? 'rotate-45' : ''} />
                                                                            </button>
                                                                        )}
                                                                        {!hasProof && isOverdue && (
                                                                            <div className="absolute -top-0.5 -right-0.5 w-2 h-2 bg-rose-500 rounded-full animate-pulse border border-slate-900" />
                                                                        )}
                                                                    </div>
                                                                );
                                                            })}
                                                            {obligations.length === 0 && <div className="w-1.5 h-1.5 rounded-full bg-white/10 my-6 mx-auto" />}
                                                        </div>
                                                        {obligations.length > 0 && (() => {
                                                            const isCourtesyCell = isCourtesyClient(client, p);
                                                            const advanceFraction = advanceInfo.getPeriodAdvanceFraction(p);
                                                            const isAdvanceCell = !!advanceFraction || obligations.some(ob => {
                                                                const d = findDeclarationForOb(declarations, p, ob.type);
                                                                return !!d?.is_advance && !!d?.is_paid;
                                                            });

                                                            const allPaid = obligations.every(ob => {
                                                                const d = findDeclarationForOb(declarations, p, ob.type);
                                                                return d?.status === DeclarationStatus.Pagada || !!d?.is_paid || isCourtesyCell || isAdvanceCell;
                                                            });
                                                            const isCellTrulyInvoiced = obligations.some(ob => {
                                                                const d = findDeclarationForOb(declarations, p, ob.type);
                                                                return !!findRealInvoice(client.ruc, d, p) || !!(d as any)?.invoice_secuencial;
                                                            });

                                                            return (
                                                                <div className="mt-1.5 flex justify-center">
                                                                    <button
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            if (onTogglePayment) {
                                                                                onTogglePayment(client, p, obligations.map(ob => ob.type as TaxObligationType), !allPaid);
                                                                            }
                                                                        }}
                                                                        className={`w-full py-0.5 px-1.5 rounded-lg text-[7px] font-black uppercase tracking-wider font-mono transition-all flex items-center justify-center gap-1 border ${
                                                                            isCourtesyCell
                                                                                ? 'bg-sky-500/15 border-sky-500/35 text-sky-300 hover:bg-sky-500/25'
                                                                                : isAdvanceCell
                                                                                ? 'bg-amber-500/20 border-amber-500/40 text-amber-200 hover:bg-amber-500/30 shadow-sm'
                                                                                : allPaid
                                                                                ? 'bg-gradient-to-r from-[#00A896] to-teal-600 text-white border-[#00A896]/40 shadow-sm'
                                                                                : 'bg-white/5 border-white/10 text-slate-400 hover:text-white hover:bg-white/10'
                                                                        }`}
                                                                        title={
                                                                            isCourtesyCell
                                                                                ? "Cliente en modalidad de Cortesía (Tarifa $0)"
                                                                                : isAdvanceCell
                                                                                ? `Pago Adelantado (${advanceFraction || 'Adelanto'}) - Cubierto por anticipado`
                                                                                : allPaid
                                                                                ? "Marcar como Pendiente de Cobro"
                                                                                : "Marcar como Pagado (Honorario)"
                                                                        }
                                                                    >
                                                                        {isCourtesyCell ? (
                                                                            <>
                                                                                <LucideIcons.Gift size={10} strokeWidth={2.5} className="text-sky-400" />
                                                                                <span>CORTESÍA ($0)</span>
                                                                            </>
                                                                        ) : isAdvanceCell ? (
                                                                            <>
                                                                                <LucideIcons.Zap size={10} strokeWidth={2.5} className="text-amber-400" />
                                                                                <span>ADELANTO {advanceFraction ? advanceFraction.replace(' de $', '/$') : ''}</span>
                                                                            </>
                                                                        ) : allPaid && isCellTrulyInvoiced ? (
                                                                            <>
                                                                                <LucideIcons.ShieldCheck size={11} strokeWidth={2.5} className="text-blue-200" />
                                                                                <span className="flex items-center gap-1">
                                                                                    <span className="font-bold text-white">COBRADO</span>
                                                                                    <span className="text-blue-200/80 font-bold">|</span>
                                                                                    <span className="font-bold text-blue-100">FACTURADO</span>
                                                                                </span>
                                                                            </>
                                                                        ) : (
                                                                            <>
                                                                                <LucideIcons.Coins size={11} strokeWidth={2.5} />
                                                                                <span>{allPaid ? 'COBRADO' : `COBRO COMPLETO`}</span>
                                                                            </>
                                                                        )}
                                                                    </button>
                                                                </div>
                                                            );
                                                        })()}
                                                    </td>
                                                );
                                            })}
                                        </tr>
                                    </React.Fragment>
                                );
                            })}
                        </tbody>
                    </table>
                    {filteredClients.length === 0 && (
                        <div className="py-20 text-center font-mono">
                            <LucideIcons.Inbox size={32} className="mx-auto text-slate-600 mb-3" />
                            <p className="text-xs font-bold text-slate-400 uppercase tracking-widest">No hay clientes para este criterio</p>
                        </div>
                    )}
                </div>
            )}

            {/* Legend (Stitch Obsidian Luxury) */}
            <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 bg-[#051424]/90 backdrop-blur-2xl rounded-2xl border border-white/10 shadow-xl no-print font-mono">
                <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">Leyenda de Estados</span>
                <div className="flex flex-wrap items-center gap-6">
                    <div className="flex items-center gap-2">
                        <div className="w-5 h-5 rounded-lg bg-gradient-to-br from-[#00A896] to-teal-600 flex items-center justify-center text-white text-[9px] shadow-sm">
                            <LucideIcons.Check size={10} strokeWidth={3} />
                        </div>
                        <span className="text-[9px] font-bold text-slate-300 uppercase tracking-wider">Completado (PDF + Declaración)</span>
                    </div>
                    
                    <div className="flex items-center gap-2">
                        <div className="w-5 h-5 rounded-lg bg-amber-500/15 text-amber-400 border border-amber-500/30 flex items-center justify-center text-[9px]">
                            <LucideIcons.Upload size={10} strokeWidth={2.5} />
                        </div>
                        <span className="text-[9px] font-bold text-slate-300 uppercase tracking-wider">Sin Respaldo (Falta PDF)</span>
                    </div>

                    <div className="flex items-center gap-2">
                        <div className="w-5 h-5 rounded-lg bg-rose-500/15 text-rose-400 border border-rose-500/30 flex items-center justify-center relative text-[9px]">
                            <LucideIcons.AlertCircle size={10} strokeWidth={2.5} />
                            <div className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 bg-rose-500 rounded-full animate-pulse" />
                        </div>
                        <span className="text-[9px] font-bold text-slate-300 uppercase tracking-wider">Vencido (Urgente)</span>
                    </div>

                    <div className="flex items-center gap-2">
                        <div className="relative w-5 h-5 rounded-lg bg-gradient-to-br from-[#00A896] to-teal-600 flex items-center justify-center text-white text-[9px]">
                            <LucideIcons.Check size={10} strokeWidth={3} />
                            <div className="absolute -top-1 -right-1 bg-[#2B6AFF] text-white rounded-full p-0.5 shadow-sm">
                                <LucideIcons.DollarSign size={6} strokeWidth={4} />
                            </div>
                        </div>
                        <span className="text-[9px] font-bold text-slate-300 uppercase tracking-wider">Honorario Pagado</span>
                    </div>

                    <div className="flex items-center gap-2">
                        <div className="w-5 h-5 rounded-lg bg-sky-500/15 text-sky-400 border border-sky-500/30 flex items-center justify-center text-[9px]">
                            <LucideIcons.Gift size={10} strokeWidth={2.5} />
                        </div>
                        <span className="text-[9px] font-bold text-slate-300 uppercase tracking-wider">Cortesía ($0)</span>
                    </div>

                    <div className="flex items-center gap-2">
                        <div className="w-5 h-5 rounded-lg bg-amber-500/15 text-amber-400 border border-amber-500/30 flex items-center justify-center text-[9px]">
                            <LucideIcons.Zap size={10} strokeWidth={2.5} />
                        </div>
                        <span className="text-[9px] font-bold text-slate-300 uppercase tracking-wider">Pago Adelantado</span>
                    </div>
                </div>
            </div>

            <style dangerouslySetInnerHTML={{ __html: `
                @media print {
                    @page { 
                        size: landscape; 
                        margin: 1cm; 
                    }
                    body { 
                        background: white !important; 
                        color: black !important;
                        -webkit-print-color-adjust: exact;
                    }
                    .no-print { display: none !important; }
                    .custom-scrollbar::-webkit-scrollbar { display: none; }
                    table { 
                        border-collapse: collapse !important;
                        width: 100% !important;
                        font-size: 8px !important;
                    }
                    th, td { 
                        border: 1px solid #e2e8f0 !important; 
                        padding: 8px !important;
                        background: transparent !important;
                        color: black !important;
                    }
            `}} />

            {/* Modal de Detalle de Celda: Comprobante PDF + Factura SRI */}
            {activeCellModal && createPortal(
                <div className="fixed inset-0 z-[100000] flex items-center justify-center p-3 sm:p-6 bg-[#020b14]/85 backdrop-blur-xl animate-in fade-in duration-300 font-sans">
                    <div className="relative w-full max-w-2xl max-h-[92vh] bg-[#051424]/95 border border-white/15 border-t-white/30 rounded-[2.5rem] shadow-2xl p-5 sm:p-6 flex flex-col text-white backdrop-blur-2xl overflow-hidden">
                        {/* Header */}
                        <div className="flex items-start justify-between border-b border-white/10 pb-4 shrink-0">
                            <div className="flex items-center gap-3.5">
                                <div className="p-3 bg-[#00A896]/15 text-[#00A896] border border-[#00A896]/30 rounded-2xl shadow-sm">
                                    <LucideIcons.ShieldCheck size={24} />
                                </div>
                                <div>
                                    <h3 className="text-base font-black tracking-tight text-white font-display">
                                        Comprobante & Facturación SRI
                                    </h3>
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <p className="text-xs font-semibold text-slate-400 font-mono">
                                            {activeCellModal.client.name} {activeCellModal.client.taxProfile?.alias ? `("${activeCellModal.client.taxProfile.alias}")` : ''} — <span className="font-mono text-[#00A896]">{activeCellModal.period}</span> ({activeCellModal.obType})
                                        </p>
                                        {(() => {
                                            const isCourtesy = isCourtesyClient(activeCellModal.client, activeCellModal.period);
                                            const modalAdvanceInfo = getClientAdvanceInfo(activeCellModal.client, serviceFees);
                                            const advanceFrac = modalAdvanceInfo.getPeriodAdvanceFraction(activeCellModal.period);

                                            if (isCourtesy) {
                                                return (
                                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[9px] font-bold font-mono text-sky-400 bg-sky-500/10 border border-sky-500/25 rounded-full">
                                                        <LucideIcons.Gift size={9} className="text-sky-400" />
                                                        <span>Cortesía ($0)</span>
                                                    </span>
                                                );
                                            }
                                            if (modalAdvanceInfo.isPeriodAdvance(activeCellModal.period)) {
                                                return (
                                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[9px] font-bold font-mono text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-full" title={modalAdvanceInfo.tooltip}>
                                                        <LucideIcons.Zap size={9} className="text-amber-400" />
                                                        <span>Adelanto {advanceFrac || modalAdvanceInfo.badgeText}</span>
                                                    </span>
                                                );
                                            }
                                            return null;
                                        })()}
                                    </div>
                                </div>
                            </div>
                            <button
                                onClick={() => setActiveCellModal(null)}
                                className="p-2 rounded-full bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-all active:scale-95 cursor-pointer"
                            >
                                <LucideIcons.X size={18} />
                            </button>
                        </div>

                        {/* 📑 PESTAÑAS DE CLASIFICACIÓN DE COMPROBANTES */}
                        <div className="flex items-center gap-1.5 p-1 bg-[#020b14]/60 rounded-2xl border border-white/10 font-mono my-3 shrink-0">
                            <button
                                onClick={() => setModalTab('declaracion')}
                                className={`flex-1 py-2 rounded-xl text-xs font-bold uppercase tracking-wider transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-95 ${
                                    modalTab === 'declaracion'
                                        ? 'bg-gradient-to-r from-[#00A896] to-teal-600 text-white shadow-lg shadow-[#00A896]/25 border border-white/10'
                                        : 'text-slate-400 hover:text-white'
                                }`}
                            >
                                <LucideIcons.FileText size={14} />
                                <span>📄 Declaración SRI</span>
                            </button>
                            <button
                                onClick={() => setModalTab('factura')}
                                className={`flex-1 py-2 rounded-xl text-xs font-bold uppercase tracking-wider transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-95 ${
                                    modalTab === 'factura'
                                        ? 'bg-gradient-to-r from-[#2B6AFF] to-indigo-600 text-white shadow-lg shadow-[#2B6AFF]/25 border border-white/10'
                                        : 'text-slate-400 hover:text-white'
                                }`}
                            >
                                <LucideIcons.Receipt size={14} />
                                <span>🧾 Factura RIDE</span>
                            </button>
                            <button
                                onClick={() => setModalTab('respaldos')}
                                className={`flex-1 py-2 rounded-xl text-xs font-bold uppercase tracking-wider transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-95 ${
                                    modalTab === 'respaldos'
                                        ? 'bg-gradient-to-r from-indigo-500 to-purple-600 text-white shadow-lg shadow-indigo-500/25 border border-white/10'
                                        : 'text-slate-400 hover:text-white'
                                }`}
                            >
                                <LucideIcons.FolderCheck size={14} />
                                <span>📑 Respaldos</span>
                            </button>
                        </div>

                        {/* Content Body segun Pestaña Seleccionada */}
                        <div className="flex-1 overflow-y-auto custom-scrollbar pr-1 space-y-4">
                            {/* PESTAÑA 1: DECLARACIÓN SRI */}
                            {modalTab === 'declaracion' && (
                                <div className="space-y-4 animate-in fade-in duration-200">
                                    {/* Comprobante PDF */}
                                    <div className="p-4 bg-[#0b1326]/80 border border-white/10 rounded-2xl flex flex-col gap-3">
                                        <div className="flex items-center justify-between">
                                            <div className="flex items-center gap-2">
                                                <LucideIcons.FileText size={16} className="text-[#00A896]" />
                                                <span className="text-xs font-bold uppercase tracking-wider text-slate-200 font-mono">
                                                    Comprobante de Declaración PDF
                                                </span>
                                            </div>
                                            <span className={`px-2.5 py-1 rounded-full text-[9px] font-bold uppercase tracking-wider flex items-center gap-1 font-mono ${
                                                activeCellModal.declaration.proof_file?.url 
                                                    ? 'bg-[#00A896]/20 text-[#00A896] border border-[#00A896]/40 shadow-sm shadow-[#00A896]/20' 
                                                    : activeCellModal.declaration.proof_file?.content 
                                                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40' 
                                                    : 'bg-slate-800 text-slate-400 border border-white/10'
                                            }`}>
                                                {activeCellModal.declaration.proof_file?.url ? (
                                                    <>
                                                        <LucideIcons.Cloud size={11} className="text-[#00A896]" />
                                                        <span>Almacenado en la Nube</span>
                                                    </>
                                                ) : activeCellModal.declaration.proof_file?.content ? (
                                                    <>
                                                        <LucideIcons.AlertTriangle size={11} className="text-amber-400" />
                                                        <span>Local Base64</span>
                                                    </>
                                                ) : (
                                                    <span>Sin Comprobante</span>
                                                )}
                                            </span>
                                        </div>

                                        <div className="text-xs font-mono text-slate-400 flex items-center justify-between">
                                            <span className="truncate max-w-[280px]">
                                                Archivo: <span className="text-slate-200 font-semibold">{activeCellModal.declaration.proof_file?.name || `declaracion_${activeCellModal.period}.pdf`}</span>
                                            </span>
                                            {activeCellModal.declaration.proof_file?.size && (
                                                <span className="text-[10px] text-slate-500 font-mono">
                                                    {(activeCellModal.declaration.proof_file.size / 1024).toFixed(1)} KB
                                                </span>
                                            )}
                                        </div>

                                        {/* Auditoría de Registro Temporal & Acceso SRI */}
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-3 bg-[#020b14]/80 border border-white/5 rounded-xl font-mono text-[11px]">
                                            <div className="flex items-center gap-2">
                                                <div className="p-1.5 rounded-lg bg-[#00A896]/15 text-[#00A896] shrink-0">
                                                    <LucideIcons.Clock size={14} />
                                                </div>
                                                <div className="min-w-0">
                                                    <span className="text-[9px] uppercase tracking-wider text-slate-400 block font-bold">🕒 Hora de Declaración</span>
                                                    <span className="text-white font-semibold truncate block">
                                                        {activeCellModal.declaration.declaredTime 
                                                            ? activeCellModal.declaration.declaredTime 
                                                            : activeCellModal.declaration.declaredAt 
                                                            ? new Date(activeCellModal.declaration.declaredAt).toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
                                                            : activeCellModal.declaration.updatedAt
                                                            ? new Date(activeCellModal.declaration.updatedAt).toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
                                                            : 'Sin registro exacto'}
                                                        {activeCellModal.declaration.declaredAt && (
                                                            <span className="text-[9px] text-slate-400 ml-1.5">
                                                                ({new Date(activeCellModal.declaration.declaredAt).toLocaleDateString('es-EC')})
                                                            </span>
                                                        )}
                                                    </span>
                                                </div>
                                            </div>

                                            <div className="flex items-center gap-2">
                                                <div className="p-1.5 rounded-lg bg-[#2B6AFF]/15 text-sky-400 shrink-0">
                                                    <LucideIcons.LogIn size={14} />
                                                </div>
                                                <div className="min-w-0">
                                                    <span className="text-[9px] uppercase tracking-wider text-slate-400 block font-bold">🔑 Último Ingreso al SRI</span>
                                                    <span className="text-white font-semibold truncate block">
                                                        {(() => {
                                                            const lastLogin = activeCellModal.client.taxProfile?.sriCredencial?.ultimo_ingreso 
                                                                || activeCellModal.client.lastLoginAt 
                                                                || activeCellModal.declaration.entryDate;
                                                            if (!lastLogin) return 'Sin registro de ingreso';
                                                            try {
                                                                const d = new Date(lastLogin);
                                                                return `${d.toLocaleDateString('es-EC')} · ${d.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' })}`;
                                                            } catch {
                                                                return lastLogin;
                                                            }
                                                        })()}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>

                                        {previewPdfUrl ? (
                                            <div className="rounded-2xl overflow-hidden border border-white/15 bg-[#020b14] h-60 sm:h-72 relative group shadow-inner">
                                                <iframe src={`${previewPdfUrl}#toolbar=0&navpanes=0`} className="w-full h-full border-none" title="Vista Previa SRI" />
                                                <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5 z-10">
                                                    <button
                                                        onClick={() => {
                                                            const decl = activeCellModal.declaration;
                                                            const clientObj = activeCellModal.client;
                                                            setActiveCellModal(null);
                                                            onPreviewReceipt(clientObj, decl);
                                                        }}
                                                        className="py-1 px-2.5 bg-[#051424]/90 hover:bg-[#00A896] border border-white/20 hover:border-[#00A896] rounded-xl text-slate-200 hover:text-white transition-all shadow-lg flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider cursor-pointer"
                                                        title="Abrir Visor Táctico Completo"
                                                    >
                                                        <LucideIcons.Maximize2 size={12} />
                                                        <span>Expandir</span>
                                                    </button>
                                                    <button
                                                        onClick={async () => {
                                                            await openStoredFileInNewTab(activeCellModal.declaration.proof_file);
                                                        }}
                                                        className="p-1.5 bg-[#051424]/90 hover:bg-[#051424] border border-white/20 rounded-xl text-slate-300 hover:text-white transition-all shadow-lg cursor-pointer"
                                                        title="Abrir en pestaña nueva del navegador"
                                                    >
                                                        <LucideIcons.ExternalLink size={12} />
                                                    </button>
                                                </div>
                                            </div>
                                        ) : activeCellModal.declaration.proof_file ? (
                                            <div className="p-4 rounded-xl bg-slate-900/50 border border-white/5 text-center text-xs text-slate-400 font-mono">
                                                Cargando comprobante PDF...
                                            </div>
                                        ) : (
                                            <div className="p-4 rounded-xl bg-slate-900/50 border border-white/5 text-center text-xs text-slate-400 font-mono">
                                                Sin archivo PDF registrado
                                            </div>
                                        )}

                                        {activeCellModal.declaration.proof_file?.content && !activeCellModal.declaration.proof_file?.url && (
                                            <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-200 text-xs flex items-center justify-between font-mono">
                                                <span className="text-[10px]">PDF en almacenamiento local. Puedes migrarlo a la nube para optimizar tu base de datos.</span>
                                                <button
                                                    onClick={async () => {
                                                        const fakeEvent = {
                                                            target: {
                                                                files: [
                                                                    new File(
                                                                        [new Blob([activeCellModal.declaration.proof_file!.content!], { type: 'application/pdf' })],
                                                                        activeCellModal.declaration.proof_file?.name || `declaracion_${activeCellModal.period}.pdf`,
                                                                        { type: 'application/pdf' }
                                                                    )
                                                                ]
                                                            }
                                                        } as any;
                                                        await handleUploadProofPdf(fakeEvent);
                                                    }}
                                                    disabled={isUploadingProof}
                                                    className="px-2.5 py-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[9px] rounded-lg transition-colors flex items-center gap-1 shadow-sm cursor-pointer shrink-0 ml-2"
                                                >
                                                    <LucideIcons.UploadCloud size={11} />
                                                    Migrar
                                                </button>
                                            </div>
                                        )}

                                        {/* Acciones del Comprobante */}
                                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1 font-mono">
                                            {/* Input para subir o reemplazar PDF directamente a la nube */}
                                            <label className={`flex-1 flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-bold uppercase tracking-wider cursor-pointer transition-all border ${
                                                isUploadingProof 
                                                    ? 'bg-slate-800 text-slate-500 border-white/5 cursor-wait' 
                                                    : 'bg-[#2B6AFF]/15 hover:bg-[#2B6AFF]/25 border-[#2B6AFF]/30 text-[#2B6AFF] hover:text-white shadow-sm'
                                            }`}>
                                                {isUploadingProof ? (
                                                    <>
                                                        <LucideIcons.RefreshCw size={14} className="animate-spin text-[#2B6AFF]" />
                                                        <span>Subiendo a la Nube...</span>
                                                    </>
                                                ) : (
                                                    <>
                                                        <LucideIcons.UploadCloud size={14} />
                                                        <span>{activeCellModal.declaration.proof_file ? 'Reemplazar en Nube' : 'Subir PDF a la Nube'}</span>
                                                    </>
                                                )}
                                                <input
                                                    type="file"
                                                    accept=".pdf"
                                                    disabled={isUploadingProof}
                                                    onChange={handleUploadProofPdf}
                                                    className="hidden"
                                                />
                                            </label>

                                            {activeCellModal.declaration.proof_file && (
                                                <button
                                                    onClick={async () => {
                                                        const ok = await downloadStoredFile(
                                                            activeCellModal.declaration.proof_file,
                                                            `comprobante_${activeCellModal.client.name}_${activeCellModal.period}.pdf`
                                                        );
                                                        if (ok) {
                                                            toast.success("Comprobante descargado correctamente");
                                                        } else {
                                                            toast.error("El archivo del comprobante no se pudo descargar");
                                                        }
                                                    }}
                                                    className="flex-1 flex items-center justify-center gap-2 py-2.5 bg-gradient-to-r from-[#00A896] to-teal-600 hover:from-teal-600 hover:to-emerald-600 text-white rounded-xl text-xs font-bold uppercase tracking-wider transition-all shadow-lg shadow-[#00A896]/20 cursor-pointer border border-white/10"
                                                >
                                                    <LucideIcons.Download size={14} />
                                                    Descargar PDF
                                                </button>
                                            )}

                                            <button
                                                onClick={() => {
                                                    const decl = activeCellModal.declaration;
                                                    const clientObj = activeCellModal.client;
                                                    setActiveCellModal(null);
                                                    onPreviewReceipt(clientObj, decl);
                                                }}
                                                className="py-2.5 px-4 bg-gradient-to-r from-sky-600 to-blue-600 hover:from-sky-500 hover:to-blue-500 text-white rounded-xl text-xs font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5 border border-white/10 shadow-lg shadow-sky-600/20"
                                            >
                                                <LucideIcons.Maximize2 size={14} />
                                                Visor Completo
                                            </button>
                                        </div>
                                    </div>

                                    {/* Notificación WhatsApp al Cliente */}
                                    <div className="p-4 bg-[#0b1326]/80 border border-white/10 rounded-2xl flex flex-col gap-3 font-mono">
                                        {(() => {
                                            const currentCount = activeCellModal.declaration.notificationCount || 0;
                                            const isCourtesy = isCourtesyClient(activeCellModal.client, activeCellModal.period);
                                            const modalAdvanceInfo = getClientAdvanceInfo(activeCellModal.client, serviceFees);
                                            const isPaid = activeCellModal.declaration.status === DeclarationStatus.Pagada || !!activeCellModal.declaration.is_paid || isCourtesy || modalAdvanceInfo.isPeriodAdvance(activeCellModal.period);
                                            const isNotified = !!activeCellModal.declaration.isNotifiedWhatsApp;

                                            let stageLabel = "Etapa 1: Notificación Inicial";
                                            let buttonLabel = `Enviar Comprobante WhatsApp (${getTimeBasedGreeting()})`;
                                            let stageColor = "text-[#00A896]";
                                            let IconComponent = LucideIcons.Send;

                                            if (isNotified && !isPaid) {
                                                if (currentCount <= 1) {
                                                    stageLabel = "Etapa 2: Primer Recordatorio de Pago";
                                                    buttonLabel = `Enviar Recordatorio de Cobro (${getTimeBasedGreeting()})`;
                                                    stageColor = "text-amber-400";
                                                    IconComponent = LucideIcons.BellRing;
                                                } else {
                                                    stageLabel = `Etapa ${currentCount + 1}: Seguimiento de Pago`;
                                                    buttonLabel = `Enviar Mensaje de Seguimiento de Pago`;
                                                    stageColor = "text-rose-400";
                                                    IconComponent = LucideIcons.AlertCircle;
                                                }
                                            }

                                            return (
                                                <>
                                                    <div className="flex items-center justify-between">
                                                        <div className="flex items-center gap-2">
                                                            <IconComponent size={16} className={stageColor} />
                                                            <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
                                                                Notificación WhatsApp ({stageLabel})
                                                            </span>
                                                        </div>
                                                        {isNotified ? (
                                                            <span className="px-2.5 py-1 bg-[#00A896]/20 text-[#00A896] border border-[#00A896]/30 rounded-full text-[9px] font-bold uppercase tracking-wider flex items-center gap-1 shadow-[0_0_6px_rgba(0,168,150,0.4)]">
                                                                <LucideIcons.CheckCheck size={12} />
                                                                NOTIFICADO ({currentCount}x)
                                                            </span>
                                                        ) : (
                                                            <span className="px-2.5 py-1 bg-amber-500/20 text-amber-300 border border-amber-500/30 rounded-full text-[9px] font-bold uppercase tracking-wider flex items-center gap-1">
                                                                <LucideIcons.Bookmark size={12} />
                                                                PENDIENTE DE NOTIFICAR
                                                            </span>
                                                        )}
                                                    </div>

                                                    <div className="flex flex-col sm:flex-row items-center gap-2 pt-1">
                                                        <button
                                                            onClick={() => handleSendWhatsAppNotification(activeCellModal.client, activeCellModal.period, activeCellModal.obType, activeCellModal.declaration)}
                                                            className="w-full sm:flex-1 flex items-center justify-center gap-2 py-2.5 bg-gradient-to-r from-emerald-600 to-green-600 hover:from-emerald-500 hover:to-green-500 text-white rounded-xl text-xs font-bold uppercase tracking-wider transition-all shadow-lg shadow-emerald-600/20 cursor-pointer border border-white/10"
                                                        >
                                                            <IconComponent size={14} />
                                                            {buttonLabel}
                                                        </button>

                                                        <button
                                                            onClick={() => handleToggleWhatsAppNotification(activeCellModal.client, activeCellModal.period, activeCellModal.obType, activeCellModal.declaration)}
                                                            className={`w-full sm:w-auto px-4 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider transition-all flex items-center justify-center gap-1.5 border cursor-pointer ${
                                                                activeCellModal.declaration.isNotifiedWhatsApp
                                                                    ? 'bg-[#051424] hover:bg-rose-500/20 text-slate-300 hover:text-rose-300 border-white/10 hover:border-rose-500/40'
                                                                    : 'bg-[#00A896]/20 hover:bg-[#00A896]/30 text-[#00A896] border-[#00A896]/30'
                                                            }`}
                                                            title="Cambiar marca de notificación sin enviar mensaje por WhatsApp"
                                                        >
                                                            <LucideIcons.Tag size={14} />
                                                            <span>{activeCellModal.declaration.isNotifiedWhatsApp ? 'Marcar Pendiente' : 'Marcar Notificado'}</span>
                                                        </button>
                                                    </div>
                                                </>
                                            );
                                        })()}
                                    </div>
                                </div>
                            )}

                            {/* PESTAÑA 2: FACTURA ELECTRÓNICA / RIDE */}
                            {modalTab === 'factura' && (
                                <div className="space-y-4 animate-in fade-in duration-200">
                                    <div className="p-4 bg-[#0b1326]/80 border border-white/10 rounded-2xl flex flex-col gap-3">
                                        <div className="flex items-center justify-between font-mono">
                                            <div className="flex items-center gap-2">
                                                <LucideIcons.Receipt size={16} className={activeCellModal.realInvoice ? "text-[#2B6AFF]" : "text-amber-400"} />
                                                <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
                                                    Factura Electrónica de Honorarios SRI
                                                </span>
                                            </div>
                                            {activeCellModal.realInvoice ? (
                                                <span className="px-2.5 py-1 bg-[#2B6AFF]/20 text-[#2B6AFF] border border-[#2B6AFF]/30 rounded-full text-[9px] font-bold uppercase tracking-wider">
                                                    ✅ FACTURA REGISTRADA
                                                </span>
                                            ) : (
                                                <span className="px-2.5 py-1 bg-amber-500/20 text-amber-300 border border-amber-500/30 rounded-full text-[9px] font-bold uppercase tracking-wider">
                                                    ⚠️ SIN FACTURA EN REGISTRO
                                                </span>
                                            )}
                                        </div>

                                        {activeCellModal.realInvoice ? (
                                            <div className="space-y-2 bg-[#020b14] p-3.5 rounded-xl border border-[#2B6AFF]/20 font-mono text-xs">
                                                <div className="flex justify-between text-slate-300 font-bold">
                                                    <span>Factura Autorizada SRI:</span>
                                                    <span className="text-[#2B6AFF]">001-001-{activeCellModal.realInvoice.secuencial}</span>
                                                </div>
                                                <div className="flex justify-between text-slate-400 text-[10px]">
                                                    <span>Fecha Autorización:</span>
                                                    <span className="text-slate-200">{activeCellModal.realInvoice.fechaEmision}</span>
                                                </div>
                                                <div className="flex justify-between text-slate-400 text-[10px]">
                                                    <span>Monto Total:</span>
                                                    <span className="text-[#00A896] font-bold">${Number(activeCellModal.realInvoice.total || 0).toFixed(2)}</span>
                                                </div>
                                                <div className="text-[9px] text-slate-400 truncate border-t border-white/5 pt-1.5 mt-1">
                                                    Clave: <span className="text-slate-300">{activeCellModal.realInvoice.claveAcceso}</span>
                                                </div>
                                            </div>
                                        ) : (
                                            <p className="text-xs text-slate-400 leading-relaxed bg-amber-500/5 p-3.5 rounded-xl border border-amber-500/20 font-mono">
                                                No consta factura electrónica autorizada emitida a este RUC ({activeCellModal.client.ruc}) para esta declaración en el registro local.
                                            </p>
                                        )}

                                        <div className="flex items-center gap-2 pt-1 font-mono">
                                            {activeCellModal.realInvoice ? (
                                                <button
                                                    onClick={() => {
                                                        printRideFromInvoice(activeCellModal.realInvoice, activeCellModal.client);
                                                    }}
                                                    className="flex-1 flex items-center justify-center gap-2 py-2.5 bg-gradient-to-r from-[#2B6AFF] to-indigo-600 hover:from-blue-600 hover:to-indigo-500 text-white rounded-xl text-xs font-bold uppercase tracking-wider transition-all shadow-lg shadow-[#2B6AFF]/20 cursor-pointer border border-white/10"
                                                >
                                                    <LucideIcons.FileText size={14} />
                                                    Ver RIDE Factura (A4)
                                                </button>
                                            ) : (
                                                <button
                                                    onClick={() => {
                                                        const ruc = activeCellModal.client.ruc;
                                                        const periodStr = activeCellModal.period;
                                                        const { description } = formatDeclarationInvoiceDescription(periodStr, activeCellModal.obType);
                                                        setActiveCellModal(null);
                                                        if (onNavigateToBilling) onNavigateToBilling(ruc, periodStr, description);
                                                        else toast.info(`Selecciona Facturación SRI para emitir comprobante a ${ruc}`);
                                                    }}
                                                    className="flex-1 flex items-center justify-center gap-2 py-2.5 bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-600 hover:to-orange-700 text-white rounded-xl text-xs font-bold uppercase tracking-wider transition-all shadow-lg shadow-amber-500/20 cursor-pointer border border-white/10"
                                                >
                                                    <LucideIcons.Zap size={14} />
                                                    Emitir Factura SRI Ahora
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* PESTAÑA 3: RETENCIONES & RESPALDOS DE BÓVEDA */}
                            {modalTab === 'respaldos' && (
                                <div className="space-y-4 animate-in fade-in duration-200">
                                    <div className="p-4 bg-[#0b1326]/80 border border-white/10 rounded-2xl flex flex-col gap-3">
                                        <div className="flex items-center justify-between font-mono">
                                            <div className="flex items-center gap-2">
                                                <LucideIcons.FolderCheck size={16} className="text-indigo-400" />
                                                <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
                                                    Métricas Extraídas & Retenciones
                                                </span>
                                            </div>
                                            <span className="px-2.5 py-1 bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 rounded-full text-[9px] font-bold uppercase tracking-wider">
                                                Métricas SRI
                                            </span>
                                        </div>

                                        <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                                            <div className="bg-[#020b14] p-2.5 rounded-xl border border-white/5">
                                                <div className="text-[10px] text-slate-400 font-bold uppercase">Ventas 15%:</div>
                                                <div className="text-[#00A896] font-black text-sm">${(activeCellModal.declaration.proof_file?.metadata?.ventas15 || 0).toFixed(2)}</div>
                                            </div>
                                            <div className="bg-[#020b14] p-2.5 rounded-xl border border-white/5">
                                                <div className="text-[10px] text-slate-400 font-bold uppercase">Ventas 0%:</div>
                                                <div className="text-slate-200 font-black text-sm">${(activeCellModal.declaration.proof_file?.metadata?.ventas0 || 0).toFixed(2)}</div>
                                            </div>
                                            <div className="bg-[#020b14] p-2.5 rounded-xl border border-white/5">
                                                <div className="text-[10px] text-slate-400 font-bold uppercase">Compras 15%:</div>
                                                <div className="text-sky-400 font-black text-sm">${(activeCellModal.declaration.proof_file?.metadata?.compras15 || 0).toFixed(2)}</div>
                                            </div>
                                            <div className="bg-[#020b14] p-2.5 rounded-xl border border-white/5">
                                                <div className="text-[10px] text-slate-400 font-bold uppercase">Retenciones IVA:</div>
                                                <div className="text-indigo-400 font-black text-sm">${(activeCellModal.declaration.proof_file?.metadata?.retIva || 0).toFixed(2)}</div>
                                            </div>
                                        </div>

                                        <div className="pt-2 border-t border-white/10 flex items-center justify-between text-[11px] font-semibold text-slate-400 font-mono">
                                            <span>Documentos en Bóveda del Cliente:</span>
                                            <span className="text-indigo-400 font-bold">{(activeCellModal.client.vaultFiles || []).length} archivos</span>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Footer */}
                        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-white/10 pt-4 font-mono">
                            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                                <button
                                    onClick={() => handleOpenSriPortal(activeCellModal.client)}
                                    className="w-full sm:w-auto flex items-center justify-center gap-2 px-4 py-2.5 bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-600 hover:to-orange-700 text-white rounded-2xl text-xs font-bold uppercase tracking-wider transition-all shadow-lg shadow-amber-500/20 active:scale-95 border border-white/10 cursor-pointer"
                                >
                                    <LucideIcons.Key size={14} />
                                    <span>🔑 Abrir SRI & Cargar</span>
                                </button>
                                <button
                                    onClick={() => handleDirectSriSession(activeCellModal.client)}
                                    className="w-full sm:w-auto flex items-center justify-center gap-2 px-4 py-2.5 bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-500 hover:to-indigo-500 text-white rounded-2xl text-xs font-bold uppercase tracking-wider transition-all shadow-lg shadow-sky-600/20 active:scale-95 border border-white/10 cursor-pointer"
                                    title="Entrar al portal del SRI y permanecer en el escritorio (modo sesión sin automatizaciones)"
                                >
                                    <LucideIcons.Globe size={14} />
                                    <span>🌐 Entrar al SRI (Solo Sesión)</span>
                                </button>
                            </div>
                            <button
                                onClick={() => setActiveCellModal(null)}
                                className="w-full sm:w-auto px-6 py-2.5 bg-white/10 hover:bg-white/20 text-white rounded-2xl text-xs font-bold transition-all border border-white/10 cursor-pointer"
                            >
                                Cerrar
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* Modal de Gestión de Casilla Pendiente / Prelación Cronológica SRI */}
            {pendingCellModal && (() => {
                const { client, period, obType, obLabel } = pendingCellModal;
                const pendingPeriods = getClientPendingPeriods(client);
                const oldestPeriod = pendingPeriods.length > 0 ? pendingPeriods[0] : null;
                const isOldest = !oldestPeriod || oldestPeriod === period;
                const olderCount = pendingPeriods.indexOf(period);
                const periodLabel = formatPeriodForDisplay(period).replace('IVA ', '');
                const oldestPeriodLabel = oldestPeriod ? formatPeriodForDisplay(oldestPeriod).replace('IVA ', '') : '';
                const dueDate = getDueDateForPeriod(client, period);
                const dueDateFormatted = dueDate ? format(dueDate, 'dd/MM/yyyy') : 'Según 9no dígito';

                return createPortal(
                    <div className="fixed inset-0 z-[100000] bg-black/80 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto animate-in fade-in duration-200">
                        <div className="bg-[#051424] border border-white/15 rounded-3xl p-6 sm:p-7 max-w-lg w-full shadow-2xl relative text-white font-sans animate-in zoom-in-95 duration-200 space-y-5">
                            {/* Header */}
                            <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
                                <div className="flex items-center gap-3">
                                    <div className={`p-3 rounded-2xl border ${
                                        isOldest 
                                            ? 'bg-gradient-to-br from-[#00A896]/20 to-teal-500/20 text-[#00A896] border-[#00A896]/30'
                                            : 'bg-gradient-to-br from-amber-500/20 to-orange-500/20 text-amber-400 border-amber-500/30'
                                    }`}>
                                        {isOldest ? <LucideIcons.ShieldCheck size={22} /> : <LucideIcons.Clock size={22} />}
                                    </div>
                                    <div>
                                        <div className="flex items-center gap-2">
                                            <h3 className="text-lg font-black uppercase tracking-tight font-display">
                                                Declaración Pendiente
                                            </h3>
                                            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-[#00A896]/20 text-[#00A896] border border-[#00A896]/30">
                                                {periodLabel}
                                            </span>
                                        </div>
                                        <p className="text-xs text-slate-400 font-mono mt-0.5 truncate max-w-xs">
                                            {client.tradeName || client.name} · RUC: {client.ruc}
                                        </p>
                                    </div>
                                </div>
                                <button
                                    onClick={() => setPendingCellModal(null)}
                                    className="p-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-all cursor-pointer"
                                    title="Cerrar modal"
                                >
                                    <LucideIcons.X size={18} />
                                </button>
                            </div>

                            {/* Anexo ICE: descargar el XML/ZIP del mes */}
                            {muestraBotonesIce(client, obType as string, obLabel) && !anexoYaPresentado(client, period) && (
                                <div className="rounded-2xl border border-[#C9A96E]/30 bg-[#C9A96E]/5 px-4 py-3">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-[#C9A96E]">
                                        Anexo ICE · {periodLabel}
                                    </p>
                                    <div className="mt-2 flex flex-wrap gap-2">
                                        <button
                                            type="button"
                                            onClick={() => descargarAnexoIceXml(datosIceDeCliente(client, period))}
                                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#C9A96E]/40 bg-[#C9A96E]/10 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-[#e6d3ab] hover:bg-[#C9A96E]/20"
                                            title="Descargar XML del anexo (modal)"
                                        >
                                            <LucideIcons.FileText size={12} /> Descargar XML
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => { void descargarAnexoIceZip(datosIceDeCliente(client, period)); }}
                                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#C9A96E]/40 bg-[#C9A96E]/10 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-[#e6d3ab] hover:bg-[#C9A96E]/20"
                                        >
                                            <LucideIcons.Download size={12} /> Descargar ZIP
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* Alerta de Prelación Cronológica SRI */}
                            {!isOldest && olderCount > 0 ? (
                                <div className="p-4 bg-amber-500/10 border border-amber-500/30 rounded-2xl space-y-2">
                                    <div className="flex items-center gap-2 text-amber-300 font-mono text-xs font-bold uppercase tracking-wider">
                                        <LucideIcons.AlertTriangle size={16} className="text-amber-400 shrink-0 animate-pulse" />
                                        <span>Orden Cronológico SRI Obligatorio</span>
                                    </div>
                                    <p className="text-[11px] text-slate-300 leading-relaxed">
                                        Este cliente tiene <strong className="text-amber-200">{olderCount} período(s) previo(s) sin declarar</strong> (desde {oldestPeriodLabel}).
                                        El SRI exige declarar en orden cronológico estricto para arrastrar el crédito tributario (casillero 601) y no generar inconsistencias o multas sustitutivas.
                                    </p>
                                    <div className="pt-1 flex items-center gap-2 font-mono text-[10px] text-amber-300/90">
                                        <span>Sugerencia:</span>
                                        <span className="px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/30 font-bold">
                                            Declarar primero {oldestPeriodLabel}
                                        </span>
                                    </div>
                                </div>
                            ) : (
                                <div className="p-3.5 bg-emerald-500/10 border border-emerald-500/30 rounded-2xl flex items-start gap-3">
                                    <LucideIcons.ShieldCheck size={18} className="text-[#00A896] shrink-0 mt-0.5" />
                                    <div className="text-xs space-y-0.5">
                                        <p className="font-bold text-[#00A896] uppercase tracking-wide">
                                            Período Habilitado para Declarar
                                        </p>
                                        <p className="text-slate-300 text-[11px] leading-relaxed">
                                            Este es el período cronológicamente indicado para procesar. Al declararlo, los saldos se arrastrarán a los períodos siguientes.
                                        </p>
                                    </div>
                                </div>
                            )}

                            {/* Ficha Resumen */}
                            <div className="grid grid-cols-2 gap-2 text-xs font-mono bg-[#020b14]/70 p-3.5 rounded-2xl border border-white/5">
                                <div>
                                    <span className="text-[9px] text-slate-500 uppercase tracking-wider block">Obligación</span>
                                    <span className="font-bold text-slate-200 text-[11px]">{obLabel} ({obType})</span>
                                </div>
                                <div>
                                    <span className="text-[9px] text-slate-500 uppercase tracking-wider block">Vencimiento</span>
                                    <span className="font-bold text-slate-200 text-[11px]">{dueDateFormatted}</span>
                                </div>
                                <div className="pt-2 border-t border-white/5">
                                    <span className="text-[9px] text-slate-500 uppercase tracking-wider block">Clave SRI</span>
                                    <span className={`font-bold text-[11px] ${client.sriPassword ? 'text-[#00A896]' : 'text-amber-400'}`}>
                                        {client.sriPassword ? '●●●●●●●● (Guardada)' : 'Sin Clave Registrada'}
                                    </span>
                                </div>
                                <div className="pt-2 border-t border-white/5">
                                    <span className="text-[9px] text-slate-500 uppercase tracking-wider block">Total Pendientes</span>
                                    <span className="font-bold text-amber-300 text-[11px]">
                                        {pendingPeriods.length} período(s)
                                    </span>
                                </div>
                            </div>

                            {/* Botones de Acción */}
                            <div className="space-y-2.5 pt-1 font-mono">
                                {pendingPeriods.length > 1 && (
                                    <button
                                        onClick={() => {
                                            const cl = client;
                                            setPendingCellModal(null);
                                            handleLaunchMultiMonthBacklog(cl);
                                        }}
                                        className="w-full py-3 px-4 rounded-2xl bg-gradient-to-r from-rose-600 via-amber-600 to-emerald-600 hover:brightness-110 text-white font-black text-xs uppercase tracking-wider shadow-lg shadow-rose-500/25 active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer border border-white/20"
                                    >
                                        <LucideIcons.Zap size={14} fill="currentColor" className="text-yellow-300 animate-bounce" />
                                        <span>⚡ Liquidar Todo el Rezago ({pendingPeriods.length} Meses en Cadena)</span>
                                    </button>
                                )}

                                {!isOldest && oldestPeriod ? (
                                    <>
                                        <button
                                            onClick={() => {
                                                const cl = client;
                                                const op = oldestPeriod;
                                                setPendingCellModal(null);
                                                handleOpenSriPortal(cl, undefined, op);
                                            }}
                                            className="w-full py-3 px-4 rounded-2xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-black text-xs uppercase tracking-wider shadow-lg shadow-amber-500/20 active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer"
                                        >
                                            <LucideIcons.Play size={14} fill="currentColor" />
                                            <span>Declarar 1° {oldestPeriodLabel} (Recomendado SRI)</span>
                                        </button>
                                        <button
                                            onClick={() => {
                                                const cl = client;
                                                const p = period;
                                                setPendingCellModal(null);
                                                handleOpenSriPortal(cl, undefined, p);
                                            }}
                                            className="w-full py-2.5 px-4 rounded-2xl bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10 font-bold text-xs uppercase tracking-wider active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer"
                                        >
                                            <LucideIcons.ExternalLink size={13} />
                                            <span>Declarar {periodLabel} de todos modos en SRI</span>
                                        </button>
                                    </>
                                ) : (
                                    <button
                                        onClick={() => {
                                            const cl = client;
                                            const p = period;
                                            setPendingCellModal(null);
                                            handleOpenSriPortal(cl, undefined, p);
                                        }}
                                        className="w-full py-3 px-4 rounded-2xl bg-gradient-to-r from-[#00A896] to-teal-600 hover:from-teal-500 hover:to-emerald-600 text-white font-black text-xs uppercase tracking-wider shadow-lg shadow-[#00A896]/25 active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer border border-white/10"
                                    >
                                        <LucideIcons.Play size={14} fill="currentColor" />
                                        <span>Declarar {periodLabel} en SRI con Nueva Luz 3.0</span>
                                    </button>
                                )}

                                <button
                                    onClick={() => {
                                        const cl = client;
                                        setPendingCellModal(null);
                                        handleDirectSriSession(cl);
                                    }}
                                    className="w-full py-2.5 px-4 rounded-2xl bg-sky-600/20 hover:bg-sky-600/30 text-sky-300 hover:text-white border border-sky-500/30 font-bold text-xs uppercase tracking-wider active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer"
                                    title="Iniciar sesión en el SRI y permanecer en el escritorio sin ejecutar declaraciones"
                                >
                                    <LucideIcons.Globe size={13} />
                                    <span>🌐 Entrar al SRI (Solo Sesión en Escritorio)</span>
                                </button>

                                <button
                                    onClick={() => {
                                        const cl = client;
                                        const p = period;
                                        const ob = obType;
                                        setPendingCellModal(null);
                                        onUploadReceipt(cl, p, ob);
                                    }}
                                    className="w-full py-2.5 px-4 rounded-2xl bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 hover:text-indigo-200 border border-indigo-500/30 font-bold text-xs uppercase tracking-wider active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer"
                                >
                                    <LucideIcons.Upload size={13} />
                                    <span>Ya lo declaré: Subir PDF de Respaldo</span>
                                </button>

                                {String(obType).toUpperCase().includes('ATS') && (
                                    <button
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            const cl = client;
                                            const pSel = period;
                                            setPendingCellModal(null);
                                            void descargarAtsDeCelda(cl, pSel);
                                        }}
                                        className="w-full py-2.5 px-4 rounded-2xl bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 hover:text-cyan-100 border border-cyan-400/40 font-bold text-xs uppercase tracking-wider active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer"
                                        title="Descarga ATS-AAAA-MM.xml + ZIP del anexo para subir en Anexos del SRI. Esto NO es un comprobante de declaración."
                                    >
                                        <LucideIcons.FileSpreadsheet size={13} />
                                        <span>Descargar ATS (ZIP para subir)</span>
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>,
                    document.body
                );
            })()}

            {/* Command Dock Flotante de Matriz via Portal (Opacidad gestionada imperativamente por el listener de scroll) */}
            {createPortal(
                <div
                    ref={commandDockRef}
                    className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-[9999] max-w-[95vw] md:max-w-2xl w-auto no-print transition-all duration-500 group ${
                        isDockPastHeader ? 'pointer-events-auto translate-y-0 scale-100' : 'pointer-events-none translate-y-8 scale-95'
                    }`}
                    style={{ opacity: 0 }}
                >
                            <div className="backdrop-blur-2xl bg-[#051424]/95 border border-white/15 shadow-[0_20px_50px_rgba(0,0,0,0.6),0_0_20px_rgba(0,168,150,0.2)] group-hover:!opacity-100 rounded-full px-4 py-2.5 flex items-center gap-2 sm:gap-3 text-white transition-all duration-300 font-mono">
                                
                                {/* Selector de Modo (Mensual / Semestral / Renta) */}
                                <div className="flex items-center gap-1 bg-[#020b14]/70 p-1 rounded-full border border-white/10">
                                    {[
                                        { id: 'dock-iva-mensual', label: 'Mensual', short: 'M', mode: 'IVA' as MatrixMode, freq: 'Mensual' as IvaFrequency, icon: LucideIcons.Calendar },
                                        { id: 'dock-iva-semestral', label: 'Semestral', short: 'S', mode: 'IVA' as MatrixMode, freq: 'Semestral' as IvaFrequency, icon: LucideIcons.CalendarRange },
                                        { id: 'dock-renta-anual', label: 'Renta', short: 'R', mode: 'RENTA' as MatrixMode, freq: 'Ninguno' as IvaFrequency, icon: LucideIcons.Award }
                                    ].map(tab => {
                                        const isActive = matrixMode === tab.mode && (tab.mode === 'RENTA' || frequency === tab.freq);
                                        return (
                                            <button
                                                key={tab.id}
                                                onClick={() => {
                                                    setMatrixMode(tab.mode);
                                                    if (tab.mode === 'IVA') setFrequency(tab.freq);
                                                }}
                                                className={`px-3.5 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wider transition-all duration-300 flex items-center gap-1.5 cursor-pointer ${
                                                    isActive
                                                        ? 'bg-gradient-to-r from-[#00A896] to-teal-600 text-white shadow-lg shadow-[#00A896]/30 scale-[1.03] border border-white/10'
                                                        : 'text-slate-400 hover:text-white hover:bg-white/5'
                                                }`}
                                                title={`Cambiar vista a ${tab.label}`}
                                            >
                                                <tab.icon size={12} />
                                                <span className="hidden sm:inline">{tab.label}</span>
                                                <span className="inline sm:hidden">{tab.short}</span>
                                            </button>
                                        );
                                    })}
                                </div>

                                {/* Separador */}
                                <div className="h-5 w-px bg-white/15 hidden sm:block" />

                                {/* Buscador Rápido Flotante */}
                                <div className="relative flex-1 min-w-[110px] max-w-[170px] sm:max-w-[200px]">
                                    <LucideIcons.Search size={12} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                    <input
                                        type="text"
                                        placeholder="Filtrar cliente..."
                                        value={searchTerm}
                                        onChange={(e) => setSearchTerm(e.target.value)}
                                        className="w-full pl-8 pr-6 py-1.5 bg-[#020b14]/70 hover:bg-[#020b14] focus:bg-[#020b14] border border-white/10 focus:border-[#00A896]/50 rounded-full text-[11px] font-medium text-white placeholder:text-slate-500 focus:outline-none transition-all"
                                    />
                                    {searchTerm && (
                                        <button onClick={() => setSearchTerm('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white">
                                            <LucideIcons.X size={10} />
                                        </button>
                                    )}
                                </div>

                                {/* Contenedor de Botones de Navegación (Scroll Top / Bottom) */}
                                <div className="flex items-center gap-1.5">
                                    {/* Botón Scroll to Top ↑ */}
                                    <button
                                        onClick={() => {
                                            window.scrollTo({ top: 0, behavior: 'smooth' });
                                            const main = document.querySelector('main');
                                            if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
                                        }}
                                        className="p-2 rounded-full bg-[#00A896]/15 hover:bg-[#00A896] text-[#00A896] hover:text-white border border-[#00A896]/30 transition-all duration-300 shadow-sm hover:scale-110 active:scale-95 shrink-0 cursor-pointer"
                                        title="Subir al inicio de la Matriz (Scroll to Top)"
                                    >
                                        <LucideIcons.ArrowUp size={14} strokeWidth={2.5} />
                                    </button>

                                    {/* Botón Scroll to Bottom ↓ */}
                                    <button
                                        onClick={() => {
                                            window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
                                            const main = document.querySelector('main');
                                            if (main) main.scrollTo({ top: main.scrollHeight, behavior: 'smooth' });
                                        }}
                                        className="p-2 rounded-full bg-white/5 hover:bg-[#2B6AFF] text-slate-300 hover:text-white border border-white/10 hover:border-[#2B6AFF] transition-all duration-300 shadow-sm hover:scale-110 active:scale-95 shrink-0 cursor-pointer"
                                        title="Bajar al final de la Matriz (Scroll to Bottom)"
                                    >
                                        <LucideIcons.ArrowDown size={14} strokeWidth={2.5} />
                                    </button>
                                </div>

                                {/* Total Clientes Badge */}
                                <span className="hidden md:inline-flex px-3 py-1 rounded-full bg-white/5 border border-white/10 text-[9px] font-mono font-bold text-slate-400">
                                    {filteredClients.length}
                                </span>
                            </div>
                </div>,
                document.body
            )}

            {/* Modal Emergente Post-Subida de Comprobante (3 Acciones Rápidas) */}
            {postUploadModal && createPortal(
                <div className="fixed inset-0 bg-[#020b14]/85 backdrop-blur-xl z-[100000] flex items-center justify-center p-4 animate-in fade-in duration-300 font-sans">
                    <div className="bg-[#051424]/95 border border-white/10 border-t-white/20 rounded-[2.5rem] p-6 max-w-md w-full shadow-2xl space-y-5 animate-in zoom-in-95 duration-300 backdrop-blur-2xl">
                        <div className="flex items-center justify-between border-b border-white/10 pb-4">
                            <div className="flex items-center gap-3">
                                <div className="p-3 bg-[#00A896]/15 text-[#00A896] rounded-2xl border border-[#00A896]/30 shadow-sm">
                                    <LucideIcons.FileCheck size={22} />
                                </div>
                                <div>
                                    <h3 className="text-sm font-black text-white uppercase tracking-wider font-display">Comprobante Registrado</h3>
                                    <p className="text-[10px] text-slate-400 font-mono mt-0.5">{postUploadModal.client.name} {postUploadModal.client.taxProfile?.alias ? `("${postUploadModal.client.taxProfile.alias}")` : ''}</p>
                                </div>
                            </div>
                            <button
                                onClick={() => setPostUploadModal(null)}
                                className="p-2 text-slate-400 hover:text-white rounded-full bg-white/5 hover:bg-white/10 transition-all cursor-pointer"
                            >
                                <LucideIcons.X size={16} />
                            </button>
                        </div>

                        <div className="p-4 bg-[#0b1326]/80 rounded-2xl border border-white/5 space-y-2 text-xs font-mono">
                            <div className="flex justify-between text-slate-300">
                                <span className="text-slate-400">Obligación:</span>
                                <span className="font-bold text-white uppercase">{postUploadModal.obType} - {formatPeriodForDisplay(postUploadModal.period)}</span>
                            </div>
                            <div className="flex justify-between text-slate-300">
                                <span className="text-slate-400">Estado Notificación:</span>
                                <span className="text-amber-400 font-bold uppercase">Pendiente de avisar</span>
                            </div>
                        </div>

                        <div className="space-y-2.5 pt-1 font-mono">
                            {/* Acción 1: Notificar por WhatsApp de una vez */}
                            <button
                                onClick={() => {
                                    const modalData = postUploadModal;
                                    setPostUploadModal(null);
                                    handleSendWhatsAppNotification(modalData.client, modalData.period, modalData.obType, modalData.declaration);
                                }}
                                className="w-full py-3 bg-gradient-to-r from-emerald-600 to-green-600 hover:from-emerald-500 hover:to-green-500 text-white rounded-2xl text-xs font-bold uppercase tracking-wider transition-all shadow-lg shadow-emerald-600/25 flex items-center justify-center gap-2 border border-white/10 cursor-pointer active:scale-95"
                            >
                                <LucideIcons.MessageSquare size={16} />
                                📲 Enviar Notificación WhatsApp ({getTimeBasedGreeting()})
                            </button>

                            {/* Acción 2: Marcar como Pagado Ahora */}
                            <button
                                onClick={() => {
                                    const modalData = postUploadModal;
                                    setPostUploadModal(null);
                                    if (onTogglePayment) {
                                        onTogglePayment(modalData.client, modalData.period, modalData.obType as any, true);
                                    } else {
                                        const decls = modalData.client.declarations || [];
                                        const updatedDecls = decls.map(d => {
                                            if (arePeriodsEqual(d.period, modalData.period)) {
                                                return { ...d, is_paid: true, status: estadoAlCobrar(d), paidAt: new Date().toISOString() };
                                            }
                                            return d;
                                        });
                                        useAppStore.getState().updateClient(modalData.client.id, { declarations: updatedDecls });
                                    }
                                    toast.success(`Declaración marcada como PAGADA`);
                                }}
                                className="w-full py-3 bg-[#0b1326] hover:bg-slate-800 text-[#00A896] border border-[#00A896]/30 rounded-2xl text-xs font-bold uppercase tracking-wider transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-95"
                            >
                                <LucideIcons.CheckCircle2 size={16} />
                                💳 Marcar como Pagado Ahora
                            </button>

                            {/* Acción 3: Cerrar / Notificar Luego */}
                            <button
                                onClick={() => {
                                    toast.info("Comprobante guardado. Notificación dejada PENDIENTE para después.");
                                    setPostUploadModal(null);
                                }}
                                className="w-full py-2.5 bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white rounded-2xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 border border-white/10 cursor-pointer"
                            >
                                ✕ Cerrar (Notificar Luego)
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
};
