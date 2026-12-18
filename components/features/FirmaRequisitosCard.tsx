import React, { useState, useEffect } from 'react';
import { CheckCircle2, Circle, CreditCard, UserCheck, FileText, KeyRound, ExternalLink, X } from 'lucide-react';
import { isValidRuc } from '../../utils/p12Reader';

/**
 * Requisitos que se piden UNA sola vez para que una firma sirva para facturar
 * (pedido del usuario, 18-dic-2026): cédula anverso, cédula reverso, foto
 * sosteniendo la cédula, y —si es externo— la descarga del certificado RUC.
 *
 * Se guarda por firma (RUC o id del respaldo) en `localStorage` con la llave
 * `sc_firma_requisitos_v1`, así no se vuelven a pedir las fotos.
 */
export interface FirmaRequisitos {
    cedulaFoto?: boolean;
    cedulaReverso?: boolean;
    selfieCedula?: boolean;
    rucCompleto?: boolean;
    claveSRI?: boolean;
    notas?: string;
}

const STORAGE_KEY = 'sc_firma_requisitos_v1';

export function leerRequisitos(clave: string): FirmaRequisitos {
    try {
        const all = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
        return all[clave] || {};
    } catch { return {}; }
}

export function guardarRequisitos(clave: string, req: FirmaRequisitos): void {
    try {
        const all = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
        all[clave] = req;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    } catch { /* sin selección queda en memoria del modal */ }
}

interface FirmaRequisitosChecklistProps {
    /** RUC o id del respaldo: identificador estable de la firma. */
    clave: string;
    nombre: string;
    ruc?: string;
    esClienteNuestro: boolean;
    onClose: () => void;
}

const Fila: React.FC<{ ok: boolean; icon: React.ReactNode; titulo: string; detalle: string; onToggle: () => void }> = ({ ok, icon, titulo, detalle, onToggle }) => (
    <button
        type="button"
        onClick={onToggle}
        className={`w-full flex items-start gap-3 p-3 rounded-2xl border text-left transition-all cursor-pointer ${
            ok ? 'border-emerald-500/40 bg-emerald-500/10' : 'border-foreground/10 bg-surface-lowest hover:border-foreground/20'
        }`}
    >
        {ok ? <CheckCircle2 size={18} className="text-emerald-500 shrink-0 mt-0.5" /> : <Circle size={18} className="text-on-surface-variant shrink-0 mt-0.5" />}
        <span className="text-on-surface-variant shrink-0 mt-0.5">{icon}</span>
        <span>
            <span className="block text-xs font-bold text-on-surface">{titulo}</span>
            <span className="block text-[10px] text-on-surface-variant leading-relaxed">{detalle}</span>
        </span>
    </button>
);

export const FirmaRequisitosCard: React.FC<FirmaRequisitosChecklistProps> = ({ clave, nombre, ruc, esClienteNuestro, onClose }) => {
    const [req, setReq] = useState<FirmaRequisitos>(() => leerRequisitos(clave));

    useEffect(() => { guardarRequisitos(clave, req); }, [req, clave]);

    const toggle = (k: keyof FirmaRequisitos) => setReq(prev => ({ ...prev, [k]: !prev[k] }));

    const tieneRucValido = isValidRuc(ruc);

    return (
        <div className="fixed inset-0 z-[9999] flex items-end justify-center bg-black/60 p-4 backdrop-blur-sm sm:items-center">
            <div className="w-full max-w-md rounded-2xl border border-foreground/10 bg-surface p-4 text-on-surface shadow-2xl">
                <div className="flex items-center justify-between">
                    <h3 className="text-xs font-black uppercase tracking-widest text-tertiary">Requisitos para facturar</h3>
                    <button type="button" onClick={onClose} className="text-on-surface-variant hover:text-foreground" aria-label="Cerrar">
                        <X size={16} />
                    </button>
                </div>
                <p className="mt-1 text-[11px] font-bold text-on-surface">{nombre}</p>
                <p className="text-[10px] font-mono text-on-surface-variant">{ruc || 'Sin RUC'}</p>

                <div className="mt-3 space-y-2">
                    <Fila ok={!!req.cedulaFoto} icon={<CreditCard size={15} />} titulo="Cédula (foto frontal)" detalle="Anverso legible. Se pide una sola vez." onToggle={() => toggle('cedulaFoto')} />
                    <Fila ok={!!req.cedulaReverso} icon={<CreditCard size={15} />} titulo="Cédula (reverso)" detalle="Reverso legible, mismo trámite." onToggle={() => toggle('cedulaReverso')} />
                    <Fila ok={!!req.selfieCedula} icon={<UserCheck size={15} />} titulo="Foto sosteniendo la cédula" detalle="Selfie con cédula visible junto a la clave SRI." onToggle={() => toggle('selfieCedula')} />

                    {esClienteNuestro ? (
                        <div className="flex items-center gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-[11px] text-emerald-700 dark:text-emerald-300">
                            <KeyRound size={15} className="shrink-0" />
                            <span>
                                <strong>Cliente nuestro:</strong> ya tenemos la clave del SRI guardada en su ficha. No se pide.
                            </span>
                        </div>
                    ) : (
                        <>
                            <Fila
                                ok={!!req.claveSRI}
                                icon={<KeyRound size={15} />}
                                titulo="Clave del SRI (para descargar el RUC)"
                                detalle="Con la clave del SRI se descarga el certificado RUC. Se pide una sola vez."
                                onToggle={() => toggle('claveSRI')}
                            />
                            <Fila
                                ok={!!req.rucCompleto}
                                icon={<FileText size={15} />}
                                titulo="Certificado RUC (descarga SRI)"
                                detalle={tieneRucValido
                                    ? 'Requisito extra para que la firma sirva para facturar. Descárgalo de la página del contribuyente.'
                                    : 'Sin RUC válido no se puede descargar el certificado: guarda la firma solo en bóveda.'}
                                onToggle={() => toggle('rucCompleto')}
                            />
                        </>
                    )}
                </div>

                {!esClienteNuestro && tieneRucValido && (
                    <a
                        href={`https://srienlinea.sri.gob.ec/sri-en-linea/perfil/Ruc`}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-3 inline-flex items-center gap-1.5 text-[11px] font-bold text-primary hover:underline"
                    >
                        <ExternalLink size={13} /> Abrir descarga de RUC (SRI en línea)
                    </a>
                )}
            </div>
        </div>
    );
};
