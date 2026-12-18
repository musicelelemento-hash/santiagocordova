import React, { useState } from 'react';
import { X, Save, User, Phone, Mail, FileText, History, BellRing, Printer } from 'lucide-react';
import type { FirmaFicha } from '../../services/firmasFicha';

/**
 * Ficha de una firma (.p12) — 18-dic-2026.
 *
 * Edita y guarda (en la nube: `firmas_ficha`) lo que `clients` no guarda:
 *   · origen de la firma: ¿la compró con nosotros, ya la tenía, otro lado?
 *   · contador que la refirió / con quien se coordina (ej. Raúl Rubio) + tel/email
 *   · contacto del titular
 *   · alertas automáticas de renovación: check WhatsApp + check email
 *   · bitácora de trámites
 *   · botón para abrir el expediente imprimible
 */

export interface FirmaFichaModalProps {
    /** Clave lógica: `ruc:<ruc>` o `bk:<id>`. */
    clave: string;
    nombre: string;
    ruc?: string;
    esClienteNuestro: boolean;
    caducidad?: string;
    ficha?: Partial<FirmaFicha>;
    onGuardar: (parche: Partial<FirmaFicha>, evento?: { tipo: string; nota?: string }) => Promise<void> | void;
    onVerExpediente?: () => void;
    onCerrar: () => void;
}

const ORIGENES: { id: 'nosotros' | 'propia' | 'otro' | 'desconocido'; label: string; detalle: string }[] = [
    { id: 'nosotros', label: 'Comprada con nosotros', detalle: 'Le vendimos la firma nosotros.' },
    { id: 'propia', label: 'Ya la tenía', detalle: 'La compró antes de conocernos.' },
    { id: 'otro', label: 'En otro lado', detalle: 'La compró a otro contador / facturador.' },
    { id: 'desconocido', label: 'No sabemos', detalle: 'Pendiente de averiguar.' },
];

export const FirmaFichaModal: React.FC<FirmaFichaModalProps> = ({
    clave, nombre, ruc, esClienteNuestro, caducidad, ficha, onGuardar, onVerExpediente, onCerrar,
}) => {
    const [origen, setOrigen] = useState(ficha?.origen_firma || 'desconocido');
    const [origenNota, setOrigenNota] = useState(ficha?.origen_nota || '');
    const [contadorNombre, setContadorNombre] = useState(ficha?.contador_nombre || '');
    const [contactoTel, setContactoTel] = useState(ficha?.contacto_tel || '');
    const [contactoEmail, setContactoEmail] = useState(ficha?.contacto_email || '');
    const [alertaWhatsapp, setAlertaWhatsapp] = useState(!!ficha?.alerta_whatsapp);
    const [alertaEmail, setAlertaEmail] = useState(!!ficha?.alerta_email);
    const [alertaDias, setAlertaDias] = useState(ficha?.alerta_dias || 30);
    const [notaBitacora, setNotaBitacora] = useState('');
    const [guardando, setGuardando] = useState(false);

    const bitacora = [...(ficha?.bitacora || [])].reverse();

    const guardar = async (evento?: { tipo: string; nota?: string }) => {
        setGuardando(true);
        try {
            await onGuardar({
                origen_firma: origen,
                origen_nota: origenNota || undefined,
                contador_nombre: contadorNombre || undefined,
                contacto_tel: contactoTel || undefined,
                contacto_email: contactoEmail || undefined,
                alerta_whatsapp: alertaWhatsapp,
                alerta_email: alertaEmail,
                alerta_dias: alertaDias,
            }, evento);
        } finally {
            setGuardando(false);
        }
    };

    const campo = 'w-full rounded-xl border border-foreground/15 bg-surface-lowest px-3 py-2 text-xs text-on-surface outline-none focus:border-tertiary/60 font-sans';
    const etiqueta = 'text-[9px] font-black uppercase tracking-widest text-on-surface-variant';

    return (
        <div className="fixed inset-0 z-[9998] flex items-start justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-sm">
            <div className="w-full max-w-lg rounded-3xl border border-foreground/10 bg-surface p-6 text-on-surface shadow-2xl">
                <div className="flex items-start justify-between gap-2">
                    <div>
                        <h3 className="text-sm font-black uppercase tracking-widest text-tertiary">Ficha de firma</h3>
                        <p className="mt-1 text-sm font-bold text-on-surface">{nombre}</p>
                        <p className="text-[10px] font-mono text-on-surface-variant">{ruc || 'Sin RUC'} · {esClienteNuestro ? 'Cliente nuestro' : 'Externa'}</p>
                    </div>
                    <button type="button" onClick={onCerrar} aria-label="Cerrar" className="rounded-xl border border-foreground/10 p-2 text-on-surface-variant hover:text-foreground">
                        <X size={15} />
                    </button>
                </div>

                {/* Origen de la firma */}
                <div className="mt-4">
                    <span className={etiqueta}>¿De dónde salió la firma?</span>
                    <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {ORIGENES.map(o => (
                            <button
                                key={o.id}
                                type="button"
                                onClick={() => setOrigen(o.id)}
                                className={`rounded-xl border px-3 py-2 text-left transition-all cursor-pointer ${
                                    origen === o.id
                                        ? 'border-tertiary/50 bg-tertiary/10'
                                        : 'border-foreground/10 bg-surface-lowest hover:border-foreground/20'
                                }`}
                            >
                                <span className="block text-[11px] font-bold text-on-surface">{o.label}</span>
                                <span className="block text-[9.5px] text-on-surface-variant">{o.detalle}</span>
                            </button>
                        ))}
                    </div>
                    <input
                        value={origenNota}
                        onChange={e => setOrigenNota(e.target.value)}
                        placeholder="Detalle (ej.: la compró en Uanataca en marzo)"
                        className={`${campo} mt-2`}
                    />
                </div>

                {/* Contador referidor / contacto */}
                <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <span className={etiqueta}><User size={10} className="inline mr-1" />Contador que la refiere</span>
                        <input value={contadorNombre} onChange={e => setContadorNombre(e.target.value)} placeholder="Ej. Raúl Rubio" className={`${campo} mt-1`} />
                    </div>
                    <div>
                        <span className={etiqueta}><Phone size={10} className="inline mr-1" />Teléfono de contacto</span>
                        <input value={contactoTel} onChange={e => setContactoTel(e.target.value)} placeholder="Ej. 0999999999" className={`${campo} mt-1`} />
                    </div>
                    <div className="sm:col-span-2">
                        <span className={etiqueta}><Mail size={10} className="inline mr-1" />Email de contacto</span>
                        <input value={contactoEmail} onChange={e => setContactoEmail(e.target.value)} placeholder="cliente@correo.com" className={`${campo} mt-1`} />
                    </div>
                </div>

                {/* Alertas automáticas de renovación */}
                <div className="mt-4 rounded-2xl border border-foreground/10 bg-surface-lowest p-3">
                    <span className={etiqueta}><BellRing size={10} className="inline mr-1" />Alerta automática de renovación</span>
                    <div className="mt-2 flex flex-wrap items-center gap-3">
                        <label className="inline-flex items-center gap-2 text-[11px] font-bold text-on-surface cursor-pointer">
                            <input type="checkbox" checked={alertaWhatsapp} onChange={e => setAlertaWhatsapp(e.target.checked)} className="h-4 w-4 accent-[#04B17B]" />
                            WhatsApp
                        </label>
                        <label className="inline-flex items-center gap-2 text-[11px] font-bold text-on-surface cursor-pointer">
                            <input type="checkbox" checked={alertaEmail} onChange={e => setAlertaEmail(e.target.checked)} className="h-4 w-4 accent-[#2B6AFF]" />
                            Correo
                        </label>
                        <label className="inline-flex items-center gap-2 text-[10px] text-on-surface-variant">
                            Avisar
                            <select
                                value={alertaDias}
                                onChange={e => setAlertaDias(Number(e.target.value))}
                                className="rounded-lg border border-foreground/15 bg-surface px-2 py-1 text-[10px] font-bold text-on-surface"
                            >
                                <option value={30}>30 días antes</option>
                                <option value={15}>15 días antes</option>
                                <option value={7}>7 días antes</option>
                            </select>
                        </label>
                    </div>
                    <p className="mt-2 text-[9.5px] text-on-surface-variant leading-relaxed">
                        Con los checks activos, la firma entra en la cola automática de avisos (WhatsApp por la cola de notificaciones y correo por Resend). Si no hay contacto cargado, no se envía.
                    </p>
                </div>

                {/* Bitácora */}
                <div className="mt-4 rounded-2xl border border-foreground/10 p-3">
                    <span className={etiqueta}><History size={10} className="inline mr-1" />Bitácora de la firma</span>
                    <div className="mt-2 flex gap-2">
                        <input
                            value={notaBitacora}
                            onChange={e => setNotaBitacora(e.target.value)}
                            placeholder="Agregar nota (ej.: vino, la compró hoy)"
                            className={`${campo} flex-1`}
                        />
                        <button
                            type="button"
                            disabled={!notaBitacora.trim()}
                            onClick={async () => {
                                await guardar({ tipo: 'nota', nota: notaBitacora.trim() });
                                setNotaBitacora('');
                            }}
                            className="rounded-xl bg-tertiary/15 px-3 text-[10px] font-bold uppercase text-tertiary border border-tertiary/30 disabled:opacity-40"
                        >
                            Anotar
                        </button>
                    </div>
                    {bitacora.length === 0 ? (
                        <p className="mt-2 text-[10px] text-on-surface-variant">Sin eventos todavía.</p>
                    ) : (
                        <ul className="mt-2 space-y-1 max-h-40 overflow-y-auto">
                            {bitacora.map((ev, i) => (
                                <li key={i} className="text-[10.5px] text-on-surface-variant">
                                    <span className="font-mono text-on-surface">{new Date(ev.cuando).toLocaleDateString('es-EC')}</span>
                                    {' · '}<span className="font-bold text-on-surface capitalize">{ev.tipo}</span>
                                    {ev.nota ? ` · ${ev.nota}` : ''}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>

                <div className="mt-4 flex items-center justify-between gap-2">
                    {onVerExpediente ? (
                        <button
                            type="button"
                            onClick={onVerExpediente}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-foreground/10 px-3 py-2 text-[10px] font-bold uppercase text-on-surface-variant hover:text-foreground"
                        >
                            <Printer size={13} /> Expediente imprimible
                        </button>
                    ) : <span />}
                    <div className="flex items-center gap-2">
                        <button type="button" onClick={onCerrar} className="rounded-xl border border-foreground/10 px-4 py-2 text-[11px] font-bold text-on-surface-variant hover:text-foreground">
                            Cerrar
                        </button>
                        <button
                            type="button"
                            disabled={guardando}
                            onClick={async () => { await guardar(); onCerrar(); }}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-tertiary px-4 py-2 text-[11px] font-black uppercase tracking-wider text-white shadow-md disabled:opacity-50"
                        >
                            <Save size={13} /> Guardar
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};
