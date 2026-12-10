/**
 * Backend de Facturación (Laravel/Render) — configuración centralizada.
 * El token se obtiene de localStorage, variable de entorno VITE_FACTURACION_API_TOKEN o token por defecto del servidor.
 */
export const DEFAULT_FACTURACION_API_TOKEN = '0HXtqJOyU1JFsIIaF6kOls3uPKbXe3ir';

/**
 * RUC del proveedor de facturación electrónica (obligatorio por la Resolución
 * SRI NAC-DGERCGC26-00000027 dentro de <infoAdicional>).
 * Es el RUC de Santiago Córdova / SC Tributario.
 */
export const RUC_PROVEEDOR_FACTURACION = '0705787745001';
export const ETIQUETA_RUC_PROVEEDOR = 'RUC Proveedor Facturación Electrónica';

/**
 * El backend de Render todavía no agrega el campo «RUC Proveedor» en el XML
 * (la versión desplegada ignora infoAdicional). Lo insertamos antes de firmar,
 * así la firma XAdES cubre el campo y el RIDE lo muestra.
 */
export const inyectarRucProveedorEnXml = (
  xml: string,
  ruc: string = RUC_PROVEEDOR_FACTURACION,
): string => {
  if (!xml || !xml.includes('<')) return xml;
  const valor = String(ruc || RUC_PROVEEDOR_FACTURACION).trim() || RUC_PROVEEDOR_FACTURACION;
  if (/nombre="[^"]*RUC Proveedor/i.test(xml)) return xml;
  const campo = `    <campoAdicional nombre="${ETIQUETA_RUC_PROVEEDOR}">${valor}</campoAdicional>\n`;
  if (/<\/infoAdicional>/.test(xml)) {
    return xml.replace(/<\/infoAdicional>/, `${campo}  </infoAdicional>`);
  }
  return xml.replace(
    /(<\/(?:factura|comprobanteRetencion|notaCredito|notaDebito|guiaRemision|liquidacionCompra)>)/,
    `  <infoAdicional>\n${campo}  </infoAdicional>\n$1`,
  );
};

export const isValidApiToken = (token: any): boolean => {
  if (!token || typeof token !== 'string') return false;
  const cleaned = token.trim();
  // 'Santiago2026' es la contraseña de administrador, NO el secreto del facturador en Render
  if (cleaned === 'Santiago2026') return false;
  return cleaned.length >= 10 && cleaned !== 'undefined' && cleaned !== 'null' && cleaned !== '[object Object]';
};

export const getFacturacionApiToken = (): string => {
  if (typeof window !== 'undefined') {
    const localToken = localStorage.getItem('sc_facturacion_api_token');
    if (isValidApiToken(localToken)) return (localToken as string).trim();
  }
  const envToken = import.meta.env?.VITE_FACTURACION_API_TOKEN as string;
  if (isValidApiToken(envToken)) return envToken.trim();
  return DEFAULT_FACTURACION_API_TOKEN;
};

export const setFacturacionApiToken = (token: string): void => {
  if (typeof window !== 'undefined') {
    const valid = isValidApiToken(token) ? token.trim() : DEFAULT_FACTURACION_API_TOKEN;
    localStorage.setItem('sc_facturacion_api_token', valid);
  }
};

export const FACTURACION_API_TOKEN: string = getFacturacionApiToken();

export const facturacionAuthHeaders = (): Record<string, string> => {
  const token = getFacturacionApiToken();
  return { 'Authorization': token || DEFAULT_FACTURACION_API_TOKEN };
};
