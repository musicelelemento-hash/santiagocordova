import React, { useState, useEffect } from 'react';
import { X, Printer, CheckCircle2, Circle, Download, Phone, Mail, User } from 'lucide-react';

/**
 * Expediente de la firma — hoja imprimible para entregar con el .p12
 * (18-dic-2026, pedido del usuario).
 *
 * Se muestra a pantalla con:
 *   · datos de la firma (titular, RUC, emisor, caducidad, clave)
 *   · origen de la contratación (compra con nosotros / ya la tenía / otro)
 *   · contacto (teléfono / email) y contador referidor
 *   · checklist de requisitos
 *   · bitácora de trámites
 * y se imprime con window.print() usando un bloque @media print que oculta
 * el resto de la app (el resto se excluye con la clase no-print que la app
 * ya usa para imprimir).
 */

export interface ExpedienteDatos {
    titular: string;
    ruc?: string;
    emisor?: string;
    caducidad?: string;
    clave?: string;
    origenFirma?: string;
    origenNota?: string;
    contadorNombre?: string;
    contadorTel?: string;
    contadorEmail?: string;
    telefono?: string;
    email?: string;
    requisitos?: Record<string, boolean | undefined>;
    bitacora?: Array<{ cuando: string; tipo: string; nota?: string }>;
    facturador?: string;
    generadoEl?: string;
}

interface Props {
    datos: ExpedienteDatos | null;
    onClose: () => void;
}

const CHECKS = [
    ['cedula', 'Cédula (frente)'],
    ['reverso', 'Cédula (reverso)'],
    ['selfie', 'Foto sosteniendo la cédula'],
    ['ruc', 'Certificado RUC'],
    ['claveSRI', 'Clave SRI'],
] as const;

export const FirmaExpedienteModal: React.FC<Props> = ({ datos, onClose }) => {
    const [copiado, setCopiado] = useState(false);

    // 18-dic: al imprimir sólo debe salir la hoja del expediente.
    useEffect(() => {
        if (!datos) return;
        document.body.classList.add('print-ficha');
        return () => document.body.classList.remove('print-ficha');
    }, [datos]);

    if (!datos) return null;

    const imprimir = () => {
        try { window.print(); } catch { /* en algunos navegadores no hay print */ }
    };

    return (
        <div className="fixed inset-0 z-[10000] flex items-start justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-sm no-print-mask">
            <div className="w-full max-w-2xl rounded-3xl border border-foreground/10 bg-surface p-6 text-on-surface shadow-2xl sm:p-8" id="firma-expediente-printable">
                <div className="flex items-start justify-between gap-3 no-print">
                    <div>
                        <h3 className="text-sm font-black uppercase tracking-widest text-tertiary">Expediente de firma electrónica</h3>
                        <p className="text-[11px] text-on-surface-variant mt-1">Hoja para entregar junto con el certificado .p12</p>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={imprimir}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-tertiary px-3 py-2 text-[10px] font-black uppercase tracking-wider text-white shadow-md"
                        >
                            <Printer size={13} /> Imprimir
                        </button>
                        <button type="button" onClick={onClose} aria-label="Cerrar" className="rounded-xl border border-foreground/10 p-2 text-on-surface-variant hover:text-foreground">
                            <X size={15} />
                        </button>
                    </div>
                </div>

                {/* Cabecera del expediente */}
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 rounded-2xl border border-foreground/10 bg-surface-low p-4">
                    <div>
                        <span className="block text-[9px] font-bold uppercase tracking-widest text-on-surface-variant">Titular</span>
                        <span className="block text-base font-black text-on-surface font-display">{datos.titular}</span>
                        <span className="block text-[11px] font-mono text-on-surface-variant">{datos.ruc || 'Sin RUC'}</span>
                    </div>
                    <div className="text-right">
                        <span className="block text-[9px] font-bold uppercase tracking-widest text-on-surface-variant">Caducidad</span>
                        <span className="block text-base font-black text-on-surface">{datos.caducidad || '—'}</span>
                        <span className="block text-[11px] text-on-surface-variant">Emisor: {datos.emisor || '—'}</span>
                    </div>
                </div>

                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-2xl border border-foreground/10 p-4">
                        <span className="block text-[9px] font-bold uppercase tracking-widest text-on-surface-variant">Origen de la firma</span>
                        <span className="block text-sm font-bold text-on-surface mt-1">{datos.origenFirma || 'Desconocido'}</span>
                        {datos.origenNota && <span className="block text-[11px] text-on-surface-variant mt-1">{datos.origenNota}</span>}
                        {datos.facturador && <span className="block text-[11px] text-on-surface-variant mt-1">Facturador: {datos.facturador}</span>}
                    </div>
                    <div className="rounded-2xl border border-foreground/10 p-4 space-y-1.5">
                        <span className="block text-[9px] font-bold uppercase tracking-widest text-on-surface-variant">Contacto</span>
                        {(datos.telefono || datos.contadorTel) && (
                            <span className="flex items-center gap-1.5 text-[12px] text-on-surface"><Phone size={12} /> {datos.telefono || datos.contadorTel}</span>
                        )}
                        {(datos.email || datos.contadorEmail) && (
                            <span className="flex items-center gap-1.5 text-[12px] text-on-surface"><Mail size={12} /> {datos.email || datos.contadorEmail}</span>
                        )}
                        {datos.contadorNombre && (
                            <span className="flex items-center gap-1.5 text-[12px] text-on-surface"><User size={12} /> Refiere: {datos.contadorNombre}</span>
                        )}
                        {!datos.telefono && !datos.email && !datos.contadorNombre && (
                            <span className="block text-[11px] text-on-surface-variant">Sin contacto registrado</span>
                        )}
                    </div>
                </div>

                {/* Checklist */}
                <div className="mt-4 rounded-2xl border border-foreground/10 p-4">
                    <span className="block text-[9px] font-bold uppercase tracking-widest text-on-surface-variant">Requisitos</span>
                    <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {CHECKS.map(([k, etiqueta]) => {
                            const ok = !!datos.requisitos?.[k];
                            return (
                                <span key={k} className={`flex items-center gap-1.5 text-[12px] ${ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-on-surface-variant'}`}>
                                    {ok ? <CheckCircle2 size={13} /> : <Circle size={13} />} {etiqueta}
                                </span>
                            );
                        })}
                    </div>
                </div>

                {/* Bitácora */}
                {datos.bitacora && datos.bitacora.length > 0 && (
                    <div className="mt-4 rounded-2xl border border-foreground/10 p-4">
                        <span className="block text-[9px] font-bold uppercase tracking-widest text-on-surface-variant">Bitácora</span>
                        <ul className="mt-2 space-y-1.5">
                            {[...datos.bitacora].reverse().map((ev, i) => (
                                <li key={i} className="text-[11px] text-on-surface-variant">
                                    <span className="font-mono text-on-surface">{new Date(ev.cuando).toLocaleDateString('es-EC')}</span>
                                    {' · '}<span className="font-bold text-on-surface capitalize">{ev.tipo}</span>
                                    {ev.nota ? ` · ${ev.nota}` : ''}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}

                {/* Clave (opcional, en la hoja) */}
                {datos.clave && (
                    <div className="mt-4 flex items-center justify-between rounded-2xl border border-dashed border-foreground/15 p-3">
                        <span className="text-[11px] text-on-surface-variant">Clave .p12: <span className="font-mono font-bold text-on-surface">{datos.clave}</span></span>
                        <button
                            type="button"
                            onClick={() => { navigator.clipboard.writeText(datos.clave || ''); setCopiado(true); setTimeout(() => setCopiado(false), 1500); }}
                            className="text-[10px] font-bold text-primary no-print"
                        >
                            {copiado ? 'Copiada' : 'Copiar'}
                        </button>
                    </div>
                )}

                {/* Pie para la hoja impresa */}
                <div className="mt-5 flex items-center justify-between border-t border-foreground/10 pt-3 text-[10px] text-on-surface-variant">
                    <span>SantiagoCórdova.com · Soluciones Contables Pro</span>
                    <span>{datos.generadoEl ? new Date(datos.generadoEl).toLocaleString('es-EC') : new Date().toLocaleString('es-EC')}</span>
                </div>

                <div className="mt-4 flex items-center justify-between no-print">
                    <span className="text-[10px] text-on-surface-variant inline-flex items-center gap-1">
                        <Download size={12} /> Puedes imprimir o guardar como PDF desde el diálogo de impresión.
                    </span>
                    <button type="button" onClick={onClose} className="rounded-xl border border-foreground/10 px-4 py-2 text-[11px] font-bold text-on-surface-variant hover:text-foreground">
                        Cerrar
                    </button>
                </div>
            </div>
        </div>
    );
};
