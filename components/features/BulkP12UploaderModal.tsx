import React, { useState, useRef, useMemo } from 'react';
import {
    UploadCloud, KeyRound, CheckCircle2, AlertTriangle, Lock, Unlock,
    FileKey, Trash2, Check, RefreshCw, UserCheck, UserPlus, HelpCircle, Sparkles, Lightbulb, Search, ShieldCheck, Archive, ArrowUpRight, CopyCheck, AlertCircle, Laptop, Shield
} from 'lucide-react';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import { useAppStore } from '../../store/useAppStore';
import { extractP12Metadata, isValidRuc, isValidCedula } from '../../utils/p12Reader';
import { buildBackupPasswordCandidates } from '../../utils/p12PasswordBackup';
import { useToast } from '../../context/ToastContext';
import { Client, StoredFile, TaxRegime, TaxProfile } from '../../types';
import { UnifiedStorageService } from '../../services/unifiedStorageService';
import { v4 as uuidv4 } from 'uuid';
import { Modal } from '../ui/Modal';

interface BulkP12UploaderModalProps {
    isOpen: boolean;
    onClose: () => void;
}

type SaveModeOption = 'create_client' | 'system_only' | 'signature_only' | 'backup_only' | 'omit';

interface P12ItemQueue {
    id: string;
    file: File;
    base64Content: string;
    fileName: string;
    passwordInput: string;
    manualRucInput: string;
    saveMode: SaveModeOption;
    status: 'pending' | 'unlocked' | 'error';
    errorMessage?: string;
    unlockedViaPattern?: string;
    candidateSuggestions?: string[];
    possibleClientHint?: Client;
    extractedNameFromCert?: string;
    isBatchDuplicate?: boolean;
    expirationComparison?: {
        status: 'renewal' | 'duplicate' | 'older' | 'new_client';
        newStr: string;
        existingStr: string;
    };
    metadata?: {
        ruc?: string;
        commonName?: string;
        issuerName?: string;
        notBefore?: Date;
        notAfter?: Date;
    };
    matchedClient?: Client;
}

const fileToBase64 = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const result = reader.result as string;
            const base64 = result.includes(',') ? result.split(',')[1] : result;
            resolve(base64);
        };
        reader.onerror = error => reject(error);
        reader.readAsDataURL(file);
    });
};

const cleanFileName = (filename?: string): string => {
    if (!filename) return '';
    return filename
        .toLowerCase()
        .replace(/\s*\(\d+\)/g, '')
        .replace(/\.p12|\.pfx/gi, '')
        .trim();
};

const extractPossibleRucOrCedula = (filename: string): string[] => {
    const matches = filename.match(/\d{10,13}/g) || [];
    return Array.from(new Set(matches.filter(m => isValidRuc(m) || isValidCedula(m))));
};

// Extraer nombre limpio desde patrones del SRI: cert-CORDOVA-RAMIREZ-ROBERTO-SANTIAGO44 -> "CORDOVA RAMIREZ ROBERTO SANTIAGO"
const parseNameFromFileName = (filename: string): string => {
    let clean = filename.replace(/\.p12|\.pfx/gi, '');
    clean = clean.replace(/^[A-Za-z0-9]+_cert-/, 'cert-');
    
    if (clean.toLowerCase().includes('cert-')) {
        const afterCert = clean.split(/cert-/i)[1];
        if (afterCert) {
            const withoutNumbers = afterCert.replace(/\d+\s*\(\d+\)$|\d+$/g, '');
            const formatted = withoutNumbers.replace(/[-_]+/g, ' ').trim();
            if (formatted.length >= 4) {
                return formatted.toUpperCase();
            }
        }
    }
    return '';
};

const extractValidPasswordNameTokens = (fullName: string): string[] => {
    if (!fullName) return [];
    
    const cleanName = fullName.replace(/[\.\-_]+/g, ' ').trim();
    const parts = cleanName.split(/\s+/).filter(w => w.length >= 2 && !/^\d+$/.test(w) && !['cert', 'p12', 'pfx', 'identity', 'keystore', 'sri', 'firma'].includes(w.toLowerCase()));
    
    return Array.from(new Set(parts));
};

// Coincidencia estricta por RUC exacto/subcadena O por 1er Apellido AND Nombre de pila
const findMatchingClient = (filename: string, manualRuc: string, clients: Client[], metaRuc?: string): Client | undefined => {
    const rucTarget = (metaRuc || manualRuc || '').replace(/\D/g, '');
    if (rucTarget.length >= 9) {
        const matchedByRuc = clients.find(c => {
            const cRucClean = c.ruc.replace(/\D/g, '');
            return cRucClean.includes(rucTarget.slice(0, 10)) || rucTarget.includes(cRucClean.slice(0, 10));
        });
        if (matchedByRuc) return matchedByRuc;
    }

    const numbersInFile = extractPossibleRucOrCedula(filename);
    for (const num of numbersInFile) {
        const cleanNum = num.replace(/\D/g, '');
        if (cleanNum.length >= 9) {
            const matched = clients.find(c => {
                const rucClean = c.ruc.replace(/\D/g, '');
                return rucClean.includes(cleanNum.slice(0, 10)) || cleanNum.includes(rucClean.slice(0, 10));
            });
            if (matched) return matched;
        }
    }

    const targetClean = cleanFileName(filename);
    if (targetClean && targetClean.length >= 4) {
        const matchedByFile = clients.find(c => {
            if (!c.signatureFile?.name) return false;
            const existingClean = cleanFileName(c.signatureFile.name);
            return existingClean && (existingClean === targetClean || existingClean.includes(targetClean));
        });
        if (matchedByFile) return matchedByFile;
    }

    const extractedName = parseNameFromFileName(filename);
    if (extractedName) {
        const certTokens = extractedName.split(/\s+/).filter(w => w.length >= 3);
        
        if (certTokens.length >= 3) {
            const surname1 = certTokens[0].toUpperCase();
            const firstName1 = certTokens[2]?.toUpperCase();
            const firstName2 = certTokens[3]?.toUpperCase();

            const matched = clients.find(c => {
                const clientUpper = c.name.toUpperCase();
                const clientTokens = clientUpper.split(/\s+/);
                
                const hasSurname = clientTokens.includes(surname1);
                const hasFirstName = (firstName1 && clientTokens.includes(firstName1)) || (firstName2 && clientTokens.includes(firstName2));

                return hasSurname && hasFirstName;
            });
            if (matched) return matched;
        } else if (certTokens.length >= 2) {
            const matched = clients.find(c => {
                const clientTokens = c.name.toUpperCase().split(/\s+/);
                return certTokens.every(t => clientTokens.includes(t));
            });
            if (matched) return matched;
        }
    }

    return undefined;
};

// Normalizador estricto de fecha YYYY-MM-DD para evitar desfases de zonas horarias (UTC vs Local Time -05:00)
const normalizeDateKey = (dateInput?: Date | string): string => {
    if (!dateInput) return '';
    try {
        let dateObj: Date;
        if (typeof dateInput === 'string') {
            dateObj = new Date(dateInput.includes('T') ? dateInput : `${dateInput}T12:00:00Z`);
        } else {
            dateObj = dateInput;
        }
        if (isNaN(dateObj.getTime())) return '';

        const y = dateObj.getUTCFullYear();
        const m = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
        const d = String(dateObj.getUTCDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    } catch {
        return '';
    }
};

const formatNormalizedDateStr = (dateInput?: Date | string): string => {
    if (!dateInput) return '—';
    const key = normalizeDateKey(dateInput);
    if (!key) return '—';
    const [y, m, d] = key.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d, 12, 0, 0);
    return format(dateObj, "d MMM yyyy", { locale: es });
};

// Evaluador preciso de fecha de expiracion sin falsos desbordes de 1 dia por hora
const evaluateExpirationComparison = (newExpDate?: Date, existingClient?: Client, fileName?: string) => {
    const backupList: any[] = JSON.parse(localStorage.getItem('sri_backup_signatures') || '[]');
    const inBackup = backupList.find(b => (b.ruc && existingClient && b.ruc.trim() === existingClient.ruc.trim()) || (fileName && cleanFileName(b.fileName) === cleanFileName(fileName)));

    const refDateStr = existingClient?.signatureExpirationDate || inBackup?.expirationDate;

    if (!newExpDate || !refDateStr) {
        return {
            status: 'new_client' as const,
            newStr: formatNormalizedDateStr(newExpDate),
            existingStr: 'Sin firma previa'
        };
    }

    const newKey = normalizeDateKey(newExpDate);
    const existingKey = normalizeDateKey(refDateStr);

    const newStr = formatNormalizedDateStr(newExpDate);
    const existingStr = formatNormalizedDateStr(refDateStr);

    if (newKey === existingKey) {
        return { status: 'duplicate' as const, newStr, existingStr };
    }

    const newTime = new Date(`${newKey}T12:00:00Z`).getTime();
    const existingTime = new Date(`${existingKey}T12:00:00Z`).getTime();

    if (newTime > existingTime) {
        return { status: 'renewal' as const, newStr, existingStr };
    } else {
        return { status: 'older' as const, newStr, existingStr };
    }
};

const generatePasswordCandidates = (client?: Client, fileName?: string, rucOrCedula?: string, storedPasswords?: (string | undefined)[]): string[] => {
    // La lógica vive en utils/p12PasswordBackup.ts (probada en tests/).
    // Aquí sólo sumamos el nombre que se puede sacar del propio archivo.
    const nameFromFile = parseNameFromFileName(fileName || '');
    const names = [client?.name, nameFromFile].filter(Boolean).join(' ');
    const base = buildBackupPasswordCandidates(
        { ruc: client?.ruc, sriPassword: client?.sriPassword, electronicSignaturePassword: client?.electronicSignaturePassword, name: names },
        rucOrCedula,
    );

    // Primero: contraseñas ya guardadas en el cliente / bóveda
    const stored = (storedPasswords || []).filter((p): p is string => !!p && !!p.trim()).map(p => p.trim());
    const ordered = [...new Set([...stored, ...(client?.sriPassword ? [client.sriPassword.trim()] : []), ...(client?.electronicSignaturePassword ? [client.electronicSignaturePassword.trim()] : [])])];
    return [...new Set([...ordered, ...base])];
};

export const BulkP12UploaderModal: React.FC<BulkP12UploaderModalProps> = ({ isOpen, onClose }) => {
    const { clients, updateClient, addClient } = useAppStore();
    const { toast } = useToast();
    const fileInputRef = useRef<HTMLInputElement>(null);

    const [queue, setQueue] = useState<P12ItemQueue[]>([]);
    const [isProcessing, setIsProcessing] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    /** Firma en la que se está probando/adivinando la clave (bloquea solo esa fila). */
    const [guessingItemId, setGuessingItemId] = useState<string | null>(null);
    const [queueFilterTab, setQueueFilterTab] = useState<'unlocked' | 'locked' | 'omitted' | 'all'>('unlocked');

    const filteredQueue = useMemo(() => {
        if (queueFilterTab === 'unlocked') {
            return queue.filter(q => q.status === 'unlocked' && q.saveMode !== 'omit');
        }
        if (queueFilterTab === 'locked') {
            return queue.filter(q => q.status !== 'unlocked');
        }
        if (queueFilterTab === 'omitted') {
            return queue.filter(q => q.saveMode === 'omit');
        }
        return queue;
    }, [queue, queueFilterTab]);

    const countAll = queue.length;
    const countUnlocked = queue.filter(q => q.status === 'unlocked' && q.saveMode !== 'omit').length;
    const countLocked = queue.filter(q => q.status !== 'unlocked').length;
    const countOmitted = queue.filter(q => q.saveMode === 'omit').length;

    const activeClientsList = useMemo(() => {
        return clients
            .filter(c => !c.isDeleted && c.isActive)
            .sort((a, b) => a.name.localeCompare(b.name));
    }, [clients]);

    const tryUnlockItem = (item: P12ItemQueue, passwordToTest: string): P12ItemQueue => {
        try {
            const meta = extractP12Metadata(item.base64Content, passwordToTest);
            const matched = (meta.ruc && isValidRuc(meta.ruc)) ? clients.find(c => c.ruc.trim() === meta.ruc?.trim()) : item.possibleClientHint;
            const expComp = evaluateExpirationComparison(meta.notAfter, matched, item.fileName);

            let resolvedMode = item.saveMode;
            if (expComp.status === 'duplicate' || expComp.status === 'older') {
                resolvedMode = 'omit';
            } else if (matched) {
                resolvedMode = matched.requiresDeclarations ? 'create_client' : (matched.clientType === 'solo_plan' ? 'system_only' : 'signature_only');
            } else if (item.saveMode === 'create_client') {
                resolvedMode = 'backup_only';
            }

            return {
                ...item,
                passwordInput: passwordToTest,
                status: 'unlocked',
                errorMessage: undefined,
                saveMode: resolvedMode,
                expirationComparison: expComp,
                metadata: {
                    ruc: meta.ruc,
                    commonName: meta.commonName,
                    issuerName: meta.issuerName,
                    notBefore: meta.notBefore,
                    notAfter: meta.notAfter
                },
                matchedClient: matched
            };
        } catch (err: any) {
            return {
                ...item,
                passwordInput: passwordToTest,
                status: 'error',
                errorMessage: 'Contraseña incorrecta'
            };
        }
    };

    /**
     * Aplica el resultado de descifrar una firma: busca al cliente real por el
     * RUC del certificado, compara caducidades y decide el destino por defecto.
     */
    const finalizeUnlockedItem = (res: P12ItemQueue, matchedClient: Client | undefined, originalItem: P12ItemQueue): P12ItemQueue => {
        let finalMatched = matchedClient;
        if (res.metadata?.ruc) {
            const rucClean = res.metadata.ruc.replace(/\D/g, '');
            if (rucClean.length >= 9) {
                const matchedByMeta = clients.find(c => {
                    const cRucClean = c.ruc.replace(/\D/g, '');
                    return cRucClean.includes(rucClean.slice(0, 10)) || rucClean.includes(cRucClean.slice(0, 10));
                });
                if (matchedByMeta) finalMatched = matchedByMeta;
            }
        }

        const expCompFinal = evaluateExpirationComparison(res.metadata?.notAfter, finalMatched, originalItem.fileName);

        let resolvedSaveMode: SaveModeOption = 'backup_only';
        if (expCompFinal.status === 'duplicate' || expCompFinal.status === 'older') {
            resolvedSaveMode = 'omit';
        } else if (finalMatched) {
            resolvedSaveMode = finalMatched.requiresDeclarations ? 'create_client' : (finalMatched.clientType === 'solo_plan' ? 'system_only' : 'signature_only');
        } else {
            resolvedSaveMode = 'backup_only';
        }

        return {
            ...res,
            matchedClient: finalMatched,
            expirationComparison: expCompFinal,
            saveMode: resolvedSaveMode
        };
    };

    /** Sólo prepara la fila: datos de cliente + sugerencias. NO adivina la clave. */
    const prepareQueueItem = (item: P12ItemQueue, manualRucOverride?: string, clientOverride?: Client): P12ItemQueue => {
        const rucToUse = manualRucOverride !== undefined ? manualRucOverride : item.manualRucInput;
        const matchedClient = clientOverride || findMatchingClient(item.fileName, rucToUse, clients, item.metadata?.ruc);
        const extractedName = parseNameFromFileName(item.fileName);

        const possibleNumbers = extractPossibleRucOrCedula(item.fileName);
        const rucForPattern = item.metadata?.ruc || rucToUse || (possibleNumbers[0] || '');

        const candidates = generatePasswordCandidates(matchedClient, item.fileName, rucForPattern);

        return {
            ...item,
            manualRucInput: rucToUse,
            possibleClientHint: matchedClient,
            extractedNameFromCert: extractedName,
            candidateSuggestions: candidates.slice(0, 12)
        };
    };

    /**
     * 17-dic-2026 · «Adivinar la clave» como SEGUNDA opción (pedido del usuario).
     *
     * Antes se probaban ~500-600 contraseñas por firma en el hilo principal al
     * subir el archivo: con 2-3 firmas el modal quedaba «colgado» varios
     * segundos. Ahora:
     *   1. Se prepara la fila sin intentar contraseñas.
     *   2. Sólo si el usuario la pide (botón «Adivinar clave») se prueba,
     *      cediendo el hilo entre intentos para que la UI no se congele.
     */
    const guessPasswordForItem = async (itemId: string) => {
        // setQueue con callback no se ejecuta de forma síncrona en React 18:
        // se lee el estado actual primero, sin apoyarse en efectos secundarios
        // dentro del updater.
        const target = queue.find(q => q.id === itemId);
        if (!target) return;
        const matchedClient = target.possibleClientHint;
        const possibleNumbers = extractPossibleRucOrCedula(target.fileName);
        const rucForPattern = target.metadata?.ruc || target.manualRucInput || (possibleNumbers[0] || '');
        const candidates = generatePasswordCandidates(matchedClient, target.fileName, rucForPattern);

        setGuessingItemId(itemId);
        try {
            let found: P12ItemQueue | null = null;
            for (let i = 0; i < candidates.length; i++) {
                const cand = candidates[i];
                const res = tryUnlockItem(target, cand);
                if (res.status === 'unlocked') {
                    found = finalizeUnlockedItem({ ...res, unlockedViaPattern: cand }, matchedClient, target);
                    break;
                }
                // Cada ~12 intentos, devolver el hilo al navegador (la UI respira)
                if (i % 12 === 11) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
            }

            setQueue(prev => prev.map(q => {
                if (q.id !== itemId) return q;
                if (found) return found;
                // Vuelve a «Clave Pendiente» (no 'error'), para que siga
                // apareciendo en la pestaña correcta y el usuario escríbala.
                return {
                    ...q,
                    status: 'pending' as const,
                    errorMessage: undefined
                };
            }));
            if (!found) toast.info('No se pudo adivinar la clave de esa firma. Escríbela manualmente.');
        } finally {
            setGuessingItemId(null);
        }
    };


    const handleFilesSelected = async (files: FileList | null) => {
        if (!files || files.length === 0) return;

        setIsProcessing(true);
        // 1. Sólo leer los archivos (rápido). NO adivinar claves aquí: era lo que
        //    trababa el modal al subir 2-3 firmas.
        await new Promise(res => setTimeout(res, 120));

        const newQueueItems: P12ItemQueue[] = [];

        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            if (!file.name.toLowerCase().endsWith('.p12') && !file.name.toLowerCase().endsWith('.pfx')) {
                continue;
            }

            try {
                const b64 = await fileToBase64(file);
                const item: P12ItemQueue = {
                    id: uuidv4(),
                    file,
                    base64Content: b64,
                    fileName: file.name,
                    passwordInput: '',
                    manualRucInput: '',
                    saveMode: 'backup_only', // Default seguro: Bóveda de Respaldo (no crea cliente ni declaraciones sin autorización)
                    status: 'pending'
                };

                newQueueItems.push(prepareQueueItem(item));
            } catch (err) {
                console.error("Error reading p12 file:", err);
            }
        }

        setQueue(prev => [...prev, ...newQueueItems]);
        setIsProcessing(false);

        if (newQueueItems.length > 0) {
            toast.success(`⚡ ${newQueueItems.length} firmas cargadas. Escribe la clave o pulsa «Adivinar clave» en cada una.`);
        }
    };

    const handleSelectClientForQueueItem = (itemId: string, selectedClient?: Client) => {
        setQueue(prev => prev.map(item => {
            if (item.id !== itemId) return item;
            return prepareQueueItem(item, selectedClient ? selectedClient.ruc : '', selectedClient);
        }));
    };

    const handleSearchRucForQueueItem = (itemId: string) => {
        setQueue(prev => prev.map(item => {
            if (item.id !== itemId) return item;
            return prepareQueueItem(item);
        }));
    };

    /** Contraseña escrita a mano: SIEMPRE es el camino principal. */
    const handleTestPassword = (itemId: string, passwordValue: string) => {
        if (!passwordValue || !passwordValue.trim()) return;
        setQueue(prev => prev.map(item => {
            if (item.id !== itemId) return item;
            const res = tryUnlockItem(item, passwordValue.trim());
            return res.status === 'unlocked'
                ? finalizeUnlockedItem(res, item.possibleClientHint, item)
                : res;
        }));
    };

    const handleToggleSaveMode = (itemId: string, mode: SaveModeOption) => {
        setQueue(prev => prev.map(item => item.id === itemId ? { ...item, saveMode: mode } : item));
    };

    const handleBatchSetSaveMode = (mode: SaveModeOption) => {
        setQueue(prev => prev.map(item => {
            if (item.status === 'unlocked' && item.saveMode !== 'omit') {
                return { ...item, saveMode: mode };
            }
            return item;
        }));
        const modeLabels: Record<SaveModeOption, string> = {
            backup_only: '🔑 Solo Venta de Firma (Bóveda)',
            system_only: '💻 Vincular a Facturador (Sin Declaraciones)',
            signature_only: '👤 Catálogo de Clientes (Directorio)',
            create_client: '📊 Suscribir a Declaraciones SRI',
            omit: 'Omitir'
        };
        toast.info(`⚡ Destino "${modeLabels[mode]}" asignado a todas las firmas listas.`);
    };

    const handleRemoveItem = (itemId: string) => {
        setQueue(prev => prev.filter(i => i.id !== itemId));
    };

    const handleApplyAllUnlocked = async () => {
        const unlockedItems = queue.filter(i => i.status === 'unlocked' && i.saveMode !== 'omit');
        if (unlockedItems.length === 0) {
            toast.error("No hay firmas descifradas marcadas para guardar.");
            return;
        }

        setIsSaving(true);
        let updatedCount = 0;
        let createdCount = 0;
        let backupCount = 0;

        const backupList: any[] = JSON.parse(localStorage.getItem('sri_backup_signatures') || '[]');

        for (const item of unlockedItems) {
            const { ruc: metaRuc, commonName, issuerName, notBefore, notAfter } = item.metadata || {};
            const cleanMetaRuc = metaRuc && isValidRuc(metaRuc) ? metaRuc.trim() : undefined;
            const cleanManualRuc = item.manualRucInput && isValidRuc(item.manualRucInput) ? item.manualRucInput.trim() : undefined;
            const targetRuc = cleanMetaRuc || cleanManualRuc || item.matchedClient?.ruc;

            const signatureFileObj: StoredFile = await UnifiedStorageService.uploadFile(
                item.file,
                item.fileName,
                'firmas'
            );

            const expDate = notAfter ? notAfter.toISOString().split('T')[0] : '';
            const issueDate = notBefore ? notBefore.toISOString().split('T')[0] : '';

            const existingClient = (targetRuc ? clients.find(c => c.ruc.trim() === targetRuc) : null)
                || item.matchedClient
                || item.possibleClientHint;

            if (item.saveMode === 'backup_only' || !targetRuc) {
                // Si es solo venta de firma o si no se conoce un RUC tributario válido ("si en caso no lo sabe que no lo pongan")
                backupList.push({
                    id: uuidv4(),
                    titular: commonName || item.extractedNameFromCert || 'Cliente Esporádico',
                    ruc: (targetRuc && isValidRuc(targetRuc)) ? targetRuc.trim() : '',
                    fileName: item.fileName,
                    password: item.passwordInput,
                    provider: issuerName,
                    expirationDate: expDate,
                    fileContent: item.base64Content,
                    category: 'Venta Esporádica de Firma',
                    savedAt: new Date().toISOString()
                });
                backupCount++;
            } else if (existingClient && !existingClient.isDeleted) {
                const isOlderThanClient = item.expirationComparison?.status === 'older';
                
                if (!isOlderThanClient) {
                    const isSystemOnly = item.saveMode === 'system_only';
                    const isSignatureOnly = item.saveMode === 'signature_only';
                    const isDeclarationClient = item.saveMode === 'create_client';

                    const updatedClientType = isSystemOnly ? 'solo_plan' : (isDeclarationClient ? 'completo' : (existingClient.clientType || 'completo'));
                    const updatedRequiresDecl = isDeclarationClient ? true : (isSystemOnly || isSignatureOnly ? false : existingClient.requiresDeclarations);

                    const updatedTaxProfile: TaxProfile = {
                        ivaFrequency: isDeclarationClient 
                            ? (existingClient.taxProfile?.ivaFrequency && existingClient.taxProfile.ivaFrequency !== 'Ninguno' ? existingClient.taxProfile.ivaFrequency : 'Mensual')
                            : (isSystemOnly || isSignatureOnly ? 'Ninguno' : (existingClient.taxProfile?.ivaFrequency || 'Ninguno')),
                        requiresAnnualRenta: isDeclarationClient ? true : (isSystemOnly || isSignatureOnly ? false : (existingClient.taxProfile?.requiresAnnualRenta ?? false)),
                        requiresAnexosGastos: existingClient.taxProfile?.requiresAnexosGastos ?? false,
                        hasActiveDevolucionIva: existingClient.taxProfile?.hasActiveDevolucionIva ?? false,
                        hasActiveElderlyDevolucionIva: existingClient.taxProfile?.hasActiveElderlyDevolucionIva ?? false,
                        requiresIce: existingClient.taxProfile?.requiresIce ?? false,
                        requiresAnexoPvp: existingClient.taxProfile?.requiresAnexoPvp ?? false,
                        sriCredencial: existingClient.taxProfile?.sriCredencial,
                        alias: existingClient.taxProfile?.alias,
                        quickNote: existingClient.taxProfile?.quickNote,
                        economicActivity: existingClient.taxProfile?.economicActivity
                    };

                    await updateClient(existingClient.id, {
                        signatureFile: signatureFileObj,
                        electronicSignaturePassword: item.passwordInput,
                        signatureExpirationDate: expDate,
                        signatureIssueDate: issueDate,
                        signatureProvider: issuerName,
                        clientType: updatedClientType,
                        requiresDeclarations: updatedRequiresDecl,
                        taxProfile: updatedTaxProfile
                    });
                    updatedCount++;
                } else {
                    backupList.push({
                        id: uuidv4(),
                        titular: existingClient.name,
                        ruc: existingClient.ruc,
                        fileName: item.fileName,
                        password: item.passwordInput,
                        provider: issuerName,
                        expirationDate: expDate,
                        fileContent: item.base64Content,
                        note: 'Respaldo de firma previa (caducidad menor a la activa)',
                        savedAt: new Date().toISOString()
                    });
                    backupCount++;
                }
            } else {
                const isSystemOnly = item.saveMode === 'system_only';
                const isSignatureOnly = item.saveMode === 'signature_only';
                const isDeclarationClient = item.saveMode === 'create_client';

                const categoryNote = isSystemOnly 
                    ? 'Categoría: Solo Venta de Facturador / Sistema Ecuafact'
                    : isSignatureOnly
                    ? 'Categoría: Directorio de Clientes (Solo Firma / Trámites)'
                    : 'Categoría: Cliente Contable Completo (Declaraciones SRI)';

                const clientType: 'completo' | 'solo_plan' = isSystemOnly ? 'solo_plan' : 'completo';
                const requiresDeclarations = isDeclarationClient;

                const newClient: Client = {
                    id: uuidv4(),
                    name: commonName || item.extractedNameFromCert || 'Contribuyente Nuevo',
                    ruc: targetRuc,
                    sriPassword: '',
                    email: '',
                    phones: [],
                    declarations: [],
                    clientType,
                    requiresDeclarations,
                    notes: `${categoryNote}\nCreado desde Subida Masiva de Firma .p12.\nEmisor: ${issuerName}`,
                    isActive: true,
                    isDeleted: false,
                    regime: TaxRegime.General,
                    address: '',
                    signatureFile: signatureFileObj,
                    electronicSignaturePassword: item.passwordInput,
                    signatureExpirationDate: expDate,
                    signatureIssueDate: issueDate,
                    signatureProvider: issuerName,
                    taxProfile: {
                        ivaFrequency: requiresDeclarations ? 'Mensual' : 'Ninguno',
                        requiresAnnualRenta: requiresDeclarations,
                        requiresAnexosGastos: false,
                        hasActiveDevolucionIva: false,
                        hasActiveElderlyDevolucionIva: false,
                        requiresIce: false,
                        requiresAnexoPvp: false
                    }
                };
                await addClient(newClient);
                createdCount++;
            }
        }

        const uniqueBackupMap = new Map<string, any>();
        backupList.forEach((b: any) => {
            const rucClean = b.ruc ? b.ruc.trim() : '';
            const key = rucClean ? `${rucClean}_${b.expirationDate || ''}` : `${(b.titular || '').toLowerCase().trim()}_${b.fileName}`;
            if (!uniqueBackupMap.has(key) || (!uniqueBackupMap.get(key)?.password && b.password)) {
                uniqueBackupMap.set(key, b);
            }
        });

        localStorage.setItem('sri_backup_signatures', JSON.stringify(Array.from(uniqueBackupMap.values())));

        setIsSaving(false);
        toast.success(`🎉 Proceso completado: ${updatedCount} actualizadas, ${createdCount} creados y ${backupCount} en respaldos.`);
        setQueue([]);
        onClose();
    };

    if (!isOpen) return null;

    const unlockedCount = queue.filter(q => q.status === 'unlocked' && q.saveMode !== 'omit').length;

    return (
        <Modal isOpen={isOpen} onClose={onClose} title="📥 Subidor Masivo de Firmas Electrónicas (.p12)" size="4xl">
            <div className="space-y-6 p-2 md:p-4 text-white relative overflow-hidden">

                {/* OVERLAY DE ANIMACIÓN HOLOGRÁFICA */}
                {isProcessing && (
                    <div className="absolute inset-0 z-50 bg-slate-950/90 backdrop-blur-2xl rounded-[2.5rem] flex flex-col items-center justify-center p-8 text-center space-y-6 animate-in fade-in zoom-in duration-300">
                        <div className="relative w-36 h-36 flex items-center justify-center">
                            <div className="absolute inset-0 rounded-full border-2 border-dashed border-cyan-400/80 animate-[spin_6s_linear_infinite] shadow-[0_0_30px_rgba(34,211,238,0.6)]" />
                            <div className="absolute inset-3 rounded-full border-2 border-dashed border-emerald-400/80 animate-[spin_4s_linear_infinite_reverse] shadow-[0_0_20px_rgba(52,211,153,0.6)]" />
                            <div className="relative p-6 rounded-3xl bg-slate-900/90 border border-white/20 shadow-2xl text-teal-300 flex items-center justify-center">
                                <FileKey size={42} className="animate-pulse text-cyan-300" />
                                <div className="absolute inset-x-0 h-1 bg-gradient-to-r from-transparent via-cyan-400 to-transparent shadow-[0_0_15px_rgba(34,211,238,1)] animate-bounce top-3" />
                            </div>
                        </div>

                        <div className="space-y-2 max-w-md">
                            <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-teal-500/20 border border-teal-500/40 text-teal-300 text-[10px] font-black uppercase tracking-[0.25em] shadow-lg">
                                <Sparkles size={13} className="animate-spin text-teal-400" /> ESCÁNER Y DESCARTE DE DUPLICADOS EXACTOS
                            </div>
                            <h3 className="text-xl font-black text-white uppercase tracking-tight font-display">
                                Verificando Fechas de Caducidad Normalizadas
                            </h3>
                            <p className="text-xs text-slate-300 font-mono leading-relaxed">
                                Normalizando fechas de expiración UTC/Local para descartar firmas duplicadas sin desfases de huso horario...
                            </p>
                        </div>

                        <div className="w-full max-w-xs h-2.5 bg-slate-800 rounded-full overflow-hidden border border-white/10 p-0.5">
                            <div className="h-full bg-gradient-to-r from-teal-500 via-cyan-400 to-emerald-400 rounded-full animate-pulse shadow-[0_0_20px_rgba(45,212,191,0.9)] w-full" />
                        </div>
                    </div>
                )}

                {isSaving && (
                    <div className="absolute inset-0 z-50 bg-slate-950/95 backdrop-blur-2xl rounded-[2.5rem] flex flex-col items-center justify-center p-8 text-center space-y-6 animate-in fade-in zoom-in duration-300">
                        <div className="relative w-36 h-36 flex items-center justify-center">
                            <div className="absolute inset-0 rounded-full border-2 border-emerald-400/90 animate-[spin_3s_linear_infinite] shadow-[0_0_35px_rgba(52,211,153,0.7)]" />
                            <div className="relative p-6 rounded-3xl bg-emerald-950/90 border border-emerald-500/40 shadow-2xl text-emerald-400">
                                <ShieldCheck size={48} className="animate-pulse" />
                            </div>
                        </div>

                        <div className="space-y-2 max-w-md">
                            <span className="px-4 py-1.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-black uppercase tracking-widest border border-emerald-500/40">
                                Sincronización de Bóveda y Categorización
                            </span>
                            <h3 className="text-2xl font-black text-white uppercase tracking-tight font-display">
                                Guardando Firmas y Categorías de Cliente
                            </h3>
                        </div>
                    </div>
                )}

                {/* Header Explicativo */}
                <div className="p-5 rounded-2xl bg-gradient-to-r from-teal-500/10 via-cyan-500/5 to-transparent border border-teal-500/20 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                    <div className="space-y-1">
                        <div className="flex items-center gap-2">
                            <span className="px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-widest bg-teal-500/20 text-teal-300 border border-teal-500/30 flex items-center gap-1">
                                <Sparkles size={11} /> Auto-Descarte por Fecha de Caducidad Normalizada
                            </span>
                        </div>
                        <h3 className="text-base font-black text-white">Filtro de Descarte con Precisión de Fecha</h3>
                        <p className="text-xs text-slate-300 leading-relaxed">
                            Escribe la clave de cada firma (lo normal) o, si no la tienes a mano, pulsa «Adivinar clave» como segunda opción.
                            Al subir ya no se prueban claves automáticamente: el lote se carga al instante.
                        </p>
                    </div>

                    <button
                        onClick={() => fileInputRef.current?.click()}
                        className="px-6 py-3 bg-gradient-to-r from-teal-500 to-cyan-600 hover:from-teal-400 hover:to-cyan-500 text-white rounded-2xl text-xs font-black uppercase tracking-wider transition-all shadow-lg shadow-teal-500/25 active:scale-95 shrink-0 flex items-center gap-2"
                    >
                        <UploadCloud size={18} />
                        <span>Seleccionar Firmas (.p12)</span>
                    </button>
                    <input
                        type="file"
                        ref={fileInputRef}
                        onChange={(e) => handleFilesSelected(e.target.files)}
                        multiple
                        accept=".p12,.pfx"
                        className="hidden"
                    />
                </div>

                {/* Zona de Drop & Status de Cola */}
                {queue.length === 0 ? (
                    <div
                        onClick={() => fileInputRef.current?.click()}
                        className="border-2 border-dashed border-white/20 hover:border-teal-400/50 rounded-3xl p-12 text-center bg-slate-900/40 hover:bg-slate-900/60 transition-all cursor-pointer space-y-4 group"
                    >
                        <div className="w-16 h-16 rounded-3xl bg-white/5 border border-white/10 flex items-center justify-center mx-auto text-slate-400 group-hover:text-teal-400 group-hover:scale-110 transition-all shadow-xl">
                            <FileKey size={32} />
                        </div>
                        <div>
                            <p className="text-sm font-black text-white">Haz clic o arrastra tus archivos .p12 aquí</p>
                            <p className="text-xs text-slate-400 mt-1">Soporta firmas descargadas del SRI (cert-NOMBRE...) e identity_CEDULA.p12.</p>
                        </div>
                    </div>
                ) : (
                    <div className="space-y-4">
                        {/* BARRA DE FILTROS DE PESTAÑAS (ORDEN DE FLUJO PRO) */}
                        <div className="flex items-center justify-between gap-2 flex-wrap bg-slate-900/90 p-2 rounded-2xl border border-white/10">
                            <div className="flex items-center gap-1.5 overflow-x-auto hide-scrollbar">
                                <button
                                    onClick={() => setQueueFilterTab('unlocked')}
                                    className={`px-3 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all flex items-center gap-1.5 ${
                                        queueFilterTab === 'unlocked'
                                            ? 'bg-emerald-500 text-white shadow-lg shadow-emerald-500/20'
                                            : 'text-slate-400 hover:text-white hover:bg-white/5'
                                    }`}
                                >
                                    <span>🟢 1. Listas (Nuevas & Renovaciones)</span>
                                    <span className="px-1.5 py-0.2 bg-white/20 rounded-full text-[9px]">{countUnlocked}</span>
                                </button>

                                <button
                                    onClick={() => setQueueFilterTab('locked')}
                                    className={`px-3 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all flex items-center gap-1.5 ${
                                        queueFilterTab === 'locked'
                                            ? 'bg-amber-500 text-white shadow-lg shadow-amber-500/20'
                                            : 'text-slate-400 hover:text-white hover:bg-white/5'
                                    }`}
                                >
                                    <span>🔒 2. Clave Pendiente</span>
                                    <span className="px-1.5 py-0.2 bg-white/20 rounded-full text-[9px]">{countLocked}</span>
                                </button>

                                <button
                                    onClick={() => setQueueFilterTab('omitted')}
                                    className={`px-3 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all flex items-center gap-1.5 ${
                                        queueFilterTab === 'omitted'
                                            ? 'bg-rose-500 text-white shadow-lg shadow-rose-500/20'
                                            : 'text-slate-400 hover:text-white hover:bg-white/5'
                                    }`}
                                >
                                    <span>⏭️ 3. Repetidas / Ya Registradas</span>
                                    <span className="px-1.5 py-0.2 bg-white/20 rounded-full text-[9px]">{countOmitted}</span>
                                </button>

                                <button
                                    onClick={() => setQueueFilterTab('all')}
                                    className={`px-3 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all flex items-center gap-1.5 ${
                                        queueFilterTab === 'all'
                                            ? 'bg-teal-500 text-white shadow-lg shadow-teal-500/20'
                                            : 'text-slate-400 hover:text-white hover:bg-white/5'
                                    }`}
                                >
                                    <span>📋 4. Ver Lote Completo</span>
                                    <span className="px-1.5 py-0.2 bg-white/20 rounded-full text-[9px]">{countAll}</span>
                                </button>
                            </div>

                            <button
                                onClick={() => setQueue([])}
                                className="text-[10px] text-rose-400 hover:underline uppercase font-bold px-2 py-1"
                            >
                                Limpiar Cola
                            </button>
                        </div>

                        {/* BARRA DE ASIGNACIÓN EN LOTE (1 CLIC PARA TODAS LAS FIRMAS LISTAS) */}
                        {countUnlocked > 0 && (
                            <div className="p-3.5 rounded-2xl bg-slate-900/90 border border-teal-500/30 flex flex-col lg:flex-row lg:items-center justify-between gap-3 shadow-lg">
                                <div className="flex items-center gap-2">
                                    <span className="text-[11px] font-black text-teal-300 uppercase tracking-wider flex items-center gap-1.5">
                                        <Sparkles size={13} className="text-teal-400" /> Destino en lote ({countUnlocked} firmas listas):
                                    </span>
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                    <button
                                        onClick={() => handleBatchSetSaveMode('backup_only')}
                                        className="px-2.5 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 transition-all flex items-center gap-1 cursor-pointer active:scale-95"
                                        title="Asignar a todas: Solo Venta de Firma (Bóveda sin declaraciones)"
                                    >
                                        <Archive size={12} /> 🔑 Solo Venta de Firma
                                    </button>
                                    <button
                                        onClick={() => handleBatchSetSaveMode('system_only')}
                                        className="px-2.5 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 border border-cyan-500/40 transition-all flex items-center gap-1 cursor-pointer active:scale-95"
                                        title="Asignar a todas: Facturador electrónico sin declaraciones"
                                    >
                                        <Laptop size={12} /> 💻 Facturador
                                    </button>
                                    <button
                                        onClick={() => handleBatchSetSaveMode('signature_only')}
                                        className="px-2.5 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider bg-purple-500/20 hover:bg-purple-500/30 text-purple-300 border border-purple-500/40 transition-all flex items-center gap-1 cursor-pointer active:scale-95"
                                        title="Asignar a todas: Catálogo general de clientes sin declaraciones"
                                    >
                                        <Shield size={12} /> 👤 Catálogo
                                    </button>
                                    <button
                                        onClick={() => handleBatchSetSaveMode('create_client')}
                                        className="px-2.5 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider bg-teal-500/20 hover:bg-teal-500/30 text-teal-300 border border-teal-500/40 transition-all flex items-center gap-1 cursor-pointer active:scale-95"
                                        title="Asignar a todas: Cliente contable con declaraciones periódicas SRI"
                                    >
                                        <UserPlus size={12} /> 📊 Declaraciones SRI
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* Lista Interactiva de Firmas */}
                        <div className="space-y-3.5 max-h-[440px] overflow-y-auto pr-1 custom-scrollbar">
                            {filteredQueue.length === 0 ? (
                                <div className="p-8 text-center bg-slate-900/40 rounded-3xl border border-white/5 text-slate-400 text-xs font-mono">
                                    No hay firmas en la pestaña "{queueFilterTab === 'omitted' ? 'Omitidas / Descartadas' : queueFilterTab === 'unlocked' ? 'Listas para guardar' : queueFilterTab === 'locked' ? 'Clave Pendiente' : 'Todas'}".
                                </div>
                            ) : (
                                <>
                                    {filteredQueue.map((item, idx) => {
                                const isUnlocked = item.status === 'unlocked';
                                const isError = item.status === 'error';
                                const expComp = item.expirationComparison;

                                const displayCandidateName = item.possibleClientHint
                                    ? item.possibleClientHint.name.split(' ')[0]
                                    : item.extractedNameFromCert
                                    ? item.extractedNameFromCert.split(' ')[0]
                                    : 'Nombre';

                                return (
                                    <div
                                        key={item.id}
                                        className={`p-4.5 rounded-3xl border transition-all duration-500 flex flex-col justify-between gap-3.5 ${
                                            isUnlocked
                                                ? 'bg-emerald-950/30 border-emerald-500/50 shadow-[0_0_20px_rgba(16,185,129,0.15)] animate-in fade-in zoom-in-95'
                                                : isError
                                                ? 'bg-slate-900/80 border-white/10 hover:border-amber-500/30'
                                                : 'bg-slate-900/60 border-white/10'
                                        }`}
                                    >
                                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                                            <div className="flex items-center gap-3.5 min-w-0 flex-1">
                                                <span className="text-xs font-mono font-bold text-slate-500 w-5 text-center">{idx + 1}</span>
                                                <div className={`p-2.5 rounded-xl border transition-all ${
                                                    isUnlocked ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40 shadow-[0_0_10px_rgba(52,211,153,0.5)]' :
                                                    isError ? 'bg-amber-500/20 text-amber-400 border-amber-500/30' :
                                                    'bg-slate-800 text-slate-400 border-white/10'
                                                }`}>
                                                    {isUnlocked ? <Unlock size={18} className="animate-bounce" /> : <Lock size={18} />}
                                                </div>

                                                <div className="min-w-0 flex-1 space-y-1">
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <p className="text-xs font-bold text-white font-mono truncate">{item.fileName}</p>
                                                        {isUnlocked && (
                                                            <span className="px-2.5 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 text-[9px] font-black uppercase flex items-center gap-1 shrink-0 border border-emerald-500/30 shadow-sm">
                                                                <Check size={10} /> Desbloqueada {item.unlockedViaPattern ? `(${item.unlockedViaPattern})` : ''}
                                                            </span>
                                                        )}
                                                    </div>

                                                    {/* EVALUACIÓN INTELIGENTE DE RENOVACIÓN / DUPLICADOS / ANTIGÜEDAD */}
                                                    {isUnlocked && expComp && (
                                                        <div className="pt-2">
                                                            {expComp.status === 'renewal' && (
                                                                <div className="p-3.5 rounded-2xl bg-emerald-950/60 border border-emerald-500/40 text-emerald-200 text-xs space-y-2 shadow-lg">
                                                                    <div className="flex items-center justify-between gap-2 font-black uppercase text-[10px] text-emerald-400">
                                                                        <span className="flex items-center gap-1.5">
                                                                            <ArrowUpRight size={15} className="text-emerald-400 animate-bounce" />
                                                                            🎉 ¡RENOVACIÓN DE FIRMA DETECTADA!
                                                                        </span>
                                                                        <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/30 text-emerald-200 text-[9px] border border-emerald-400/40">Más Reciente</span>
                                                                    </div>
                                                                    <div className="grid grid-cols-2 gap-2 pt-0.5 font-mono text-[11px]">
                                                                        <div className="p-2.5 rounded-xl bg-black/50 border border-emerald-500/40">
                                                                            <span className="text-[9px] text-emerald-400/90 block uppercase font-sans font-bold">📄 Fecha Caducidad Subida (Nueva):</span>
                                                                            <strong className="text-emerald-300 font-bold text-xs">{expComp.newStr}</strong>
                                                                        </div>
                                                                        <div className="p-2.5 rounded-xl bg-black/30 border border-white/10 opacity-75">
                                                                            <span className="text-[9px] text-slate-400 block uppercase font-sans font-bold">📁 Fecha Caducidad Sistema:</span>
                                                                            <strong className="text-slate-300 font-bold text-xs">{expComp.existingStr}</strong>
                                                                        </div>
                                                                    </div>
                                                                    <p className="text-[10px] text-emerald-300/90 font-sans leading-tight">
                                                                        ✨ Esta firma extenderá la fecha de vencimiento y actualizará el perfil del cliente automáticamente.
                                                                    </p>
                                                                </div>
                                                            )}

                                                            {expComp.status === 'older' && (
                                                                <div className="p-3.5 rounded-2xl bg-amber-950/50 border border-amber-500/40 text-amber-200 text-xs space-y-2 shadow-lg">
                                                                    <div className="flex items-center justify-between gap-2 font-black uppercase text-[10px] text-amber-400">
                                                                        <span className="flex items-center gap-1.5">
                                                                            <AlertCircle size={15} className="text-amber-400" />
                                                                            ⚠️ ARCHIVO DE FIRMA ANTIGUO (CADUCADO / HISTÓRICO)
                                                                        </span>
                                                                        <span className="px-2.5 py-0.5 rounded-full bg-amber-500/30 text-amber-200 text-[9px] border border-amber-400/40">Omitida por Seguridad</span>
                                                                    </div>
                                                                    <div className="grid grid-cols-2 gap-2 pt-0.5 font-mono text-[11px]">
                                                                        <div className="p-2.5 rounded-xl bg-black/50 border border-amber-500/50">
                                                                            <span className="text-[9px] text-amber-400/90 block uppercase font-sans font-bold">📄 Fecha Caducidad Subida (Vieja):</span>
                                                                            <strong className="text-amber-300 font-bold text-xs">{expComp.newStr}</strong>
                                                                        </div>
                                                                        <div className="p-2.5 rounded-xl bg-emerald-950/60 border border-emerald-500/50">
                                                                            <span className="text-[9px] text-emerald-400 block uppercase font-sans font-bold">📁 Fecha Caducidad Sistema (Vigente):</span>
                                                                            <strong className="text-emerald-300 font-bold text-xs">{expComp.existingStr}</strong>
                                                                        </div>
                                                                    </div>
                                                                    <p className="text-[10px] text-amber-300/90 font-sans leading-tight">
                                                                        🔒 Tu cliente ya tiene su firma renovada con fecha de caducidad {expComp.existingStr} activa. Este archivo viejo no sobreescribirá su perfil.
                                                                    </p>
                                                                </div>
                                                            )}

                                                            {expComp.status === 'duplicate' && (
                                                                <div className="p-3 rounded-2xl bg-cyan-950/40 border border-cyan-500/30 text-cyan-200 text-xs space-y-1">
                                                                    <div className="flex items-center gap-1.5 font-bold uppercase text-[10px] text-cyan-300">
                                                                        <CopyCheck size={14} className="text-cyan-400" />
                                                                        <span>ℹ️ FIRMA IDÉNTICA YA REGISTRADA (Fecha de Caducidad: <strong>{expComp.existingStr}</strong>) · Omitida</span>
                                                                    </div>
                                                                </div>
                                                            )}
                                                        </div>
                                                    )}

                                                    {/* Detalle del cliente asignado */}
                                                    {isUnlocked && item.metadata && (
                                                        <div className="space-y-1 text-[11px] pt-1">
                                                            <p className="font-bold text-emerald-300 uppercase truncate">
                                                                {item.metadata.commonName || item.extractedNameFromCert || 'Titular Extraído'}
                                                            </p>
                                                            <p className="font-mono text-slate-400 text-[10px]">
                                                                RUC: <strong className="text-white">{item.metadata.ruc || 'No disponible'}</strong> · Emisor: {item.metadata.issuerName || 'N/A'}
                                                            </p>

                                                            {item.matchedClient && (
                                                                <div className="flex items-center gap-1.5 text-[10px] text-teal-400 font-bold pb-1">
                                                                    <UserCheck size={12} />
                                                                    <span>
                                                                        Coincide con Cliente Activo: <strong>{item.matchedClient.name}</strong> ({item.matchedClient.ruc})
                                                                        {item.matchedClient.isDeleted && <span className="text-amber-400 ml-1">(Papelera)</span>}
                                                                    </span>
                                                                </div>
                                                            )}

                                                            {(!item.metadata?.ruc || !isValidRuc(item.metadata.ruc)) && !item.matchedClient && (
                                                                <div className="flex items-center gap-1.5 text-[10px] text-amber-300/90 font-mono bg-amber-500/10 px-2.5 py-1 rounded-xl border border-amber-500/20">
                                                                    <AlertTriangle size={12} className="shrink-0 text-amber-400" />
                                                                    <span>Sin RUC verificado en firma. Si no lo ingresas, se guardará en Bóveda sin inventar número.</span>
                                                                </div>
                                                            )}

                                                            {/* Selector unificado de los 4 destinos */}
                                                            <div className="space-y-1.5 pt-1">
                                                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                                                    <span className="text-[9.5px] font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1">
                                                                        Destino de guardado para esta firma:
                                                                    </span>
                                                                    <button
                                                                        onClick={() => handleToggleSaveMode(item.id, 'omit')}
                                                                        className={`px-2 py-0.5 rounded-lg text-[9px] font-bold uppercase transition-all ${
                                                                            item.saveMode === 'omit'
                                                                                ? 'bg-rose-500 text-white'
                                                                                : 'text-slate-400 hover:text-white'
                                                                        }`}
                                                                    >
                                                                        {item.saveMode === 'omit' ? '✓ Omitida' : 'Omitir'}
                                                                    </button>
                                                                </div>

                                                                <div className="flex items-center gap-1 bg-black/50 p-1.5 rounded-2xl border border-white/10 flex-wrap">
                                                                    <button
                                                                        onClick={() => handleToggleSaveMode(item.id, 'backup_only')}
                                                                        className={`px-2.5 py-1 rounded-xl text-[9.5px] font-bold uppercase transition-all flex items-center gap-1.5 cursor-pointer ${
                                                                            item.saveMode === 'backup_only'
                                                                                ? 'bg-amber-400 text-slate-950 font-black shadow-md'
                                                                                : 'text-slate-400 hover:text-white hover:bg-white/5'
                                                                        }`}
                                                                        title="Guardar en Bóveda de Respaldos. No genera cliente contable ni declaraciones SRI."
                                                                    >
                                                                        <Archive size={11} /> 🔑 Solo Venta de Firma
                                                                    </button>
                                                                    <button
                                                                        onClick={() => handleToggleSaveMode(item.id, 'system_only')}
                                                                        className={`px-2.5 py-1 rounded-xl text-[9.5px] font-bold uppercase transition-all flex items-center gap-1.5 cursor-pointer ${
                                                                            item.saveMode === 'system_only'
                                                                                ? 'bg-cyan-400 text-slate-950 font-black shadow-md'
                                                                                : 'text-slate-400 hover:text-white hover:bg-white/5'
                                                                        }`}
                                                                        title="Vincular a Facturador electrónico (Ecuafact, SRI, Talonario). Sin declaraciones periódicas de impuestos."
                                                                    >
                                                                        <Laptop size={11} /> 💻 Facturador
                                                                    </button>
                                                                    <button
                                                                        onClick={() => handleToggleSaveMode(item.id, 'signature_only')}
                                                                        className={`px-2.5 py-1 rounded-xl text-[9.5px] font-bold uppercase transition-all flex items-center gap-1.5 cursor-pointer ${
                                                                            item.saveMode === 'signature_only'
                                                                                ? 'bg-purple-400 text-slate-950 font-black shadow-md'
                                                                                : 'text-slate-400 hover:text-white hover:bg-white/5'
                                                                        }`}
                                                                        title="Agregar al Catálogo general de clientes para custodia de firma y trámites, sin declaraciones SRI."
                                                                    >
                                                                        <Shield size={11} /> 👤 Catálogo Clientes
                                                                    </button>
                                                                    <button
                                                                        onClick={() => handleToggleSaveMode(item.id, 'create_client')}
                                                                        className={`px-2.5 py-1 rounded-xl text-[9.5px] font-bold uppercase transition-all flex items-center gap-1.5 cursor-pointer ${
                                                                            item.saveMode === 'create_client'
                                                                                ? 'bg-teal-400 text-slate-950 font-black shadow-md'
                                                                                : 'text-slate-400 hover:text-white hover:bg-white/5'
                                                                        }`}
                                                                        title="Suscribir a Declaraciones periódicas en el SRI (Cliente Contable con obligaciones de IVA y Renta)."
                                                                    >
                                                                        <UserPlus size={11} /> 📊 Declaraciones SRI
                                                                    </button>
                                                                </div>

                                                                {/* Micro-guía contextual según el modo seleccionado */}
                                                                {item.saveMode === 'backup_only' && (
                                                                    <p className="text-[9.5px] text-amber-300/80 font-mono">
                                                                        🛡️ <strong>Solo Venta de Firma:</strong> Se resguarda en la Bóveda. No genera cliente contable ni declaraciones SRI.
                                                                    </p>
                                                                )}
                                                                {item.saveMode === 'system_only' && (
                                                                    <p className="text-[9.5px] text-cyan-300/80 font-mono">
                                                                        💻 <strong>Facturador Electrónico:</strong> Vinculado para facturar (Ecuafact, SRI, etc.). Blindado con 0 obligaciones de declaraciones.
                                                                    </p>
                                                                )}
                                                                {item.saveMode === 'signature_only' && (
                                                                    <p className="text-[9.5px] text-purple-300/80 font-mono">
                                                                        👤 <strong>Catálogo de Clientes:</strong> Registrado en el directorio general para custodia y trámites futuros, sin declaraciones SRI.
                                                                    </p>
                                                                )}
                                                                {item.saveMode === 'create_client' && (
                                                                    <p className="text-[9.5px] text-teal-300/80 font-mono">
                                                                        📊 <strong>Declaraciones SRI:</strong> Cliente contable suscrito a declaraciones periódicas en el calendario tributario.
                                                                    </p>
                                                                )}
                                                            </div>
                                                        </div>
                                                    )}

                                                    {/* Selector de Cliente o Buscador RUC */}
                                                    {!isUnlocked && (
                                                        <div className="flex flex-wrap items-center gap-2 pt-1">
                                                            <select
                                                                value={item.possibleClientHint?.id || ''}
                                                                onChange={(e) => {
                                                                    const selectedId = e.target.value;
                                                                    const selectedClientObj = activeClientsList.find(c => c.id === selectedId);
                                                                    handleSelectClientForQueueItem(item.id, selectedClientObj);
                                                                }}
                                                                className="px-3 py-1.5 bg-black/50 border border-white/15 rounded-xl text-[11px] text-teal-300 font-bold focus:ring-2 focus:ring-teal-500/30 outline-none max-w-[260px] cursor-pointer font-mono"
                                                            >
                                                                <option value="" className="bg-slate-900 text-slate-400">
                                                                    {item.extractedNameFromCert
                                                                        ? `-- ${item.extractedNameFromCert} (Sin Cliente Registrado) --`
                                                                        : '-- Seleccionar Cliente (1 Clic) --'}
                                                                </option>
                                                                {activeClientsList.map(c => (
                                                                    <option key={c.id} value={c.id} className="bg-slate-900 text-white">
                                                                        {c.name} ({c.ruc})
                                                                    </option>
                                                                ))}
                                                            </select>

                                                            <div className="flex items-center gap-1">
                                                                <input
                                                                    type="text"
                                                                    value={item.manualRucInput}
                                                                    onChange={(e) => {
                                                                        const val = e.target.value;
                                                                        setQueue(prev => prev.map(q => q.id === item.id ? { ...q, manualRucInput: val } : q));
                                                                    }}
                                                                    onKeyDown={(e) => {
                                                                        if (e.key === 'Enter') handleSearchRucForQueueItem(item.id);
                                                                    }}
                                                                    placeholder="Buscar RUC o Nombre..."
                                                                    className="w-28 sm:w-36 px-2.5 py-1.5 bg-black/40 border border-white/10 rounded-xl text-[11px] text-slate-200 placeholder-slate-500 focus:ring-1 focus:ring-teal-500/40 outline-none font-mono"
                                                                />
                                                                <button
                                                                    onClick={() => handleSearchRucForQueueItem(item.id)}
                                                                    className="p-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 transition-all text-[10px] font-bold"
                                                                    title="Buscar RUC e intentar claves"
                                                                >
                                                                    <Search size={13} />
                                                                </button>
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>

                                            {/* Input de Contraseña e Interacción */}
                                            <div className="flex items-center gap-2 shrink-0">
                                                <input
                                                    type="password"
                                                    value={item.passwordInput}
                                                    onChange={(e) => {
                                                        const val = e.target.value;
                                                        setQueue(prev => prev.map(q => q.id === item.id ? { ...q, passwordInput: val } : q));
                                                    }}
                                                    onKeyDown={(e) => {
                                                        if (e.key === 'Enter') handleTestPassword(item.id, item.passwordInput);
                                                    }}
                                                    placeholder="Ingresa la clave..."
                                                    className="w-36 sm:w-44 px-3 py-2 bg-black/40 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500 focus:ring-2 focus:ring-teal-500/30 focus:border-teal-500/50 outline-none font-mono"
                                                />

                                                <button
                                                    onClick={() => handleTestPassword(item.id, item.passwordInput)}
                                                    className="px-3 py-2 bg-teal-600 hover:bg-teal-500 text-white rounded-xl text-xs font-bold uppercase transition-all shadow-md active:scale-95 flex items-center gap-1"
                                                    title="Probar la contraseña escrita"
                                                >
                                                    {isUnlocked ? <Check size={14} /> : <Unlock size={14} />}
                                                </button>

                                                {/* 2da opción: adivinar la clave (sólo si se pide) */}
                                                {!isUnlocked && (
                                                    <button
                                                        onClick={() => guessPasswordForItem(item.id)}
                                                        disabled={guessingItemId === item.id}
                                                        className="px-3 py-2 bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 rounded-xl text-[10px] font-bold uppercase transition-all border border-amber-500/40 flex items-center gap-1 disabled:opacity-50 whitespace-nowrap"
                                                        title="Buscar la clave por patrones (cédula, nombre + año, SRI2026, etc.)"
                                                    >
                                                        {guessingItemId === item.id
                                                            ? <RefreshCw size={13} className="animate-spin" />
                                                            : <Sparkles size={13} />}
                                                        {guessingItemId === item.id ? 'Buscando…' : 'Adivinar clave'}
                                                    </button>
                                                )}

                                                <button
                                                    onClick={() => handleRemoveItem(item.id)}
                                                    className="p-2 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 rounded-xl transition-all"
                                                    title="Eliminar de la cola"
                                                >
                                                    <Trash2 size={14} />
                                                </button>
                                            </div>
                                        </div>

                                        {/* PILDORAS DE SUGERENCIAS DE CLAVE STRICT TitleCase */}
                                        {!isUnlocked && item.candidateSuggestions && item.candidateSuggestions.length > 0 && (
                                            <div className="pt-2 border-t border-white/5 flex items-center gap-2 flex-wrap">
                                                <span className="text-[9px] font-bold text-amber-300 uppercase tracking-widest flex items-center gap-1">
                                                    <Sparkles size={10} className="text-amber-400 animate-pulse" /> Sugerencias ({displayCandidateName}):
                                                </span>
                                                {item.candidateSuggestions.map((sug, sIdx) => (
                                                    <button
                                                        key={sIdx}
                                                        onClick={() => handleTestPassword(item.id, sug)}
                                                        className="px-2.5 py-1 bg-white/5 hover:bg-teal-500/25 hover:text-teal-200 text-slate-200 rounded-lg text-[10px] font-mono font-bold border border-white/10 hover:border-teal-500/40 transition-all active:scale-95 shadow-sm"
                                                    >
                                                        {sug}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </>
                    )}
                    </div>
                </div>
            )}

                {/* Footer Modal */}
                <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-4 border-t border-white/10">
                    <div className="text-xs text-slate-400">
                        {unlockedCount > 0 ? (
                            <span className="text-emerald-400 font-bold">
                                Listas para guardar: {unlockedCount} de {queue.length} firmas
                            </span>
                        ) : (
                            <span>Desencripta las firmas para guardarlas en clientes o respaldos</span>
                        )}
                    </div>

                    <div className="flex items-center gap-3 w-full sm:w-auto">
                        <button
                            onClick={onClose}
                            className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-bold transition-all"
                        >
                            Cancelar
                        </button>
                        <button
                            onClick={handleApplyAllUnlocked}
                            disabled={unlockedCount === 0 || isSaving}
                            className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 disabled:opacity-50 text-white font-black text-xs uppercase tracking-wider transition-all shadow-lg shadow-emerald-500/20 flex items-center justify-center gap-2"
                        >
                            {isSaving ? <RefreshCw size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                            <span>Guardar {unlockedCount} Firmas en el Sistema</span>
                        </button>
                    </div>
                </div>
            </div>
        </Modal>
    );
};
