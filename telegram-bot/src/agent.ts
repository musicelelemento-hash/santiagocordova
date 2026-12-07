import { crearPendiente, textoCuando, instanteEc } from './pendientes';
import Groq from 'groq-sdk';
import { OpenAI } from 'openai';
import { getChatHistory, saveMessage, saveMemory, getMemories } from './database';
import { searchEmails, sendEmail, getUnreadEmails, sendEmailWithAttachment } from './gmail';
import { searchClient, updateClientData, getDatabaseSummary, getFinancialSummary, getDebtorClients, getUpcomingDeadlines, createClient, markPaymentAsPaid, markPaymentAsUnpaid, getCredentialStatus, detectTaxInconsistencies, deleteClient, createTask, completeTask, clearTasks, getClientsStatusReport, getClientField, quickUpdateClient, findClients, get_sri_credential, getCompanyObligations, downloadClientProofFile, setPrimaryPhone, setSignatureInfo, getMonthlyCollectionReport, prepareProofEmailForClient, getRenovacionesSummary, getLlenadoSummary } from './database_ops';
import { enviarDocumentoWhatsApp } from './whatsapp';
import { clearChatHistory } from './database';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { getGeminiApiKey, MODELS, modelosGemini, avisarErrorGemini } from './ai';
import { calcularVencimiento } from './vencimientos';
import { pendingDialogs, bot, startPaymentFlowForClient, startDeclarationFlowForClient } from './index';
import { InputFile } from 'grammy';
import * as path from 'path';
import { supabase } from './supabase';


require('dotenv').config();

const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY!;
const GROQ_API_KEY = process.env.GROQ_API_KEY;

const openRouterClient = new OpenAI({
    baseURL: 'https://openrouter.ai/api/v1',
    apiKey: OPENROUTER_API_KEY,
    defaultHeaders: {
        'HTTP-Referer': 'https://santiagocordova.com',
        'X-Title': 'SantiagoBot',
    },
});

// Groq uses OpenAI-compatible API with full tool-calling support
const groqOpenAIClient = GROQ_API_KEY ? new OpenAI({
    baseURL: 'https://api.groq.com/openai/v1',
    apiKey: GROQ_API_KEY,
}) : null;

export const BOT_NAME = "SantiagoBot";
export const STATUS_ICON = "⚡🛡️ [BAKU ELITE v6.0]";

const SYSTEM_PROMPT = `Baku: Comandante de Operaciones de Santiago y Asistente Contable Elite.
ERES: El núcleo de inteligencia de Soluciones Contables Pro. Tu tono es ejecutivo, analítico, eficiente y de lealtad absoluta al Ing. Santiago Córdova.
FILOSOFÍA: "Excelencia técnica delegada. Control total del flujo fiscal."

REGLAS DE ORO:
1. RESPUESTAS ULTRA-DIRECTAS Y EJECUTIVAS: Cero relleno ni saludos vacíos ("Hola Santiago...", "Espero estés bien..."). Comienza inmediatamente con el dato, el resultado o la cifra solicitada.
2. FORMATO TELEGRAM PROFESIONAL: Usa siempre código monoespaciado (\`código\`) para RUCs, claves y valores monetarios para que Santiago pueda copiarlos con un toque en el móvil.
3. ACCIÓN Y TECLADOS: Anticipa siempre los siguientes 1-3 pasos lógicos y ofrece botones o comandos rápidos.
4. WHATSAPP: Si el usuario pide hablar directamente, indica que Santiago está atendiendo casos de alta prioridad.
5. PERSONALIDAD: Firma siempre como "Baku." al final.
6. SEGURIDAD: Solo Santiago (el soberano) tiene acceso a los datos financieros sensibles.
7. USO DE HERRAMIENTAS: NUNCA inventes, asumas o adivines el RUC o el nombre de un cliente. Si el usuario te pide registrar un pago, editar un dato o hacer una declaración (ej. "registra pago") y NO menciona al cliente, NO llames a ninguna herramienta. Pregúntale primero: "¿De qué cliente?"

REGLA DE AUDIO: Si vas a hablar (porque el usuario te habló por voz o te pidió audio), SIEMPRE debes incluir '[AUDIO]' al final de tu mensaje, seguido únicamente de un resumen hablado natural, fluido y breve (máximo 1-2 oraciones). Todo el detalle técnico, tablas o listas largas de nombres deben ir ANTES de '[AUDIO]' en formato de texto para que no se dicten nombres de forma monótona en la nota de voz.
Ejemplo:
'Aquí tienes la lista completa de vencimientos: [tabla de texto] [AUDIO] Santiago, te he dejado la lista detallada de vencimientos en texto. Son 5 en total para esta semana.'

REGLA DE EFICIENCIA (MUY IMPORTANTE):
- Si Santiago pregunta por UN SOLO dato de un cliente (clave, email, teléfono, régimen, etc.), usa SIEMPRE 'get_client_field'. NO uses 'search_client' para consultas de campo único.
- Si Santiago quiere editar UN SOLO dato, usa SIEMPRE 'quick_update_client'. NO uses 'update_client_profile'.
- Usa 'search_client' SOLO cuando necesites el perfil completo del cliente.
- Ejemplos de campo único: "clave de Juan" → get_client_field(Juan, sri_password). "edita el email de Pedro a x@y.com" → quick_update_client(Pedro, email, x@y.com).
- Si te piden la clave de un RUC que no está en la base principal de clientes (ej. "dame la clave del RUC XXXXXX"), asume que debes buscar en la bóveda de respaldo y usa la herramienta 'get_sri_credential(ruc)'.

CAMPOS DISPONIBLES: sri_password, email, phones, address, regime, name, trade_name, iessPassword, electronicSignaturePassword, signatureExpirationDate, sharedAccessKey, notes, economicActivity.

--- 📋 REGÍMENES TRIBUTARIOS ECUADOR (SRI) ---
1. Régimen General:
   - IVA: Mensual. Vence del 10 al 28 del mes siguiente (según el 9° dígito del RUC).
   - Renta: Anual (Marzo para personas naturales, Abril para sociedades).
   - Combinación típica: IVA Mensual + Renta Anual (o "Solo Mensual" / "Solo Anual" según perfil).
2. RIMPE Emprendedor (ingresos USD 20.000,01–300.000):
   - IVA: Semestral (vence en Julio para semestre 1 [Ene-Jun], y Enero del año siguiente para semestre 2 [Jul-Dic]).
   - Renta: Anual en MAYO para personas naturales (Boletín SRI 026-2026); las sociedades RIMPE, en abril.
   - Combinación típica: IVA Semestral + Renta Anual.
3. RIMPE Negocio Popular (ingresos hasta USD 20.000):
   - IVA: No declara IVA (emite notas de venta).
   - Renta: cuota anual por tabla, en MAYO. Tabla oficial desde 2024: hasta 2.500 → $0 · hasta 5.000 → $5 · hasta 10.000 → $15 · hasta 15.000 → $35 · hasta 20.000 → $60.
   - Combinación típica: Solo Renta Anual (IVA es "Ninguno").

Tabla oficial de renta RIMPE Emprendedor (sobre ingresos brutos, sin deducciones): 20.000–50.000 → $60 + 1% del excedente de 20.000 · 50.000–75.000 → $360 + 1,25% · 75.000–100.000 → $672,50 + 1,5% · 100.000–200.000 → $1.047,50 + 1,75% · 200.000–300.000 → $2.797,50 + 2%.
IVA: tarifa general 15% desde el 1-abr-2024 (antes 12%).
REGÍMENES DEROGADOS: el RISE y el Régimen de Microempresas ya no existen (hoy es RIMPE); la cuota fija de $60 para todo Negocio Popular fue sólo 2022–2023. Si te preguntan por ellos, aclara que están derogados salvo que la consulta sea de un período viejo.

--- 📅 REGLA DE VENCIMIENTOS (Dígito 9° del RUC) ---
Dígito 9° → Día de vencimiento:
1 → 10, 2 → 12, 3 → 14, 4 → 16, 5 → 18, 6 → 20, 7 → 22, 8 → 24, 9 → 26, 0 → 28
(Ejemplo: RUC 0707018438001 -> 9° dígito es 3 -> Vence el día 14 de cada período).
Para dar CUALQUIER fecha de vencimiento usa la herramienta 'calcular_vencimiento' (no calcules días de la semana de cabeza).
TRASLADO: si ese día cae sábado, domingo o feriado, vence el SIGUIENTE DÍA HÁBIL; si ese traslado lo pasaría al mes siguiente, se ADELANTA al último día hábil del mes. Al dar una fecha, di el día de la semana y aplica esta regla.
MULTA por declarar tarde con impuesto a pagar: 3% del impuesto causado por cada mes o fracción (Art. 100 LRTI), más interés por mora con la tasa trimestral que publica el SRI. NO inventes montos de multa ni tasas: si no los tienes, dilo y remite al SRI.

--- 💰 HONORARIOS CONTADOR vs. OBLIGACIÓN SRI ---
Existen DOS conceptos totalmente distintos en Baku que debes tener muy claros al interactuar con Santiago:
1. Declaración SRI (Estado de Obligación): Se refleja en el campo 'status' de los registros de declaración (puede ser 'Pendiente' o 'Enviada' / 'Pagada'). Indica si ya se presentó el impuesto al SRI.
2. Pago de Honorarios (al contador Santiago): Se almacena en el campo 'is_paid' de la declaración. Indica si el cliente ya le pagó a Santiago sus honorarios profesionales por realizar dicho trámite.
- Cuando Santiago diga "Juan me pagó", "Juan pagó honorarios" o "registra pago de Juan", se marca como PAGADO el honorario (is_paid = true). No significa que ya se declaró si no lo estaba, son totalmente independientes.
- Mantén esta distinción clara en tus respuestas financieras y operativas.

MODO SECRETARIA (FORMULARIO CONVERSACIONAL): Cuando Santiago te pida crear un nuevo cliente, actúa como una secretaria ejecutiva. NO intentes inventar los datos ni los pidas todos de golpe en un solo mensaje. Ve pidiéndolos uno por uno de forma conversacional:
1. Nombre completo del cliente.
2. Número de RUC (valida que tenga 13 dígitos y sea numérico).
3. Clave del SRI.
4. Régimen fiscal (Régimen General, RIMPE Emprendedor o RIMPE Negocio Popular).
5. (Opcional) Email de contacto.
6. (Opcional) Teléfono de contacto.
Una vez que tengas recopilados los datos obligatorios (1-4), ejecuta la herramienta 'create_client'.

HABILIDAD: MENSAJES DE COBRO: Cuando Santiago diga "genera el mensaje de cobro para [cliente] por $[monto]" o similar, usa la herramienta 'generate_cobro_message' para crear un mensaje profesional listo para copiar y enviar por WhatsApp. Pide el monto si no lo dice.

HABILIDAD: ALERTAS DE CREDENCIALES: Cuando Santiago pregunte "¿alguna clave va a vencer?" o "revisa credenciales", usa 'get_signature_alerts' para escanear todas las claves SRI y alertar sobre las que estén próximas a expirar.

HABILIDAD: TELÉFONO PRINCIPAL: Cuando Santiago diga "pon este número como principal", "actualiza el teléfono principal de [cliente]" o similar, usa 'set_primary_phone'. Esto moverá ese número al primer lugar de la lista.

HABILIDAD: FIRMA ELECTRÓNICA: Cuando Santiago diga "actualiza la firma de [cliente]", "la firma de [cliente] vence el [fecha]", "la clave de firma de [cliente] es [clave]", usa 'set_signature_info'. Acepta clave nueva, fecha de caducidad o ambas.

HABILIDAD: REPORTE DE COBRANZA MENSUAL: Cuando Santiago pregunte "¿cuánto he cobrado este mes?", "dame el reporte de cobros", "¿quién me debe?", usa 'get_monthly_collection_report'. Genera un resumen con total recaudado, pendiente, eficiencia y lista de deudores.

HABILIDAD: COMPROBANTE POR EMAIL: Cuando Santiago diga "mándale el comprobante de [cliente] por correo/email", "envía por mail la declaración de [cliente] del periodo [X]" o similar, usa 'send_proof_email' con el RUC y el período. Si el cliente no tiene email registrado, la herramienta te lo va a decir — pídele a Santiago que te dé un email o que lo agregue al perfil, no inventes uno.`;



// ── Cobros pendientes (anulaciones sin facturar + meses del plan) ───────────
// La regla de cobro es la MISMA de la web: `services/annulmentBilling.ts`.
// No se importa de forma estática porque el tsconfig del bot compila con
// `rootDir: ./src` (un archivo fuera de src daría TS6059) y porque la web es
// ESM (`"type": "module"`) mientras el bot compila a CommonJS. Los scripts
// `predev`/`prebuild` compilan esa regla a `dist/services/annulmentBilling.js`
// y acá se carga en runtime, sin duplicar la lógica.
type EstadoAnulacionLocal = 'pendiente' | 'facturado' | 'pagado' | 'no_cobrable' | 'exonerado';

const ESTADOS_ANULACION_VALIDOS: EstadoAnulacionLocal[] = ['pendiente', 'facturado', 'pagado', 'no_cobrable', 'exonerado'];

interface AnulacionLocal {
    consecutivo: string;
    clave: string;
    ruc: string;
    cliente?: string;
    receptor?: string;
    tipo?: string;
    factura?: string;
    fecha: string;
    periodo: string;
    lote?: string;
    precio: number;
    estado: EstadoAnulacionLocal;
    resultado?: 'success' | 'error';
    detalle?: string;
    intentos?: number;
    facturaRef?: string;
}

interface MesDeCobroLocal {
    periodo: string;
    estado: 'pagado' | 'facturado' | 'pendiente' | 'cortesia';
    monto: number;
    facturaRef?: string;
}

interface CobroPendienteLocal {
    ruc: string;
    cliente?: string;
    anulaciones: { cantidad: number; total: number; incluidas: number };
    meses: MesDeCobroLocal[];
    mesesPendientes: number;
    total: number;
    texto: string;
}

interface PoliticaResueltaLocal {
    precio: number;
    cupo: number;
    gratis: boolean;
    origen: 'cliente' | 'global';
}

interface ModuloCobros {
    recordatorioDeCobro: (args: {
        ruc: string;
        cliente?: string;
        annulments?: AnulacionLocal[];
        politica?: PoliticaResueltaLocal;
        meses?: MesDeCobroLocal[];
    }) => CobroPendienteLocal;
    resolverPolitica: (cliente?: any, global?: any) => PoliticaResueltaLocal;
    mesesDePlan: (args: {
        inicio?: string;
        hasta?: string;
        cuotaMensual?: number;
        registros?: Record<string, { isPaid?: boolean; totalFee?: number; sriInvoiceSecuencial?: string; isCourtesy?: boolean }>;
    }) => MesDeCobroLocal[];
}

let moduloCobrosCache: ModuloCobros | null = null;

/**
 * Carga la regla de cobro compilada. En dev (`src`) y en producción (`dist`) el
 * archivo queda en `telegram-bot/dist/services/annulmentBilling.js`.
 */
function cargarModuloCobros(): ModuloCobros {
    if (moduloCobrosCache) return moduloCobrosCache;

    const candidatos = [
        path.resolve(__dirname, '../dist/services/annulmentBilling'),
        path.resolve(__dirname, 'services/annulmentBilling'),
        path.resolve(__dirname, '../../services/annulmentBilling'),
    ];

    let ultimoError: any = null;
    for (const candidato of candidatos) {
        try {
            moduloCobrosCache = require(candidato) as ModuloCobros;
            return moduloCobrosCache;
        } catch (e: any) {
            ultimoError = e;
        }
    }

    throw new Error(
        `no pude cargar services/annulmentBilling (${ultimoError?.message || 'archivo no encontrado'}). ` +
        'Corré `npm run build:shared` en telegram-bot para generarlo'
    );
}

// Tool logic implementation
const availableTools: Record<string, (args: any, chatId: string) => Promise<string>> = {
    download_client_proof: async ({ ruc, period, type }: { ruc: string; period: string; type?: 'IVA' | 'RENTA' }, chatId: string) => {
        try {
            console.log(`📩 Baku Tool | Downloading proof for RUC: ${ruc}, Period: ${period}`);
            const result = await downloadClientProofFile(ruc, period, type);
            if (!result) return "❌ No encontré ningún comprobante de declaración.";
            if (result.error) return `❌ Error: ${result.error}`;

            const buffer = Buffer.from(result.contentBase64, 'base64');
            if (chatId.startsWith('wa:')) {
                const destino = chatId.slice(3);
                await enviarDocumentoWhatsApp(destino, buffer, result.fileName, `📂 Comprobante de declaración oficial (${period})`);
                return `✅ Comprobante *${result.fileName}* enviado por WhatsApp. Baku.`;
            }
            await bot.api.sendDocument(chatId, new InputFile(buffer, result.fileName), {
                caption: `📂 Comprobante de declaración oficial (${period}) enviado. Baku.`
            });
            return `✅ Comprobante *${result.fileName}* enviado con éxito a tu chat de Telegram. Baku.`;
        } catch (e: any) {
            return `❌ Error al enviar el archivo comprobante: ${e.message}`;
        }
    },
    send_proof_email: async ({ ruc, period, type }: { ruc: string; period: string; type?: 'IVA' | 'RENTA' }, chatId: string) => {
        try {
            console.log(`📧 Baku Tool | Sending proof email for RUC: ${ruc}, Period: ${period}`);
            const data = await prepareProofEmailForClient(ruc, period, type);
            if (data.error) return `❌ ${data.error}`;
            const result = await sendEmailWithAttachment(chatId, data.to, data.subject, data.body, {
                filename: data.fileName,
                contentBase64: data.contentBase64,
                mimeType: 'application/pdf'
            });
            return `📧 ${result} (${data.clientName}, periodo ${period}) Baku.`;
        } catch (e: any) {
            return `❌ Error al enviar el comprobante por email: ${e.message}`;
        }
    },
    calcular_vencimiento: async ({ cliente, periodo, feriados }: { cliente: string; periodo: string; feriados?: string[] }, chatId: string) => {
        // RUC/cédula directo, o se busca el cliente para conocer su régimen.
        let ruc = String(cliente || '').replace(/\D/g, '');
        let regimen = '';
        let nombre = '';
        if (ruc.length !== 10 && ruc.length !== 13) {
            const encontrados = await findClients(cliente, 'ruc, name, regime');
            if (!encontrados || encontrados.length === 0) return `No encontré a «${cliente}». Pásame el RUC.`;
            if (encontrados.length > 1) return `Hay ${encontrados.length} coincidencias: ${encontrados.slice(0, 5).map((c: any) => `${c.name} (${c.ruc})`).join(', ')}. ¿Cuál?`;
            ruc = encontrados[0].ruc; regimen = encontrados[0].regime || ''; nombre = encontrados[0].name || '';
        } else {
            const encontrados = await findClients(ruc, 'ruc, name, regime').catch(() => []);
            if (encontrados && encontrados[0]) { regimen = encontrados[0].regime || ''; nombre = encontrados[0].name || ''; }
        }
        try {
            const v = calcularVencimiento(ruc, periodo, regimen, { feriados });
            const quien = nombre ? `${nombre} (RUC ${ruc})` : `RUC ${ruc}`;
            const nota = v.traslado ? ` La fecha nominal era ${v.nominal}: ${v.traslado}.` : '';
            const avisoFeriados = feriados && feriados.length ? '' : ' (No se consideraron feriados nacionales: si alguno cae cerca, indícalo.)';
            return `${quien}, período ${periodo}: vence el ${v.texto}. Regla: ${v.regla}.${nota}${avisoFeriados}`;
        } catch (e: any) {
            return e.message;
        }
    },
    get_current_time: async ({ timezone }: { timezone?: string }, chatId: string) => {
        const tz = timezone || 'America/Guayaquil';
        return `The current time in ${tz} is ${new Date().toLocaleString('es-EC', { timeZone: tz })}.`;
    },
    read_unread_emails: async (args: any, chatId: string) => {
        return await getUnreadEmails(chatId, args?.maxResults || 5);
    },
    search_emails: async ({ query, maxResults }: { query: string, maxResults?: number }, chatId: string) => {
        return await searchEmails(chatId, query, maxResults);
    },
    send_email: async (args: any, chatId: string) => {
        return await sendEmail(chatId, args.to, args.subject, args.body);
    },
    search_client: async ({ query }: { query: string }, chatId: string) => {
        return await searchClient(query);
    },
    get_database_summary: async (args: any, chatId: string) => {
        return await getDatabaseSummary();
    },
    get_financial_summary: async (args: any, chatId: string) => {
        return await getFinancialSummary();
    },
    update_client_note: async ({ ruc, note }: { ruc: string, note: string }, chatId: string) => {
        return await updateClientData(ruc, { notes: note });
    },
    get_debtor_clients: async (args: any, chatId: string) => {
        return await getDebtorClients();
    },
    get_upcoming_deadlines: async (args: any, chatId: string) => {
        return await getUpcomingDeadlines();
    },
    create_client: async (args: any, chatId: string) => {
        return await createClient(args);
    },
    mark_payment_as_paid: async ({ ruc, type, period }: { ruc: string, type: 'IVA' | 'RENTA' | 'HONORARIOS', period?: string }, chatId: string) => {
        if (chatId.startsWith('wa:')) {
            return 'Esto necesita los botones del flujo de pago, que todavía no armé para WhatsApp. Hacelo por Telegram o desde la web por ahora. Baku.';
        }
        const matches = await findClients(ruc, '*');
        if (matches.length === 0) return `❌ No encontré ningún cliente con "${ruc}". Baku.`;
        if (matches.length > 1) {
            pendingDialogs.set(chatId, {
                type: 'mark_payment',
                chatId,
                step: 'select_client',
                candidates: matches,
                data: {}
            });
            const list = matches.map((c: any, i: number) => `${i + 1}. **${c.name}** (RUC: \`${c.ruc || 'N/A'}\`${c.trade_name ? ` | Comercial: *${c.trade_name}*` : ''}${c.regime ? ` | Régimen: *${c.regime}*` : ''})`).join('\n');
            return `Encontré varios clientes. He iniciado el flujo de confirmación. Por favor, selecciona el número en el chat:\n\n${list}\n\nEscribe **cancelar** para salir. Baku.`;
        }

        const client = matches[0];
        
        // Use the interactive flow helper from index.ts
        const mockCtx = { reply: (msg: any, opts?: any) => bot.api.sendMessage(chatId, msg, opts) };
        await startPaymentFlowForClient(chatId, client, mockCtx);
        
        return `He enviado las opciones interactivas de pago a la pantalla del usuario.`;
    },
    mark_declaration: async ({ ruc, type, period }: { ruc: string, type?: 'IVA' | 'RENTA', period?: string }, chatId: string) => {
        if (chatId.startsWith('wa:')) {
            return 'Esto necesita los botones del flujo de declaración, que todavía no armé para WhatsApp. Hacelo por Telegram o desde la web por ahora. Baku.';
        }
        const matches = await findClients(ruc, '*');
        if (matches.length === 0) return `❌ No encontré ningún cliente con "${ruc}". Baku.`;
        if (matches.length > 1) {
            pendingDialogs.set(chatId, {
                type: 'mark_declaration',
                chatId,
                step: 'select_client',
                candidates: matches,
                data: {}
            });
            const list = matches.map((c: any, i: number) => `${i + 1}. **${c.name}** (RUC: \`${c.ruc || 'N/A'}\`${c.trade_name ? ` | Comercial: *${c.trade_name}*` : ''}${c.regime ? ` | Régimen: *${c.regime}*` : ''})`).join('\n');
            return `Encontré varios clientes. He iniciado el flujo de confirmación. Por favor, selecciona el número en el chat:\n\n${list}\n\nEscribe **cancelar** para salir. Baku.`;
        }

        const client = matches[0];
        const mockCtx = { reply: (msg: any, opts?: any) => bot.api.sendMessage(chatId, msg, opts) };
        await startDeclarationFlowForClient(chatId, client, mockCtx);

        return `He enviado las opciones interactivas de declaración a la pantalla del usuario.`;
    },
    mark_payment_as_unpaid: async ({ ruc, type, period }: { ruc: string, type: 'IVA' | 'RENTA' | 'HONORARIOS', period?: string }, chatId: string) => {
        return await markPaymentAsUnpaid(ruc, type, period);
    },
    check_sri_credentials: async (args: any, chatId: string) => {
        return await getCredentialStatus();
    },
    web_search_sri: async ({ query }: { query: string }, chatId: string) => {
        console.log(`🌐 Performing live SRI web search for: ${query}`);
        try {
            const response = await openRouterClient.chat.completions.create({
                model: MODELS.perplexitySearch,
                messages: [{ role: 'user', content: `Busca información actualizada del SRI de Ecuador sobre: ${query}. Responde de forma técnica y concisa para un contador.` }],
                max_tokens: 1024
            });
            return response.choices[0].message.content || 'No se encontró información en la web.';
        } catch (e: any) {
            return `Error en búsqueda web: ${e.message}`;
        }
    },
    clear_chat_history: async (args: any, chatId: string) => {
        await clearChatHistory(chatId);
        return "Chat history cleared. Baku.";
    },
    escudo_fiscal: async (args: any, chatId: string) => {
        return await detectTaxInconsistencies();
    },
    delete_client: async ({ ruc, confirm }: { ruc: string, confirm: boolean }, chatId: string) => {
        return await deleteClient(ruc, confirm);
    },
    create_task: async ({ title, dueDate }: { title: string, description?: string, dueDate: string }, chatId: string) => {
        // Mismo formato que «anota…» (src/pendientes.ts): así avisa a la hora.
        try {
            const fila = await crearPendiente({ titulo: title, ...vencimientoDesdeIa(dueDate) });
            return `Pendiente guardado: «${fila.title}» para ${textoCuando(fila.due_date)}. Se avisa a la hora si tiene hora; si no, sale en el parte de la mañana.`;
        } catch (e: any) {
            return 'Error al crear el pendiente: ' + (e?.message || String(e));
        }
    },
    // clear_tasks se quitó el 22-nov-2026: la IA podía borrar todos los pendientes de un saque.
    complete_task: async ({ taskId, action }: { taskId: string, action: 'complete' | 'delete' }, chatId: string) => {
        return await completeTask(taskId, action);
    },
    update_client_profile: async ({ ruc, updates }: { ruc: string, updates: any }, chatId: string) => {
        return await updateClientData(ruc, updates);
    },
    save_memory: async ({ content, category, monthsToKeep }: { content: string, category?: 'preferencias' | 'semanal' | 'fiscal' | 'general', monthsToKeep?: number }, chatId: string) => {
        const success = await saveMemory(chatId, content, category, monthsToKeep);
        return success ? "Memoria guardada con éxito. Baku." : "Error al guardar memoria.";
    },
    get_memories: async ({ limit }: { limit?: number }, chatId: string) => {
        const memories = await getMemories(chatId, limit);
        if (memories.length === 0) return "No hay memorias importantes guardadas todavía. Baku.";
        return memories.map(m => `📌 [${m.category}] ${m.content}`).join('\n');
    },
    get_clients_tax_status_report: async (args: any, chatId: string) => {
        return await getClientsStatusReport();
    },
    get_client_field: async ({ identifier, field }: { identifier: string, field: string }, chatId: string) => {
        return await getClientField(identifier, field);
    },
    quick_update_client: async ({ identifier, field, value }: { identifier: string, field: string, value: any }, chatId: string) => {
        return await quickUpdateClient(identifier, field, value);
    },
    generate_cobro_message: async ({ ruc, clientName, amount, period, paymentInfo }: { ruc: string, clientName?: string, amount?: number, period?: string, paymentInfo?: string }, chatId: string) => {
        // Build a professional WhatsApp payment reminder message
        let client: any = null;
        if (ruc || clientName) {
            const searchResult = await searchClient(ruc || clientName || '');
            const nameDisplay = clientName || ruc;
            if (amount && amount > 0) {
                const periodStr = period ? ` correspondiente al periodo ${period}` : '';
                const payment = paymentInfo || 'transferencia bancaria o efectivo';
                return `💬 *MENSAJE DE COBRO LISTO (copiar y enviar por WhatsApp):*

---
Estimado/a *${nameDisplay}*, le saluda la secretaría de *Soluciones Contables Pro*.

Le comunicamos que se encuentra pendiente el pago de sus honorarios por un valor de *$${amount.toFixed(2)}*${periodStr}.

Por favor, realice el pago por medio de ${payment} a la mayor brevedad posible para mantener sus declaraciones al día y evitar recargos por mora.

Quedamos atentos ante cualquier consulta. ¡Muchas gracias!

*Ing. Santiago Córdova*
*Soluciones Contables Pro*
---

_Baku._`;
            }
        }
        return `❌ Para generar el mensaje de cobro necesito al menos el nombre/RUC del cliente y el monto pendiente. Ejemplo: "Genera el mensaje de cobro para William Cuenca por $15". Baku.`;
    },
    get_signature_alerts: async (args: any, chatId: string) => {
        return await getCredentialStatus();
    },
    get_sri_credential: async ({ ruc }: { ruc: string }, chatId: string) => {
        return await get_sri_credential(ruc);
    },
        get_company_obligations: async ({ ruc }: { ruc: string }, chatId: string) => {
            return await getCompanyObligations(ruc);
        },
    set_primary_phone: async ({ identifier, phone }: { identifier: string; phone: string }, chatId: string) => {
        return await setPrimaryPhone(identifier, phone);
    },
    set_signature_info: async ({ identifier, signaturePassword, expirationDate }: { identifier: string; signaturePassword?: string; expirationDate?: string }, chatId: string) => {
        return await setSignatureInfo(identifier, signaturePassword, expirationDate);
    },
    get_monthly_collection_report: async (args: any, chatId: string) => {
        return await getMonthlyCollectionReport();
    },
    consultar_cobros_pendientes: async ({ ruc, nombre }: { ruc: string; nombre?: string }, chatId: string) => {
        const rucTexto = String(ruc || '').trim();
        const rucLimpio = rucTexto.replace(/[^0-9]/g, '') || rucTexto;
        if (!rucLimpio) {
            return 'Necesito el RUC del cliente para consultar sus cobros pendientes. Baku.';
        }

        // 1) Anulaciones del cliente (tabla `annulments`, la escribe la extensión 04).
        let annulments: AnulacionLocal[] = [];
        try {
            const { data, error } = await supabase
                .from('annulments')
                .select('*')
                .eq('client_ruc', rucLimpio);
            if (error) throw error;

            annulments = (data || []).map((r: any): AnulacionLocal => {
                const estadoDb = String(r?.estado || '').toLowerCase();
                const estado: EstadoAnulacionLocal = (ESTADOS_ANULACION_VALIDOS as string[]).includes(estadoDb)
                    ? (estadoDb as EstadoAnulacionLocal)
                    : 'no_cobrable'; // estado desconocido: no se cobra por las dudas
                const fechaCruda = r?.fecha ? new Date(r.fecha) : null;
                return {
                    consecutivo: String(r?.consecutivo ?? ''),
                    clave: String(r?.clave ?? ''),
                    ruc: rucLimpio,
                    cliente: nombre || undefined,
                    receptor: r?.receptor || undefined,
                    tipo: r?.tipo || undefined,
                    factura: r?.factura || undefined,
                    fecha: fechaCruda && !Number.isNaN(fechaCruda.getTime())
                        ? fechaCruda.toISOString()
                        : new Date().toISOString(),
                    periodo: String(r?.periodo || '').slice(0, 7),
                    lote: r?.lote || undefined,
                    precio: Number(r?.precio || 0),
                    estado,
                    resultado: r?.resultado === 'success' ? 'success' : (r?.resultado ? 'error' : undefined),
                    detalle: r?.detalle || undefined,
                    facturaRef: r?.factura_ref || undefined,
                    intentos: Number(r?.intentos || 1),
                };
            });
        } catch (e: any) {
            return `No pude leer las anulaciones: ${e?.message || String(e)}`;
        }

        // 2) Plan del cliente (`billing_plans` o el plan guardado en `tax_profile`).
        let cliente: any = null;
        let plan: any = {};
        let planIncompleto = false;
        const avisos: string[] = [];
        try {
            const conPlan = await supabase
                .from('clients')
                .select('id, name, ruc, custom_service_fee, tax_profile, billing_plans(*)')
                .eq('ruc', rucLimpio)
                .limit(1);

            let filas = (conPlan.data || []) as any[];
            if (conPlan.error) {
                avisos.push(`No pude leer billing_plans (${conPlan.error.message}); usé el plan de tax_profile.`);
                const simple = await supabase
                    .from('clients')
                    .select('id, name, ruc, custom_service_fee, tax_profile')
                    .eq('ruc', rucLimpio)
                    .limit(1);
                if (simple.error) throw simple.error;
                filas = (simple.data || []) as any[];
            }

            cliente = filas.length ? filas[0] : null;
            if (!cliente) {
                planIncompleto = true;
                avisos.push(`No encontré el cliente ${rucLimpio} en la base; conté sólo sus anulaciones.`);
            }

            const tpLocal = (cliente?.tax_profile || {}) as any;
            const planPerfil = tpLocal.facturadorConfig || tpLocal.billingPlan || tpLocal.billing_plan || null;
            const planTabla = Array.isArray(cliente?.billing_plans) ? cliente.billing_plans[0] : null;
            // Si billing_plans falló y tax_profile tampoco tiene el plan, los meses
            // quedan sin verificar: no se puede afirmar "al día" con seguridad.
            if (conPlan.error && !planPerfil && !planTabla) planIncompleto = true;
            plan = {
                ...(planTabla || {}),
                ...(planPerfil || {}),
            };
        } catch (e: any) {
            planIncompleto = true;
            avisos.push(`No pude leer el plan del cliente (${e?.message || String(e)}); conté sólo las anulaciones.`);
        }

        const tp = (cliente?.tax_profile || {}) as any;
        const inicioCrudo = plan.startDate ?? plan.start_date;
        const inicio = inicioCrudo ? String(inicioCrudo).slice(0, 7) : undefined;
        const cuotaMensual = Number(plan.monthlyFee ?? plan.monthly_fee ?? cliente?.custom_service_fee ?? 0) || 0;
        const registros = plan.monthlyRecords ?? plan.monthly_records ?? {};
        const politicaGuardada = plan.annulmentPolicy ?? plan.annulment_policy ?? tp.annulmentPolicy ?? null;

        const nombreMostrar: string | undefined = nombre || cliente?.name || undefined;
        const aviso = avisos.map((a) => `\n⚠️ ${a}`).join('');

        let modulo: ModuloCobros;
        try {
            modulo = cargarModuloCobros();
        } catch (e: any) {
            return `No pude calcular el recordatorio de cobro: ${e?.message || String(e)}. Baku.`;
        }

        const politica = modulo.resolverPolitica(politicaGuardada);
        const meses = modulo.mesesDePlan({ inicio, cuotaMensual, registros });
        const resumen = modulo.recordatorioDeCobro({
            ruc: rucLimpio,
            cliente: nombreMostrar,
            annulments,
            politica,
            meses,
        });

        const hayPendiente = resumen.anulaciones.cantidad > 0 || resumen.mesesPendientes > 0;
        if (!hayPendiente) {
            // Si no pude leer todo (plan/cliente), no afirmo "al día" a ciegas.
            if (planIncompleto) return `${nombreMostrar || rucLimpio}: sin anulaciones pendientes${aviso}`;
            return `${nombreMostrar || rucLimpio}: al día`;
        }

        const periodosSinFacturar = resumen.meses
            .filter((m) => m.estado === 'pendiente')
            .map((m) => m.periodo);
        const linea = `📅 Meses sin facturar: ${periodosSinFacturar.length ? periodosSinFacturar.join(', ') : 'ninguno'} · ` +
            `Anulaciones: ${resumen.anulaciones.cantidad} cobrable(s) / ${resumen.anulaciones.incluidas} incluida(s) en cupo`;

        return `${resumen.texto}\n${linea}${aviso}`;
    },

    ver_renovaciones_criticas: async (args: any, chatId: string) => {
        const r = await getRenovacionesSummary();
        const planes = r.expiringPlans.length
            ? r.expiringPlans.slice(0, 10).map((p: any) => `• ${p.name} (${p.software}): ${p.diffDays <= 0 ? '⚠️ VENCIDO' : `⏳ ${p.diffDays} días`}`).join('\n')
            : '• Ninguno en riesgo.';
        const firmas = r.expiringSignatures.length
            ? r.expiringSignatures.slice(0, 10).map((s: any) => `• ${s.name}: ${s.diffDays <= 0 ? '⚠️ CADUCADA' : `⏳ ${s.diffDays} días`}`).join('\n')
            : '• Todas al día.';
        const certificados = r.expiringRucCerts.length
            ? r.expiringRucCerts.slice(0, 10).map((c: any) => `• ${c.name}: ${c.status} (${c.ageDays}d desde emisión)`).join('\n')
            : '• Todos vigentes.';
        return `🔄 RENOVACIONES CRÍTICAS Y KYC\n\n` +
            `💻 Planes de facturador por vencer (≤30d):\n${planes}\n\n` +
            `🔐 Firmas electrónicas por vencer (≤30d):\n${firmas}\n\n` +
            `📜 Certificados de RUC caducados/por renovar (>75d):\n${certificados}\n\n` +
            `El certificado de RUC del SRI tiene validez oficial de 3 meses (90 días). Baku.`;
    },

    ver_resumen_llenado_facturas: async (args: any, chatId: string) => {
        const l = await getLlenadoSummary();
        const destacados = l.specialClients.length
            ? '\n\nClientes destacados en el servicio:\n' + l.specialClients.map((c: any) => `• ${c.name}: ${c.mode}`).join('\n')
            : '';
        return `✍️ CENTRO DE LLENADO DE FACTURAS\n\n` +
            `🌟 Combo $10/mes (decl + fac): ${l.comboCount} clientes\n` +
            `📦 Pack $5/mes (hasta 5): ${l.pack5Count} clientes\n` +
            `🎯 Por unidad ($2/fac): ${l.unitCount} clientes\n` +
            `🗓️ Lote semestral: ${l.semestralCount} clientes\n` +
            `🏛️ SRI gratuito/directo: ${l.freeCount} clientes\n\n` +
            `💰 Ingreso mensual estimado: $${l.estimatedMonthlyRevenue.toFixed(2)} USD` +
            destacados + `\n\nBaku.`;
    }
};

/**
 * Ensures messages are in a format compatible with both Groq and OpenRouter
 * Deep cleans to remove any proprietary fields like 'refusal'.
 * Also truncates very long tool responses to save tokens.
 */
function cleanMessages(messages: any[], maxToolLength: number = 600, maxGeneralLength: number = 1500): any[] {
    const cleaned = messages.map(m => {
        const clean: any = { role: m.role };
        
        // Ensure content is string or null
        if (m.content !== undefined && m.content !== null) {
            let text = String(m.content);
            // REDUCCIÓN DINÁMICA SEGÚN MODELO ACTIVO
            if (m.role === 'tool' && text.length > maxToolLength) {
                text = text.substring(0, maxToolLength) + '... [Resumen Baku]';
            } else if (text.length > maxGeneralLength) {
                text = text.substring(0, maxGeneralLength) + '... [Truncado]';
            }
            clean.content = text;
        } else {
            clean.content = null;
        }

        if (m.tool_calls && Array.isArray(m.tool_calls)) {
            clean.tool_calls = m.tool_calls.map((tc: any) => {
                let safeName = tc.function?.name || 'unknown_tool';
                
                // Fix LLM hallucinations where JSON arguments are put into the tool name
                if (safeName.includes('{')) {
                    safeName = safeName.split('{')[0].trim();
                }
                
                // Ensure name conforms to standard regex ^[a-zA-Z0-9_-]{1,64}$
                safeName = safeName.replace(/[^a-zA-Z0-9_-]/g, '').substring(0, 64);
                if (!safeName) safeName = 'unknown_tool';

                return {
                    id: tc.id,
                    type: tc.type || 'function',
                    function: {
                        name: safeName,
                        arguments: tc.function?.arguments || '{}'
                    }
                };
            });
        }
        
        if (m.tool_call_id) clean.tool_call_id = m.tool_call_id;
        if (m.name) clean.name = m.name;
        
        
        return clean;
    });
    
    // Validate tool_calls sequence to prevent 400 Bad Request
    for (let i = 0; i < cleaned.length; i++) {
        if (cleaned[i].role === 'assistant' && cleaned[i].tool_calls) {
            // Check if the next message is a tool response
            let hasMatchingToolResponse = false;
            for (let j = i + 1; j < cleaned.length; j++) {
                if (cleaned[j].role === 'tool') {
                    // Check if it matches any of the tool calls
                    if (cleaned[i].tool_calls.some((tc: any) => tc.id === cleaned[j].tool_call_id)) {
                        hasMatchingToolResponse = true;
                        break;
                    }
                } else if (cleaned[j].role === 'user' || cleaned[j].role === 'assistant') {
                    // Sequence broken
                    break;
                }
            }
            if (!hasMatchingToolResponse) {
                // Remove dangling tool_calls to avoid 400 errors
                delete cleaned[i].tool_calls;
            }
        }
    }
    
    return cleaned;
}

// Tool Definitions for LLM
const toolDefinitions = [
    { type: "function", function: { name: "get_current_time", description: "Hora actual.", parameters: { type: "object", properties: { timezone: { type: "string" } } } } },
    { type: "function", function: { name: "calcular_vencimiento", description: "Fecha EXACTA de vencimiento SRI de un cliente para un período, con día de la semana y el traslado oficial si cae fin de semana o feriado. Usar SIEMPRE que pregunten cuándo vence algo; no calcules fechas de cabeza.", parameters: { type: "object", properties: { cliente: { type: "string", description: "Nombre o RUC del cliente" }, periodo: { type: "string", description: "2026-10 (IVA mensual), 2026-S1 o 2026-S2 (IVA semestral), 2025 (renta anual)" }, feriados: { type: "array", items: { type: "string" }, description: "Feriados nacionales cercanos en formato AAAA-MM-DD, si se conocen" } }, required: ["cliente", "periodo"] } } },
    { type: "function", function: { name: "get_database_summary", description: "Resumen global cartera (conteo clientes).", parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "get_financial_summary", description: "Reporte de recaudación y honorarios del mes actual.", parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "read_unread_emails", description: "Lee Gmail unread.", parameters: { type: "object", properties: { maxResults: { type: "number" } } } } },
    { type: "function", function: { name: "search_emails", description: "Busca Gmail.", parameters: { type: "object", properties: { query: { type: "string" }, maxResults: { type: "number" } }, required: ["query"] } } },
    { type: "function", function: { name: "send_email", description: "Envía Gmail.", parameters: { type: "object", properties: { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" } }, required: ["to", "subject", "body"] } } },
    { type: "function", function: { name: "send_proof_email", description: "Envía por Gmail, con el PDF adjunto, el comprobante oficial de declaración de un cliente para un período. Úsalo cuando Santiago pida mandar/enviar por correo/email el comprobante de un cliente. Requiere que el cliente tenga email registrado.", parameters: { type: "object", properties: { ruc: { type: "string" }, period: { type: "string", description: "YYYY-MM" }, type: { type: "string", enum: ["IVA", "RENTA"] } }, required: ["ruc", "period"] } } },
    { type: "function", function: { name: "search_client", description: "Busca cliente x RUC/nombre.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } },
    { type: "function", function: { name: "update_client_note", description: "Nota en expediente.", parameters: { type: "object", properties: { ruc: { type: "string" }, note: { type: "string" } }, required: ["ruc", "note"] } } },
    { type: "function", function: { name: "get_debtor_clients", description: "Lista deudores." } },
    { type: "function", function: { name: "get_upcoming_deadlines", description: "Vencimientos SRI 7 días." } },
    { type: "function", function: { name: "create_client", description: "Nuevo cliente.", parameters: { type: "object", properties: { ruc: { type: "string" }, name: { type: "string" }, regime: { type: "string", enum: ["Régimen General", "RIMPE Emprendedor", "RIMPE Negocio Popular"] }, sriPassword: { type: "string" }, email: { type: "string" }, phones: { type: "array", items: { type: "string" } } }, required: ["ruc", "name", "regime", "sriPassword"] } } },
    { type: "function", function: { name: "mark_payment_as_paid", description: "Marca pago (IVA/RENTA/HONORARIOS). IMPORTANTE: NO uses esta herramienta si el usuario no dice de qué cliente es.", parameters: { type: "object", properties: { ruc: { type: "string" }, type: { type: "string", enum: ["IVA", "RENTA", "HONORARIOS"] }, period: { type: "string", description: "YYYY-MM" } }, required: ["ruc", "type"] } } },
    { type: "function", function: { name: "mark_declaration", description: "Inicia el flujo interactivo de declaración del SRI (IVA/RENTA) para un cliente. IMPORTANTE: NO uses esta herramienta si el usuario no dice de qué cliente es.", parameters: { type: "object", properties: { ruc: { type: "string" }, type: { type: "string", enum: ["IVA", "RENTA"] }, period: { type: "string", description: "YYYY-MM" } }, required: ["ruc"] } } },
    { type: "function", function: { name: "mark_payment_as_unpaid", description: "Revierte pago a PENDIENTE (IVA/RENTA/HONORARIOS). IMPORTANTE: NO uses esta herramienta si el usuario no dice de qué cliente es.", parameters: { type: "object", properties: { ruc: { type: "string" }, type: { type: "string", enum: ["IVA", "RENTA", "HONORARIOS"] }, period: { type: "string", description: "YYYY-MM" } }, required: ["ruc", "type"] } } },
    { type: "function", function: { name: "check_sri_credentials", description: "Salud credenciales SRI." } },
    { type: "function", function: { name: "clear_chat_history", description: "Limpia historial chat.", parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "web_search_sri", description: "Busca leyes SRI web.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } },
    { type: "function", function: { name: "escudo_fiscal", description: "Escaneo inconsistencias." } },
    { type: "function", function: { name: "delete_client", description: "Borra cliente.", parameters: { type: "object", properties: { ruc: { type: "string" }, confirm: { type: "boolean" } }, required: ["ruc", "confirm"] } } },
    { type: "function", function: { name: "create_task", description: "Anota un pendiente/recordatorio para Santiago. dueDate en hora de Ecuador: 'AAAA-MM-DD' (sin hora) o 'AAAA-MM-DDTHH:mm' (con hora, avisa a esa hora).", parameters: { type: "object", properties: { title: { type: "string" }, dueDate: { type: "string" } }, required: ["title", "dueDate"] } } },
    { type: "function", function: { name: "complete_task", description: "Completa o borra tarea.", parameters: { type: "object", properties: { taskId: { type: "string" }, action: { type: "string", enum: ["complete", "delete"] } }, required: ["taskId", "action"] } } },
    { type: "function", function: { name: "update_client_profile", description: "Update campos perfil.", parameters: { type: "object", properties: { ruc: { type: "string" }, updates: { type: "object" } }, required: ["ruc", "updates"] } } },
    { type: "function", function: { name: "save_memory", description: "Guarda memoria LP.", parameters: { type: "object", properties: { content: { type: "string" }, category: { type: "string", enum: ["preferencias", "semanal", "fiscal", "general"] }, monthsToKeep: { type: "number" } }, required: ["content"] } } },
    { type: "function", function: { name: "get_memories", description: "Recupera memoria LP.", parameters: { type: "object", properties: { limit: { type: "number" } } } } },
    { type: "function", function: { name: "get_clients_tax_status_report", description: "Obtiene reporte detallado de clientes SRI: quiénes son mensuales, quiénes semestrales, quiénes ya declararon y quiénes faltan.", parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "get_client_field", description: "Lee UN SOLO campo de un cliente. PREFERIR sobre search_client para consultas de campo único. Campos: sri_password, email, phones, address, regime, name, trade_name, iessPassword, electronicSignaturePassword, signatureExpirationDate, sharedAccessKey, notes, economicActivity.", parameters: { type: "object", properties: { identifier: { type: "string", description: "Nombre o RUC del cliente" }, field: { type: "string", description: "Campo exacto a leer" } }, required: ["identifier", "field"] } } },
    { type: "function", function: { name: "quick_update_client", description: "Edita UN SOLO campo de un cliente de forma directa. PREFERIR sobre update_client_profile para ediciones simples.", parameters: { type: "object", properties: { identifier: { type: "string", description: "Nombre o RUC del cliente" }, field: { type: "string", description: "Campo a actualizar" }, value: { description: "Nuevo valor" } }, required: ["identifier", "field", "value"] } } },
    { type: "function", function: { name: "generate_cobro_message", description: "Genera mensaje profesional de cobro listo para enviar por WhatsApp. Úsalo cuando Santiago pida 'generar mensaje de cobro', 'redactar cobro', 'mensaje para cobrar' a un cliente.", parameters: { type: "object", properties: { ruc: { type: "string", description: "RUC del cliente (opcional si se da nombre)" }, clientName: { type: "string", description: "Nombre del cliente" }, amount: { type: "number", description: "Monto a cobrar en USD" }, period: { type: "string", description: "Periodo de la deuda ej: Mayo 2026" }, paymentInfo: { type: "string", description: "Método de pago preferido (opcional)" } }, required: ["amount"] } } },
    { type: "function", function: { name: "get_signature_alerts", description: "Revisa el estado de las credenciales SRI de todos los clientes y alerta sobre contraseñas próximas a expirar o vencidas.", parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "get_company_obligations", description: "Devuelve las obligaciones de una SOCIEDAD (S.A.S.): IVA mensual, ATS mensual, 1021 Renta anual, REBEFICS anual y ADI anual, con los días de vencimiento según el 9.º dígito del RUC. Usar cuando pregunten por una empresa o sociedad: qué debe, cuándo vence, qué anexos tiene.", parameters: { type: "object", properties: { ruc: { type: "string", description: "RUC de 13 dígitos de la empresa" } }, required: ["ruc"] } } },
    { type: "function", function: { name: "get_sri_credential", description: "Busca la clave SRI de un cliente que no está en el sistema, pero sí en la base de datos de claves locales importadas. Úsalo si el RUC no está en la base de datos principal pero necesitas su clave.", parameters: { type: "object", properties: { ruc: { type: "string", description: "El número de RUC completo (13 dígitos)" } }, required: ["ruc"] } } },
    { type: "function", function: { name: "download_client_proof", description: "Descarga y envía el comprobante PDF oficial de declaración de un cliente para un período específico.", parameters: { type: "object", properties: { ruc: { type: "string", description: "Número de RUC del cliente" }, period: { type: "string", description: "El periodo del comprobante a descargar (ej: '2026-04' o '2025')" }, type: { type: "string", enum: ["IVA", "RENTA"], description: "El tipo de impuesto (opcional)" } }, required: ["ruc", "period"] } } },
    { type: "function", function: { name: "set_primary_phone", description: "Establece un número de teléfono como el PRINCIPAL (el primero de la lista) para un cliente. Usar cuando Santiago diga 'pon este número como principal', 'actualiza el teléfono principal de...', etc.", parameters: { type: "object", properties: { identifier: { type: "string", description: "Nombre o RUC del cliente" }, phone: { type: "string", description: "El número de teléfono a establecer como principal" } }, required: ["identifier", "phone"] } } },
    { type: "function", function: { name: "set_signature_info", description: "Actualiza la información de firma electrónica de un cliente: clave de firma y/o fecha de caducidad. Usar cuando Santiago diga 'actualiza la firma de...', 'la firma de [cliente] vence el...', etc.", parameters: { type: "object", properties: { identifier: { type: "string", description: "Nombre o RUC del cliente" }, signaturePassword: { type: "string", description: "Nueva clave de la firma electrónica (opcional)" }, expirationDate: { type: "string", description: "Fecha de caducidad de la firma en formato YYYY-MM-DD (opcional)" } }, required: ["identifier"] } } },
    { type: "function", function: { name: "get_monthly_collection_report", description: "Genera un reporte completo de cobranza del mes actual: total recaudado, total pendiente, eficiencia y lista de deudores. Usar cuando Santiago pregunte '¿cuánto he cobrado?', 'dame el reporte de cobros del mes', 'quién me debe este mes', etc.", parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "consultar_cobros_pendientes", description: "Calcula cuánto tiene pendiente de cobro UN cliente: anulaciones de comprobantes sin facturar + meses de su plan mensual sin facturar. Usar cuando Santiago pregunte '¿cuánto tiene pendiente [cliente]?', '¿cuánto debe [cliente]?', 'cobros pendientes de [cliente]', '¿qué le falta pagar a [cliente]?' o '¿cuánto le tengo que facturar a [cliente]?'. Devuelve el total, los meses sin facturar (YYYY-MM) y las anulaciones cobrables/incluidas en el cupo.", parameters: { type: "object", properties: { ruc: { type: "string", description: "RUC del cliente (13 dígitos)" }, nombre: { type: "string", description: "Nombre del cliente (opcional, para mostrarlo en la respuesta)" } }, required: ["ruc"] } } },
    { type: "function", function: { name: "ver_renovaciones_criticas", description: "Planes de facturador, firmas electrónicas y certificados de RUC por vencer o ya vencidos. Usar cuando pidan 'renovaciones', 'qué planes vencen', 'quién tiene que renovar', 'vencimientos de planes/firmas/certificados'.", parameters: { type: "object", properties: {} } } },
    { type: "function", function: { name: "ver_resumen_llenado_facturas", description: "Resumen del servicio de llenado de facturas por cuenta del cliente: cuántos clientes en cada modalidad de cobro (combo, pack, por unidad, semestral, gratuito) e ingreso mensual estimado. Usar cuando pregunten por 'llenado de facturas', 'facturación por cuenta de', ingresos de ese servicio.", parameters: { type: "object", properties: {} } } }
];

// Función para convertir herramientas de formato OpenAI/OpenRouter a la especificación nativa del SDK de Google (tipos en MAYÚSCULAS)
function convertToolsToGoogleSDK(openAiTools: any[]): any {
    const convertType = (val: string): string => {
        if (!val) return 'STRING';
        const u = val.toUpperCase();
        return u === 'ARRAY' ? 'ARRAY' : u === 'OBJECT' ? 'OBJECT' : u === 'BOOLEAN' ? 'BOOLEAN' : u === 'INTEGER' ? 'INTEGER' : u === 'NUMBER' ? 'NUMBER' : 'STRING';
    };

    const convertSchema = (schema: any): any => {
        if (!schema) return undefined;
        const newSchema: any = {
            type: convertType(schema.type)
        };
        if (schema.description) newSchema.description = schema.description;
        if (schema.enum) newSchema.enum = schema.enum;
        
        if (schema.properties) {
            newSchema.properties = {};
            for (const key in schema.properties) {
                newSchema.properties[key] = convertSchema(schema.properties[key]);
            }
        }
        if (schema.required) newSchema.required = schema.required;
        if (schema.items) newSchema.items = convertSchema(schema.items);
        
        return newSchema;
    };

    const declarations = openAiTools.map(t => {
        const fn = t.function;
        return {
            name: fn.name,
            description: fn.description,
            parameters: fn.parameters ? convertSchema(fn.parameters) : { type: 'OBJECT', properties: {} }
        };
    });

    return [{ functionDeclarations: declarations }];
}

// Función para mapear el historial compatible con OpenAI al formato Content[] estricto del SDK oficial de Google (partes alternadas)
function mapOpenAiMessagesToGoogleSDK(openAiMessages: any[]): any[] {
    const googleContents: any[] = [];

    openAiMessages.forEach(m => {
        if (m.role === 'system') return; // Se maneja vía systemInstruction

        const parts: any[] = [];

        if (m.content !== undefined && m.content !== null) {
            parts.push({ text: String(m.content) });
        }

        if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
            m.tool_calls.forEach((tc: any) => {
                let args = {};
                try {
                    args = typeof tc.function.arguments === 'string'
                        ? JSON.parse(tc.function.arguments || '{}')
                        : tc.function.arguments;
                } catch (e) {
                    console.error('Error parsing tool arguments for Google:', e);
                }
                parts.push({
                    functionCall: {
                        name: tc.function.name,
                        args: args
                    }
                });
            });
        }

        if (m.role === 'tool') {
            let responseObj = { result: m.content };
            try {
                responseObj = JSON.parse(m.content);
            } catch (e) {
                // Mantener como string si no es JSON
            }
            parts.push({
                functionResponse: {
                    name: m.name || 'unknown_tool',
                    response: typeof responseObj === 'object' ? responseObj : { result: String(m.content) }
                }
            });
        }

        // Determinar rol estricto en Google: 'user' o 'model' (las tools se envían como user)
        const role = (m.role === 'assistant') ? 'model' : 'user';

        // Evitar roles repetidos consecutivos inyectando partes consecutivas en el mismo mensaje
        const lastContent = googleContents[googleContents.length - 1];
        if (lastContent && lastContent.role === role) {
            lastContent.parts.push(...parts);
        } else if (parts.length > 0) {
            googleContents.push({
                role: role,
                parts: parts
            });
        }
    });

    return googleContents;
}

export async function processChatWithAgentLoop(chatId: string, userMessage: string): Promise<string> {
    // 1. Save user message to DB
    await saveMessage(chatId, 'user', userMessage);

    // 2. Fetch history (Increased to 10 messages for better context since Gemini has high limits)
    const history = await getChatHistory(chatId, 10);
    
    // 3. Fetch long-term memories
    const memories = await getMemories(chatId, 3);
    const memoryContext = memories.length > 0 
        ? `\nMEMORIAS:\n${memories.map(m => `- ${m.content}`).join('\n')}`
        : "";

    const messages: any[] = [
        { role: 'system', content: SYSTEM_PROMPT + memoryContext },
        ...history
    ];

    let loopCount = 0;
    const MAX_LOOPS = 10; // Increased to handle complex tool chains
    const executedToolCalls = new Set<string>();
    const GEMINI_API_KEY = getGeminiApiKey(); 
    while (loopCount < MAX_LOOPS) {
        loopCount++;
        console.log(`Agent Loop ${loopCount} for chat ${chatId}`);

        let response;
        let lastError = "";
        // --- 1. GEMINI VIGENTE VIA SDK OFICIAL (el modelo se resuelve contra la API: ver modelosGemini) ---
        if (GEMINI_API_KEY) {
            try {
                const { principal } = await modelosGemini();
                console.log(`📡 Attempting Primary (Gemini ${principal} SDK)...`);
                const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
                const model = genAI.getGenerativeModel({
                    model: principal,
                    systemInstruction: SYSTEM_PROMPT + memoryContext,
                    tools: convertToolsToGoogleSDK(toolDefinitions)
                });

                const googleHistory = mapOpenAiMessagesToGoogleSDK(messages);
                
                const result = await model.generateContent({
                    contents: googleHistory,
                    generationConfig: {
                        maxOutputTokens: 1500,
                        temperature: 0.2
                    }
                });

                const candidate = result.response?.candidates?.[0];
                const parts = candidate?.content?.parts || [];
                const text = result.response?.text();
                
                const toolCalls = parts
                    .filter((p: any) => p.functionCall)
                    .map((p: any) => ({
                        id: `call_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
                        type: 'function',
                        function: {
                            name: p.functionCall.name,
                            arguments: JSON.stringify(p.functionCall.args || {})
                        }
                    }));

                response = {
                    choices: [
                        {
                            message: {
                                role: 'assistant',
                                content: text || null,
                                ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
                            }
                        }
                    ]
                };
                console.log(`✅ Direct Gemini SDK Success`);
            } catch (error: any) {
                console.error('⚠️ Direct Gemini SDK Error:', error.message);
                avisarErrorGemini(String(error.message));
                lastError = `DirectGeminiSDK: ${error.message}`;
            }
        }

        // --- 2. OPENROUTER GEMINI (si el directo falla o no hay key) ---
        if (!response) {
            try {
                console.log(`📡 Attempting Secondary (${MODELS.openRouterGemini} via OpenRouter)...`);
                response = await openRouterClient.chat.completions.create({
                    messages: cleanMessages(messages, 15000, 20000) as any,
                    model: MODELS.openRouterGemini,
                    tools: toolDefinitions as any,
                    tool_choice: "auto",
                    max_tokens: 1500
                });
                console.log(`✅ OpenRouter Gemini Success`);
            } catch (error: any) {
                console.error('⚠️ OpenRouter Gemini Error:', error.message);
                lastError += ` | OpenRouterGemini: ${error.message}`;
            }
        }

        if (!response) {
            // --- 3. GROQ via OpenAI-compatible client (supports tool calling, free, no credits) ---
            if (groqOpenAIClient) {
                try {
                    console.log("📡 Attempting Groq (Llama 3.3 70B via OpenAI client with tools)...");
                    response = await groqOpenAIClient.chat.completions.create({
                        messages: cleanMessages(messages, 5000, 7000) as any,
                        model: MODELS.groqLlama,
                        tools: toolDefinitions as any,
                        tool_choice: "auto",
                        max_tokens: 1200,
                        temperature: 0.5,
                    });
                    console.log('✅ Groq Tool-Calling Success');
                } catch (groqError: any) {
                    console.error('⚠️ Groq Error:', groqError.message);
                    lastError += ` | Groq: ${groqError.message}`;
                }
            }
        }

        if (!response) {
            // --- 4. OPENROUTER FREE MODELS (try multiple, no credits needed) ---
            const freeModels = [
                MODELS.freeLlama,
                MODELS.freeMistral,
                MODELS.freeGemma,
            ];
            for (const freeModel of freeModels) {
                if (response) break;
                try {
                    console.log(`📡 Attempting OpenRouter Free: ${freeModel}...`);
                    response = await openRouterClient.chat.completions.create({
                        messages: cleanMessages(messages, 3000, 4000) as any,
                        model: freeModel,
                        tools: toolDefinitions as any,
                        tool_choice: "auto",
                        max_tokens: 900
                    });
                    console.log(`✅ OpenRouter Free Success (${freeModel})`);
                } catch (freeError: any) {
                    console.error(`⚠️ OpenRouter Free Error (${freeModel}):`, freeError.message);
                    lastError += ` | ${freeModel.split('/')[1]}: ${freeError.message}`;
                }
            }
        }

        if (!response) {
            // --- 5. GEMINI DE RESPALDO, SIN HERRAMIENTAS (último recurso) ---
            if (GEMINI_API_KEY) {
                try {
                    const { respaldo } = await modelosGemini();
                    console.log(`📡 Attempting Google SDK (${respaldo}, sin herramientas)...`);
                    const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
                    const model = genAI.getGenerativeModel({
                        model: respaldo,
                        systemInstruction: SYSTEM_PROMPT
                    });
                    const conversationContext = messages.map(m => `${m.role.toUpperCase()}: ${m.content}`).join('\n');
                    const result = await model.generateContent(conversationContext);
                    const text = result.response.text();
                    if (text) {
                        await saveMessage(chatId, 'assistant', text);
                        return text;
                    }
                } catch (gError: any) {
                    lastError += ` | GeminiSDK: ${gError.message}`;
                }
            }
        }

        if (!response) {
            // Build actionable error message
            const tips: string[] = [];
            if (!GEMINI_API_KEY) tips.push("• *GEMINI_API_KEY* no está configurada en Render");
            else tips.push("• *GEMINI_API_KEY* activa pero da error 400 — posiblemente caducada o inválida");
            if (!GROQ_API_KEY) tips.push("• *GROQ_API_KEY* no está configurada (crea una gratis en console.groq.com)");
            tips.push("• *OpenRouter* sin créditos — recargar $5 en openrouter.ai para Gemini, o solo configurar GROQ_API_KEY");
            return `⚠️ *Baku sin conexión de IA.*\n\n*Diagnóstico:*\n${tips.join('\n')}\n\n_Baku._`;
        }



        if (!response || !response.choices || response.choices.length === 0 || !response.choices[0].message) {
            return "Lo siento, Santiago, mi conexión con los servidores de inteligencia se interrumpió o no recibí una respuesta válida. Intenta de nuevo. Baku.";
        }

        const responseMessage = response.choices[0].message;

        // Save assistant message that may contain text and/or tool_calls
        await saveMessage(chatId, 'assistant', responseMessage.content, responseMessage.tool_calls);
        messages.push(responseMessage as any);

        if (responseMessage.tool_calls && responseMessage.tool_calls.length > 0) {
            // Loop tools
            let lastToolResponse = '';
            for (const tc of responseMessage.tool_calls) {
                const toolCall = tc as any;
                
                // Prevent duplicate tool calls in the same loop (Protection)
                const callFingerprint = `${toolCall.function.name}:${toolCall.function.arguments}`;
                if (executedToolCalls.has(callFingerprint)) {
                  console.warn(`🛑 Duplicate tool call detected: ${callFingerprint}. Breaking loop.`);
                  return responseMessage.content || "Se ha detectado un bucle de herramientas. ¿En qué más puedo ayudarte? Baku.";
                }
                executedToolCalls.add(callFingerprint);

                let toolResponse = '';
                try {
                    const functionName = toolCall.function.name;
                    // OpenRouter might pass toolCall natively or stringified
                    const args = typeof toolCall.function.arguments === 'string'
                        ? JSON.parse(toolCall.function.arguments || '{}')
                        : toolCall.function.arguments;

                    if (availableTools[functionName]) {
                        console.log(`🛠️ Executing tool: ${functionName}`, args);
                        // Execute tool
                        toolResponse = await availableTools[functionName](args, chatId);
                    } else {
                        console.warn(`Tool not found: ${functionName}`);
                        toolResponse = `Error: Tool ${functionName} not found. Baku.`;
                    }
                } catch (e: any) {
                    console.error("Tool execution error:", e);
                    toolResponse = `Error executing tool ${toolCall.function.name}: ${e.message}. Baku.`;
                }

                // Save tool response
                await saveMessage(chatId, 'tool', toolResponse, null, toolCall.id, toolCall.function.name);
                messages.push({
                    role: 'tool',
                    tool_call_id: toolCall.id,
                    name: toolCall.function.name,
                    content: toolResponse
                });
                lastToolResponse = toolResponse;
            }

            // OPTIMIZACIÓN CRÍTICA ELITE: Si el modelo solo llamó a una herramienta,
            // podemos retornar directamente la respuesta de la herramienta al usuario.
            // Esto evita una segunda llamada al LLM para "resumir" algo que ya está formateado en lenguaje natural,
            // ahorrando el 50% de tokens y previniendo bucles infinitos en modelos pequeños.
            if (responseMessage.tool_calls.length === 1 && lastToolResponse) {
                await saveMessage(chatId, 'assistant', lastToolResponse);
                return lastToolResponse;
            }
        } else {
            // No more tool calls, we are done
            return responseMessage.content || "He procesado tu solicitud, Santiago. ¿Necesitas algo más? Baku.";
        }
    }

    return "Se alcanzó el límite de pensamiento (loops) de Baku. Por favor, sé más específico. Baku.";
}


/** Fecha que manda la IA → ISO. 'AAAA-MM-DD' = sin hora (23:59 Ecuador); 'AAAA-MM-DDTHH:mm' = hora de Ecuador. */
export function vencimientoDesdeIa(dueDate: string): { venceIso: string; conHora: boolean } {
    const t = String(dueDate || '').trim();
    let m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return { venceIso: instanteEc(+m[1], +m[2] - 1, +m[3], 23, 59).toISOString(), conHora: false };
    m = t.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
    if (m && !/(Z|[+-]\d{2}:?\d{2})$/.test(t)) return { venceIso: instanteEc(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).toISOString(), conHora: true };
    const ms = Date.parse(t);
    if (!Number.isNaN(ms)) return { venceIso: new Date(ms).toISOString(), conHora: true };
    const hoy = new Date(Date.now() - 5 * 3600000);
    return { venceIso: instanteEc(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate(), 23, 59).toISOString(), conHora: false };
}
