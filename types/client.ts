import type { AnnulmentCharge, AnnulmentPolicy } from './annulment';

export enum DeclarationStatus {
    Pendiente = 'Pendiente',
    Enviada = 'Enviada',
    Pagada = 'Pagada',
    Cancelada = 'Cancelada',
    Vencida = 'Vencida',
}

export enum InternalStatus {
    WaitingSync = 'Esperando Sincronización',
    InValidation = 'En Validación Digital',
    ReadyToDeclare = 'Listo para Declarar',
    Done = 'Completado',
}

export enum TaxRegime {
    General = 'Régimen General',
    RimpeNegocioPopular = 'RIMPE Negocio Popular',
    RimpeEmprendedor = 'RIMPE Emprendedor',
}

export type TaxObligationType = '1021' | 'REBEFICS' | 'ADI' | 'ATS' | 'IVA' | 'RENTA' | 'ICE' | 'PVP' | 'ISD' | 'RET' | 'ANEXO' | 'DEVOLUCION' | 'ANEXO_ICE' | 'ANEXO_PVP' | 'ANEXO_GASTOS' | 'SCVS_EEFF' | 'SCVS_SOCIOS' | 'SCVS_ACTAS';

// ClientCategory removed - all logic now relies on Regime and TaxProfile

export enum RentaCategory {
    Suscripcion = 'Suscripción Renta',
    Interno = 'Interno Renta',
}

export enum NoteCategory {
    Important = 'Importante',
    Note = 'Nota',
    Suggestion = 'Sugerencia',
    Key = 'Clave',
    Other = 'Otro',
}

export interface ClientNote {
    id: string;
    content: string;
    category: NoteCategory;
    createdAt: string;
    createdBy?: string;
}

export interface StoredFile {
    name: string;
    type: string; // 'p12' | 'pdf' | 'other'
    size: number;
    lastModified: number;
    content?: string | null; // Base64 content (legacy)
    url?: string;     // URL for direct cloud storage
    bucketPath?: string; // Supabase Storage path
    metadata?: {
        amount?: number;
        period?: string;
        formType?: string;
        sriId?: string;
        uploadedAt?: string;
        previewText?: string;
        slot?: string;
        ventas15?: number;
        ventas0?: number;
        montoIvaVentas?: number;
        compras15?: number;
        compras5?: number;
        compras0?: number;
        montoIvaCompras?: number;
        retIva?: number;
        retRenta?: number;
        impuestoCausado?: number;
        totalPagar?: number;
        saldoFavor?: number;
        [key: string]: any;
    };
}

export type ReminderType = 'upcoming' | 'due_date' | 'overdue';

export interface Declaration {
    period: string;
    type?: TaxObligationType;
    status: DeclarationStatus;
    internalStatus?: InternalStatus;
    lastSyncTimestamp?: string;
    validationAlerts?: string[];
    updatedAt: string;
    declaredAt?: string;
    declaredTime?: string;
    entryDate?: string;
    is_paid?: boolean;
    paidAt?: string;
    transactionId?: string;
    amount?: number;
    is_advance?: boolean;
    paymentMethod?: string;
    reminders?: Array<{ date: string; channel: 'email' | 'whatsapp', type: ReminderType }>;
    isPriority?: boolean;
    proof_file?: StoredFile;
    isNotifiedWhatsApp?: boolean;
    notifiedWhatsAppAt?: string;
    notificationCount?: number;
    isPrinted?: boolean;
    printedAt?: string;
}

export interface ClientFeeStructure {
    monthly?: number;
    semestral?: number;
    annual?: number;
    iceMonthly?: number;
    iceAnexo?: number;
    anexoPvp?: number;
}

export type IvaFrequency = 'Mensual' | 'Semestral' | 'Ninguno';

export interface FinancialItem {
    clientId: string;
    clientName: string;
    ruc: string;
    period: string;
    amount: number;
    status: DeclarationStatus;
    type: 'mensual' | 'semestral' | 'renta' | 'dev';
    dateReference: Date;
    daysDiff?: number;
    phones: string[];
    isVirtual?: boolean;
}

/**
 * Entrada del historial de la clave SRI: sólo se guarda el hash, nunca la clave
 * en claro. Sirve para auditar quién/cuándo cambió la credencial.
 */
export interface SriCredencialHistorialEntry {
    hash: string;
    origen: 'manual' | 'csv' | 'sistema';
    cuando: string; // ISO
    /** La extensión todavía no confirmó que esta clave entre al SRI. */
    verificado: boolean;
    /**
     * true cuando el usuario eligió «Forzar clave del CSV» y esa clave pisó
     * una que ya había entrado OK al SRI (decisión explícita y auditada).
     */
    forzado?: boolean;
}

/**
 * Estado de la clave del SRI, escrito por la extensión Nueva Luz cuando el
 * portal la rechaza. Sirve para ver desde la ficha que ese cliente no se puede
 * declarar hasta arreglar la credencial. Nunca contiene la clave en sí.
 *
 * También guarda la auditoría de la clave: cuándo se actualizó por última vez,
 * de dónde salió y el historial de hashes (los escribe `guardarClaveCliente`
 * y el importador de CSV de Settings).
 */
export interface SriCredencialEstado {
    estado: 'ok' | 'incorrecta' | 'caducada' | 'bloqueada';
    motivo?: string;
    cuando?: string;      // ISO
    ultimo_ingreso?: string; // ISO
    marcado_por?: string;
    /** ISO de la última vez que se guardó/cambió la clave en el sistema. */
    claveActualizadaEn?: string;
    /** De dónde salió la clave actual. */
    origenClave?: 'manual' | 'csv' | 'sistema';
    /** Huella FNV-1a de la clave actual (nunca la clave en claro). */
    hashClave?: string;
    /** Últimas entradas del historial (sólo hashes, tope de 10). */
    historial?: SriCredencialHistorialEntry[];
}

export interface CompanyPartner {
    tipoIdentificacion: string;      // C = cédula, R = RUC, P = pasaporte
    numeroIdentificacion: string;
    nombres: string;
    porcentaje: number;
    esBeneficiarioFinal: boolean;
    tipoRelacionadoSociedad?: string;
    fechaNacimiento?: string;
    paisResidenciaFiscal?: string;
}

export interface CompanyProfile {
    tipoSociedad?: string;            // '01' S.A.S., etc.
    constitutionDate?: string;
    accionistas?: CompanyPartner[];
    beneficiarios?: CompanyPartner[];
}

export interface TaxProfile {
    ivaFrequency: IvaFrequency;
    /**
     * 21-dic-2026 · Fecha en que el cliente pasa a IVA **mensual** (p. ej. un
     * RIMPE Emprendedor semestral que según el portal del SRI desde 13/08/2027
     * declara mensual). Formato `YYYY-MM-DD`. A partir de esa fecha,
     * `getClientIvaFrequency` devuelve 'Mensual' automáticamente y la matriz,
     * el cierre y los vencimientos lo tratan como mensual.
     * Vacío = no cambia (se queda con su `ivaFrequency`).
     */
    ivaCambioMensualDesde?: string;
    requiresAnnualRenta: boolean;
    requiresAnexosGastos: boolean;
    hasActiveDevolucionIva: boolean;
    hasActiveElderlyDevolucionIva: boolean;
    requiresIce: boolean;
    requiresAnexoPvp: boolean;
    /**
     * ¿El RUC lo obliga a presentar el ATS mensual?
     * `undefined` = se deduce (sociedad / obligado a llevar contabilidad).
     */
    requiresAts?: boolean;
    /**
     * El SRI pregunta al final si la declaración «requiere firma de contador».
     * Por defecto se responde **No**; se marca acá para los clientes que sí.
     */
    requiereFirmaContador?: boolean;
    /**
     * Cómo responder «¿Requiere firma de contador?» al final de la declaración:
     * - `auto` (por defecto): sociedad u obligado a contabilidad → Sí, el resto → No
     * - `si` / `no`: forzado por el contador
     */
    firmaContadorModo?: 'auto' | 'si' | 'no' | 'pendiente';
    /** Declaración presentada que espera la firma del contador. */
    firmaContadorPendiente?: { periodo?: string; cuando?: string; estado?: string };
    /** Datos del contador que firma las declaraciones. */
    contador?: { nombre?: string; ruc?: string; email?: string };
    /** Razón social EXACTA del RUC para el ATS (si el nombre comercial difiere). */
    atsRazonSocial?: string;
    /** Últimos accesos al SRI (los escribe la extensión). */
    loginAuditoria?: Array<{ cuando?: string; evento?: string; motivo?: string; origen?: string; sesionAbierta?: boolean }>;
    /** ATS descargado para subir (ZIP) y todavía sin acuse registrado. */
    atsZipDescargado?: { periodo?: string; cuando?: string };
    sriCredencial?: SriCredencialEstado;
    alias?: string;
    quickNote?: string;
    economicActivity?: string;
    company?: CompanyProfile;
}

export type BillingPlanType = 'por_factura' | 'plan_mensual' | 'paquete_docs' | 'sri_gratuito' | 'combo_declaracion_facturas' | 'lote_semestral';

export interface MonthlyInvoicingRecord {
    period: string; // e.g. "2026-08"
    count: number;
    feePerInvoice?: number;
    monthlyPlanFee?: number;
    totalFee: number;
    isPaid?: boolean;
    paidAt?: string;
    notes?: string;
    billingMode?: 'unit' | 'pack_5' | 'monthly_combo_10' | 'semestral_batch' | 'paquete_docs' | 'custom';
    declarationFeeLinked?: number; // e.g. 5.00 para Camba Paola
    isBilledToSri?: boolean;
    sriInvoiceSecuencial?: string;
    invoices?: Array<{
        id: string;
        date: string;
        secuencial?: string;
        amount?: number;
        clientRecipient?: string;
        file?: StoredFile;
    }>;
}

export interface BillingPlan {
    id?: string;
    client_id?: string;
    programName?: string;
    url?: string;
    username?: string;
    password?: string;
    planType?: BillingPlanType;
    feePerInvoice?: number; // Tarifa por factura emitida
    monthlyFee?: number;    // Tarifa plana mensual
    includedInvoices?: number; // Facturas incluidas en plan mensual
    startDate?: string;
    expirationDate?: string;
    documentStatus?: string;
    documentCount?: number; // Cupo total de comprobantes
    documentsUsed?: number; // Comprobantes consumidos
    costPrice?: number;     // Costo de compra para el despacho (Santiago)
    price?: number;         // Precio de venta al cliente
    soldByMe?: boolean;
    providerName?: string;
    freeSupportAndCancellation?: boolean;
    monthlyRecords?: Record<string, MonthlyInvoicingRecord>;
    annulmentPolicy?: AnnulmentPolicy;
    defaultBillingMode?: 'unit' | 'pack_5' | 'monthly_combo_10' | 'semestral_batch' | 'paquete_docs' | 'custom';
    isExternalAccountant?: boolean; // Cliente tiene otro contador (ej. Armijos K, Naula)
    createdAt?: string;
    updatedAt?: string;
}

export type FacturadorConfig = BillingPlan;

export interface Client {
    id: string;
    ruc: string;
    name: string;
    tradeName?: string;
    sriPassword: string;
    sriPasswordUpdatedAt?: string;
    lastLoginAt?: string;
    phones?: string[];
    email?: string;
    address?: string;
    notes?: string;
    regime: TaxRegime;
    rentaCategory?: RentaCategory;
    economicActivity?: string;
    declarations?: Declaration[];
    isDeleted?: boolean;
    isActive?: boolean;
    entity_type?: 'natural' | 'sociedad';
    taxProfile?: TaxProfile;
    customServiceFee?: number;
    fee_structure?: ClientFeeStructure;
    isArtisan?: boolean;
    establishmentCount?: number;
    jurisdiction?: string;
    electronicSignaturePassword?: string;
    signatureFile?: StoredFile;
    signatureExpirationDate?: string;
    signatureIssueDate?: string;
    signatureProvider?: string;
    idCardFront?: StoredFile;
    idCardBack?: StoredFile;
    idCardSelfie?: StoredFile;
    rucPdf?: StoredFile;
    rucCertificate?: StoredFile;
    rucCertificateIssueDate?: string; // Fecha de emisión para alerta si > 3 meses (90 días)
    hasExternalAccountant?: boolean;  // Cliente tiene otro contador
    sharedAccessKey?: string;
    iessPassword?: string;
    vault?: StoredFile[];
    vaultFiles?: StoredFile[];
    isSignatureOnly?: boolean;
    isPriority?: boolean;
    needsVerification?: boolean;
    verificationReason?: string;
    structuredNotes?: ClientNote[];
    hasRentaRefund?: boolean;
    rentaRefundAmount?: number;
    rentaRefundStatus?: 'Pendiente' | 'Solicitado' | 'Esperando Confirmación' | 'Confirmado' | 'Completado' | 'Cancelado';
    rentaRefundRequestedAt?: string;
    rentaRefundConfirmationStartedAt?: string;
    rentaRefundConfirmationDeadline?: string;
    rentaRefundPaid?: boolean;
    rentaRefundProof?: StoredFile;
    rentaRefundResolutionFile?: StoredFile;
    hasElderlyDevolucionIva?: boolean;
    elderlyDevolucionIvaStatus?: 'Pendiente' | 'En Proceso' | 'Completado';
    elderlyDevolucionIvaPaid?: boolean;
    elderlyDevolucionIvaResolutionFile?: StoredFile;
    createdAt?: string;
    updatedAt?: string;
    clientStartPeriod?: string; // Primer período a declarar (ej: '2026-05'). Si no está, se usa el límite global del sistema.
    advanceCredits?: number;
    billingPlan?: BillingPlan; // Replacing facturadorConfig
    facturadorConfig?: BillingPlan; // Legacy support for UI components until fully migrated
    isCourtesy?: boolean;
    category?: string;
    ecuafactSignedRequest?: StoredFile;
    facturadorActivationStatus?: 'recursos_listos' | 'subido_plataforma' | 'activado';
    clientType?: 'completo' | 'solo_plan';
    requiresDeclarations?: boolean;
    /** Cobros de anulación del cliente (los escribe la extensión 04 / el import). */
    annulments?: AnnulmentCharge[];
}

export type ClientFilter = {
    regimes?: TaxRegime[];
    ivaFrequency?: IvaFrequency;
    hasActiveDevolucionIva?: boolean;
    hasMissingPdf?: boolean;
    needsAttention?: boolean;
    title?: string;
    activeGroupTab?: string;
    searchTerm?: string;
};

export interface SriExtractionResult {
    apellidos_nombres: string;
    ruc: string;
    direccion: string;
    contacto: {
        email: string;
        celular: string;
    };
    regimen: TaxRegime;
    obligaciones_tributarias: string;
    lista_obligaciones: string[];
    actividad_economica: string;
    es_artesano: boolean;
    cantidad_establecimientos: number;
    // New flag indicating if the PDF is a RUC certificate
    isCertificate?: boolean;
    /** Obligaciones detectadas en el bloque «Obligaciones tributarias» del RUC. */
    obligaciones_detectadas?: string[];
    requiere_renta_anual?: boolean;
    requiere_anexo_gastos?: boolean;
    tiene_devolucion_renta?: boolean;
    tiene_devolucion_iva_tercera_edad?: boolean;
    es_sociedad?: boolean;
    fecha_constitucion?: string;
    representantes_legales?: string[];
    obligado_contabilidad?: boolean;
    contribuyente_especial?: boolean;
    agente_retencion?: boolean;
    actividades_economicas?: string[];
}
