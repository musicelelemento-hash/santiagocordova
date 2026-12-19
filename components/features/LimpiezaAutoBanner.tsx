import React, { useEffect, useState } from 'react';
import { X, HardDrive, UploadCloud, CheckCircle2, Settings } from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import {
    revisarLimpieza, leerModo, guardarModo,
    type EstadoLimpieza, type ModoLimpieza,
} from '../../services/limpiezaAuto';
import { aplicarLimpiezaPdf, simularLimpiezaPdf } from '../../services/retentionPdfService';
import { aplicarMigracionPdfR2, simularMigracionPdfR2 } from '../../services/migracionPdfR2';

/**
 * Aviso de mantenimiento de PDFs (19-dic-2026): aparece arriba cuando hay PDFs
 * que se pueden podar (pagados y viejos) o migrar a R2, para que no se pase.
 * En modo `auto` se resuelve solo (una vez al día); en `avisar` muestra el
 * botón; en `off` no aparece.
 */
export const LimpiezaAutoBanner: React.FC<{ onIrAjustes?: () => void }> = ({ onIrAjustes }) => {
    const { toast } = useToast();
    const [estado, setEstado] = useState<EstadoLimpieza | null>(null);
    const [modo, setModo] = useState<ModoLimpieza>(() => leerModo());
    const [trabajando, setTrabajando] = useState(false);
    const [cerrado, setCerrado] = useState(false);

    useEffect(() => {
        let vivo = true;
        revisarLimpieza().then(r => {
            if (!vivo) return;
            if (r.aplicado) {
                const t = (r.resultadoMigracion?.archivosMigrados || 0) + (r.resultadoLimpieza?.pdfsPodados || 0);
                if (t > 0) toast.success(`Limpieza automática: ${t} PDFs procesados.`);
                return;
            }
            setEstado(r);
        }).catch(() => { /* sin red: no molesta */ });
        return () => { vivo = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    if (cerrado || !estado?.hayTrabajo || modo === 'off' || modo === 'auto') return null;

    const podables = estado.limpieza.pdfsPodados || 0;
    const migrables = estado.migracion.archivosMigrados || 0;
    const mb = (b: number) => `${(b / 1024 / 1024).toFixed(2)} MB`;

    const aplicarTodo = async () => {
        setTrabajando(true);
        try {
            if (migrables > 0 && estado.migracion.r2Disponible) {
                const rm = await aplicarMigracionPdfR2();
                toast.success(`Migración a R2: ${rm.archivosMigrados} archivos, ~${mb(rm.bytesLiberados)}.`);
            }
            if (podables > 0) {
                const rl = await aplicarLimpiezaPdf();
                toast.success(`Limpieza: ${rl.pdfsPodados} PDFs podados, ~${mb(rl.bytesAhorrados)}.`);
            }
            const [l, m] = await Promise.all([simularLimpiezaPdf(), simularMigracionPdfR2()]);
            setEstado({ hayTrabajo: (l.pdfsPodados || 0) > 0 || (m.archivosMigrados || 0) > 0, limpieza: l, migracion: m, aplicado: false });
        } catch (e: any) {
            toast.error(`No se pudo: ${e?.message || 'error'}`);
        } finally {
            setTrabajando(false);
        }
    };

    const cambiarModo = (m: ModoLimpieza) => {
        setModo(m);
        guardarModo(m);
    };

    return (
        <div className="mx-4 mt-4 flex flex-wrap items-center gap-3 rounded-2xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-[12px] text-sky-800 dark:text-sky-200">
            <HardDrive size={16} className="shrink-0" />
            <span className="flex-1 min-w-[220px]">
                Mantenimiento de PDFs: <strong>{podables}</strong> podables y <strong>{migrables}</strong> por migrar a R2
                {estado.migracion.r2Disponible ? '' : ' (R2 no configurado)'}. No se borra nada sin tu OK.
            </span>
            <button
                type="button"
                onClick={aplicarTodo}
                disabled={trabajando || (migrables > 0 && !estado.migracion.r2Disponible)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-2 text-[10px] font-black uppercase tracking-wider text-white hover:bg-sky-700 disabled:opacity-50"
            >
                <UploadCloud size={13} /> {trabajando ? 'Procesando…' : 'Hacer ahora'}
            </button>
            <select
                value={modo}
                onChange={e => cambiarModo(e.target.value as ModoLimpieza)}
                className="rounded-xl border border-sky-500/30 bg-white/80 px-2 py-1.5 text-[10px] font-bold text-sky-800 dark:bg-slate-900/60 dark:text-sky-200"
                title="Automatizar la limpieza"
            >
                <option value="avisar">Avisar (como ahora)</option>
                <option value="auto">Automático (1 vez al día)</option>
                <option value="off">No avisar</option>
            </select>
            {onIrAjustes && (
                <button type="button" onClick={onIrAjustes} title="Ajustes → Limpieza de PDFs" className="text-sky-700 dark:text-sky-300 hover:opacity-80">
                    <Settings size={15} />
                </button>
            )}
            <button type="button" onClick={() => setCerrado(true)} aria-label="Cerrar" className="text-sky-600 hover:text-sky-900 dark:hover:text-white">
                <X size={15} />
            </button>
        </div>
    );
};
