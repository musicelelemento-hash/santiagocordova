/**
 * Envío de la factura/comprabante SC por correo — 22-dic-2026.
 *
 * Usa **Resend** con la API key de Ajustes (`systemSettings.resendApiKey`).
 * Adjunta el **RIDE en PDF** (html2pdf → base64) y, si está, el **XML** de la
 * factura. Si no hay API key, devuelve un mensaje claro (no falla en silencio).
 *
 * OJO: para enviar a clientes reales hace falta un dominio **verificado** en
 * Resend (SPF + DKIM en el DNS de santiagocordova.com). Mientras no lo esté,
 * Resend sólo deja enviar al correo dueño de la cuenta (onboarding@resend.dev).
 */
import { sendResendEmail } from './resendEmailService';
import { generateRidePdfBase64 } from './rideService';
import type { RideComprobanteData, RideEmisorData, RideBuyerData } from './rideService';

export interface DatosCorreoFactura {
    to: string;
    nombreReceptor?: string;
    tipo?: string;
    secuencial?: string;
    claveAcceso?: string;
    total?: number;
    fechaEmision?: string;
    /** XML de la factura (se adjunta como .xml si viene) */
    xml?: string;
    /** overrides del emisor/receptor para el RIDE */
    emisor?: RideEmisorData;
    buyer?: RideBuyerData;
    apiKey?: string;
    from?: string;
}

export interface ResultadoCorreoFactura {
    ok: boolean;
    error?: string;
    adjuntos?: string[];
}

/** HTML sencillo y sobrio del correo (paleta SC: oscuro + oro). */
export function htmlFacturaEmail(d: {
    nombreReceptor?: string;
    tipo?: string;
    secuencial?: string;
    tipoLabel?: string;
    claveAcceso?: string;
    total?: number;
    fechaEmision?: string;
    xml?: string;
}): string {
    const tipoLabel = d.tipoLabel
        || (d.tipo === 'factura' ? 'Factura' : d.tipo === 'retencion' ? 'Comprobante de Retención' : d.tipo === 'nota_credito' ? 'Nota de Crédito' : d.tipo === 'nota_debito' ? 'Nota de Débito' : d.tipo === 'guia' ? 'Guía de Remisión' : 'Comprobante');
    const total = typeof d.total === 'number' ? `$${d.total.toFixed(2)}` : '—';
    return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><title>${tipoLabel}</title></head>
<body style="margin:0;background:#020617;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#e2e8f0">
  <div style="max-width:560px;margin:24px auto;background:#051424;border:1px solid #8a7446;border-radius:20px;overflow:hidden">
    <div style="padding:28px 28px 12px;text-align:center">
      <div style="color:#C9A96E;font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase">SC TRIBUTARIO</div>
      <h1 style="margin:10px 0 0;font-size:22px;color:#fff">${tipoLabel} electrónica</h1>
      <p style="margin:8px 0 0;font-size:13px;color:#94a3b8">Estimado(a) ${d.nombreReceptor || 'cliente'}, adjuntamos su comprobante.</p>
    </div>
    <div style="padding:12px 28px 22px">
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <tr><td style="padding:6px 0;color:#94a3b8">Secuencial</td><td style="text-align:right;font-family:monospace;color:#fff">${d.secuencial || '—'}</td></tr>
        <tr><td style="padding:6px 0;color:#94a3b8">Fecha</td><td style="text-align:right;color:#fff">${d.fechaEmision || '—'}</td></tr>
        ${d.claveAcceso ? `<tr><td style="padding:6px 0;color:#94a3b8">Clave de acceso</td><td style="text-align:right;font-family:monospace;font-size:10px;color:#C9A96E;word-break:break-all">${d.claveAcceso}</td></tr>` : ''}
        <tr><td style="padding:10px 0 0;color:#fff;font-weight:700;border-top:1px solid rgba(255,255,255,.1)">Total</td><td style="padding:10px 0 0;text-align:right;color:#00A896;font-weight:800;font-size:18px;font-family:monospace">${total}</td></tr>
      </table>
      <p style="margin:18px 0 0;font-size:12px;color:#94a3b8">Adjunto: RIDE en PDF${d.xml ? ' y XML' : ''}. Revíselo y consérvelo.</p>
      <p style="margin:14px 0 0;font-size:11px;color:#64748b;text-align:center">SC TRIBUTARIO · Pasaje, El Oro, Ecuador · santiagocordova.com</p>
    </div>
  </div>
</body></html>`;
}

/**
 * Envía la factura por correo con Resend + RIDE en PDF adjunto (+ XML si viene).
 */
export async function enviarFacturaPorCorreo(d: DatosCorreoFactura): Promise<ResultadoCorreoFactura> {
    if (!d.to || !d.to.includes('@')) return { ok: false, error: 'El destinatario no tiene correo válido.' };
    if (!d.apiKey || !d.apiKey.trim()) {
        return { ok: false, error: 'Falta la API key de Resend. Configúrala en Ajustes → Canales de envío (Resend).' };
    }
    if (!d.emisor || !d.buyer) {
        return { ok: false, error: 'Faltan datos del emisor o del receptor para armar el RIDE.' };
    }

    const adjuntos: Array<{ filename: string; content: string }> = [];
    const nombres: string[] = [];

    // 1) RIDE en PDF (base64)
    try {
        const comp: RideComprobanteData = {
            id: 'mail',
            tipo: d.tipo || 'factura',
            secuencial: d.secuencial || '',
            claveAcceso: d.claveAcceso || '',
            numeroAutorizacion: d.claveAcceso,
            rucReceptor: d.buyer.identificacion,
            nombreReceptor: d.buyer.razonSocial || d.nombreReceptor || '',
            fechaEmision: d.fechaEmision,
            total: d.total ?? 0,
            xml: d.xml,
            ambiente: d.emisor.ambiente,
        };
        const pdf = await generateRidePdfBase64(comp, d.emisor, d.buyer);
        if (pdf.base64) {
            adjuntos.push({ filename: pdf.filename, content: pdf.base64 });
            nombres.push(pdf.filename);
        }
    } catch (e) {
        // si falla el PDF seguimos con el correo (sin adjunto) y avisamos
        console.warn('[enviarFacturaPorCorreo] no se pudo generar el RIDE:', (e as Error)?.message);
    }

    // 2) XML (si viene)
    if (d.xml && d.xml.trim().length > 10) {
        try {
            const b64 = utf8Base64(d.xml);
            const nombreXml = `comprobante_${d.secuencial || 'sc'}.xml`;
            adjuntos.push({ filename: nombreXml, content: b64 });
            nombres.push(nombreXml);
        } catch { /* sin XML */ }
    }

    const res = await sendResendEmail({
        to: d.to,
        subject: `${d.tipo === 'factura' ? 'Factura' : 'Comprobante'} electrónica ${d.secuencial || ''}`.trim(),
        html: htmlFacturaEmail(d),
        apiKey: d.apiKey,
        from: d.from || undefined,
        attachments: adjuntos.length > 0 ? adjuntos : undefined,
    });
    if (!res.success) return { ok: false, error: res.error || 'No se pudo enviar el correo.', adjuntos: nombres };
    return { ok: true, adjuntos: nombres };
}

/** base64 de un texto UTF-8 (para el XML), sin data:. */
function utf8Base64(texto: string): string {
    const bytes = new TextEncoder().encode(texto);
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin);
}
