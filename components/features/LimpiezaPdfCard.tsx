import React, { useState } from 'react';
import { Trash2, HardDrive, RefreshCw, CheckCircle2, AlertTriangle, UploadCloud } from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import { simularLimpiezaPdf, aplicarLimpiezaPdf, type ResumenLimpieza } from '../../services/retentionPdfService';
import { simularMigracionPdfR2, aplicarMigracionPdfR2, type ResumenMigracion } from '../../services/migracionPdfR2';
import { leerModo, guardarModo, type ModoLimpieza } from '../../services/limpiezaAuto';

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
    const [simMig, setSimMig] = useState<ResumenMigracion | null>(null);
    const [resMig, setResMig] = useState<ResumenMigracion | null>(null);
    const [migrando, setMigrando] = useState(false);

    const formatear = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;

    const simularMigracion = async () => {
        setMigrando(true);
        setResMig(null);
        try {
            const r = await simularMigracionPdfR2();
            setSimMig(r);
            if (!r.r2Disponible) toast.error('R2 no está configurado: no se puede migrar.');
            else if (r.archivosMigrados === 0) toast.info('No hay PDFs en base64 que migrar a R2.');
        } catch (e: any) {
            toast.error(`No se pudo simular la migración: ${e?.message || 'error'}`);
        } finally {
            setMigrando(false);
        }
    };

    const aplicarMigracion = async () => {
        if (!window.confirm('Se subirán los PDFs en base64 a Cloudflare R2 y se dejará su URL en la base (content: null). ¿Continuar?')) return;
        setMigrando(true);
        try {
            const r = await aplicarMigracionPdfR2();
            setResMig(r);
            setSimMig(null);
            toast.success(`Migración lista: ${r.archivosMigrados} archivos a R2, ~${formatear(r.bytesLiberados)} liberados de Supabase.`);
        } catch (e: any) {
            toast.error(`No se pudo migrar: ${e?.message || 'error'}`);
        } finally {
            setMigrando(false);
        }
    };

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

    const [modoAuto, setModoAuto] = useState<ModoLimpieza>(() => leerModo());
    const cambiarModoAuto = (m: ModoLimpieza) => { setModoAuto(m); guardarModo(m); };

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
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-on-surface-variant">
                <span className="font-bold">Automatizar:</span>
                <select
                    value={modoAuto}
                    onChange={(e) => cambiarModoAuto(e.target.value as ModoLimpieza)}
                    className="rounded-xl border border-slate-200 dark:border-foreground/10 bg-white dark:bg-surface-low px-2 py-1.5 text-[10px] font-bold text-on-surface"
                >
                    <option value="avisar">Avisar arriba (recomendado)</option>
                    <option value="auto">Automático (1 vez al día)</option>
                    <option value="off">No avisar / no automático</option>
                </select>
                <span className="text-[10px]">— se revisa al abrir la app, una vez al día.</span>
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

            <div className="mt-4 border-t border-slate-200 dark:border-foreground/10 pt-4">
                <div className="flex items-center gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-300"><UploadCloud size={16} /></span>
                    <div>
                        <h3 className={titulo}>Migrar PDFs (base64) → Cloudflare R2</h3>
                        <p className="text-[11px] text-on-surface-variant mt-0.5">
                            Sube los PDFs embebidos en la base a R2 y deja su URL (content: null). R2 no cobra egress.
                        </p>
                    </div>
                </div>
                {simMig && (
                    <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-on-surface">
                        <span>Clientes: <strong className="font-mono">{simMig.clientesRevisados}</strong></span>
                        <span>Archivos: <strong className="font-mono text-sky-600 dark:text-sky-300">{simMig.archivosMigrados}</strong></span>
                        <span>Liberar: <strong className="font-mono text-emerald-600 dark:text-emerald-300">{formatear(simMig.bytesLiberados)}</strong></span>
                        {!simMig.r2Disponible && <strong className="text-rose-500">R2 no configurado</strong>}
                    </div>
                )}
                {resMig && (
                    <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-[11px] text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 size={15} /> Migrados <strong>{resMig.archivosMigrados}</strong> archivos · ~<strong>{formatear(resMig.bytesLiberados)}</strong> liberados
                        {resMig.fallidos > 0 && <> · <strong>{resMig.fallidos}</strong> fallidos</>}
                    </div>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        onClick={simularMigracion}
                        disabled={migrando}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-foreground/10 px-3 py-2 text-[11px] font-bold text-on-surface hover:bg-foreground/5 disabled:opacity-50"
                    >
                        {migrando ? <RefreshCw size={13} className="animate-spin" /> : <AlertTriangle size={13} />} Simular migración
                    </button>
                    <button
                        type="button"
                        onClick={aplicarMigracion}
                        disabled={migrando || !simMig || !simMig.r2Disponible || (simMig.archivosMigrados || 0) === 0}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-2 text-[11px] font-black uppercase tracking-wider text-white hover:bg-sky-700 disabled:opacity-50"
                    >
                        {migrando ? <RefreshCw size={13} className="animate-spin" /> : <UploadCloud size={13} />} Migrar a R2
                    </button>
                </div>
            </div>
        </div>
    );
};
