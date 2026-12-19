import React, { useState } from 'react';
import { Trash2, HardDrive, RefreshCw, CheckCircle2, AlertTriangle } from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import { simularLimpiezaPdf, aplicarLimpiezaPdf, type ResumenLimpieza } from '../../services/retentionPdfService';

/**
 * Limpieza de PDFs de declaraciones (19-dic-2026).
 *
 * Poda el PDF pesado de las declaraciones cuyo ciclo ya cerró (pagada +
 * avisada) y están fuera de la ventana de retención: mensuales = año en curso
 * + últimos 6 meses; semestrales/renta = 3 años. Deja la *constancia*
 * (periodo, tipo, monto, fechas) — y si hace falta se vuelve a bajar del SRI.
 *
 * Primero "Simular" (no toca nada) y luego "Aplicar".
 */
export const LimpiezaPdfCard: React.FC = () => {
    const { toast } = useToast();
    const [simulando, setSimulando] = useState(false);
    const [aplicando, setAplicando] = useState(false);
    const [simulacion, setSimulacion] = useState<ResumenLimpieza | null>(null);
    const [resultado, setResultado] = useState<ResumenLimpieza | null>(null);

    const formatear = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;

    const simular = async () => {
        setSimulando(true);
        setResultado(null);
        try {
            const r = await simularLimpiezaPdf();
            setSimulacion(r);
            if (r.pdfsPodados === 0) toast.info('No hay PDFs que se puedan podar con la política actual.');
        } catch (e: any) {
            toast.error(`No se pudo simular: ${e?.message || 'error'}`);
        } finally {
            setSimulando(false);
        }
    };

    const aplicar = async () => {
        if (!window.confirm('Se borrará el contenido PDF de las declaraciones listas según la política (queda la constancia). ¿Continuar?')) return;
        setAplicando(true);
        try {
            const r = await aplicarLimpiezaPdf();
            setResultado(r);
            setSimulacion(null);
            toast.success(`Limpieza lista: ${r.pdfsPodados} PDFs podados, ~${formatear(r.bytesAhorrados)} liberados.`);
        } catch (e: any) {
            toast.error(`No se pudo aplicar: ${e?.message || 'error'}`);
        } finally {
            setAplicando(false);
        }
    };

    const card = 'p-5 rounded-2xl border border-slate-200 dark:border-foreground/10 bg-white dark:bg-surface-low';
    const titulo = 'text-[9px] font-black uppercase tracking-widest text-on-surface-variant';

    return (
        <div className={card}>
            <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300"><HardDrive size={16} /></span>
                <div>
                    <h3 className={titulo}>Limpieza de PDFs de declaraciones</h3>
                    <p className="text-[11px] text-on-surface-variant mt-0.5">
                        Poda el PDF pesado de lo ya pagado y avisado. Mensuales: año en curso + últimos 6 meses. Semestrales/renta: 3 años. Queda la constancia.
                    </p>
                </div>
            </div>

            {simulacion && (
                <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-on-surface">
                    <div className="rounded-xl border border-slate-200 dark:border-foreground/10 p-2">
                        <span className="text-[9px] text-on-surface-variant uppercase">Clientes revisados</span>
                        <span className="block text-lg font-black font-mono">{simulacion.clientesRevisados}</span>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-foreground/10 p-2">
                        <span className="text-[9px] text-on-surface-variant uppercase">PDFs podables</span>
                        <span className="block text-lg font-black font-mono text-amber-600 dark:text-amber-300">{simulacion.pdfsPodados}</span>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-foreground/10 p-2">
                        <span className="text-[9px] text-on-surface-variant uppercase">Ahorro</span>
                        <span className="block text-lg font-black font-mono text-emerald-600 dark:text-emerald-300">{formatear(simulacion.bytesAhorrados)}</span>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-foreground/10 p-2">
                        <span className="text-[9px] text-on-surface-variant uppercase">Clientes</span>
                        <span className="block text-lg font-black font-mono">{simulacion.clientesActualizados}</span>
                    </div>
                </div>
            )}

            {resultado && (
                <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-[11px] text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 size={15} /> Podados <strong>{resultado.pdfsPodados}</strong> PDFs · ~<strong>{formatear(resultado.bytesAhorrados)}</strong> liberados
                    {resultado.errores > 0 && <> · <strong>{resultado.errores}</strong> con error</>}
                </div>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                    type="button"
                    onClick={simular}
                    disabled={simulando || aplicando}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-foreground/10 px-3 py-2 text-[11px] font-bold text-on-surface hover:bg-foreground/5 disabled:opacity-50"
                >
                    {simulando ? <RefreshCw size={13} className="animate-spin" /> : <AlertTriangle size={13} />} Simular (no toca nada)
                </button>
                <button
                    type="button"
                    onClick={aplicar}
                    disabled={aplicando || !simulacion || (simulacion.pdfsPodados || 0) === 0}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2 text-[11px] font-black uppercase tracking-wider text-white hover:bg-amber-600 disabled:opacity-50"
                >
                    {aplicando ? <RefreshCw size={13} className="animate-spin" /> : <Trash2 size={13} />} Aplicar limpieza
                </button>
            </div>
        </div>
    );
};
