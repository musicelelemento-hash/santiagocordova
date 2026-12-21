import React, { useEffect, useMemo, useState } from 'react';
import {
    HandCoins, Plus, Search, Trash2, CheckCircle2, Clock, AlertTriangle,
    UserRound, CalendarDays, Phone, Mail, FileText, X, Save, History,
} from 'lucide-react';
import { useToast } from '../context/ToastContext';
import {
    listarBeneficiarios, guardarBeneficiario, borrarBeneficiario,
    registrarTramite, diasParaTramite, sumarMeses, type BeneficiarioDevolucion,
    type TipoBeneficiario,
} from '../services/devolucionesIva';

/**
 * Menú «Devolución de IVA» (tercera edad y personas con discapacidad) — 19-dic-2026.
 *
 * Los beneficiarios llegan cada 3–6 meses a hacer el trámite. Se registran
 * con cédula/RUC (NO se pide la clave del SRI) y se controla: último trámite,
 * próximo trámite (+6 meses), estado, monto y comprobantes/facturas de compra.
 * Datos oficiales: devolución automática en establecimientos autorizados; tope
 * mensual adulto mayor USD 144,60 (2026); discapacidad según %.
 */
const DevolucionesIvaScreen: React.FC<{ navigate?: (s: any, o?: any) => void }> = ({ navigate }) => {
    const { toast } = useToast();
    const [lista, setLista] = useState<BeneficiarioDevolucion[]>([]);
    const [cargando, setCargando] = useState(true);
    const [q, setQ] = useState('');
    const [editando, setEditando] = useState<BeneficiarioDevolucion | null>(null);
    const [tramiteDe, setTramiteDe] = useState<BeneficiarioDevolucion | null>(null);
    const [fechaTramite, setFechaTramite] = useState('');
    const [montoTramite, setMontoTramite] = useState('');
    const [notaTramite, setNotaTramite] = useState('');
    /** 21-dic-2026 · comprobantes (fotos/PDF de compras) que se adjuntan al trámite. */
    const [comprobantesNuevos, setComprobantesNuevos] = useState<Array<{ nombre: string; tipo: string; base64: string }>>([]);

    const cargar = async () => {
        setCargando(true);
        try { setLista(await listarBeneficiarios()); } finally { setCargando(false); }
    };
    useEffect(() => { cargar(); }, []);

    const filtrados = useMemo(() => {
        const s = q.toLowerCase().trim();
        if (!s) return lista;
        return lista.filter(b =>
            b.nombre.toLowerCase().includes(s) || b.documento.includes(s) || (b.telefono || '').includes(s)
        );
    }, [lista, q]);

    const proximos = useMemo(() =>
        lista.filter(b => b.estado === 'activo').map(b => ({ b, dias: diasParaTramite(b.proximo_tramite) }))
            .filter(x => x.dias !== null && x.dias <= 30)
            .sort((a, b) => (a.dias! - b.dias!)), [lista]);

    const guardar = async () => {
        if (!editando) return;
        const doc = editando.documento.trim().replace(/\D/g, '');
        if (doc.length < 10) { toast.error('Ingresa cédula (10) o RUC (13).'); return; }
        if (!editando.nombre.trim()) { toast.error('Ingresa el nombre.'); return; }
        const res = await guardarBeneficiario({ ...editando, documento: doc });
        toast.success(res.enNube ? 'Guardado en la nube.' : 'Guardado localmente; se subirá al reconectar.');
        setEditando(null);
        cargar();
    };

    const confirmarTramite = async () => {
        if (!tramiteDe) return;
        if (!fechaTramite) { toast.error('Elige la fecha del trámite.'); return; }
        const base = registrarTramite(tramiteDe, fechaTramite, montoTramite ? Number(montoTramite) : undefined, notaTramite || undefined, 6);
        const actualizado: BeneficiarioDevolucion = {
            ...base,
            // 21-dic: adjuntar comprobantes al trámite
            comprobantes: [
                ...(tramiteDe.comprobantes || []),
                ...comprobantesNuevos.map(c => ({
                    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
                    nombre: c.nombre,
                    contenido: c.base64,
                    subidoEl: new Date().toISOString(),
                })),
            ],
        };
        await guardarBeneficiario(actualizado);
        toast.success(`Trámite registrado. Próximo recordatorio: ${actualizado.proximo_tramite}`);
        setTramiteDe(null); setFechaTramite(''); setMontoTramite(''); setNotaTramite(''); setComprobantesNuevos([]);
        cargar();
    };

    const quitar = async (b: BeneficiarioDevolucion) => {
        if (!b.id) return;
        if (!window.confirm(`¿Eliminar a ${b.nombre}?`)) return;
        await borrarBeneficiario(b.id);
        toast.success('Eliminado.');
        cargar();
    };

    const badge = (b: BeneficiarioDevolucion) => {
        const d = diasParaTramite(b.proximo_tramite);
        if (b.estado_tramite === 'completado' && (d === null || d > 30)) return { t: 'Al día', c: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border-emerald-500/30' };
        if (d !== null && d < 0) return { t: `Vencido ${Math.abs(d)}d`, c: 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/30' };
        if (d !== null && d <= 30) return { t: d === 0 ? 'Hoy' : `En ${d}d`, c: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30' };
        return { t: 'Pendiente', c: 'bg-sky-500/15 text-sky-600 dark:text-sky-300 border-sky-500/30' };
    };

    const campo = 'w-full rounded-xl border border-foreground/15 bg-surface-lowest px-3 py-2 text-xs text-on-surface outline-none focus:border-tertiary/60';
    const etiqueta = 'text-[9px] font-black uppercase tracking-widest text-on-surface-variant';

    return (
        <div className="space-y-5 pb-24 font-sans animate-in fade-in duration-300">
            {/* HERO */}
            <div className="relative overflow-hidden rounded-[2rem] border border-foreground/10 bg-surface-low p-6 shadow-xl dark:bg-surface-low">
                <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                    <div className="flex items-center gap-4">
                        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-500 to-orange-500 text-white shadow-lg">
                            <HandCoins size={26} />
                        </div>
                        <div>
                            <span className="text-[9px] font-bold uppercase tracking-[0.3em] text-amber-600 dark:text-amber-300">Devolución del IVA</span>
                            <h1 className="text-2xl font-black tracking-tight text-on-surface font-display sm:text-3xl">Tercera edad y discapacidad</h1>
                            <p className="mt-1 text-xs text-on-surface-variant">
                                Beneficiarios con su trámite cada 3–6 meses. Se registra con cédula/RUC — <strong>sin pedir la clave del SRI</strong>.
                            </p>
                        </div>
                    </div>
                    <button
                        onClick={() => setEditando({ documento: '', nombre: '', tipo: 'adulto_mayor', estado: 'activo', estado_tramite: 'pendiente', historial: [] })}
                        className="inline-flex items-center gap-2 rounded-2xl bg-gradient-to-r from-amber-500 to-orange-500 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-white shadow-lg transition hover:brightness-110"
                    >
                        <Plus size={16} /> Nuevo beneficiario
                    </button>
                </div>

                <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-2xl border border-foreground/10 bg-surface-lowest px-4 py-3">
                        <span className="block text-[9px] font-bold uppercase tracking-wider text-on-surface-variant">Beneficiarios</span>
                        <span className="text-2xl font-black font-mono text-on-surface">{lista.length}</span>
                    </div>
                    <div className="rounded-2xl border border-amber-500/25 bg-amber-500/10 px-4 py-3">
                        <span className="block text-[9px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">Por tocar (≤30d)</span>
                        <span className="text-2xl font-black font-mono text-amber-700 dark:text-amber-300">{proximos.length}</span>
                    </div>
                    <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3">
                        <span className="block text-[9px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">Adultos mayores</span>
                        <span className="text-2xl font-black font-mono text-emerald-700 dark:text-emerald-300">{lista.filter(b => b.tipo === 'adulto_mayor').length}</span>
                    </div>
                    <div className="rounded-2xl border border-sky-500/25 bg-sky-500/10 px-4 py-3">
                        <span className="block text-[9px] font-bold uppercase tracking-wider text-sky-700 dark:text-sky-300">Discapacidad</span>
                        <span className="text-2xl font-black font-mono text-sky-700 dark:text-sky-300">{lista.filter(b => b.tipo === 'discapacidad').length}</span>
                    </div>
                </div>
            </div>

            {/* Por tocar */}
            {proximos.length > 0 && (
                <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
                    <p className="mb-2 flex items-center gap-2 text-[11px] font-black uppercase tracking-wider text-amber-700 dark:text-amber-300">
                        <AlertTriangle size={14} /> Trámite por tocar
                    </p>
                    <div className="flex flex-wrap gap-2">
                        {proximos.map(({ b, dias }) => (
                            <button key={b.id || b.documento} onClick={() => { setTramiteDe(b); setFechaTramite(new Date().toISOString().slice(0, 10)); }}
                                className="rounded-xl border border-amber-500/30 bg-white/70 px-3 py-1.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100 dark:bg-transparent dark:text-amber-200">
                                {b.nombre} · {dias! < 0 ? `vencido ${Math.abs(dias!)}d` : dias === 0 ? 'hoy' : `en ${dias}d`}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {/* Buscador */}
            <div className="relative max-w-sm">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant" />
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar por nombre, cédula o teléfono…"
                    className="w-full rounded-2xl border border-foreground/10 bg-surface-lowest py-2.5 pl-9 pr-3 text-xs text-on-surface outline-none" />
            </div>

            {cargando ? (
                <div className="py-10 text-center text-xs text-on-surface-variant">Cargando…</div>
            ) : filtrados.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-foreground/15 px-6 py-12 text-center text-xs text-on-surface-variant">
                    {q ? 'Sin resultados.' : 'Aún no hay beneficiarios. Crea el primero con «Nuevo beneficiario».'}
                </div>
            ) : (
                <div className="glass-card-premium overflow-hidden rounded-[2rem]">
                    <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-left">
                            <thead>
                                <tr className="border-b border-foreground/10 bg-surface-lowest text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">
                                    <th className="px-5 py-3">Beneficiario</th>
                                    <th className="px-5 py-3">Tipo</th>
                                    <th className="px-5 py-3">Último</th>
                                    <th className="px-5 py-3">Próximo</th>
                                    <th className="px-5 py-3">Monto</th>
                                    <th className="px-5 py-3">Estado</th>
                                    <th className="px-5 py-3 text-right">Acciones</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-foreground/5 text-xs">
                                {filtrados.map(b => {
                                    const bd = badge(b);
                                    return (
                                        <tr key={b.id || b.documento} className="hover:bg-foreground/5">
                                            <td className="px-5 py-3">
                                                <span className="block font-bold uppercase tracking-tight text-on-surface font-display">{b.nombre}</span>
                                                <span className="block font-mono text-[10px] text-on-surface-variant">{b.documento}</span>
                                                <span className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-on-surface-variant">
                                                    {b.telefono && <span className="inline-flex items-center gap-1"><Phone size={10} />{b.telefono}</span>}
                                                    {b.email && <span className="inline-flex items-center gap-1"><Mail size={10} />{b.email}</span>}
                                                </span>
                                            </td>
                                            <td className="px-5 py-3">
                                                <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase ${b.tipo === 'adulto_mayor' ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300' : 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300'}`}>
                                                    {b.tipo === 'adulto_mayor' ? 'Adulto mayor' : `Discapacidad ${b.porcentaje_discapacidad ? b.porcentaje_discapacidad + '%' : ''}`}
                                                </span>
                                            </td>
                                            <td className="px-5 py-3 text-[11px] text-on-surface-variant">{b.ultimo_tramite || '—'}</td>
                                            <td className="px-5 py-3 text-[11px] font-bold text-on-surface">{b.proximo_tramite || '—'}</td>
                                            <td className="px-5 py-3 font-mono text-on-surface">{b.monto_ultimo != null ? `$${b.monto_ultimo.toFixed(2)}` : '—'}</td>
                                            <td className="px-5 py-3">
                                                <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase ${bd.c}`}>
                                                    <Clock size={9} /> {bd.t}
                                                </span>
                                            </td>
                                            <td className="px-5 py-3 text-right">
                                                <button onClick={() => { setTramiteDe(b); setFechaTramite(new Date().toISOString().slice(0, 10)); }} title="Registrar trámite"
                                                    className="mr-1 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                                                    <CheckCircle2 size={12} className="inline" /> Trámite
                                                </button>
                                                <button onClick={() => setEditando({ ...b })} title="Editar" className="mr-1 rounded-xl border border-foreground/10 px-2.5 py-1.5 text-[10px] font-bold text-on-surface-variant">Editar</button>
                                                <button onClick={() => quitar(b)} title="Eliminar" className="rounded-xl border border-rose-500/20 bg-rose-500/10 px-2 py-1.5 text-rose-500"><Trash2 size={12} /></button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* Modal editar / nuevo */}
            {editando && (
                <div className="fixed inset-0 z-[9999] flex items-start justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-sm">
                    <div className="w-full max-w-lg rounded-3xl border border-foreground/10 bg-surface p-6 text-on-surface shadow-2xl">
                        <div className="flex items-start justify-between">
                            <h3 className="text-sm font-black uppercase tracking-widest text-amber-600 dark:text-amber-300">{editando.id ? 'Editar beneficiario' : 'Nuevo beneficiario'}</h3>
                            <button onClick={() => setEditando(null)} className="text-on-surface-variant hover:text-foreground"><X size={16} /></button>
                        </div>
                        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div className="sm:col-span-2">
                                <span className={etiqueta}>Cédula o RUC</span>
                                <input value={editando.documento} onChange={e => setEditando({ ...editando, documento: e.target.value })} placeholder="0701234567 o 0701234567001" className={`${campo} mt-1 font-mono`} />
                            </div>
                            <div className="sm:col-span-2">
                                <span className={etiqueta}>Nombre completo</span>
                                <input value={editando.nombre} onChange={e => setEditando({ ...editando, nombre: e.target.value })} placeholder="Nombre del beneficiario" className={`${campo} mt-1`} />
                            </div>
                            <div>
                                <span className={etiqueta}>Tipo</span>
                                <select value={editando.tipo} onChange={e => setEditando({ ...editando, tipo: e.target.value as TipoBeneficiario })} className={`${campo} mt-1`}>
                                    <option value="adulto_mayor">Adulto mayor</option>
                                    <option value="discapacidad">Persona con discapacidad</option>
                                </select>
                            </div>
                            {editando.tipo === 'discapacidad' && (
                                <div>
                                    <span className={etiqueta}>% discapacidad</span>
                                    <input type="number" min={1} max={100} value={editando.porcentaje_discapacidad ?? ''} onChange={e => setEditando({ ...editando, porcentaje_discapacidad: e.target.value ? Number(e.target.value) : undefined })} className={`${campo} mt-1`} />
                                </div>
                            )}
                            <div>
                                <span className={etiqueta}>Teléfono</span>
                                <input value={editando.telefono || ''} onChange={e => setEditando({ ...editando, telefono: e.target.value })} className={`${campo} mt-1`} />
                            </div>
                            <div>
                                <span className={etiqueta}>Email</span>
                                <input value={editando.email || ''} onChange={e => setEditando({ ...editando, email: e.target.value })} className={`${campo} mt-1`} />
                            </div>
                            <div>
                                <span className={etiqueta}>Último trámite</span>
                                <input type="date" value={editando.ultimo_tramite || ''} onChange={e => setEditando({ ...editando, ultimo_tramite: e.target.value || null, proximo_tramite: sumarMeses(e.target.value || null, 6) })} className={`${campo} mt-1`} />
                            </div>
                            <div>
                                <span className={etiqueta}>Próximo trámite</span>
                                <input type="date" value={editando.proximo_tramite || ''} onChange={e => setEditando({ ...editando, proximo_tramite: e.target.value || null })} className={`${campo} mt-1`} />
                            </div>
                            <div className="sm:col-span-2">
                                <span className={etiqueta}>Notas</span>
                                <textarea value={editando.notas || ''} onChange={e => setEditando({ ...editando, notas: e.target.value })} rows={2} className={`${campo} mt-1 resize-none`} />
                            </div>
                        </div>
                        <div className="mt-4 flex justify-end gap-2">
                            <button onClick={() => setEditando(null)} className="rounded-xl border border-foreground/10 px-4 py-2 text-[11px] font-bold text-on-surface-variant">Cancelar</button>
                            <button onClick={guardar} className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-[11px] font-black uppercase tracking-wider text-white">
                                <Save size={13} /> Guardar
                            </button>
                        </div>
                        {editando.historial && editando.historial.length > 0 && (
                            <div className="mt-4 rounded-2xl border border-foreground/10 p-3">
                                <span className={etiqueta}><History size={10} className="mr-1 inline" />Historial</span>
                                <ul className="mt-1.5 space-y-1">
                                    {[...editando.historial].reverse().map((ev, i) => (
                                        <li key={i} className="text-[10.5px] text-on-surface-variant">
                                            <span className="font-mono text-on-surface">{new Date(ev.cuando).toLocaleDateString('es-EC')}</span>
                                            {' · '}<span className="font-bold capitalize text-on-surface">{ev.tipo}</span>{ev.nota ? ` · ${ev.nota}` : ''}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Modal registrar trámite */}
            {tramiteDe && (
                <div className="fixed inset-0 z-[9999] flex items-start justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-sm">
                    <div className="w-full max-w-md rounded-3xl border border-foreground/10 bg-surface p-6 text-on-surface shadow-2xl">
                        <div className="flex items-start justify-between">
                            <h3 className="text-sm font-black uppercase tracking-widest text-emerald-600 dark:text-emerald-300">Registrar trámite</h3>
                            <button onClick={() => setTramiteDe(null)} className="text-on-surface-variant hover:text-foreground"><X size={16} /></button>
                        </div>
                        <p className="mt-1 text-xs font-bold text-on-surface">{tramiteDe.nombre}</p>
                        <p className="font-mono text-[10px] text-on-surface-variant">{tramiteDe.documento}</p>
                        <div className="mt-3 space-y-3">
                            <div>
                                <span className={etiqueta}>Fecha del trámite</span>
                                <input type="date" value={fechaTramite} onChange={e => setFechaTramite(e.target.value)} className={`${campo} mt-1`} />
                            </div>
                            <div>
                                <span className={etiqueta}>Monto devuelto (opcional)</span>
                                <input type="number" step="0.01" value={montoTramite} onChange={e => setMontoTramite(e.target.value)} className={`${campo} mt-1`} />
                            </div>
                            <div>
                                <span className={etiqueta}>Nota (opcional)</span>
                                <input value={notaTramite} onChange={e => setNotaTramite(e.target.value)} className={`${campo} mt-1`} />
                            </div>
                            {/* 21-dic-2026 · comprobantes (fotos/PDF de compras del beneficiario) */}
                            <div>
                                <span className={etiqueta}>Comprobantes / facturas de compra (opcional)</span>
                                <input
                                    type="file" accept="image/*,application/pdf" multiple
                                    onChange={async (e) => {
                                        const files = Array.from(e.target.files || []);
                                        const nuevos: Array<{ nombre: string; tipo: string; base64: string }> = [];
                                        for (const f of files) {
                                            const b64 = await new Promise<string>((resolve) => {
                                                const r = new FileReader();
                                                r.onload = () => resolve(String(r.result || '').split(',').pop() || '');
                                                r.readAsDataURL(f);
                                            });
                                            nuevos.push({ nombre: f.name, tipo: f.type, base64: b64 });
                                        }
                                        setComprobantesNuevos(prev => [...prev, ...nuevos]);
                                        e.target.value = '';
                                    }}
                                    className="mt-1 block w-full text-[11px] text-on-surface-variant file:mr-2 file:rounded-lg file:border-0 file:bg-amber-500/20 file:px-2 file:py-1 file:text-[10px] file:font-bold file:text-amber-700 dark:file:text-amber-300"
                                />
                                {comprobantesNuevos.length > 0 && (
                                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                                        {comprobantesNuevos.map((c, i) => (
                                            <span key={i} className="inline-flex items-center gap-1 rounded-full border border-foreground/15 px-2 py-0.5 text-[9.5px] text-on-surface-variant">
                                                <FileText size={10} /> {c.nombre}
                                                <button onClick={() => setComprobantesNuevos(prev => prev.filter((_, j) => j !== i))} className="text-rose-500"><X size={10} /></button>
                                            </span>
                                        ))}
                                    </div>
                                )}
                                {tramiteDe.comprobantes && tramiteDe.comprobantes.length > 0 && (
                                    <p className="mt-1 text-[10px] text-on-surface-variant">Ya tiene {tramiteDe.comprobantes.length} comprobante(s) guardado(s).</p>
                                )}
                            </div>
                        </div>
                        <div className="mt-4 flex justify-end gap-2">
                            <button onClick={() => setTramiteDe(null)} className="rounded-xl border border-foreground/10 px-4 py-2 text-[11px] font-bold text-on-surface-variant">Cancelar</button>
                            <button onClick={confirmarTramite} className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-[11px] font-black uppercase tracking-wider text-white">
                                <CheckCircle2 size={13} /> Guardar trámite
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default DevolucionesIvaScreen;
