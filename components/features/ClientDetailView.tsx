import React, { useState, useEffect, useRef, useMemo, memo } from 'react';
import { Client, DeclarationStatus, Declaration, TaxRegime, ServiceFeesConfig, StoredFile, Task, TaskStatus, TaxObligationType } from '../../types';
import { validateIdentifier, getDaysUntilDue, getPeriod, validateSriPassword, formatPeriodForDisplay, getDueDateForPeriod, getNextPeriod, safeFormat, getWhatsAppUrl, requiresIva, generateDeclarationWhatsAppMessage, isFuturePeriod } from '../../services/sri';
import { summarizeTextWithGemini, analyzeClientPhoto } from '../../services/geminiService';
import { extractDataFromSriPdf, extractDataFromDeclarationPdf, fileToBase64 } from '../../services/pdfExtraction';
import { UnifiedStorageService } from '../../services/unifiedStorageService';
import { getClientServiceFee, isCourtesyClient } from '../../services/clientService';
import { db } from '../../services/db';
import { downloadStoredFile } from '../../services/fileService';
import { SupabaseService } from '../../services/supabaseClientService';
import { isPast, subMonths, subYears, addDays, getYear } from 'date-fns';
import {
    X, Edit, BrainCircuit, Check, DollarSign, RotateCcw, Eye, EyeOff, Copy,
    ShieldCheck, FileText, Zap, UserCheck, UserX, UserCheck2, HandCoins,
    MoreHorizontal, Printer, Clipboard, CheckCircle, CheckCircle2, Send, Loader, ArrowDownToLine,
    Sparkles, AlertTriangle, Info, Clock, Briefcase, Key, MapPin, CreditCard, LayoutDashboard, User, History as HistoryIcon, Crown, Save, Activity, MessageCircle, Plus, Store, FileClock, Trash2, ToggleLeft, ToggleRight, Hammer, Building, Phone, Mail, Calendar as CalendarIcon, ChevronRight, ChevronDown, Lock, Share2, UploadCloud, FileKey, ExternalLink, Globe, ArrowRight, Download, ScanLine, FilePlus, Power, FileCheck, Coins, BadgePercent, Play, Settings, FileDown, TrendingUp, BarChart3,
    Search, Filter, Trash, LogOut, Menu, ArrowLeft, RefreshCcw, Smartphone, Hash, Landmark, AlertCircle, ShoppingCart
} from 'lucide-react';
import { Modal } from '../ui/Modal';
import { useAppStore } from '../../store/useAppStore';
import { useToast } from '../../context/ToastContext';
import { sendToSRIExtension, entrarAlSriSinDeclarar } from '../../services/extensionBridge';
import { v4 as uuidv4 } from 'uuid';

import { arePeriodsEqual } from './TaxComplianceMatrix';
import { isPeriodBeforeClientStart } from '../../services/complianceEngine';
import { ClientHeader } from './ClientDetail/ClientHeader';
import { CopyButton } from './ClientDetail/CopyButton';
import { VaultCard } from './ClientDetail/VaultCard';

import { DocumentTimeline } from './ClientDetail/DocumentTimeline';
import { PdfPreviewModal } from './ClientDetail/PdfPreviewModal';
import { ProfileDataItem } from './ClientDetail/ProfileDataItem';
import { SidebarAction } from './ClientDetail/SidebarAction';
import { QuickActionBtn } from './ClientDetail/QuickActionBtn';
import { PaymentHistoryChart } from './ClientDetail/PaymentHistoryChart';
import { TaxObligationCard } from './ClientDetail/TaxObligationCard';
import { DeclarationHistoryTable } from './ClientDetail/DeclarationHistoryTable';
import { ExtraObligationsCheckboxes } from './ClientDetail/ExtraObligationsCheckboxes';
import { ClientNotes } from './ClientDetail/ClientNotes';
import { DeclarationProgressBar } from './ClientDetail/DeclarationProgressBar';
import { DynamicStatusIndicator } from './ClientDetail/DynamicStatusIndicator';

// Tab Components
import { ProfileTab } from './ClientDetail/tabs/ProfileTab';
import { PurchasesTab } from './ClientDetail/tabs/PurchasesTab';
import { HistoryTab } from './ClientDetail/tabs/HistoryTab';
import { VaultTab } from './ClientDetail/tabs/VaultTab';
import { SettingsTab } from './ClientDetail/tabs/SettingsTab';
import { MetricsTab } from './ClientDetail/tabs/MetricsTab';
import { IvaFrequencyChangeModal } from './ClientDetail/IvaFrequencyChangeModal';
import { ClientEditDrawer } from './ClientDetail/ClientEditDrawer';

const getRecentPeriods = (client: Client, count: number): string[] => {
    if (!client) return [];
    const periods: string[] = [];
    let currentDate = new Date();
    const ivaFreq = client.taxProfile?.ivaFrequency || 'Mensual';

    for (let i = 0; i < count; i++) {
        const period = getPeriod(client, currentDate);

        // Filter: only 2026+
        const isBeforeStart = period.includes('-S') ? period < '2026-S1' :
            (period.length === 4 ? period < '2026' : period < '2026-01');

        if (isBeforeStart) break;

        if (!periods.includes(period)) periods.push(period);

        if (ivaFreq === 'Mensual') { currentDate = subMonths(currentDate, 1); }
        else if (ivaFreq === 'Semestral') { currentDate = subMonths(currentDate, 6); }
        else { currentDate = subYears(currentDate, 1); }
    }
    return periods.slice(0, count).reverse();
};

const getStatusIndicator = (client: Pick<Client, 'taxProfile' | 'regime'>): string => {
    const profile = client.taxProfile;
    const frequency = profile?.ivaFrequency || (client.regime === TaxRegime.RimpeEmprendedor ? 'Semestral' : 'Mensual');

    if (frequency === 'Semestral') return 'Semestral';
    if (frequency === 'Ninguno' && profile?.requiresAnnualRenta) return 'Renta';
    if (profile?.hasActiveDevolucionIva) return 'Devolucion';
    return 'Mensual';
};

// buildCategory and isVipCategory helpers removed as logic is now direct

const TimelineActionButton = ({ icon: Icon, color, onClick, title }: { icon: any, color: string, onClick: () => void, title: string }) => (
    <button
        onClick={onClick}
        title={title}
        className={`p-2.5 rounded-xl ${color} hover:scale-110 active:scale-95 transition-all shadow-sm`}
    >
        <Icon size={16} />
    </button>
);

interface ClientDetailViewProps {
    client: Client;
    onSave: (updatedClient: Client) => void;
    onBack: () => void;
    serviceFees: ServiceFeesConfig;
    sriCredentials?: Record<string, string>;
    initialTab?: 'profile' | 'purchases' | 'metrics' | 'history' | 'vault' | 'settings';
}

export const ClientDetailView: React.FC<ClientDetailViewProps> = memo(({ client, onSave, onBack, serviceFees, sriCredentials, initialTab }) => {
    if (!client) return <div className="p-10 text-center">No se ha seleccionado un cliente válido.</div>;

    const { toast } = useToast();
    const isDark = localStorage.getItem('theme')?.includes('dark') ?? false;
    const handleCopy = (text: string) => {
        navigator.clipboard.writeText(text);
        toast.success("Copiado al portapapeles");
    };

    const { whatsappTemplates, setTasks, clients, cloudStatus, setCloudStatus, removeClient, updateClient } = useAppStore();
    const [editedClient, setEditedClient] = useState(client);
    const [isEditing, setIsEditing] = useState(false);
    const [isEditDrawerOpen, setIsEditDrawerOpen] = useState(false);
    const [activeTab, setActiveTab] = useState<'profile' | 'purchases' | 'metrics' | 'history' | 'vault' | 'settings'>(initialTab || 'profile');
    const [vaultViewMode, setVaultViewMode] = useState<'gallery' | 'list' | 'table'>('gallery');

    const leftColRef = React.useRef<HTMLDivElement>(null);
    const rightColRef = React.useRef<HTMLDivElement>(null);

    React.useEffect(() => {
        if (leftColRef.current) leftColRef.current.scrollTop = 0;
        if (rightColRef.current) rightColRef.current.scrollTop = 0;
    }, [activeTab]);

    React.useEffect(() => {
        setEditedClient(client);
    }, [client]);

    // ⚡ 19-dic-2026 · Carga perezosa de los blobs pesados de ESTE cliente.
    // La lista llega sin `declaration_history`/`vault`/`proof_file` (~12 MB
    // ahorrados por carga). Al abrir el detalle se piden sólo para este cliente
    // y se rellenan los comprobantes/documentos.
    React.useEffect(() => {
        let vivo = true;
        const necesitaBlobs = !(client.declarations || []).some((d: any) => d?.proof_file)
            && !(client as any).declarationHistory
            && !(client as any).vault;
        if (!client.id || !necesitaBlobs) return;
        SupabaseService.cargarBlobsDeClientes([client.id]).then(blobs => {
            if (!vivo) return;
            const b = blobs[client.id];
            if (!b) return;
            setEditedClient(prev => {
                if (!prev || prev.id !== client.id) return prev;
                // Rellenar proof_file de las declaraciones por type+period (o id)
                const decls = (prev.declarations || []).map((d: any) => {
                    if (!d) return d;
                    const tipo = (d.type || (d.period?.includes('ANEXO') ? 'ANEXO' : d.period?.length === 7 ? 'IVA' : 'RENTA')).toUpperCase();
                    const key = `${tipo}_${String(d.period || '').toUpperCase()}`;
                    const pf = b.proofFiles?.[key] || (d.id ? b.proofFiles?.[`id:${d.id}`] : undefined);
                    if (pf && !d.proof_file) return { ...d, proof_file: pf };
                    return d;
                });
                return {
                    ...prev,
                    declarations: decls,
                    ...(b.declarationHistory && b.declarationHistory.length ? { declarationHistory: b.declarationHistory } : {}),
                    ...(b.vault && b.vault.length ? { vault: b.vault } : {}),
                } as Client;
            });
        }).catch(() => { /* queda sin blobs: se piden al abrir las pestañas */ });
        return () => { vivo = false; };
    }, [client.id]);

    const [obligation, setObligation] = useState(getStatusIndicator(client));

    const [monthlyFee, setMonthlyFee] = useState<string>(
        (client.taxProfile?.ivaFrequency === 'Semestral'
            ? (client.fee_structure?.semestral ?? 10)
            : (client.fee_structure?.monthly ?? 5)
        ).toString()
    );
    const [annualFee, setAnnualFee] = useState<string>((client.fee_structure?.annual ?? 10).toString());

    const [passwordVisible, setPasswordVisible] = useState(false);
    const [signaturePasswordVisible, setSignaturePasswordVisible] = useState(false);
    const [isMenuOpen, setIsMenuOpen] = useState(false);
    const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
    const [showFrequencyModal, setShowFrequencyModal] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [isAnalyzingPdf, setIsAnalyzingPdf] = useState(false);
    const proofInputRef = useRef<HTMLInputElement>(null);
    const [uploadingTarget, setUploadingTarget] = useState<{ type: string; period?: string } | null>(null);
    const [activeSection, setActiveSection] = useState<'overview' | 'actions' | 'notes'>('overview');

    const [mismatchData, setMismatchData] = useState<{ ruc: string, name: string } | null>(null);
    const [whatsAppPrompt, setWhatsAppPrompt] = useState<{ clientName: string; phone: string; message: string } | null>(null);

    const [isSummarizing, setIsSummarizing] = useState(false);
    const [summary, setSummary] = useState('');
    const [confirmation, setConfirmation] = useState<{ action: 'declare' | 'pay'; period: string } | null>(null);
    const [isProcessingAction, setIsProcessingAction] = useState(false);
    const [isReceiptModalOpen, setIsReceiptModalOpen] = useState(false);
    const [previewItem, setPreviewItemState] = useState<Declaration | null>(null);
    const [isLoadingPdfPreview, setIsLoadingPdfPreview] = useState(false);

    const setPreviewItem = async (item: Declaration | null) => {
        if (!item) {
            setPreviewItemState(null);
            return;
        }

        if (item.proof_file?.content && (item.proof_file.content.startsWith('__SPLIT__:') || item.proof_file.content.startsWith('__SPLIT__Solid'))) {
            setIsLoadingPdfPreview(true);
            toast.info("Cargando documento desde la nube...");
            try {
                const resolved = await db.rejoinLargeFiles({ proof_file: item.proof_file });
                if (resolved.proof_file) {
                    setPreviewItemState({
                        ...item,
                        proof_file: resolved.proof_file
                    });
                } else {
                    setPreviewItemState(item);
                }
            } catch (err) {
                console.error("Error loading PDF preview:", err);
                toast.error("No se pudo cargar el archivo desde la nube.");
                setPreviewItemState(item);
            } finally {
                setIsLoadingPdfPreview(false);
            }
        } else {
            setPreviewItemState(item);
        }
    };
    const [receiptData, setReceiptData] = useState<any | null>(null);
    const receiptRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!isEditing && client) {
            setEditedClient(client);
            setObligation(getStatusIndicator(client));
            setMonthlyFee((client.taxProfile?.ivaFrequency === 'Semestral'
                ? (client.fee_structure?.semestral ?? 10)
                : (client.fee_structure?.monthly ?? 5)
            ).toString());
            setAnnualFee((client.fee_structure?.annual ?? 10).toString());

            // Si nos pasan initialTab (ej. por navegación)
            if (initialTab) {
                setActiveTab(initialTab);
            }
        }
    }, [client, isEditing, initialTab]);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
                setIsMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const {
        totalDebt,
        nextDeadline,
        lastActivityDate,
        primaryCommand,
        isFullyPaid,
        isFullyDeclared,
        complianceStats,
        isWorkOrder,
        isFullyAlDia,
        prepaidPeriods,
        advanceCredits,
        totalAdvanceBalance,
        debtBreakdown
    } = useMemo(() => {
        if (!editedClient) return {
            totalDebt: 0,
            nextDeadline: null,
            lastActivityDate: null,
            primaryCommand: null,
            isFullyPaid: false,
            isFullyDeclared: false,
            complianceStats: null,
            prepaidPeriods: [],
            advanceCredits: 0,
            totalAdvanceBalance: 0,
            debtBreakdown: []
        };

        const currentPeriod = getPeriod(editedClient, new Date());
        const isCurrentPeriodBeforeStart = isPeriodBeforeClientStart(editedClient, currentPeriod);
        const decl = (editedClient.declarations || []).find(d => d.period === currentPeriod);

        const isIvaPaid = isCurrentPeriodBeforeStart || !!decl?.is_paid;
        const hasIvaProof = !!decl?.proof_file;
        const isIvaDeclared = isCurrentPeriodBeforeStart || hasIvaProof || decl?.status === DeclarationStatus.Enviada || decl?.status === DeclarationStatus.Pagada;

        const currentYear = getYear(new Date());
        const rawNeedsRenta = editedClient.taxProfile?.requiresAnnualRenta ?? (editedClient.regime === TaxRegime.RimpeEmprendedor || editedClient.regime === TaxRegime.RimpeNegocioPopular);
        const rentaPeriod = (currentYear - 1).toString();
        const isRentaBeforeStart = isPeriodBeforeClientStart(editedClient, rentaPeriod);
        const needsRenta = rawNeedsRenta && !isRentaBeforeStart;
        const rentaDecl = (editedClient.declarations || []).find(d => d.period === rentaPeriod);

        const isRentaPaid = !needsRenta || !!rentaDecl?.is_paid;
        const hasRentaProof = !!rentaDecl?.proof_file;
        const isRentaDeclared = (
            !needsRenta ||
            hasRentaProof ||
            rentaDecl?.status === DeclarationStatus.Enviada ||
            rentaDecl?.status === DeclarationStatus.Pagada
        );

        const isIceOk = !editedClient.taxProfile?.requiresIce || (
            true // Enforced by general array going forward
        );
        const isPvpOk = !editedClient.taxProfile?.requiresAnexoPvp || (
            true // Handled generally
        );

        const isIvaNeededForPeriod = requiresIva(editedClient) && !isCurrentPeriodBeforeStart;
        const fullyPaid = (!isIvaNeededForPeriod || isIvaPaid) && (!needsRenta || isRentaPaid) && (!editedClient.taxProfile?.requiresIce || true) && (!editedClient.taxProfile?.requiresAnexoPvp || true);
        const fullyDeclared = (!isIvaNeededForPeriod || isIvaDeclared) && (!needsRenta || isRentaDeclared) && isIceOk && isPvpOk;

        // --- CÁLCULO DE DEUDA Y DESGLOSE ---
        // Excluir cualquier período anterior al inicio de obligaciones del cliente (clientStartPeriod)
        const pending = (editedClient.declarations || []).filter(d => !d.is_paid && !isPeriodBeforeClientStart(editedClient, d.period));
        const debtBreakdown: { period: string; amount: number; status: string }[] = pending.map(d => ({
            period: d.period,
            amount: d.amount ?? getClientServiceFee(editedClient, serviceFees, d.period),
            status: d.status
        }));
        let debt = debtBreakdown.reduce((sum, d) => sum + d.amount, 0);

        // Add Renta debt if not paid and required (only if fiscal period applies to this client)
        const rentaFee = editedClient.fee_structure?.annual ?? 10;
        if (needsRenta && !isRentaPaid) {
            debt += rentaFee;
            debtBreakdown.push({
                period: rentaPeriod,
                amount: rentaFee,
                status: rentaDecl?.status || DeclarationStatus.Pendiente
            });
        }

        // --- CÁLCULO DE ADELANTOS / PREPAGOS ---
        const defaultFee = getClientServiceFee(editedClient, serviceFees);
        const prepaid: { period: string; amount: number; paidAt?: string; status: string; is_advance?: boolean }[] = [];
        (editedClient.declarations || []).forEach(d => {
            if (d.is_paid && (d.is_advance || d.status === DeclarationStatus.Pendiente || isFuturePeriod(d.period))) {
                prepaid.push({
                    period: d.period,
                    amount: d.amount ?? defaultFee,
                    paidAt: d.paidAt,
                    status: d.status,
                    is_advance: d.is_advance
                });
            }
        });
        const clientAdvanceCredits = editedClient.advanceCredits || 0;
        const totalPrepaid = prepaid.reduce((sum, p) => sum + p.amount, 0);
        const totalAdvanceBalance = totalPrepaid + clientAdvanceCredits;
        const sortedPrepaid = prepaid.sort((a, b) => a.period.localeCompare(b.period));

        const sortedByPeriod = [...(editedClient.declarations || [])]
            .filter(d => !isPeriodBeforeClientStart(editedClient, d.period))
            .sort((a, b) => a.period.localeCompare(b.period));
        const activeWorkflowDeclaration = sortedByPeriod.find(d => d.status === DeclarationStatus.Pendiente) ||
            sortedByPeriod.find(d => d.status === DeclarationStatus.Enviada && !d.is_paid) || null;

        let cmd = null;
        if (activeWorkflowDeclaration) {
            const isAnnual = activeWorkflowDeclaration.period.length === 4;
            cmd = {
                type: isAnnual ? 'renta' : 'iva',
                period: activeWorkflowDeclaration.period,
                title: isAnnual ? `Renta ${activeWorkflowDeclaration.period}` : `IVA ${formatPeriodForDisplay(activeWorkflowDeclaration.period)}`,
                isDeclared: activeWorkflowDeclaration.status === DeclarationStatus.Enviada || activeWorkflowDeclaration.status === DeclarationStatus.Pagada,
                is_paid: !!activeWorkflowDeclaration.is_paid,
                amount: activeWorkflowDeclaration.amount ?? getClientServiceFee(editedClient, serviceFees, activeWorkflowDeclaration.period)
            };
        }

        let nextIvaPeriod = currentPeriod;
        if (isCurrentPeriodBeforeStart && editedClient.clientStartPeriod) {
            nextIvaPeriod = editedClient.clientStartPeriod;
        } else if (decl && decl.status === DeclarationStatus.Pagada) {
            nextIvaPeriod = getNextPeriod(nextIvaPeriod);
        }
        const ivaDeadline = (isIvaNeededForPeriod || isCurrentPeriodBeforeStart) ? getDueDateForPeriod(editedClient, nextIvaPeriod) : null;

        let rentaTargetPeriod = rentaPeriod;
        const isCurrentRentaDone = !needsRenta || (isRentaPaid && (isRentaDeclared || (rentaDecl && rentaDecl.status === DeclarationStatus.Pagada)));
        if (isCurrentRentaDone) {
            rentaTargetPeriod = currentYear.toString();
        }
        let rentaDeadline = needsRenta ? getDueDateForPeriod(editedClient, rentaTargetPeriod) : null;

        let nObligation = null;
        if (needsRenta && rentaDeadline && (!ivaDeadline || rentaDeadline.getTime() < ivaDeadline.getTime())) {
            nObligation = { dueDate: rentaDeadline, period: rentaTargetPeriod, type: 'renta' };
        } else if (ivaDeadline) {
            nObligation = { dueDate: ivaDeadline, period: nextIvaPeriod, type: 'iva' };
        }

        return {
            totalDebt: debt,
            nextDeadline: nObligation ? nObligation.dueDate : null,
            lastActivityDate: (editedClient.declarations && editedClient.declarations.length > 0) ? new Date(Math.max(...editedClient.declarations.map(d => new Date(d.updatedAt).getTime()))) : null,
            primaryCommand: cmd,
            isFullyPaid: fullyPaid,
            isFullyDeclared: fullyDeclared,
            complianceStats: {
                iva: {
                    period: currentPeriod,
                    isDeclared: isIvaDeclared,
                    is_paid: isIvaPaid,
                    needed: isIvaNeededForPeriod,
                    isBeforeStart: isCurrentPeriodBeforeStart,
                    startPeriod: editedClient.clientStartPeriod,
                    hasProofFile: hasIvaProof
                },
                renta: {
                    period: rentaPeriod,
                    isDeclared: isRentaDeclared,
                    is_paid: isRentaPaid,
                    needed: needsRenta,
                    isBeforeStart: isRentaBeforeStart,
                    hasProofFile: hasRentaProof
                }
            },
            isWorkOrder: (!fullyDeclared && fullyPaid),
            isFullyAlDia: (fullyDeclared && fullyPaid),
            prepaidPeriods: sortedPrepaid,
            advanceCredits: clientAdvanceCredits,
            totalAdvanceBalance,
            debtBreakdown
        };
    }, [editedClient, serviceFees]);

    const handleProofUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file || !uploadingTarget) return;

        setIsAnalyzingPdf(true);
        try {
            let extractedData: any = null;

            if (file.type === 'application/pdf') {
                try {
                    // Primero intentamos extraer datos de declaración (Form 104/102)
                    extractedData = await extractDataFromDeclarationPdf(file);

                    // Validación de RUC
                    if (extractedData.ruc && client.ruc && extractedData.ruc.trim() !== client.ruc.trim()) {
                        setMismatchData({ ruc: extractedData.ruc, name: "CONTRIBUYENTE EXTERNO" });
                        return;
                    }

                    // Validación de Periodo (si aplica)
                    if (uploadingTarget.period && extractedData.period && !extractedData.period.includes(uploadingTarget.period.substring(0, 4))) {
                        toast.warning(`El PDF parece ser del periodo ${extractedData.period}, pero intentas subirlo a ${uploadingTarget.period}`);
                    }
                } catch (e) {
                    // Si falla, intentamos la extracción general
                    const general = await extractDataFromSriPdf(file);
                    if (general.ruc && client.ruc && general.ruc.trim() !== client.ruc.trim()) {
                        setMismatchData({ ruc: general.ruc, name: general.apellidos_nombres });
                        return;
                    }
                }
            }

            const storedFile: StoredFile = await UnifiedStorageService.uploadFile(
                file,
                file.name,
                'declaraciones',
                extractedData ? {
                    amount: extractedData.amount,
                    period: extractedData.period,
                    formType: extractedData.formType,
                    sriId: extractedData.id
                } : undefined
            );

            let updatedClient = { ...editedClient };

            if (uploadingTarget.type === 'iva' && uploadingTarget.period) {
                const updatedHistory = [...(editedClient.declarations || [])];
                let targetPeriod = uploadingTarget.period;
                let type: TaxObligationType = 'IVA';

                if (extractedData?.formType === 'ICE') {
                    if (!targetPeriod.includes(':ICE')) {
                        targetPeriod = `${targetPeriod.split(':')[0]}:ICE`;
                    }
                    type = 'ICE';
                } else if (extractedData?.formType === 'ANEXO_ICE') {
                    if (!targetPeriod.includes(':ANEXO_ICE')) {
                        targetPeriod = `${targetPeriod.split(':')[0]}:ANEXO_ICE`;
                    }
                    type = 'ANEXO';
                } else if (extractedData?.formType === 'PVP') {
                    if (!targetPeriod.includes(':PVP')) {
                        targetPeriod = `${targetPeriod.split(':')[0]}:PVP`;
                    }
                    type = 'PVP';
                }

                const isCortesia = isCourtesyClient(editedClient);
                const idx = updatedHistory.findIndex(d => d.period === targetPeriod);
                if (idx !== -1) {
                    updatedHistory[idx] = {
                        ...updatedHistory[idx],
                        proof_file: storedFile,
                        amount: extractedData?.amount || updatedHistory[idx].amount,
                        status: isCortesia ? DeclarationStatus.Pagada : DeclarationStatus.Enviada,
                        is_paid: isCortesia ? true : updatedHistory[idx].is_paid,
                        paidAt: isCortesia ? new Date().toISOString() : updatedHistory[idx].paidAt,
                        updatedAt: new Date().toISOString(),
                        declaredAt: extractedData?.declarationDate // Guardamos la fecha del SRI
                    };
                } else {
                    updatedHistory.push({
                        period: targetPeriod,
                        type,
                        status: isCortesia ? DeclarationStatus.Pagada : DeclarationStatus.Enviada,
                        is_paid: isCortesia ? true : false,
                        paidAt: isCortesia ? new Date().toISOString() : undefined,
                        updatedAt: new Date().toISOString(),
                        declaredAt: extractedData?.declarationDate,
                        proof_file: storedFile,
                        amount: extractedData?.amount
                    });
                }
                updatedClient.declarations = updatedHistory;
            } else if (uploadingTarget.type === 'renta') {
                const currentYear = getYear(new Date());
                const period = (currentYear - 1).toString();
                const updatedHistory = [...(editedClient.declarations || [])];
                const idx = updatedHistory.findIndex(d => d.period === period);
                const isCortesia = isCourtesyClient(editedClient);
                if (idx !== -1) {
                    updatedHistory[idx] = {
                        ...updatedHistory[idx],
                        proof_file: storedFile,
                        status: isCortesia ? DeclarationStatus.Pagada : DeclarationStatus.Enviada,
                        is_paid: isCortesia ? true : updatedHistory[idx].is_paid,
                        paidAt: isCortesia ? new Date().toISOString() : updatedHistory[idx].paidAt,
                        updatedAt: new Date().toISOString()
                    };
                } else {
                    updatedHistory.push({
                        period,
                        type: 'RENTA',
                        status: isCortesia ? DeclarationStatus.Pagada : DeclarationStatus.Enviada,
                        is_paid: isCortesia ? true : false,
                        paidAt: isCortesia ? new Date().toISOString() : undefined,
                        proof_file: storedFile,
                        updatedAt: new Date().toISOString()
                    });
                }
            } else if (uploadingTarget.type === 'anexo' || (uploadingTarget as any).type === 'anexo_gastos' || (uploadingTarget as any).type === 'anexoGastos' || extractedData?.formType?.includes('ANEXO') || extractedData?.formType === 'ANEXO_ICE') {
                const currentYear = getYear(new Date());
                const period = (uploadingTarget as any).period || (currentYear - 1).toString();
                const updatedHistory = [...(editedClient.declarations || [])];
                const idx = updatedHistory.findIndex(d => arePeriodsEqual(d.period, period) && (d.type === 'ANEXO' || d.type === 'ANEXO_ICE'));
                const isCortesia = isCourtesyClient(editedClient);
                if (idx !== -1) {
                    updatedHistory[idx] = {
                        ...updatedHistory[idx],
                        proof_file: storedFile,
                        type: 'ANEXO',
                        status: isCortesia ? DeclarationStatus.Pagada : DeclarationStatus.Enviada,
                        is_paid: isCortesia ? true : updatedHistory[idx].is_paid,
                        paidAt: isCortesia ? new Date().toISOString() : updatedHistory[idx].paidAt,
                        updatedAt: new Date().toISOString(),
                        declaredAt: extractedData?.declarationDate || new Date().toISOString()
                    };
                } else {
                    updatedHistory.push({
                        period,
                        type: 'ANEXO',
                        status: isCortesia ? DeclarationStatus.Pagada : DeclarationStatus.Enviada,
                        is_paid: isCortesia ? true : false,
                        paidAt: isCortesia ? new Date().toISOString() : undefined,
                        proof_file: storedFile,
                        updatedAt: new Date().toISOString(),
                        declaredAt: extractedData?.declarationDate || new Date().toISOString()
                    });
                }
                updatedClient.declarations = updatedHistory;
                updatedClient.vault = [...(updatedClient.vault || []), storedFile];
            } else if (uploadingTarget.type === 'devolucionRenta') {
                updatedClient.rentaRefundResolutionFile = storedFile;
                updatedClient.rentaRefundStatus = 'Completado';
                updatedClient.updatedAt = new Date().toISOString();
            } else if (uploadingTarget.type === 'devolucionIvaTerceraEdad') {
                updatedClient.elderlyDevolucionIvaResolutionFile = storedFile;
                updatedClient.elderlyDevolucionIvaStatus = 'Completado';
                updatedClient.updatedAt = new Date().toISOString();
            }

            setEditedClient(updatedClient);

            // CRITICAL: Explicitly set cloud status to saving before calling onSave
            // onSave (which calls updateClient) will handle the rest
            onSave(updatedClient);

            toast.success(extractedData ? `✅ Formulario ${extractedData.formType} validado y guardado.` : "Comprobante guardado.");

            if (uploadingTarget.type === 'iva' || uploadingTarget.type === 'renta') {
                const targetPeriod = uploadingTarget.period || getPeriod(updatedClient, new Date());
                const feeNum = getClientServiceFee(updatedClient, serviceFees, targetPeriod);
                const generatedMsg = generateDeclarationWhatsAppMessage(
                    updatedClient.name,
                    uploadingTarget.type === 'iva' ? 'IVA' : 'Impuesto a la Renta',
                    targetPeriod,
                    feeNum,
                    false
                );

                if (updatedClient.phones?.length) {
                    setWhatsAppPrompt({
                        clientName: updatedClient.name,
                        phone: updatedClient.phones[0].replace(/\D/g, ''),
                        message: generatedMsg
                    });
                }
            }
        } catch (error) {
            toast.error("Error al procesar el documento.");
            setCloudStatus('error');
        } finally {
            setIsAnalyzingPdf(false);
            setUploadingTarget(null);
            if (proofInputRef.current) proofInputRef.current.value = '';
        }
    };

    const handlePdfUpdate = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;
        setIsAnalyzingPdf(true);
        try {
            const extracted = await extractDataFromSriPdf(file);
            if (extracted.ruc && client.ruc && extracted.ruc.trim() !== client.ruc.trim()) {
                setMismatchData({ ruc: extracted.ruc, name: extracted.apellidos_nombres });
                return;
            }
            let uploadedRucCert: StoredFile | undefined = undefined;
            if (extracted.isCertificate) {
                uploadedRucCert = await UnifiedStorageService.uploadFile(file, file.name, 'rucs');
            }
            setEditedClient(prev => {
                const updatedData: Partial<Client> = {
                    name: extracted.apellidos_nombres || prev.name,
                    address: extracted.direccion || prev.address,
                    regime: extracted.regimen || prev.regime
                };
                if (uploadedRucCert) {
                    updatedData.rucCertificate = uploadedRucCert;
                }
                const updatedClientFull = { ...prev, ...updatedData };
                onSave(updatedClientFull);
                return updatedClientFull;
            });
            toast.success(extracted.isCertificate ? "Certificado RUC validado y guardado." : "Información SRI validada.");
        } catch (error) { toast.error("Error al validar PDF."); }
        finally { setIsAnalyzingPdf(false); if (fileInputRef.current) fileInputRef.current.value = ''; }
    };

    const handleJumpToOwner = () => {
        if (!mismatchData) return;
        const owner = clients.find(c => c.ruc === mismatchData.ruc);
        if (owner) { onBack(); setTimeout(() => setMismatchData(null), 100); }
        else { toast.info("Cliente no existe."); setMismatchData(null); }
    };

    const handleSave = () => {
        const recurringFee = parseFloat(monthlyFee) || (editedClient.taxProfile?.ivaFrequency === 'Semestral' ? 10 : 5);
        const aFeeValue = parseFloat(annualFee) || 10;

        const toSave = {
            ...editedClient,
            fee_structure: {
                monthly: editedClient.taxProfile?.ivaFrequency === 'Semestral' ? (client.fee_structure?.monthly ?? 5) : recurringFee,
                semestral: editedClient.taxProfile?.ivaFrequency === 'Semestral' ? recurringFee : (client.fee_structure?.semestral ?? 10),
                annual: aFeeValue
            }
        };
        onSave(toSave);
        setIsEditing(false);
    };

    const handleConfirmAction = (sendWhatsApp: boolean = false) => {
        if (!confirmation) return;
        setIsProcessingAction(true);
        const { action, period } = confirmation;
        const now = new Date().toISOString();
        const updatedHistory = [...(editedClient.declarations || [])];
        const matchingIndices = updatedHistory
            .map((d, i) => (arePeriodsEqual(d.period, period) || d.period === period) ? i : -1)
            .filter(i => i !== -1);

        if (matchingIndices.length === 0) {
            updatedHistory.push({
                period,
                status: action === 'declare' ? DeclarationStatus.Enviada : DeclarationStatus.Pendiente,
                is_paid: action === 'pay',
                declaredAt: action === 'declare' ? now : undefined,
                paidAt: action === 'pay' ? now : undefined,
                updatedAt: now
            });
        } else {
            matchingIndices.forEach(idx => {
                updatedHistory[idx] = {
                    ...updatedHistory[idx],
                    ...(action === 'declare' ? { status: DeclarationStatus.Enviada, declaredAt: now } : {}),
                    ...(action === 'pay' ? { is_paid: true, paidAt: now } : {}),
                    updatedAt: now
                };
            });
        }
        const updatedClient = { ...editedClient, declarations: updatedHistory };
        setEditedClient(updatedClient);
        onSave(updatedClient);
        setTimeout(() => {
            if (action === 'pay') {
                const updatedDeclaration = updatedHistory.find(d => d.period === period);
                if (updatedDeclaration) handleShowReceipt(updatedDeclaration);
            }
            setIsProcessingAction(false);
            setConfirmation(null);
            toast.success(action === 'declare' ? 'Declaración registrada' : 'Pago registrado');
        }, 500);
    };

    const handleExtraAction = (type: 'renta' | 'anexo' | 'devolucion', action: 'declare' | 'pay') => {
        let updated = { ...editedClient };
        const currentYear = getYear(new Date());
        const period = (currentYear - 1).toString();
        const updatedHistory = [...(updated.declarations || [])];

        if (type === 'renta') {
            const idx = updatedHistory.findIndex(d => arePeriodsEqual(d.period, period) && (d.type === 'RENTA' || !d.type));
            if (idx === -1) {
                updatedHistory.push({
                    period,
                    type: 'RENTA',
                    status: action === 'declare' ? DeclarationStatus.Enviada : DeclarationStatus.Pendiente,
                    is_paid: action === 'pay',
                    updatedAt: new Date().toISOString()
                });
            } else {
                if (action === 'declare') updatedHistory[idx].status = DeclarationStatus.Enviada;
                if (action === 'pay') updatedHistory[idx].is_paid = true;
                updatedHistory[idx].updatedAt = new Date().toISOString();
            }
            updated.declarations = updatedHistory;
        } else if (type === 'anexo') {
            const idx = updatedHistory.findIndex(d => arePeriodsEqual(d.period, period) && d.type === 'ANEXO');
            if (idx === -1) {
                updatedHistory.push({
                    period,
                    type: 'ANEXO',
                    status: action === 'declare' ? DeclarationStatus.Enviada : DeclarationStatus.Pendiente,
                    is_paid: action === 'pay',
                    updatedAt: new Date().toISOString()
                });
            } else {
                if (action === 'declare') updatedHistory[idx].status = DeclarationStatus.Enviada;
                if (action === 'pay') updatedHistory[idx].is_paid = true;
                updatedHistory[idx].updatedAt = new Date().toISOString();
            }
            updated.declarations = updatedHistory;
        }
        setEditedClient(updated);
        onSave(updated);
        toast.success("Estado actualizado.");
    };

    const handleRentaRefundAction = (action: 'start' | 'message_received' | 'confirm' | 'pay' | 'revert_pay' | 'complete' | 'cancel') => {
        let updated = { ...editedClient };
        const now = new Date().toISOString();

        if (action === 'start') {
            updated.rentaRefundStatus = 'Solicitado';
            updated.rentaRefundRequestedAt = now;
        } else if (action === 'message_received') {
            updated.rentaRefundStatus = 'Esperando Confirmación';
            updated.rentaRefundConfirmationStartedAt = now;
            updated.rentaRefundConfirmationDeadline = addDays(new Date(), 2).toISOString();
        } else if (action === 'confirm') {
            updated.rentaRefundStatus = 'Confirmado';
        } else if (action === 'pay') {
            updated.rentaRefundPaid = true;
        } else if (action === 'revert_pay') {
            updated.rentaRefundPaid = false;
        } else if (action === 'complete') {
            updated.rentaRefundStatus = 'Completado';
        } else if (action === 'cancel') {
            updated.rentaRefundStatus = 'Cancelado';
        }

        setEditedClient(updated);
        onSave(updated);
        toast.success(`Trámite de devolución Renta: ${action === 'confirm' ? 'Confirmado' : action.replace('_', ' ')}`);
    };

    const handleElderlyRefundAction = (action: 'start' | 'process' | 'complete' | 'cancel') => {
        let updated = { ...editedClient };

        if (action === 'start') {
            updated.elderlyDevolucionIvaStatus = 'Pendiente';
        } else if (action === 'process') {
            updated.elderlyDevolucionIvaStatus = 'En Proceso';
        } else if (action === 'complete') {
            updated.elderlyDevolucionIvaStatus = 'Completado';
        } else if (action === 'cancel') {
            updated.elderlyDevolucionIvaStatus = 'Pendiente';
        }

        setEditedClient(updated);
        onSave(updated);
        toast.success(`Trámite T.EDAD: ${updated.elderlyDevolucionIvaStatus}`);
    };

    const handleQuickPay = (period: string) => setConfirmation({ action: 'pay', period });

    const handleShowReceipt = (declaration: Declaration) => {
        const fee = declaration.amount ?? getClientServiceFee(client, serviceFees, declaration.period);
        setReceiptData({ transactionId: declaration.transactionId || `MAN-${declaration.period.replace('-', '')}`, clientName: client.name, clientRuc: client.ruc, client: client, paymentDate: safeFormat(declaration.paidAt || declaration.updatedAt, 'dd MMMM yyyy, HH:mm'), paidPeriods: [{ period: declaration.period, amount: fee }], totalAmount: fee });
        setIsReceiptModalOpen(true);
    };

    const handleRevertPayment = (period: string) => {
        const updatedHistory = (editedClient.declarations || []).map(dec => dec.period === period ? { ...dec, status: DeclarationStatus.Enviada, paidAt: undefined, is_paid: false, updatedAt: new Date().toISOString() } : dec);
        onSave({ ...editedClient, declarations: updatedHistory });
    };

    const handleRevertDeclaration = (period: string) => {
        const updatedHistory = (editedClient.declarations || []).map(dec =>
            dec.period === period
                ? {
                    ...dec,
                    status: DeclarationStatus.Pendiente,
                    declaredAt: undefined,
                    proof_file: undefined,
                    updatedAt: new Date().toISOString()
                }
                : dec
        );
        onSave({ ...editedClient, declarations: updatedHistory });
    };

    const handleCancelDeclaration = (period: string) => {
        const updatedHistory = [...(editedClient.declarations || [])];
        const idx = updatedHistory.findIndex(d => d.period === period);
        const now = new Date().toISOString();

        if (idx > -1) {
            updatedHistory[idx] = { ...updatedHistory[idx], status: DeclarationStatus.Cancelada, updatedAt: now };
        } else {
            updatedHistory.push({
                period,
                status: DeclarationStatus.Cancelada,
                is_paid: false,
                updatedAt: now
            });
        }
        onSave({ ...editedClient, declarations: updatedHistory });
    };

    const handlePrintReceipt = () => {
        const content = receiptRef.current?.innerHTML;
        if (content) {
            const win = window.open('', '_blank');
            win?.document.write(`<html><body onload="window.print()">${content}</body></html>`);
            win?.document.close();
        }
    };

    const copyReceiptToClipboard = () => {
        if (receiptData) {
            const text = `RECIBO: ${receiptData.transactionId}\nCliente: ${receiptData.clientName}\nTotal: $${receiptData.totalAmount.toFixed(2)}`;
            navigator.clipboard.writeText(text);
            toast.success("Copiado.");
        }
    };

    const handleWhatsApp = () => {
        if (!client.phones?.length) return toast.error("El cliente no tiene teléfono registrado.");
        const greeting = new Date().getHours() < 12 ? 'Buenos días' : 'Buenas tardes';
        const name = client.name.split(' ')[0];
        setWhatsAppPrompt({
            clientName: client.name,
            phone: client.phones[0],
            message: `${greeting} ${name} 👋. Le saludo de SC TRIBUTARIO. Le escribo para...`
        });
    };

    const handleEmail = () => {
        if (!client.email) {
            toast.error("El cliente no tiene correo registrado.");
            return;
        }
        const greeting = new Date().getHours() < 12 ? 'Buenos días' : 'Buenas tardes';
        const name = client.name.split(' ')[0];
        const subject = encodeURIComponent(`Actualización Tributaria - SC TRIBUTARIO`);
        const body = encodeURIComponent(`${greeting} ${name},\n\nAdjunto a este correo encontrará sus documentos tributarios recientes.\n\nPor favor, revise los archivos y no dude en contactarnos si tiene alguna duda.\n\nAtentamente,\nSC TRIBUTARIO`);
        window.location.href = `mailto:${client.email}?subject=${subject}&body=${body}`;
    };

    const handleOpenSRI = () => {
        // 🔑 Entrar al portal CON este cliente y quedarse en el perfil.
        // Antes llamaba a `sendToSRIExtension` (flujo de DECLARAR): el globo
        // terminaba extrayendo comprobantes y armando el formulario.
        if (!entrarAlSriSinDeclarar(client)) {
            toast.error('Falta la clave SRI de este cliente.');
            return;
        }
        toast.success(`Entrando al SRI como ${client.name}…`);
    };

    const handleOpenSRIAnulacion = () => {
        try {
            const credentialsPayload = {
                ruc: client.ruc,
                password: client.sriPassword || '',
                name: client.name,
                target: 'anulacion',
                timestamp: Date.now()
            };
            localStorage.setItem('sri_active_credentials', JSON.stringify(credentialsPayload));
            localStorage.setItem('sri_auto_nav', JSON.stringify({
                target: 'solicitud_anulacion',
                timestamp: Date.now()
            }));

            if (client.sriPassword) {
                navigator.clipboard.writeText(`${client.ruc}\t${client.sriPassword}`);
            } else {
                navigator.clipboard.writeText(client.ruc);
            }
        } catch (err) {
            console.error("Error setting active SRI credentials for anulacion:", err);
        }

        toast.success(
            `📄 Credenciales de ${client.name} cargadas. Abriendo portal de Anulación de Comprobantes SRI...`
        );

        window.open("https://srienlinea.sri.gob.ec/tuportal-internet/", "_blank");
    };

    const handleShareViaWhatsApp = () => {
        if (!client.phones?.length || !client.sharedAccessKey) return;
        const msg = `Acceso a Bóveda: https://portal.santiagocordova.com/client/${client.id}?token=${client.sharedAccessKey}`;
        window.open(getWhatsAppUrl(client.phones[0], msg), "_blank");
    };


    const handleWhatsAppPaymentRequest = (period: string, type: string) => {
        const fee = getClientServiceFee(client, serviceFees, period);
        const greeting = new Date().getHours() < 12 ? 'Buenos días' : 'Buenas tardes';
        const name = client.name.split(' ')[0];
        const formattedPeriod = formatPeriodForDisplay(period);
        const message = `${greeting} ${name} 👋. Le saludo de SantiagoCordova.com. Le informo que su obligación de ${type} correspondiente a ${formattedPeriod} ya ha sido procesada con éxito en el SRI.\n\nEl valor total de honorarios es de $${fee.toFixed(2)}. Puede realizar el pago por transferencia o depósito.\n\n¡Muchas gracias!`;
        window.open(getWhatsAppUrl(client.phones?.[0] ?? '', message), "_blank");
    };

    const renderProfileTab = () => (
        <ProfileTab
            client={client}
            editedClient={editedClient}
            setEditedClient={setEditedClient}
            isEditing={isEditing}
            isFullyAlDia={isFullyAlDia ?? false}
            complianceStats={complianceStats}
            serviceFees={serviceFees}
            setConfirmation={setConfirmation}
            handleQuickPay={handleQuickPay}
            setUploadingTarget={setUploadingTarget}
            proofInputRef={proofInputRef}
            setActiveTab={setActiveTab}
            handleWhatsApp={handleWhatsApp}
            handleOpenSRI={handleOpenSRI}
            handleShareViaWhatsApp={handleShareViaWhatsApp}
            handleEmail={handleEmail}
            passwordVisible={passwordVisible}
            setPasswordVisible={setPasswordVisible}
            handleExtraAction={handleExtraAction}
            handleRentaRefundAction={handleRentaRefundAction}
            handleElderlyRefundAction={handleElderlyRefundAction}
            handleRevertDeclaration={handleRevertDeclaration}
            handleCancelDeclaration={handleCancelDeclaration}
            onChangeIvaFrequency={() => setShowFrequencyModal(true)}
            prepaidPeriods={prepaidPeriods}
            advanceCredits={advanceCredits}
            totalAdvanceBalance={totalAdvanceBalance}
            totalDebt={totalDebt}
            debtBreakdown={debtBreakdown}
        />
    );

    const handleDownloadFile = async (file: StoredFile) => {
        await downloadStoredFile(file);
    };

    const renderHistoryTab = () => (
        <HistoryTab
            client={client}
            editedClient={editedClient}
            setPreviewItem={setPreviewItem}
            handleDownload={(decl) => decl.proof_file && handleDownloadFile(decl.proof_file)}
            handleWhatsAppPaymentRequest={handleWhatsAppPaymentRequest}
            handleShowReceipt={handleShowReceipt}
            handleRevertPayment={handleRevertPayment}
            setConfirmation={setConfirmation}
            handleQuickPay={handleQuickPay}
            setUploadingTarget={setUploadingTarget}
            proofInputRef={proofInputRef}
            handleRevertDeclaration={handleRevertDeclaration}
            handleCancelDeclaration={handleCancelDeclaration}
            prepaidPeriods={prepaidPeriods}
            totalAdvanceBalance={totalAdvanceBalance}
        />
    );

    const handleSoftDelete = React.useCallback(async () => {
        try {
            await removeClient(client.id);
            toast.success(`Cliente ${client.name} enviado a la papelera.`);
            setIsDeleteConfirmOpen(false);
            onBack();
        } catch (err: any) {
            console.error("Error deleting client:", err);
            toast.error(`No se pudo registrar la baja en la nube: ${err?.message || err}. El cliente sigue en la lista hasta que se sincronice.`);
        }
    }, [client.id, client.name, removeClient, toast, onBack]);

    const handleDeactivateClient = React.useCallback(async () => {
        try {
            const nextActive = !(editedClient.isActive ?? true);
            await updateClient(client.id, { isActive: nextActive });
            setEditedClient(prev => ({ ...prev, isActive: nextActive }));
            toast.success(nextActive ? `Cliente ${client.name} reactivado correctamente.` : `Cliente ${client.name} dado de baja (Inactivo).`);
        } catch (err) {
            console.error("Error toggling active status:", err);
            toast.error("Error al cambiar el estado del cliente.");
        }
    }, [client.id, client.name, editedClient.isActive, updateClient, toast]);

    const handleUpdateClientDirect = React.useCallback(async (updates: Partial<Client>, showNotification: boolean = false) => {
        try {
            await updateClient(client.id, updates);
            if (showNotification) {
                toast.success("Sincronizado correctamente.");
            }
        } catch (err) {
            console.error("Error updating client direct:", err);
            toast.error("Error al guardar los datos.");
        }
    }, [client.id, updateClient, toast]);

    const renderVaultTab = () => (
        <VaultTab
            client={client}
            editedClient={editedClient}
            setEditedClient={setEditedClient}
            isEditing={isEditing}
            vaultViewMode={vaultViewMode}
            setVaultViewMode={setVaultViewMode}
            setUploadingTarget={setUploadingTarget}
            proofInputRef={proofInputRef}
            setPreviewItem={setPreviewItem}
            notes={client.structuredNotes || []}
            onDownloadFile={handleDownloadFile}
            onUpdateClientDirect={handleUpdateClientDirect}
            onOpenAnulacionSRI={handleOpenSRIAnulacion}
        />
    );

    const renderSettingsTab = () => (
        <SettingsTab
            client={client}
            editedClient={editedClient}
            setEditedClient={setEditedClient}
            isEditing={isEditing}
            onUpdateClientDirect={handleUpdateClientDirect}
            onStartEdit={() => setIsEditing(true)}
            onDeactivateClient={handleDeactivateClient}
            onDeleteClient={() => setIsDeleteConfirmOpen(true)}
        />
    );

    return (
        <div className="w-full h-full bg-slate-50 dark:bg-[#020b14] border-none flex flex-col relative overflow-hidden group/modal animate-in fade-in duration-300">
            {/* DYNAMIC ISLAND - The Central Command Dock (Viewport Fixed relative to modal) */}
            <div className="absolute bottom-10 left-1/2 -translate-x-1/2 z-[300] animate-in slide-in-from-bottom-20 duration-1000 pointer-events-none w-full max-w-fit px-4 font-mono">
                <div className="flex items-center gap-1.5 p-1.5 bg-white/90 dark:bg-[#051424]/90 backdrop-blur-[40px] border border-slate-200 dark:border-white/10 dark:border-t-white/20 rounded-[2.5rem] shadow-2xl shadow-black/40 pointer-events-auto ring-1 ring-black/[0.05] dark:ring-white/[0.05]">
                    {(['profile', 'purchases', 'metrics', 'history', 'vault', 'settings'] as const).map((tab) => (
                        <button
                            key={tab}
                            onClick={() => setActiveTab(tab)}
                            className={`group relative flex items-center gap-3 px-5 py-3 rounded-[2rem] transition-all duration-500 overflow-hidden ${activeTab === tab
                                    ? (isDark
                                        ? 'bg-gradient-to-r from-[#00A896] to-teal-600 text-white shadow-lg shadow-[#00A896]/30 scale-[1.05] -translate-y-0.5 border border-white/20'
                                        : 'bg-slate-900 text-white shadow-xl shadow-slate-200 scale-[1.05] -translate-y-0.5')
                                    : (isDark
                                        ? 'text-slate-400 hover:text-white hover:bg-white/5'
                                        : 'text-slate-500 hover:text-slate-900 hover:bg-slate-50')
                                }`}
                        >
                            <div className="relative z-10 flex items-center gap-2">
                                {tab === 'profile' && <LayoutDashboard size={15} className={`transition-all duration-500 ${activeTab === tab ? 'rotate-0' : 'group-hover:rotate-12 group-hover:scale-110'}`} />}
                                {tab === 'purchases' && <ShoppingCart size={15} className={`transition-all duration-500 ${activeTab === tab ? 'scale-110' : 'group-hover:scale-125'}`} />}
                                {tab === 'metrics' && <BarChart3 size={15} className={`transition-all duration-500 ${activeTab === tab ? 'scale-110' : 'group-hover:scale-125'}`} />}
                                {tab === 'history' && <Activity size={15} className={`transition-all duration-500 ${activeTab === tab ? 'scale-110' : 'group-hover:scale-125'}`} />}
                                {tab === 'vault' && <Lock size={15} className={`transition-all duration-500 ${activeTab === tab ? 'scale-110' : 'group-hover:-translate-y-0.5'}`} />}
                                {tab === 'settings' && <Settings size={15} className={`transition-all duration-500 ${activeTab === tab ? 'rotate-0' : 'group-hover:rotate-90 group-hover:scale-110'}`} />}

                                <span className={`text-[10px] font-bold uppercase tracking-wider transition-all duration-500 ${activeTab === tab ? 'opacity-100 max-w-[150px]' : 'opacity-0 max-w-0 md:opacity-100 md:max-w-[150px] overflow-hidden'
                                    }`}>
                                    {tab === 'profile' ? 'Resumen' : tab === 'purchases' ? 'Compras' : tab === 'metrics' ? 'Métricas' : tab === 'history' ? 'Declaraciones' : tab === 'vault' ? 'Bóveda' : 'Configuración'}
                                </span>
                            </div>
                            {activeTab === tab && (
                                <div className="absolute inset-0 bg-[linear-gradient(45deg,transparent,rgba(255,255,255,0.15),transparent)] animate-shine"></div>
                            )}
                        </button>
                    ))}

                    <div className="w-[1px] h-8 bg-slate-200 dark:bg-white/10 mx-2 hidden md:block"></div>

                    <button
                        onClick={onBack}
                        className="hidden md:flex items-center gap-2.5 px-5 py-3 text-slate-400 hover:text-rose-400 transition-all duration-500 group rounded-[2rem] hover:bg-rose-500/10"
                        title="Regresar al Directorio"
                    >
                        <X size={15} className="group-hover:rotate-90 transition-transform duration-500" />
                        <span className="text-[10px] font-bold uppercase tracking-wider">Salir</span>
                    </button>
                </div>
            </div>

            <button onClick={onBack} className="absolute top-8 right-8 z-50 p-3.5 bg-white/80 dark:bg-[#051424]/90 backdrop-blur-xl border border-slate-200 dark:border-white/10 text-slate-400 hover:text-rose-400 rounded-2xl transition-all md:flex hidden hover:scale-105 active:scale-95 group/close shadow-xl hover:border-rose-500/30">
                <X size={20} className="group-hover:rotate-90 transition-transform duration-500" />
            </button>

            <div className="flex-1 flex flex-col lg:flex-row overflow-hidden relative">
                {/* LEFT COLUMN - Profile Header (Static/Scroll-independent on Desktop) */}
                <div ref={leftColRef} className="w-full lg:w-[330px] xl:w-[370px] flex-none border-b lg:border-b-0 lg:border-r border-slate-200/50 dark:border-white/10 bg-slate-50/50 dark:bg-[#051424]/60 p-6 lg:p-8 overflow-y-auto no-scrollbar">
                    <ClientHeader
                        client={client}
                        onBack={onBack}
                        totalDebt={totalDebt}
                        isFullyPaid={isFullyPaid}
                        isFullyDeclared={isFullyDeclared}
                        complianceStats={complianceStats}
                        isEditing={isEditing}
                        onToggleEdit={() => setIsEditDrawerOpen(true)}
                        editedClient={editedClient}
                        setEditedClient={setEditedClient}
                        onCopy={handleCopy}
                        onWhatsApp={handleWhatsApp}
                        onOpenSRI={handleOpenSRI}
                        onOpenAnulacionSRI={handleOpenSRIAnulacion}
                        onShare={handleShareViaWhatsApp}
                        onDelete={() => setIsDeleteConfirmOpen(true)}
                        nextDeadline={nextDeadline}
                        prepaidPeriods={prepaidPeriods}
                        advanceCredits={advanceCredits}
                        totalAdvanceBalance={totalAdvanceBalance}
                        debtBreakdown={debtBreakdown}
                    />
                </div>

                {/* RIGHT COLUMN - Main Tab Content (Full Width on Desktop PC) */}
                <div ref={rightColRef} className="flex-1 overflow-y-auto p-6 sm:p-10 pb-40 no-scrollbar relative scroll-smooth bg-white dark:bg-[#020b14]">
                    <div className="w-full max-w-none animate-in fade-in slide-in-from-bottom-6 duration-700">
                        {activeTab === 'profile' && renderProfileTab()}
                        {activeTab === 'purchases' && (
                            <PurchasesTab
                                client={editedClient}
                                onUpdateClientDirect={handleUpdateClientDirect}
                            />
                        )}
                        {activeTab === 'metrics' && <MetricsTab client={editedClient} />}
                        {activeTab === 'history' && renderHistoryTab()}
                        {activeTab === 'vault' && renderVaultTab()}
                        {activeTab === 'settings' && renderSettingsTab()}
                    </div>
                </div>
            </div>

            {/* Tactical Footer Action Bar - Integrated into context */}
            <div className={`flex-none p-8 md:px-14 bg-white border-t border-slate-100 flex flex-col sm:flex-row justify-between items-center transition-all duration-700 ${isEditing ? 'opacity-100 translate-y-0 h-auto visible' : 'opacity-0 translate-y-full h-0 invisible'}`}>
                <div className="flex items-center gap-6">
                    <SidebarAction icon={Download} label="Exportar Dossier" onClick={() => toast.info('Generando Reporte Elite...')} />
                    <div className="hidden lg:flex items-center gap-3 border-l border-slate-100 pl-8 opacity-40 select-none">
                        <span className="text-[10px] font-black tracking-[0.5em] text-slate-400 font-premium uppercase">CONTROL DE MISIÓN v4.0</span>
                    </div>
                </div>
                <div className="flex gap-5">
                    <button onClick={() => !isAnalyzingPdf && fileInputRef.current?.click()} className="px-6 py-4 bg-blue-50 hover:bg-blue-100 text-blue-600 rounded-2xl border border-blue-100 text-[10px] font-black uppercase tracking-[0.3em] flex items-center gap-3 transition-all shadow-sm">
                        {isAnalyzingPdf ? <Loader size={14} className="animate-spin" /> : <ScanLine size={16} />}
                        <span>MÓDULO SCANNER</span>
                    </button>
                    <button onClick={() => setIsEditing(false)} className="px-8 py-4 text-slate-400 font-black text-[10px] uppercase tracking-[0.3em] hover:bg-slate-50 hover:text-slate-900 transition-all rounded-2xl">ABORTAR</button>
                    <button onClick={handleSave} className="px-10 py-4 bg-blue-600 text-white rounded-2xl text-[10px] font-black uppercase tracking-[0.3em] shadow-xl shadow-blue-500/20 transition-all hover:scale-[1.02] active:scale-95">GUARDAR DATOS</button>
                </div>
            </div>
            <input type="file" ref={proofInputRef} className="sr-only" onChange={handleProofUpload} accept=".pdf,image/*" />
            <input type="file" ref={fileInputRef} className="hidden" onChange={handlePdfUpdate} accept=".pdf" />

            <PdfPreviewModal
                isOpen={!!previewItem}
                onClose={() => setPreviewItem(null)}
                declaration={previewItem}
                client={client}
                onDownload={() => previewItem?.proof_file && handleDownloadFile(previewItem.proof_file)}
            />

            <Modal isOpen={!!confirmation} onClose={() => setConfirmation(null)} title="Confirmar Acción">
                <div className="p-6 text-center">
                    <p className="mb-6">¿Proceder con {confirmation?.action === 'declare' ? 'declaración' : 'pago'} de {confirmation ? formatPeriodForDisplay(confirmation.period) : ''}?</p>
                    <button onClick={() => handleConfirmAction(false)} className="w-full py-4 bg-brand-navy text-white font-semibold rounded-2xl text-xs uppercase tracking-widest">Confirmar</button>
                </div>
            </Modal>

            <Modal isOpen={!!whatsAppPrompt} onClose={() => setWhatsAppPrompt(null)} title="🚀 Notificar por WhatsApp" size="2xl">
                {whatsAppPrompt && (
                    <div className="space-y-6 p-4">
                        <div className="p-4 bg-slate-50 dark:bg-surface-low rounded-2xl border border-slate-100 dark:border-white/5 space-y-2">
                            <div className="flex items-center justify-between text-xs text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider">
                                <span>Destinatario</span>
                                <span className="text-emerald-500 font-black">Cliente Activo</span>
                            </div>
                            <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
                                {whatsAppPrompt.clientName} ({whatsAppPrompt.phone})
                            </p>
                        </div>

                        <div className="space-y-2">
                            <label className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest block ml-1">
                                Mensaje Personalizable
                            </label>
                            <textarea
                                value={whatsAppPrompt.message}
                                onChange={(e) => setWhatsAppPrompt({ ...whatsAppPrompt, message: e.target.value })}
                                className="w-full h-40 px-5 py-4 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-white/10 outline-none focus:ring-2 focus:ring-primary/20 text-slate-800 dark:text-slate-100 text-sm font-medium leading-relaxed resize-none shadow-inner"
                                placeholder="Escribe el mensaje aquí..."
                            />
                        </div>

                        <div className="flex gap-4">
                            <button
                                onClick={() => setWhatsAppPrompt(null)}
                                className="flex-1 py-4 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700/80 text-slate-500 dark:text-slate-400 rounded-2xl text-[10px] font-black uppercase tracking-[0.25em] transition-all active:scale-95"
                            >
                                Omitir
                            </button>
                            <button
                                onClick={() => {
                                    window.open(`https://wa.me/${whatsAppPrompt.phone}?text=${encodeURIComponent(whatsAppPrompt.message)}`, "_blank");
                                    setWhatsAppPrompt(null);
                                }}
                                className="flex-1 py-4 bg-emerald-500 hover:bg-emerald-600 text-white rounded-2xl text-[10px] font-black uppercase tracking-[0.25em] transition-all active:scale-95 shadow-lg shadow-emerald-500/20 flex items-center justify-center gap-2"
                            >
                                <MessageCircle size={14} strokeWidth={2.5} />
                                Enviar WhatsApp
                            </button>
                        </div>
                    </div>
                )}
            </Modal>
            <Modal isOpen={isReceiptModalOpen} onClose={() => setIsReceiptModalOpen(false)} title="Recibo">
                {receiptData && (
                    <div className="p-4 bg-white rounded-xl">
                        <div ref={receiptRef} className="text-center font-mono text-sm space-y-3 mb-6">
                            <h3 className="font-medium">RECIBO</h3>
                            <div className="p-3 bg-slate-50 rounded-lg">
                                <p>{receiptData.clientName}</p>
                                <p className="font-medium text-lg">${receiptData.totalAmount.toFixed(2)}</p>
                            </div>
                        </div>
                        <div className="flex gap-3">
                            <button onClick={handlePrintReceipt} className="flex-1 bg-brand-navy text-white py-3 rounded-xl font-medium">Imprimir</button>
                            <button onClick={copyReceiptToClipboard} className="flex-1 bg-slate-100 text-slate-700 py-3 rounded-xl font-medium">Copiar</button>
                        </div>
                    </div>
                )}
            </Modal>
            <Modal isOpen={!!mismatchData} onClose={() => setMismatchData(null)} title="RUC Erróneo">
                <div className="text-center p-4">
                    <p>El RUC no coincide con {client.name}.</p>
                    <button onClick={handleJumpToOwner} className="w-full py-4 bg-brand-navy text-white font-semibold rounded-2xl mt-4">Ver Ficha Correcta</button>
                </div>
            </Modal>

            {/* Modal confirmación de papelera */}
            <Modal isOpen={isDeleteConfirmOpen} onClose={() => setIsDeleteConfirmOpen(false)} title="Enviar a Papelera">
                <div className="p-6 text-center space-y-6">
                    <div className="w-16 h-16 bg-rose-50 dark:bg-rose-500/10 rounded-3xl flex items-center justify-center mx-auto border border-rose-100 dark:border-rose-500/20">
                        <Trash2 size={28} className="text-rose-500" strokeWidth={1.5} />
                    </div>
                    <div>
                        <h3 className="text-lg font-bold text-slate-900 dark:text-slate-50 mb-2">{client.name}</h3>
                        <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                            Este cliente se moverá a la papelera. Podrás restaurarlo desde la pestaña <strong>Papelera</strong> en el directorio de clientes.
                        </p>
                    </div>
                    <div className="flex gap-3">
                        <button
                            onClick={() => setIsDeleteConfirmOpen(false)}
                            className="flex-1 py-3 rounded-2xl bg-slate-100 dark:bg-surface-low/50 text-slate-600 dark:text-slate-300 font-bold text-sm hover:bg-slate-200 dark:hover:bg-surface-low transition-all active:scale-95"
                        >
                            Cancelar
                        </button>
                        <button
                            onClick={handleSoftDelete}
                            className="flex-1 py-3 rounded-2xl bg-rose-600 text-white font-bold text-sm hover:bg-rose-700 shadow-lg shadow-rose-200 dark:shadow-rose-500/20 transition-all active:scale-95 flex items-center justify-center gap-2"
                        >
                            <Trash2 size={16} strokeWidth={2.5} />
                            Enviar a Papelera
                        </button>
                    </div>
                </div>
            </Modal>
            {/* ── Modal Cambio Frecuencia IVA ── */}
            {showFrequencyModal && (
                <IvaFrequencyChangeModal
                    client={editedClient}
                    onConfirm={(updatedClient) => {
                        setEditedClient(updatedClient);
                        onSave(updatedClient);
                        setShowFrequencyModal(false);
                        toast.success(`✅ Frecuencia IVA cambiada a ${updatedClient.taxProfile?.ivaFrequency} · Período de inicio: ${updatedClient.clientStartPeriod}`);
                    }}
                    onCancel={() => setShowFrequencyModal(false)}
                />
            )}

            {/* ── Barra Flotante de Cristal de Guardado Rápido (No invasivo) ── */}
            {isEditing && (
                <div className="fixed bottom-6 right-6 z-[450] animate-in fade-in slide-in-from-bottom-5 duration-300">
                    <div className="flex items-center gap-3 p-3 bg-slate-900/90 dark:bg-slate-950/90 backdrop-blur-xl border border-white/10 rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.4)]">
                        <button
                            onClick={() => setIsEditing(false)}
                            className="px-4 py-2.5 text-[10px] font-black uppercase tracking-widest text-slate-300 hover:text-white transition-all rounded-xl hover:bg-white/5 active:scale-95"
                        >
                            Cancelar
                        </button>
                        <button
                            onClick={handleSave}
                            className="px-6 py-2.5 bg-blue-600 hover:bg-blue-500 text-white text-[10px] font-black uppercase tracking-widest rounded-xl transition-all hover:scale-[1.02] active:scale-95 shadow-lg shadow-blue-500/20 flex items-center gap-1.5"
                        >
                            <Save size={12} strokeWidth={2.5} />
                            <span>Guardar</span>
                        </button>
                    </div>
                </div>
            )}

            {/* Drawer Lateral de Edición Estructurada */}
            <ClientEditDrawer
                isOpen={isEditDrawerOpen}
                onClose={() => setIsEditDrawerOpen(false)}
                client={editedClient}
                onSave={(updated) => {
                    setEditedClient(updated);
                    onSave(updated);
                }}
            />
        </div>
    );
});