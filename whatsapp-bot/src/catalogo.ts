export interface ServicioCatalogo {
  nombre: string;
  precio: string;
  detalle: string;
  requisitos: string;
}

export const DATOS_ESTUDIO = {
  nombreComercial: 'Soluciones Contables Pro — Santiago Córdova',
  horario: 'Lunes a viernes de 08:30 a 17:30 (Ecuador)',
  ubicacion: 'Ecuador (atención presencial y 100% en línea a todo el país)',
  notaPersonal:
    'Los precios base pueden ajustarse según volumen de facturas o movimientos; si el cliente pide cotización exacta para su caso, solicitar su número de RUC o régimen.',
};

/**
 * Catálogo oficial de servicios y precios referenciales.
 * Edita aquí los valores cuando actualices tus tarifas.
 */
export const CATALOGO_SERVICIOS: ServicioCatalogo[] = [
  {
    nombre: 'Declaración de IVA Mensual (Personas Naturales / RIMPE)',
    precio: 'Desde $10 a $20/mes (según volumen de facturas)',
    detalle: 'Cálculo, clasificación de compras, presentación en el SRI y envío del comprobante PDF.',
    requisitos: 'RUC, clave del SRI vigente y facturas/retenciones del mes (primeros 5 días del mes siguiente).',
  },
  {
    nombre: 'Declaración de IVA Semestral (RIMPE Emprendedor / General)',
    precio: 'Desde $20 a $35 por semestre',
    detalle: 'Consolidación semestral de ventas, compras y retenciones, presentación y comprobante PDF.',
    requisitos: 'RUC y clave del SRI vigente.',
  },
  {
    nombre: 'Impuesto a la Renta Anual (RIMPE Negocio Popular / Emprendedor / General)',
    precio: 'RIMPE Popular desde $15 · Emprendedor/General desde $30',
    detalle: 'Cálculo anual, aplicación de retenciones y gastos personales, presentación Formulario 102.',
    requisitos: 'RUC, clave del SRI, resumen de ingresos/gastos y retenciones del año.',
  },
  {
    nombre: 'Anexo de Gastos Personales y Proyección',
    precio: 'Desde $15 a $25',
    detalle: 'Clasificación de facturas de vivienda, educación, salud, alimentación, vestimenta y turismo.',
    requisitos: 'RUC/cédula, clave del SRI y cargas familiares (si aplica).',
  },
  {
    nombre: 'Firma Electrónica y Facturación Electrónica',
    precio: 'Firma desde $20 (según vigencia) · Configuración facturador consultar',
    detalle: 'Emisión de certificado .p12, configuración en facturador y habilitación en el SRI.',
    requisitos: 'Cédula, papeleta de votación, foto selfie con cédula y correo/teléfono.',
  },
  {
    nombre: 'Apertura / Actualización de RUC y Clave SRI',
    precio: 'Desde $10 a $15',
    detalle: 'Inscripción, cambio de actividad económica, dirección o recuperación de clave.',
    requisitos: 'Cédula, planilla de servicio básico y correo activo.',
  },
];

export function formatearCatalogoParaPrompt(): string {
  const lineas = CATALOGO_SERVICIOS.map(
    (s, i) =>
      `${i + 1}. ${s.nombre}\n   - Precio referencial: ${s.precio}\n   - Incluye: ${s.detalle}\n   - Requisitos: ${s.requisitos}`
  );
  return [
    `Estudio: ${DATOS_ESTUDIO.nombreComercial}`,
    `Horario: ${DATOS_ESTUDIO.horario}`,
    `Cobertura: ${DATOS_ESTUDIO.ubicacion}`,
    '',
    'CATÁLOGO DE SERVICIOS Y PRECIOS:',
    ...lineas,
    '',
    `Nota: ${DATOS_ESTUDIO.notaPersonal}`,
  ].join('\n');
}
