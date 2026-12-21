import React, { useEffect, useMemo, useState } from 'react';
import { Users, Plus, Trash2, CheckCircle2, Phone, Save, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { useToast } from '../../context/ToastContext';
import {
    listarGrupos, guardarGrupo, borrarGrupo, sugerirGruposPorTelefono,
    marcarPagoDeGrupo, grupoDeCliente, type GrupoPago,
} from '../../services/gruposPago';
import { v4 as uuidv4 } from 'uuid';

/**
 * Grupos de pago (parejas / familias) — 20-dic-2026.
 * Una persona paga por varias cuentas (Encalada $15 → 3 cuentas; Walter y Rita
 * $10 → 2). Se sugiere por teléfono compartido; se confirma a mano.
 * «Marcar pagado» pone is_paid=true (con estadoAlCobrar) en el período de cada
 * miembro, en un clic — cobrar no es declarar.
 */
export const GruposPagoPanel: React.FC = () => {
    const { clients, updateClient } = useAppStore();
    const { toast } = useToast();
    const [grupos, setGrupos] = useState<GrupoPago[]>([]);
    const [abierto, setAbierto] = useState(false);
    const [nuevo, setNuevo] = useState<GrupoPago | null>(null);

    const cargar = async () => setGrupos(await listarGrupos());
    useEffect(() => { cargar(); }, []);

    const sugeridos = useMemo(() => {
        const s = sugerirGruposPorTelefono(clients);
        const ya = new Set(grupos.flatMap(g => g.miembros));
        return s.filter(x => !x.miembros.some(r => ya.has(r)));
    }, [clients, grupos]);

    const periodoActual = new Date();
    const periodo = `${periodoActual.getFullYear()}-${String(periodoActual.getMonth() + 1).padStart(2, '0')}`;

    const marcarPagado = async (g: GrupoPago) => {
        const res = marcarPagoDeGrupo(clients, g, periodo);
        let n = 0;
        for (const c of res) {
            const original = clients.find(x => x.id === c.id);
            if (original && original.declarations !== c.declarations) {
                await updateClient(c.id, { declarations: c.declarations });
                n++;
            }
        }
        toast.success(`Pagado el período ${periodo} para ${n} miembro(s) de ${g.nombre}.`);
    };

    const guardar = async () => {
        if (!nuevo) return;
        if (!nuevo.nombre.trim() || nuevo.miembros.length === 0) { toast.error('Pon nombre y al menos un miembro.'); return; }
        await guardarGrupo(nuevo);
        setNuevo(null);
        cargar();
        toast.success('Grupo guardado.');
    };

    const quitar = async (g: GrupoPago) => {
        if (!window.confirm(`¿Eliminar «${g.nombre}»?`)) return;
        await borrarGrupo(g.id);
        cargar();
    };

    const nombreDe = (ruc: string) => clients.find(c => c.ruc === ruc)?.name || ruc;

    return (
        <div className="rounded-3xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#051424]/80 p-4 sm:p-5">
            <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-500/15 text-violet-600 dark:text-violet-300"><Users size={16} /></span>
                    <div>
                        <h3 className="text-[11px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">Grupos de pago</h3>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">Una persona paga por varias cuentas (parejas / familias).</p>
                    </div>
                </div>
                <button onClick={() => { setAbierto(v => !v); }} className="rounded-xl border border-slate-200 dark:border-white/10 px-3 py-1.5 text-[10px] font-bold uppercase text-slate-600 dark:text-slate-300">
                    {abierto ? 'Ocultar' : `Ver (${grupos.length + sugeridos.length})`}
                </button>
            </div>

            {abierto && (
                <div className="mt-3 space-y-3">
                    {grupos.map(g => (
                        <div key={g.id} className="rounded-2xl border border-slate-200 dark:border-white/10 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <p className="text-xs font-bold text-slate-900 dark:text-white">{g.nombre}</p>
                                    <p className="text-[10px] text-slate-500 dark:text-slate-400">
                                        {g.miembros.map(nombreDe).join(' · ')} {g.telefono ? `· ☎ ${g.telefono}` : ''}
                                        {g.montoMensual ? ` · $${g.montoMensual}` : ''}
                                    </p>
                                </div>
                                <div className="flex items-center gap-1.5">
                                    <button onClick={() => marcarPagado(g)} className="inline-flex items-center gap-1 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300" title={`Marcar pagado ${periodo} a todos los miembros`}>
                                        <CheckCircle2 size={12} /> Pagado {periodo}
                                    </button>
                                    <button onClick={() => setNuevo({ ...g })} className="rounded-xl border border-slate-200 dark:border-white/10 px-2.5 py-1.5 text-[10px] font-bold text-slate-600 dark:text-slate-300">Editar</button>
                                    <button onClick={() => quitar(g)} className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-1.5 text-rose-500"><Trash2 size={12} /></button>
                                </div>
                            </div>
                        </div>
                    ))}

                    {sugeridos.map(s => (
                        <div key={s.telefono} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-dashed border-violet-400/40 p-3">
                            <p className="text-[11px] text-slate-600 dark:text-slate-300">
                                <Phone size={11} className="inline mr-1" /> {s.telefono} → {s.nombres.join(' · ')}
                            </p>
                            <button
                                onClick={() => setNuevo({ id: uuidv4(), nombre: `Grupo ${s.nombres[0].split(' ')[0]}`, telefono: s.telefono, miembros: s.miembros, activo: true })}
                                className="inline-flex items-center gap-1 rounded-xl border border-violet-500/30 bg-violet-500/10 px-2.5 py-1.5 text-[10px] font-bold text-violet-700 dark:text-violet-300"
                            >
                                <Plus size={12} /> Crear grupo
                            </button>
                        </div>
                    ))}

                    {!nuevo && (
                        <button onClick={() => setNuevo({ id: uuidv4(), nombre: '', miembros: [], activo: true })}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-white/10 px-3 py-2 text-[10px] font-bold uppercase text-slate-600 dark:text-slate-300">
                            <Plus size={12} /> Nuevo grupo manual
                        </button>
                    )}
                </div>
            )}

            {nuevo && (
                <div className="fixed inset-0 z-[9999] flex items-start justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-sm">
                    <div className="w-full max-w-md rounded-3xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#0b1c2e] p-5">
                        <div className="flex items-center justify-between">
                            <h3 className="text-sm font-black uppercase tracking-widest text-violet-600 dark:text-violet-300">Grupo de pago</h3>
                            <button onClick={() => setNuevo(null)} className="text-slate-400"><X size={16} /></button>
                        </div>
                        <div className="mt-3 space-y-3">
                            <div>
                                <span className="text-[9px] font-black uppercase tracking-widest text-slate-500">Nombre</span>
                                <input value={nuevo.nombre} onChange={e => setNuevo({ ...nuevo, nombre: e.target.value })} placeholder="Familia Encalada" className="mt-1 w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/5 px-3 py-2 text-xs" />
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                                <div>
                                    <span className="text-[9px] font-black uppercase tracking-widest text-slate-500">Teléfono</span>
                                    <input value={nuevo.telefono || ''} onChange={e => setNuevo({ ...nuevo, telefono: e.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/5 px-3 py-2 text-xs font-mono" />
                                </div>
                                <div>
                                    <span className="text-[9px] font-black uppercase tracking-widest text-slate-500">Monto mensual</span>
                                    <input type="number" value={nuevo.montoMensual ?? ''} onChange={e => setNuevo({ ...nuevo, montoMensual: e.target.value ? Number(e.target.value) : undefined })} className="mt-1 w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/5 px-3 py-2 text-xs font-mono" />
                                </div>
                            </div>
                            <div>
                                <span className="text-[9px] font-black uppercase tracking-widest text-slate-500">Miembros ({nuevo.miembros.length})</span>
                                <div className="mt-1 max-h-48 overflow-y-auto rounded-xl border border-slate-200 dark:border-white/10 p-1.5">
                                    {clients.filter(c => !c.isDeleted && c.isActive).map(c => {
                                        const marcado = nuevo.miembros.includes(c.ruc);
                                        return (
                                            <label key={c.id} className="flex items-center gap-2 rounded-lg px-2 py-1 text-[11px] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5 cursor-pointer">
                                                <input type="checkbox" checked={marcado} onChange={() => setNuevo({ ...nuevo, miembros: marcado ? nuevo.miembros.filter(r => r !== c.ruc) : [...nuevo.miembros, c.ruc] })}
                                                    className="h-3.5 w-3.5 accent-violet-500" />
                                                {c.name} <span className="font-mono text-[10px] text-slate-500">{c.ruc}</span>
                                            </label>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>
                        <div className="mt-4 flex justify-end gap-2">
                            <button onClick={() => setNuevo(null)} className="rounded-xl border border-slate-200 dark:border-white/10 px-4 py-2 text-[11px] font-bold text-slate-600 dark:text-slate-300">Cancelar</button>
                            <button onClick={guardar} className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 text-[11px] font-black uppercase tracking-wider text-white">
                                <Save size={13} /> Guardar
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
