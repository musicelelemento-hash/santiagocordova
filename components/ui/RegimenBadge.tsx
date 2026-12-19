import React from 'react';
import { regimenDelCliente, type RegimenInfo } from '../../utils/regimenes';

/**
 * Etiqueta visual del régimen tributario (19-dic-2026).
 * Consistente en todas las pantallas: «Popular», «Emprendedor», «General».
 * `compacto` muestra la versión corta; sin él, la larga («RIMPE Negocio Popular»).
 */
export const RegimenBadge: React.FC<{
    client?: { regime?: unknown } | string | null;
    compacto?: boolean;
    className?: string;
    title?: string;
}> = ({ client, compacto = true, className = '', title }) => {
    const info: RegimenInfo = typeof client === 'string' || !client
        ? regimenDelCliente({ regime: client })
        : regimenDelCliente(client);
    const texto = compacto ? info.corta : info.larga;
    return (
        <span
            title={title || info.descripcion}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider ${info.chip} ${className}`}
        >
            {texto}
        </span>
    );
};
