import { Bot, InlineKeyboard, InputFile } from 'grammy';
require('dotenv').config();
import { processChatWithAgentLoop, BOT_NAME, STATUS_ICON } from './agent';
import { clearChatHistory, saveMessage } from './database';
import { getAuthUrl, setTokenFromCode, sendEmailWithAttachment } from './gmail';
import { despacharNotificaciones, iniciarDespachador, estadoCanales } from './dispatcher';
import express from 'express';
import { timingSafeEqual } from 'crypto';
import { transcribeAudioUrl, textToSpeech, updateVoiceConfig, getVoiceStatus } from './voice';
import { validateSRIPDF, ValidatedPDF } from './pdf-validator';
import { uploadToDrive } from './google-sync';
import { updateClientData, getDebtorClients, getDebtorClientsPaginated, getUpcomingDeadlines, getUpcomingDeadlinesStructured, getDatabaseSummary, getClientsStatusReport, getClientField, quickUpdateClient, markPaymentAsPaid, findClients, markPaymentsList, markDeclaration, get_sri_credential, saveDeclarationPdf, getClientDeclarationProofsList, convertMarkdownToTelegramHtml, FIELD_LABELS, FIELD_DB_MAPPING, getDeclarationYears, getDeclarationProofsByYear, saveClientSignatureP12, saveStandaloneSignatureVault, getSignaturesVaultList, downloadSignatureFileBuffer, getRecentSriInvoices, downloadClientProofFile, processAndSaveDeclarationPdf, calculateSriPenaltyText, getCajaChicaSummary, recordCajaChicaMovement, getDevolucionesIvaList, devolucionesPorTocar, obligacionesSegunRegimenBot, cambioAMensualBot, getSantiagoExecutiveCard, getClientPortalShareText, generateDailyOperationalReport, getMissingOrInvalidKeyClients, getIncompleteClients, getInternalManagementSummary, getFacturadoresSummary, getLlenadoSummary, getClientFacturadorCredentials, getRenovacionesSummary } from './database_ops';
import axios from 'axios';
import { createRouteHandler } from "uploadthing/express";
import { ourFileRouter } from "./uploadthing";
import { startCronJobs, triggerProactiveReport, buildOperationalReportKeyboard } from './cron';
import { manejarCallbackCobro, proponerCobranzaSemanal } from './cobranza_semanal';
import { COMANDOS_MENU } from './comandos';
import { mostrarCierre, manejarCallbackCierre, limpiarCacheCierre } from './cierre';
import { enviarParte } from './parte_diario';
import { intentarAnotar, mostrarPendientes, comandoAnota, manejarCallbackPendiente } from './pendientes_bot';
import { enviarResumenSemanal } from './resumen_semanal';
import { manejarCallbackClientes, cargarItems, pantallaIndice } from './clientes_botones';
import { agregarBotonesWeb, botonesActivos, ejecutarBotonWeb, PREFIJO_BOTON_WEB } from './botones_web';
import { supabase } from './supabase';
import { processPaymentReceipt } from './vision';
import { emitInvoice, getEmisorConfig, wakeUpFacturadorApi } from './sri_api';
import { generateRidePdfBuffer } from './pdf_generator';
import { maskSecret } from './redact';
import { esPopular, esEmprendedor } from './regimen';
import { calcularVencimiento, periodosEnCurso, digitosQueVencenHoy, hoyEnEcuador, textoFecha } from './vencimientos';
import { INICIO, agendaConFechas, origenPermitido } from './estado';
import { modelosGemini } from './ai';

const pendingPdfs = new Map<string, { buffer: Buffer, data: ValidatedPDF }>();

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN!;
if (!TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN must be set");

export const bot = new Bot(TELEGRAM_BOT_TOKEN);

// Security: Whitelist authorized users
// Clean quotes and whitespace from environment variable
const ALLOWED_USERS = (process.env.TELEGRAM_ALLOWED_USER_IDS || "")
  .replace(/['"]/g, '') // Remove any accidental quotes
  .split(',')
  .map(id => id.trim())
  .filter(id => id.length > 0);

// FAIL-SAFE: Always allow Santiago (ID from user report)
if (!ALLOWED_USERS.includes("1879067180")) {
  ALLOWED_USERS.push("1879067180");
}

bot.use(async (ctx, next) => {
  const userId = ctx.from?.id.toString();
  const username = ctx.from?.username || "sin_usuario";
  
  console.log(`📥 UPDATE RECEIVED: [User: ${username}] [ID: ${userId}]`);

  if (userId && ALLOWED_USERS.includes(userId)) {
    console.log(`✅ User ${userId} authorized.`);
    return await next();
  }
  
  console.warn(`⛔ ACCESS DENIED: User ${userId} (@${username}) is not in ALLOWED_USERS:`, ALLOWED_USERS);
  await ctx.reply(`Lo siento, no tienes permiso para usar este bot o tu ID (${userId}) no está en la lista blanca. Por favor, avísale a Santiago.`);
});

// Error handling: el detalle va SIEMPRE al chat del admin; a un tercero sólo se le dice que hubo un error.
const ADMIN_CHAT_ID = ALLOWED_USERS[0];

bot.catch(async (err) => {
  const ctx = err.ctx;
  console.error(`❌ CRITICAL ERROR while handling update ${ctx.update.update_id}:`, err.error);

  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const texto = ctx.message?.text || '';
  // De un comando va sólo el nombre: los argumentos pueden traer una clave.
  const origen = ctx.callbackQuery?.data ? `botón ${ctx.callbackQuery.data}`
    : texto.startsWith('/') ? texto.split(/\s+/)[0]
    : (Object.keys(ctx.update).find(k => k !== 'update_id') || 'update');
  const motivo = err.error instanceof Error ? err.error.message : String(err.error);
  const chatDelError = ctx.chat?.id?.toString() || '';
  const esAdmin = !chatDelError || chatDelError === ADMIN_CHAT_ID;

  let detalle = `⚠️ <b>Error interno</b> en <code>${esc(origen)}</code>\n<code>${esc(motivo.slice(0, 300))}</code>`;
  if (!esAdmin) detalle += `\nChat: <code>${esc(chatDelError)}</code>`;

  const avisado = await bot.api.sendMessage(ADMIN_CHAT_ID, detalle, { parse_mode: 'HTML' })
    .then(() => true)
    .catch(e => { console.error("Could not notify admin:", e); return false; });

  if (!esAdmin) {
    await ctx.reply(`Ups, ocurrió un error interno.${avisado ? ' Santiago ya fue notificado.' : ''} Baku.`)
      .catch(e => console.error("Could not send error report to user:", e));
  }
});

// ═════════════════════════════════════════════════════════════════
// ⚡ CENTRO DE CONTROL CONTABLE INTERACTIVO — BAKU 3.0 (EXECUTIVE HUBS)
// ═════════════════════════════════════════════════════════════════

// Menú principal (23-nov-2026): sólo lo de todos los días, en 3 filas de a 2.
// Los centros temáticos (SRI, finanzas, clientes, bóveda, gestión, estado) van
// en «Más opciones». Antes eran 10 botones de entrada sin prioridad.
export function buildMainMenuKeyboard(): InlineKeyboard {
    return new InlineKeyboard()
        .text('📋 Parte de hoy', 'baku_parte:hoy')
        .text('📝 Mis pendientes', 'baku_tarea:lista').row()
        .text('👥 Clientes', 'bc:i')
        .text('💳 Cobrar', 'baku_nav:pay_quick').row()
        .text('📊 Cierre del mes', 'baku_cierre:resumen')
        .text('📅 Vencimientos', 'baku_nav:deadlines').row()
        .text('➕ Más opciones', 'baku_hub:mas');
}

export function buildMasOpcionesKeyboard(): InlineKeyboard {
    return new InlineKeyboard()
        .text('🏛️ SRI', 'baku_hub:sri')
        .text('💰 Finanzas', 'baku_hub:finances').row()
        .text('👥 Portal y tarjeta', 'baku_hub:clients_crm')
        .text('🔐 Bóveda y facturación', 'baku_hub:vault_invoice').row()
        .text('🧰 Gestión', 'baku_hub:internal_mgmt')
        .text('⚡ Estado de Baku', 'baku_nav:status').row()
        .text('🔙 Menú', 'baku_nav:home');
}

// Encabezado con lo útil del día: qué dígitos del RUC vencen hoy (con el traslado
// por fin de semana ya aplicado). Cálculo puro, sin consultar la base: el menú abre al instante.
export function buildMainMenuText(ahora = new Date()): string {
    const hoy = hoyEnEcuador(ahora);
    const digitos = digitosQueVencenHoy(hoy);
    const fechaHoy = textoFecha(hoy);
    const linea = digitos.length === 0
        ? 'Hoy no vence ningún dígito.'
        : `Hoy vence el IVA del 9.º dígito <b>${digitos.join('</b> y <b>')}</b>.`;
    return `⚡ <b>${BOT_NAME}</b> · ${fechaHoy.charAt(0).toUpperCase() + fechaHoy.slice(1)}\n` +
           `${linea}\n\n` +
           `Escríbeme como a una persona: «recuérdame mañana a las 10…», un nombre o RUC, «¿quién me debe?», una nota de voz o una foto. O elige:`;
}

export async function showMainMenu(ctx: any, isEdit: boolean = false) {
    const text = buildMainMenuText();
    const kb = agregarBotonesWeb(buildMainMenuKeyboard(), await botonesActivos());
    if (isEdit) {
        try {
            await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb });
            return;
        } catch (e) {}
    }
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
}

export async function showSriHub(ctx: any, isEdit: boolean = false) {
    const text = `🏛️ <b>SRI</b>\nObligaciones, vencimientos, multas y trámites especiales.`;
    const kb = new InlineKeyboard()
        .text('📅 Vencimientos', 'baku_nav:deadlines')
        .text('🧮 Calcular multa', 'baku_sri:calculator').row()
        .text('📊 Cierre del mes', 'baku_cierre:resumen')
        .text('👴 Devolución IVA 3ra edad', 'baku_sri:devoluciones').row()
        .text('🔑 Claves SRI', 'baku_nav:sri_keys').row()
        .text('🔙 Menú', 'baku_nav:home');

    if (isEdit) {
        try {
            await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb });
            return;
        } catch (e) {}
    }
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
}

export async function showFinancesHub(ctx: any, isEdit: boolean = false) {
    const text = `💰 <b>Finanzas</b>\nCobro de honorarios, deudores y cierre del mes.`;
    const kb = new InlineKeyboard()
        .text('📊 Cierre del mes', 'baku_cierre:resumen').row()
        .text('💳 Cobrar honorarios', 'baku_nav:pay_quick')
        .text('📋 Deudores', 'baku_page_debt:1').row()
        .text('🔙 Menú', 'baku_nav:home');

    if (isEdit) {
        try {
            await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb });
            return;
        } catch (e) {}
    }
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
}

export async function showVaultInvoiceHub(ctx: any, isEdit: boolean = false) {
    const text = `🔐 <b>Bóveda y facturación</b>\nFirmas .p12, facturadores, llenado y comprobantes.`;
    const kb = new InlineKeyboard()
        .text('💼 Facturadores & Software', 'baku_cmd:facturadores_summary')
        .text('✍️ Centro de Llenado', 'baku_cmd:llenado_summary').row()
        .text('🔑 Credenciales Facturar', 'baku_cmd:get_credenciales')
        .text('🔄 Renovaciones & KYC', 'baku_cmd:renovaciones_summary').row()
        .text('🧾 Emitir Factura SRI', 'baku_cmd:create_invoice')
        .text('📁 Bóveda Firmas .p12', 'baku_cmd:browse_vault').row()
        .text('📄 Comprobantes PDF (Declaraciones)', 'baku_cmd:browse_proofs').row()
        .text('📤 Subir Firma (.p12)', 'baku_cmd:upload_p12')
        .text('🔍 Facturas Emitidas', 'baku_cmd:browse_invoices').row()
        .text('🔙 Menú', 'baku_nav:home');

    if (isEdit) {
        try {
            await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb });
            return;
        } catch (e) {}
    }
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
}

export async function showClientsCrmHub(ctx: any, isEdit: boolean = false) {
    const text = `👥 <b>Clientes</b>\nExpedientes, portal del cliente y resumen de cartera.`;
    const kb = new InlineKeyboard()
        .text('🔎 Buscar cliente', 'baku_nav:search')
        .text('🔗 Enlace al portal', 'baku_crm:share_portal').row()
        .text('📇 Mi tarjeta digital', 'baku_crm:digital_card')
        .text('📊 Resumen de cartera', 'baku_cmd:quick_report').row()
        .text('🔙 Menú', 'baku_nav:home');

    if (isEdit) {
        try {
            await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb });
            return;
        } catch (e) {}
    }
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
}

export async function showInternalManagementHub(ctx: any, isEdit: boolean = false) {
    try {
        const summary = await getInternalManagementSummary();
        const text = `🧰 <b>CENTRO DE GESTIÓN INTERNA & RESOLUCIÓN TÁCTICA</b>\n\n` +
                     `Depuración y resolución proactiva de inconsistencias operativas en la cartera:\n\n` +
                     `• 🔑 <b>Claves SRI con Observación:</b> <b>${summary.missingKeysCount}</b> clientes\n` +
                     `• 🟡 <b>Firmas .p12 por Vencer/Caducadas:</b> <b>${summary.expiringSignaturesCount}</b> archivadas\n` +
                     `• 👥 <b>Clientes con Datos Incompletos:</b> <b>${summary.incompleteClientsCount}</b> clientes\n` +
                     `• 📑 <b>Declaraciones IVA Pendientes:</b> <b>${summary.pendingIvaCount}</b> este mes\n\n` +
                     `<i>Selecciona una acción directa para resolverla de inmediato:</i>`;

        const kb = new InlineKeyboard()
            .text(`🔑 Resolver Claves SRI (${summary.missingKeysCount})`, 'baku_mgmt:missing_keys').row()
            .text(`🟡 Firmas por Caducar (${summary.expiringSignaturesCount})`, 'baku_mgmt:expiring_sigs')
            .text(`👥 Fichas Incompletas (${summary.incompleteClientsCount})`, 'baku_mgmt:incomplete').row()
            .text(`⚡ Reporte Operativo Completo`, 'baku_cmd:daily_report')
            .text(`🔙 Menú`, 'baku_nav:home');

        if (isEdit) {
            try {
                await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb });
                return;
            } catch (e) {}
        }
        await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
    } catch (err: any) {
        console.error("Error en showInternalManagementHub:", err);
        await ctx.reply(`❌ Error consultando gestión interna: ${err.message}`);
    }
}

export async function showMissingKeysWizard(ctx: any, page: number = 1, isEdit: boolean = false) {
    try {
        const list = await getMissingOrInvalidKeyClients();
        if (list.length === 0) {
            const text = `🎉 <b>¡TODAS LAS CLAVES SRI ESTÁN OPERATIVAS!</b>\n\nNo hay clientes con claves vacías, cortas o rechazadas en la base de datos. Baku.`;
            const kb = new InlineKeyboard()
                .text('🧰 Gestión Interna', 'baku_hub:internal_mgmt')
                .text('🔙 Menú', 'baku_nav:home');
            if (isEdit) {
                try { await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb }); return; } catch(e) {}
            }
            await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
            return;
        }

        const pageSize = 4;
        const totalCount = list.length;
        const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
        const safePage = Math.max(1, Math.min(page, totalPages));
        const startIdx = (safePage - 1) * pageSize;
        const currentItems = list.slice(startIdx, startIdx + pageSize);

        let msg = `🔑 <b>RESOLUTOR DE CLAVES SRI FALTANTES / OBSERVADAS</b>\n`;
        msg += `Total de clientes con observación: <b>${totalCount}</b>\n`;
        msg += `<i>Página ${safePage} de ${totalPages}</i>\n\n`;
        msg += `Toca en <b>[➕ Asignar Clave]</b> del cliente para escribir la clave directamente en el chat:\n\n`;

        const kb = new InlineKeyboard();

        currentItems.forEach((c: any, idx: number) => {
            const num = startIdx + idx + 1;
            const shortName = c.name.length > 20 ? c.name.substring(0, 18) + '…' : c.name;
            msg += `<b>${num}. ${c.name}</b>\n`;
            msg += `   🆔 <code>${c.ruc}</code> | ⚠️ <i>${c.reason}</i>\n`;

            kb.text(`➕ Asignar Clave: ${shortName}`, `baku_set_key:${c.ruc}`).row();
        });

        const navRow = [];
        if (safePage > 1) {
            navRow.push(InlineKeyboard.text('◀ Anterior', `baku_page_miss_key:${safePage - 1}`));
        }
        if (safePage < totalPages) {
            navRow.push(InlineKeyboard.text('Siguiente ▶', `baku_page_miss_key:${safePage + 1}`));
        }
        if (navRow.length > 0) {
            kb.row(...navRow);
        }

        kb.row(
            InlineKeyboard.text('🧰 Gestión Interna', 'baku_hub:internal_mgmt'),
            InlineKeyboard.text('🔙 Menú', 'baku_nav:home')
        );

        if (isEdit) {
            try {
                await ctx.editMessageText(msg, { parse_mode: 'HTML', reply_markup: kb });
                return;
            } catch (e) {}
        }
        await ctx.reply(msg, { parse_mode: 'HTML', reply_markup: kb });
    } catch (err: any) {
        console.error("Error en showMissingKeysWizard:", err);
        await ctx.reply(`❌ Error consultando claves faltantes: ${err.message}`);
    }
}

export async function showIncompleteClientsWizard(ctx: any, page: number = 1, isEdit: boolean = false) {
    try {
        const list = await getIncompleteClients();
        if (list.length === 0) {
            const text = `🎉 <b>¡TODOS LOS CLIENTES TIENEN DATOS COMPLETOS!</b>\n\nNo hay clientes sin teléfono, sin correo o sin régimen asignado. Baku.`;
            const kb = new InlineKeyboard()
                .text('🧰 Gestión Interna', 'baku_hub:internal_mgmt')
                .text('🔙 Menú', 'baku_nav:home');
            if (isEdit) {
                try { await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb }); return; } catch(e) {}
            }
            await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
            return;
        }

        const pageSize = 4;
        const totalCount = list.length;
        const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
        const safePage = Math.max(1, Math.min(page, totalPages));
        const startIdx = (safePage - 1) * pageSize;
        const currentItems = list.slice(startIdx, startIdx + pageSize);

        let msg = `👥 <b>CLIENTES CON DATOS PENDIENTES</b>\n`;
        msg += `Total con inconsistencias: <b>${totalCount}</b>\n`;
        msg += `<i>Página ${safePage} de ${totalPages}</i>\n\n`;

        const kb = new InlineKeyboard();

        currentItems.forEach((c: any, idx: number) => {
            const num = startIdx + idx + 1;
            const shortName = c.name.length > 20 ? c.name.substring(0, 18) + '…' : c.name;
            msg += `<b>${num}. ${c.name}</b>\n`;
            msg += `   🆔 <code>${c.ruc}</code> | ⚠️ <i>${c.issues.join(', ')}</i>\n\n`;

            kb.text(`✏️ Completar: ${shortName}`, `baku_hub_edit:${c.ruc}`).row();
        });

        const navRow = [];
        if (safePage > 1) {
            navRow.push(InlineKeyboard.text('◀ Anterior', `baku_page_incomp:${safePage - 1}`));
        }
        if (safePage < totalPages) {
            navRow.push(InlineKeyboard.text('Siguiente ▶', `baku_page_incomp:${safePage + 1}`));
        }
        if (navRow.length > 0) {
            kb.row(...navRow);
        }

        kb.row(
            InlineKeyboard.text('🧰 Gestión Interna', 'baku_hub:internal_mgmt'),
            InlineKeyboard.text('🔙 Menú', 'baku_nav:home')
        );

        if (isEdit) {
            try {
                await ctx.editMessageText(msg, { parse_mode: 'HTML', reply_markup: kb });
                return;
            } catch (e) {}
        }
        await ctx.reply(msg, { parse_mode: 'HTML', reply_markup: kb });
    } catch (err: any) {
        console.error("Error en showIncompleteClientsWizard:", err);
        await ctx.reply(`❌ Error consultando clientes incompletos: ${err.message}`);
    }
}

export async function showInteractivePenalties(ctx: any, isEdit: boolean = false) {
    const text = `🧮 <b>CALCULADORA DE MULTAS & RIESGO FISCAL SRI</b>\n\n` +
                 `Calcula la sanción estimada por declaraciones atrasadas (multa base legal Art. 100 LRTI + interés fiscal sobre ventas):\n\n` +
                 `<i>Selecciona un escenario rápido o elige un cálculo a la medida:</i>`;
    const kb = new InlineKeyboard()
        .text('1 Mes (Sin Ventas)', 'baku_calc:1:sin_ventas:0')
        .text('3 Meses (Sin Ventas)', 'baku_calc:3:sin_ventas:0').row()
        .text('6 Meses (Sin Ventas)', 'baku_calc:6:sin_ventas:0')
        .text('12 Meses (Sin Ventas)', 'baku_calc:12:sin_ventas:0').row()
        .text('1 Mes ($1,000 Ventas)', 'baku_calc:1:con_ventas:1000')
        .text('3 Meses ($3,000 Ventas)', 'baku_calc:3:con_ventas:3000').row()
        .text('✍️ Personalizado', 'baku_calc:custom')
        .text('🔙 Hub Tributario', 'baku_hub:sri');

    if (isEdit) {
        try {
            await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb });
            return;
        } catch (e) {}
    }
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
}

export async function showCajaChicaBalance(ctx: any, isEdit: boolean = false) {
    try {
        const { session } = await getCajaChicaSummary();
        const totalNeto = (session.montoInicial || 0) + (session.montoEfectivoCalculado || 0);
        
        let msg = `💵 <b>SALDO & ARQUEO DE CAJA CHICA</b>\n\n`;
        msg += `🟢 <b>Estado:</b> ${session.estado.toUpperCase()}\n`;
        msg += `📅 <b>Apertura:</b> ${session.fechaApertura}\n\n`;
        msg += `💰 <b>Fondo Base Inicial:</b> $${(session.montoInicial || 0).toFixed(2)}\n`;
        msg += `💵 <b>Efectivo en Caja:</b> $${(session.montoEfectivoCalculado || 0).toFixed(2)}\n`;
        msg += `🏢 <b>Transferencias/Bancos:</b> $${(session.montoTransferenciasCalculado || 0).toFixed(2)}\n`;
        msg += `💳 <b>Cobros con Tarjeta:</b> $${(session.montoTarjetasCalculado || 0).toFixed(2)}\n`;
        msg += `🔻 <b>Total Egresos Registrados:</b> $${(session.montoEgresosCalculado || 0).toFixed(2)}\n`;
        msg += `━━━━━━━━━━━━━━━━━━━━━\n`;
        msg += `💎 <b>EFECTIVO TOTAL EN MANO:</b> <b>$${totalNeto.toFixed(2)}</b>\n\n`;

        const recentMovs = (session.movimientos || []).slice(0, 4);
        if (recentMovs.length > 0) {
            msg += `📋 <b>Últimos Movimientos:</b>\n`;
            recentMovs.forEach((m: any) => {
                const icon = m.tipo === 'ingreso' ? '🟢' : '🔴';
                const sign = m.tipo === 'ingreso' ? '+' : '-';
                msg += `${icon} <b>${sign}$${m.monto.toFixed(2)}</b> — ${m.concepto} [${m.formaPago}]\n`;
                msg += `   <i>${m.fechaHora}</i>\n`;
            });
            msg += `\n`;
        } else {
            msg += `<i>No hay movimientos registrados hoy en caja chica.</i>\n\n`;
        }

        const kb = new InlineKeyboard()
            .text('➕ Ingreso (Cobro)', 'baku_caja_add:ingreso')
            .text('🔴 Egreso (Gasto)', 'baku_caja_add:egreso').row()
            .text('🔄 Refrescar Saldo', 'baku_caja:balance')
            .text('🔙 Hub Finanzas', 'baku_hub:finances');

        if (isEdit) {
            try {
                await ctx.editMessageText(msg, { parse_mode: 'HTML', reply_markup: kb });
                return;
            } catch (e) {}
        }
        await ctx.reply(msg, { parse_mode: 'HTML', reply_markup: kb });
    } catch (e: any) {
        console.error("Error showing caja chica balance:", e);
        await ctx.reply(`❌ Error al consultar caja chica: ${e.message}`);
    }
}

export async function showInteractiveDebtors(ctx: any, page: number = 1, isEdit: boolean = false) {
    try {
        const data = await getDebtorClientsPaginated(page, 4);
        if (data.totalCount === 0) {
            const text = `🎉 <b>¡CARTERA TOTALMENTE AL DÍA!</b>\n\nNo existen clientes con honorarios pendientes registrados. Baku.`;
            const kb = new InlineKeyboard().text('🔙 Menú', 'baku_nav:home');
            if (isEdit) {
                await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb });
            } else {
                await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
            }
            return;
        }

        let msg = `💰 <b>DEUDORES & CARTERA PENDIENTE</b>\n`;
        msg += `Total por cobrar: <b>$${data.totalDebt.toFixed(2)}</b> (${data.totalCount} clientes)\n`;
        msg += `<i>Página ${data.page} de ${data.totalPages}</i>\n\n`;

        const kb = new InlineKeyboard();

        data.items.forEach((c: any, idx: number) => {
            const debt = (c.clientDebt || 0).toFixed(2);
            const shortName = c.name.length > 20 ? c.name.substring(0, 18) + '…' : c.name;
            msg += `<b>${(data.page - 1) * 4 + idx + 1}. ${c.name}</b>\n`;
            msg += `   🆔 <code>${c.ruc}</code> | Saldo: <b>$${debt}</b> [${c.typeLabel}]\n\n`;

            kb.text(`💵 Cobrar: ${shortName} ($${debt})`, `baku_hub_pay:${c.ruc}`).row();
        });

        const navRow = [];
        if (data.page > 1) {
            navRow.push(InlineKeyboard.text('◀ Anterior', `baku_page_debt:${data.page - 1}`));
        }
        if (data.page < data.totalPages) {
            navRow.push(InlineKeyboard.text('Siguiente ▶', `baku_page_debt:${data.page + 1}`));
        }
        if (navRow.length > 0) {
            kb.row(...navRow);
        }

        kb.row(
            InlineKeyboard.text('🔄 Refrescar', `baku_page_debt:${data.page}`),
            InlineKeyboard.text('🔙 Hub Finanzas', 'baku_hub:finances')
        );
        kb.row(InlineKeyboard.text('🔙 Menú', 'baku_nav:home'));

        if (isEdit) {
            try {
                await ctx.editMessageText(msg, { parse_mode: 'HTML', reply_markup: kb });
                return;
            } catch (e: any) {}
        }
        await ctx.reply(msg, { parse_mode: 'HTML', reply_markup: kb });
    } catch (err: any) {
        console.error("Error en showInteractiveDebtors:", err);
        await ctx.reply(`❌ Error consultando deudores: ${err.message}`);
    }
}

export async function showInteractiveDeadlines(ctx: any, isEdit: boolean = false) {
    try {
        const data = await getUpcomingDeadlinesStructured();
        let msg = `⏰ <b>VENCIMIENTOS SRI — CALENDARIO INTERACTIVO</b>\n\n`;
        const kb = new InlineKeyboard();

        if (data.today.length > 0) {
            msg += `🔥 <b>¡VENCEN HOY (${data.today.length})!</b>\n`;
            data.today.forEach((c: any) => {
                const shortName = c.name.length > 18 ? c.name.substring(0, 16) + '…' : c.name;
                const status = c.isDone ? '✅ Declarado' : '❌ PENDIENTE';
                msg += `• <b>${c.name}</b> (Día ${c.dueDay}) → ${status}\n`;
                kb.text(`👤 ${shortName} (${status})`, `baku_hub_profile:${c.ruc}`).row();
            });
            msg += `\n`;
        }

        if (data.thisWeek.length > 0) {
            msg += `📅 <b>PRÓXIMOS 7 DÍAS (${data.thisWeek.length}):</b>\n`;
            data.thisWeek.slice(0, 6).forEach((c: any) => {
                const shortName = c.name.length > 18 ? c.name.substring(0, 16) + '…' : c.name;
                const status = c.isDone ? '✅' : '⏳';
                msg += `• Día ${c.dueDay}: ${c.name} [${c.typeLabel}] ${status}\n`;
                kb.text(`Día ${c.dueDay}: ${shortName} ${status}`, `baku_hub_profile:${c.ruc}`).row();
            });
            if (data.thisWeek.length > 6) {
                msg += `<i>... y ${data.thisWeek.length - 6} más esta semana.</i>\n`;
            }
            msg += `\n`;
        }

        if (data.today.length === 0 && data.thisWeek.length === 0) {
            msg += `✨ <i>No hay vencimientos pendientes para los próximos 7 días. ¡Todo al día!</i>\n\n`;
        }

        kb.row(
            InlineKeyboard.text('🔄 Refrescar', 'baku_nav:deadlines'),
            InlineKeyboard.text('🔙 Hub Tributario', 'baku_hub:sri')
        );
        kb.row(InlineKeyboard.text('🔙 Menú', 'baku_nav:home'));

        if (isEdit) {
            try {
                await ctx.editMessageText(msg, { parse_mode: 'HTML', reply_markup: kb });
                return;
            } catch (e) {}
        }
        await ctx.reply(msg, { parse_mode: 'HTML', reply_markup: kb });
    } catch (err: any) {
        console.error("Error en showInteractiveDeadlines:", err);
        await ctx.reply(`❌ Error consultando vencimientos: ${err.message}`);
    }
}

export async function showInteractiveSignaturesVault(ctx: any, page: number = 1, isEdit: boolean = false) {
    try {
        const list = await getSignaturesVaultList();
        if (list.length === 0) {
            const text = `🔐 <b>BÓVEDA DIGITAL DE FIRMAS VACÍA</b>\n\n` +
                         `No tienes firmas electrónicas (.p12) respaldadas aún.\n\n` +
                         `Para respaldar una firma, simplemente arrastra o envía el archivo <code>.p12</code> o <code>.pfx</code> a este chat de Telegram.`;
            const kb = new InlineKeyboard()
                .text('📤 Subir Firma (.p12)', 'baku_cmd:upload_p12').row()
                .text('🔙 Menú', 'baku_nav:home');
            if (isEdit) {
                try { await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb }); return; } catch(e) {}
            }
            await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
            return;
        }

        const pageSize = 4;
        const totalCount = list.length;
        const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
        const safePage = Math.max(1, Math.min(page, totalPages));
        const startIdx = (safePage - 1) * pageSize;
        const currentItems = list.slice(startIdx, startIdx + pageSize);

        const vigentes = list.filter(s => s.status === 'vigente').length;
        const porVencer = list.filter(s => s.status === 'por_vencer').length;
        const caducadas = list.filter(s => s.status === 'caducada').length;

        let msg = `🔐 <b>BÓVEDA DIGITAL DE FIRMAS ELECTRÓNICAS</b>\n`;
        msg += `Total archivadas: <b>${totalCount}</b>\n`;
        msg += `🟢 Vigentes: <b>${vigentes}</b> | 🟡 Por vencer (30d): <b>${porVencer}</b> | 🔴 Caducadas: <b>${caducadas}</b>\n`;
        msg += `<i>Página ${safePage} de ${totalPages}</i>\n\n`;

        const kb = new InlineKeyboard();

        currentItems.forEach((sig: any, idx: number) => {
            const num = startIdx + idx + 1;
            let icon = '🟢';
            let expBadge = 'Vigente';
            if (sig.status === 'caducada') {
                icon = '🔴';
                expBadge = 'Caducada';
            } else if (sig.status === 'por_vencer') {
                icon = '🟡';
                expBadge = `${sig.daysRemaining}d restantes`;
            } else if (sig.daysRemaining !== null) {
                expBadge = `${sig.daysRemaining}d restantes`;
            }

            const shortName = sig.name.length > 20 ? sig.name.substring(0, 18) + '…' : sig.name;
            const vaultBadge = sig.isStandalone ? ' [Solo Respaldo]' : ' [Contable]';

            msg += `<b>${num}. ${icon} ${sig.name}</b>${vaultBadge}\n`;
            msg += `   🆔 <code>${sig.ruc}</code> | 📁 <code>${sig.fileName}</code>\n`;
            msg += `   ⏳ <i>${expBadge}</i>\n\n`;

            kb.text(`📥 Descargar: ${shortName}`, `baku_dl_sig:${sig.id}`).row();
            kb.text(`🔑 Ver Clave`, `baku_key_sig:${sig.id}`);
            if (sig.phone) {
                const cleanPhone = sig.phone.replace(/\D/g, '');
                const ecPhone = cleanPhone.startsWith('0') ? '593' + cleanPhone.substring(1) : (cleanPhone.startsWith('593') ? cleanPhone : '593' + cleanPhone);
                kb.url(`📲 WhatsApp`, `https://wa.me/${ecPhone}`);
            }
            kb.row();
        });

        const navRow = [];
        if (safePage > 1) {
            navRow.push(InlineKeyboard.text('◀ Anterior', `baku_page_vault:${safePage - 1}`));
        }
        if (safePage < totalPages) {
            navRow.push(InlineKeyboard.text('Siguiente ▶', `baku_page_vault:${safePage + 1}`));
        }
        if (navRow.length > 0) {
            kb.row(...navRow);
        }

        kb.row(
            InlineKeyboard.text('📤 Subir Otra Firma', 'baku_cmd:upload_p12'),
            InlineKeyboard.text('🔙 Menú', 'baku_nav:home')
        );

        if (isEdit) {
            try {
                await ctx.editMessageText(msg, { parse_mode: 'HTML', reply_markup: kb });
                return;
            } catch (e: any) {}
        }
        await ctx.reply(msg, { parse_mode: 'HTML', reply_markup: kb });
    } catch (err: any) {
        console.error("Error en showInteractiveSignaturesVault:", err);
        await ctx.reply(`❌ Error consultando Bóveda de Firmas: ${err.message}`);
    }
}

// Base commands & Tactical Center
bot.command(['start', 'menu', 'panel', 'ayuda', 'help'], async (ctx) => {
    await showMainMenu(ctx, false);
});

bot.command(['gestion', 'gestioninterna', 'alertas', 'inconsistencias'], async (ctx) => {
    await ctx.replyWithChatAction('typing');
    await showInternalManagementHub(ctx, false);
});

bot.command(['claves', 'srikeys', 'claves_sri'], async (ctx) => {
    await ctx.replyWithChatAction('typing');
    await showMissingKeysWizard(ctx, 1, false);
});

bot.command(['firmas', 'boveda'], async (ctx) => {
    await ctx.replyWithChatAction('typing');
    await showInteractiveSignaturesVault(ctx, 1, false);
});

bot.command('cobranza', async (ctx) => {
    await ctx.replyWithChatAction('typing');
    await showInteractiveDebtors(ctx, 1, false);
});

bot.command('vencimientos', async (ctx) => {
    await ctx.replyWithChatAction('typing');
    await showInteractiveDeadlines(ctx, false);
});

bot.command('resumen', async (ctx) => {
    await ctx.replyWithChatAction('typing');
    const summary = await getDatabaseSummary();
    const kb = new InlineKeyboard()
        .text('💰 Ver Deudores', 'baku_page_debt:1')
        .text('⏰ Vencimientos', 'baku_nav:deadlines').row()
        .text('🔙 Menú', 'baku_nav:home');
    await ctx.reply(convertMarkdownToTelegramHtml(summary), { parse_mode: 'HTML', reply_markup: kb });
});

bot.command(['facturadores', 'software'], async (ctx) => {
    await ctx.replyWithChatAction('typing');
    const f = await getFacturadoresSummary();
    const text = 
        `💼 <b>CONTROL DE FACTURADORES & SOFTWARE ELECTRÓNICO</b>\n\n` +
        `👥 <b>Total Clientes en Sistema:</b> ${f.totalClients}\n` +
        `🔐 <b>Con Firma Guardada (.p12):</b> ${f.withSignatureCount}\n` +
        `⚠️ <b>Sin Firma Guardada:</b> ${f.sinFirmaCount} <i>(Controlables para planes/SRI)</i>\n` +
        `👔 <b>Particulares / Otro Contador:</b> ${f.externalAccountantCount}\n\n` +
        `📊 <b>Distribución por Facturador:</b>\n` +
        `• 🌟 <b>Talonario Amigo:</b> ${f.softwareBreakdown.talonario}\n` +
        `• 🏛️ <b>Facturador SRI Gratuito:</b> ${f.softwareBreakdown.sriGratuito} <i>(Ilimitado)</i>\n` +
        `• ⚡ <b>Ecuafact:</b> ${f.softwareBreakdown.ecuafact}\n` +
        `• 🛡️ <b>Zifact:</b> ${f.softwareBreakdown.zifact}\n` +
        `• 📦 <b>Otros / Locales:</b> ${f.softwareBreakdown.otros}\n\n` +
        (f.expiringPlans.length > 0 ? `⏰ <b>Planes por Vencer (<=30d):</b>\n` + f.expiringPlans.slice(0, 5).map((p: any) => `• ${p.name} (${p.software}): <b>${p.status}</b>`).join('\n') + '\n\n' : '✅ <i>No hay planes de software por vencer en los próximos 30 días.</i>\n\n') +
        (f.lowDocsPlans.length > 0 ? `📉 <b>Bajos en Comprobantes (<=15):</b>\n` + f.lowDocsPlans.slice(0, 5).map((p: any) => `• ${p.name}: Quedan <b>${p.remaining}</b> docs`).join('\n') + '\n\n' : '') +
        `💡 <i>Para consultar o copiar credenciales escribe:</i> <code>/credenciales [nombre o RUC]</code>`;

    const kb = new InlineKeyboard()
        .text('🔑 Consultar Credenciales', 'baku_cmd:get_credenciales')
        .text('✍️ Centro de Llenado', 'baku_cmd:llenado_summary').row()
        .text('🔄 Renovaciones Críticas', 'baku_cmd:renovaciones_summary')
        .text('🔙 Menú', 'baku_nav:home');

    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
});

bot.command(['llenado', 'facturas_llenado'], async (ctx) => {
    await ctx.replyWithChatAction('typing');
    const l = await getLlenadoSummary();
    const text = 
        `✍️ <b>CENTRO DE LLENADO DE FACTURAS</b>\n\n` +
        `Control operativo y contable de emisión por cuenta del cliente:\n\n` +
        `📦 <b>Modalidades de Cobro:</b>\n` +
        `• 🌟 <b>Combo $10/mes:</b> ${l.comboCount} clientes <i>($5 decl + $5 fac, ej. Camba Paola)</i>\n` +
        `• 📦 <b>Pack $5/mes (hasta 5):</b> ${l.pack5Count} clientes\n` +
        `• 🎯 <b>Por Unidad ($2/fac):</b> ${l.unitCount} clientes <i>(ej. Pinea)</i>\n` +
        `• 🗓️ <b>Lote Semestral:</b> ${l.semestralCount} clientes <i>(ej. Wilmer - acumulado)</i>\n` +
        `• 🏛️ <b>SRI Gratuito / Directo:</b> ${l.freeCount} clientes\n\n` +
        `💰 <b>Ingreso Mensual Estimado Llenado:</b> <b>$${l.estimatedMonthlyRevenue.toFixed(2)} USD</b>\n\n` +
        (l.specialClients.length > 0 ? `👥 <b>Clientes Destacados en Servicio:</b>\n` + l.specialClients.map((c: any) => `• ${c.name}: <code>${c.mode}</code>`).join('\n') + '\n\n' : '') +
        `💡 <i>Para ver credenciales de acceso al software de un cliente:</i> <code>/credenciales [RUC]</code>`;

    const kb = new InlineKeyboard()
        .text('🔑 Consultar Credenciales', 'baku_cmd:get_credenciales')
        .text('💼 Facturadores & Software', 'baku_cmd:facturadores_summary').row()
        .text('🔙 Menú', 'baku_nav:home');

    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
});

bot.command(['credenciales', 'clave_facturador', 'claves_facturacion'], async (ctx) => {
    await ctx.replyWithChatAction('typing');
    const chatId = ctx.chat.id.toString();
    const text = ctx.message?.text || '';
    const args = text.split(/\s+/).slice(1);

    if (args.length === 0) {
        pendingDialogs.set(chatId, {
            type: 'get_credenciales',
            chatId,
            step: 'ask_client_name',
            data: {}
        });
        await ctx.reply('🔍 <b>CONSULTA DE CREDENCIALES NIVEL CONTADOR</b>\n\nEscribe el nombre o RUC del cliente para obtener sus accesos al software, portal y SRI:', { parse_mode: 'HTML' });
        return;
    }

    const query = args.join(' ');
    const res = await getClientFacturadorCredentials(query);
    if (!res.ok) {
        await ctx.reply(res.message);
        return;
    }

    const kb = new InlineKeyboard()
        .text('🔍 Buscar Otro Cliente', 'baku_cmd:get_credenciales')
        .text('💼 Facturadores', 'baku_cmd:facturadores_summary').row()
        .text('🔙 Menú', 'baku_nav:home');

    await ctx.reply(res.message, { parse_mode: 'HTML', reply_markup: kb, link_preview_options: { is_disabled: true } });
});

bot.command(['renovaciones', 'vencimientos_planes', 'kyc'], async (ctx) => {
    await ctx.replyWithChatAction('typing');
    const r = await getRenovacionesSummary();
    const text = 
        `🔄 <b>PANEL DE RENOVACIONES CRÍTICAS & KYC</b>\n\n` +
        `Alertas oportunas para contactar al cliente antes de que interrumpa su facturación o declaraciones:\n\n` +
        `💻 <b>Planes de Facturador por Vencer (<=30d):</b>\n` +
        (r.expiringPlans.length > 0 ? r.expiringPlans.slice(0, 7).map((p: any) => `• <b>${p.name}</b> (${p.software}): ${p.diffDays <= 0 ? '⚠️ VENCIDO' : `⏳ ${p.diffDays} días`}`).join('\n') : '• ✅ Ninguno en riesgo.') + '\n\n' +
        `🔐 <b>Firmas Electrónicas por Vencer (<=30d):</b>\n` +
        (r.expiringSignatures.length > 0 ? r.expiringSignatures.slice(0, 7).map((s: any) => `• <b>${s.name}</b>: ${s.diffDays <= 0 ? '⚠️ CADUCADA' : `⏳ ${s.diffDays} días`}`).join('\n') : '• ✅ Todas al día.') + '\n\n' +
        `📜 <b>Certificados RUC Caducados / Por Renovar (>75d):</b>\n` +
        (r.expiringRucCerts.length > 0 ? r.expiringRucCerts.slice(0, 7).map((c: any) => `• <b>${c.name}</b>: <code>${c.status}</code> (${c.ageDays}d desde emisión)`).join('\n') : '• ✅ Todos vigentes.') + '\n\n' +
        `💡 <i>El Certificado de RUC del SRI tiene validez oficial de 3 meses (90 días).</i>`;

    const kb = new InlineKeyboard()
        .text('💼 Ver Facturadores', 'baku_cmd:facturadores_summary')
        .text('🔑 Credenciales', 'baku_cmd:get_credenciales').row()
        .text('🔙 Menú', 'baku_nav:home');

    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
});

bot.command(['facturar', 'factura', 'emitir'], async (ctx) => {
    await ctx.replyWithChatAction('typing');
    const chatId = ctx.chat.id.toString();
    const text = ctx.message?.text || '';
    const args = text.split(/\s+/).slice(1);

    if (args.length === 0) {
        await showOperationalMenu(ctx);
        return;
    }

    const query = args[0];
    const clients = await findClients(query);
    if (clients.length === 0) {
        await ctx.reply(`🔍 No encontré ningún cliente que coincida con "${query}". Intenta con su RUC o parte de su nombre.`);
        return;
    }

    const client = clients[0];
    const amount = args[1] ? parseFloat(args[1].replace('$', '')) : 5.00;
    const concept = args.slice(2).join(' ') || 'Servicios Profesionales de Asesoría Contable';

    pendingDialogs.set(chatId, {
        type: 'create_invoice',
        chatId,
        step: 'ask_invoice_payment_method',
        client,
        data: {
            invoiceConcept: concept,
            invoiceAmount: isNaN(amount) ? 5.00 : amount
        }
    });

    const kb = new InlineKeyboard()
        .text('💵 Efectivo (01)', 'baku_inv_pay:01').row()
        .text('🏢 Transferencia / Depósito (20)', 'baku_inv_pay:20').row()
        .text('💳 Tarjeta de Crédito (19)', 'baku_inv_pay:19').row()
        .text('❌ Cancelar', 'baku_cancel');

    await ctx.reply(
        `🧾 <b>EMISIÓN DE FACTURA ELECTRÓNICA SRI (RENDER.COM)</b>\n\n` +
        `👤 <b>Cliente:</b> ${client.name}\n` +
        `🆔 <b>RUC:</b> <code>${client.ruc}</code>\n` +
        `💰 <b>Monto:</b> $${(isNaN(amount) ? 5.00 : amount).toFixed(2)} USD\n` +
        `📝 <b>Concepto:</b> ${concept}\n\n` +
        `Selecciona la forma de pago para autorizar ante el SRI:`,
        { parse_mode: 'HTML', reply_markup: kb }
    );
});

bot.command('clear', async (ctx) => {
  if (ctx.chat) {
    await clearChatHistory(ctx.chat.id.toString());
    await ctx.reply('La memoria de nuestra conversación ha sido borrada permanentemente.');
  }
});

bot.command('authgmail', async (ctx) => {
  const url = getAuthUrl();
  await ctx.reply(`Para permitir que el bot lea tus correos, por favor entra al siguiente enlace y autoriza a tu cuenta de Google:\n\n${url}\n\nDespués de autorizar, la página te redirigirá. ¡Copia el texto después de \`code=\` en la barra de direcciones y mándamelo usando el comando:\n/setgmailcode TU_CODIGO`);
});

bot.command('setgmailcode', async (ctx) => {
  const chatId = ctx.chat.id.toString();
  const code = ctx.match;
  if (!code) {
    return ctx.reply('Por favor dame el código. Ejemplo: /setgmailcode 4/0AeaYSHC...');
  }

  await ctx.replyWithChatAction('typing');
  try {
    await setTokenFromCode(chatId, code as string);
    await ctx.reply('¡Listo! Has autorizado tu cuenta de Google perfectamente. Ahora puedes pedirme "Lee mis correos sin leer".');
  } catch (err: any) {
    await ctx.reply('Error autorizando tu cuenta: ' + err.message);
  }
});

bot.command('setelevenlabs', async (ctx) => {
    const key = ctx.match;
    if (!key) return ctx.reply('Uso: /setelevenlabs TU_CLAVE_API');
    updateVoiceConfig(key as string);
    await ctx.reply('✅ Clave de ElevenLabs actualizada. Baku.');
});

bot.command('setvoice', async (ctx) => {
    const voiceId = ctx.match;
    if (!voiceId) return ctx.reply('Uso: /setvoice ID_DE_VOZ');
    updateVoiceConfig(undefined, voiceId as string);
    await ctx.reply(`✅ Voz de ElevenLabs cambiada a: ${voiceId}. Baku.`);
});

bot.command('status', async (ctx) => {
    const vStatus = await getVoiceStatus();
    let statusMsg = "📊 <b>ESTADO DEL SISTEMA:</b>\n\n";
    statusMsg += `🎙️ ElevenLabs: ${vStatus.elevenLabs ? '✅ Conectado' : '❌ Sin Clave'}\n`;
    statusMsg += `🆕 Voz Actual: <code>${vStatus.voiceId}</code>\n`;
    statusMsg += `☁️ Google TTS: ${vStatus.googleCloud ? '✅ Activo (Respaldo)' : '⚠️ No configurado'}\n`;
    statusMsg += `🧠 Groq: ✅ Activo\n`;
    statusMsg += "\nBaku.";
    await ctx.reply(statusMsg, { parse_mode: 'HTML' });
});

bot.command('testcron', async (ctx) => {
    await ctx.reply('⏳ Forzando la generación del reporte proactivo matutino. Por favor espera...');
    await triggerProactiveReport(bot, ctx.chat.id.toString());
});

bot.command(['lunes', 'cobranza_semanal'], async (ctx) => {
    await proponerCobranzaSemanal(bot, ctx.chat.id.toString());
});

bot.command('cierre', async (ctx) => {
    await mostrarCierre(ctx, false);
});

// /pendientes y /anota — lo que Santiago le pide a Baku que le recuerde (src/pendientes.ts).
// /clientes — navegar los clientes con botones (por letra, dígito, tipo).
bot.command('clientes', async (ctx) => {
    try {
        const p = pantallaIndice(await cargarItems(true));
        await ctx.reply(p.texto, { parse_mode: 'HTML', reply_markup: p.kb });
    } catch (e: any) {
        console.error('❌ /clientes:', e);
        await ctx.reply('No pude cargar los clientes ahora. Prueba de nuevo en un momento.');
    }
});

bot.command('semana', async (ctx) => {
    try {
        await ctx.replyWithChatAction('typing');
        await enviarResumenSemanal(ctx.api, ctx.chat.id);
    } catch (e: any) {
        console.error('❌ /semana:', e);
        await ctx.reply('No pude armar el resumen de la semana ahora. Prueba más tarde.');
    }
});
bot.command('pendientes', async (ctx) => {
    await mostrarPendientes(ctx);
});
bot.command('anota', async (ctx) => {
    await comandoAnota(ctx, String(ctx.match || ''));
});

// /hoy — el parte del día a pedido (el mismo que llega lun–vie 07:45).
bot.command('hoy', async (ctx) => {
    try {
        await ctx.replyWithChatAction('typing');
        await enviarParte(ctx.api, ctx.chat.id, 'manana');
    } catch (error: any) {
        console.error('❌ /hoy:', error);
        await ctx.reply('No pude armar el parte del día ahora. Probá /cierre mientras tanto.');
    }
});

bot.command('comprobantes', async (ctx) => {
    const chatId = ctx.chat.id.toString();
    pendingDialogs.set(chatId, { type: 'browse_proofs', chatId, step: 'ask_client_name', data: {} });
    await ctx.reply('📄 ¿De qué cliente deseas consultar comprobantes de declaración? (Escribe el nombre o RUC):');
});

bot.command('reporte', async (ctx) => {
    await ctx.reply('⏳ Comandante, estoy preparando y consolidando el reporte operativo en tiempo real. Un momento...');
    await triggerProactiveReport(bot, ctx.chat.id.toString());
});


// ─────────────────────────────────────────────────────────
// PRE-AI SHORTCUT ENGINE — Zero tokens, instant responses
// Now with inline keyboard disambiguation — no context loss!
// ─────────────────────────────────────────────────────────

/** Builds a Telegram inline keyboard for client selection */
function buildClientKeyboard(clients: any[]): InlineKeyboard {
    const kb = new InlineKeyboard();
    clients.slice(0, 8).forEach(c => {
        const baseName = c.name.split(' ').slice(0, 3).join(' ');
        const label = c.trade_name
            ? `${baseName} · ${c.trade_name.split(' ')[0]}`
            : baseName;
        kb.text(`👤 ${label.substring(0, 30)}`, `baku_sel:${c.ruc}`).row();
    });
    kb.text('❌ Cancelar', 'baku_cancel');
    return kb;
}

/** Muestra la ficha del perfil del cliente con botones de edición */
async function showClientProfileCard(chatId: string, client: any, ctx: any) {
    const ruc = client.ruc || '';
    const regime = client.regime || 'Régimen General';
    const isPopular = esPopular(regime);
    const isEmprendedor = esEmprendedor(regime);
    const rawTaxProfile = client.tax_profile || {};
    const pase = cambioAMensualBot(client);
    // 21-dic-2026 · Obligaciones SEGÚN RÉGIMEN (mismo criterio que la web) + pase a mensual
    const obligaciones = obligacionesSegunRegimenBot(client);
    const frecuenciaEfectiva = pase?.activo
        ? 'Mensual'
        : (rawTaxProfile.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual')));
    const ivaFrequency = frecuenciaEfectiva;
    const clientStartPeriod = client.clientStartPeriod || rawTaxProfile.clientStartPeriod || 'No configurado';

    let obligationsText = '';
    if (ivaFrequency === 'Mensual') obligationsText = 'IVA Mensual';
    else if (ivaFrequency === 'Semestral') obligationsText = 'IVA Semestral';
    else obligationsText = 'Exento / Ninguno';

    let cardText = `👤 <b>EXPEDIENTE 360°: ${client.name}</b>\n`;
    if (client.trade_name) cardText += `🏢 <b>Nombre Comercial:</b> ${client.trade_name}\n`;
    cardText += `🆔 <b>RUC:</b> <code>${ruc}</code>\n`;
    cardText += `⚖️ <b>Régimen:</b> ${regime}\n`;
    cardText += `🔄 <b>Frecuencia IVA:</b> ${obligationsText}\n`;
    if (pase) {
        const fecha = pase.desde.split('-').reverse().join('/');
        cardText += pase.activo
            ? `📅 <b>Pasó a IVA mensual:</b> ${fecha} (ya declara mensual)\n`
            : `📅 <b>Pasa a IVA mensual:</b> ${fecha} (faltan ${pase.dias} día${pase.dias === 1 ? '' : 's'})\n`;
    }
    if (obligaciones.length > 0) {
        cardText += `📋 <b>Obligaciones según su régimen:</b>\n`;
        for (const o of obligaciones) {
            cardText += `  • <b>${o.label}</b> — ${o.periodo}\n`;
        }
    }
    cardText += `📅 <b>Inicio Obligaciones:</b> <code>${clientStartPeriod}</code>\n`;
    cardText += `📧 <b>Email:</b> ${client.email || '<i>(vacío)</i>'}\n`;
    const sriCred = rawTaxProfile.sriCredencial;
    let sriStatusText = '';
    if (!client.sri_password && !client.sriPassword) {
        sriStatusText = '⚪ <i>Sin clave</i>';
    } else if (sriCred?.estado === 'ok' || sriCred?.ultimo_ingreso) {
        const d = sriCred.ultimo_ingreso ? new Date(sriCred.ultimo_ingreso).toLocaleDateString('es-EC', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
        sriStatusText = `🟢 <b>Operativa</b> (Acceso SRI: ${d || 'Confirmado'})`;
    } else if (sriCred?.estado === 'incorrecta') {
        sriStatusText = `🔴 <b>Rechazada</b> (${sriCred.motivo || 'Clave errónea'})`;
    } else if (sriCred?.estado === 'bloqueada') {
        sriStatusText = `⚠️ <b>Bloqueada por SRI</b>`;
    } else if (sriCred?.estado === 'caducada') {
        sriStatusText = `🟡 <b>Caducada / Por Vencer</b>`;
    } else {
        sriStatusText = `🟡 Registrada (Pendiente verificación)`;
    }

    cardText += `🔑 <b>Clave SRI:</b> <code>${client.sri_password ? maskSecret(client.sri_password) : '<i>(vacío)</i>'}</code> (${sriStatusText})\n`;
    cardText += `🔑 <b>Clave Firma:</b> <code>${client.signature_password ? maskSecret(client.signature_password) : '<i>(vacío)</i>'}</code>\n`;
    if (client.signature_expiration) cardText += `⏳ <b>Vence Firma:</b> ${client.signature_expiration}\n`;
    if (client.notes) cardText += `📝 <b>Notas:</b> ${client.notes}\n`;

    const kb = new InlineKeyboard()
        .text('💳 Honorarios / Pagar', `baku_hub_pay:${ruc}`)
        .text('📄 Comprobantes SRI', `baku_hub_proofs:${ruc}`).row()
        .text('🔐 Firma .p12 / Bóveda', `baku_hub_p12:${ruc}`)
        .text('📲 Link Portal Cliente', `baku_hub_portal:${ruc}`).row()
        .text('👁 Ver Clave SRI', `baku_reveal_sri:${ruc}`)
        .text('👁 Ver Clave Firma', `baku_reveal_sig:${ruc}`).row()
        .text('✏️ Editar Perfil', `baku_hub_edit:${ruc}`)
        .text('📅 Próximos vencimientos', `baku_venc:${ruc}`).row()
        // Consultas oficiales del SRI: piden captcha, así que se abren en el navegador
        // (no se automatizan). El RUC va en la ficha para copiarlo.
        .url('🏛 Estado tributario (SRI)', 'https://srienlinea.sri.gob.ec/sri-en-linea/SriDeclaracionesWeb/EstadoTributario/Consultas/consultaEstadoTributario')
        .url('📜 Consulta de RUC (SRI)', 'https://srienlinea.sri.gob.ec/sri-en-linea/SriRucWeb/ConsultaRuc/Consultas/consultaRuc').row()
        .text('🔙 Menú', 'baku_nav:home');

    // Si tiene teléfono móvil válido, agregar botón directo para abrir chat de WhatsApp
    const firstPhone = Array.isArray(client.phones) ? client.phones[0] : (client.phone || client.phones || '');
    let cleanPhone = String(firstPhone).replace(/\D/g, '');
    if (cleanPhone.startsWith('09') && cleanPhone.length === 10) {
        cleanPhone = '593' + cleanPhone.substring(1);
    } else if (cleanPhone.startsWith('9') && cleanPhone.length === 9) {
        cleanPhone = '593' + cleanPhone;
    }
    if (cleanPhone.length >= 11) {
        kb.row(InlineKeyboard.url('💬 Abrir Chat de WhatsApp', `https://wa.me/${cleanPhone}`));
    }

    await ctx.reply(convertMarkdownToTelegramHtml(cardText), {
        parse_mode: 'HTML',
        reply_markup: kb
    });
}

/** Sets up a pending dialog and shows a client selection keyboard */
async function showClientSelection(
    chatId: string,
    clients: any[],
    dialogType: DialogState['type'],
    data: DialogState['data'],
    ctx: any,
    message: string = '🔍 Encontré varios clientes. Selecciona el correcto:'
) {
    pendingDialogs.set(chatId, {
        type: dialogType,
        chatId,
        step: 'select_client',
        candidates: clients,
        data
    });
    await ctx.reply(convertMarkdownToTelegramHtml(message), {
        parse_mode: 'HTML',
        reply_markup: buildClientKeyboard(clients)
    });
}

async function showOperationalMenu(ctx: any) {
    const kb = new InlineKeyboard()
        .text('🧰 Gestión Interna & Alertas', 'baku_hub:internal_mgmt').row()
        .text('👤 Expediente de Cliente', 'baku_cmd:view_profile')
        .text('💳 Registrar Pago', 'baku_cmd:reg_payment').row()
        .text('📄 Comprobantes SRI (Declaraciones)', 'baku_cmd:browse_proofs').row()
        .text('🔐 Firma .p12 / Bóveda', 'baku_cmd:upload_p12')
        .text('🧾 Facturas Emitidas (Historial)', 'baku_cmd:browse_invoices').row()
        .text('💸 Emitir Nueva Factura', 'baku_cmd:create_invoice')
        .text('🔑 Resolver Claves SRI', 'baku_mgmt:missing_keys').row()
        .text('📊 Reporte Operativo Consolidado', 'baku_cmd:quick_report');

    await ctx.reply(
        `🎯 <b>CENTRO DE OPERACIONES TÁCTICAS — SANTIAGO</b>\n\n` +
        `Selecciona una acción directa para gestionar la cartera de clientes de forma inmediata:`,
        {
            parse_mode: 'HTML',
            reply_markup: kb
        }
    );
}

async function showProofTypeSelector(chatId: string, client: any, ctx: any) {
    const kb = new InlineKeyboard()
        .text('📊 IVA (Mensual / Semestral)', 'baku_proof_type:' + client.ruc + ':IVA').row()
        .text('💰 RENTA (Anual)', 'baku_proof_type:' + client.ruc + ':RENTA').row()
        .text('❌ Cancelar', 'baku_cancel');

    await ctx.reply(
        convertMarkdownToTelegramHtml(
            '📄 <b>Comprobantes de Declaración SRI</b>\n\n' +
            '<b>Cliente:</b> ' + client.name + '\n' +
            '<b>RUC:</b> <code>' + client.ruc + '</code>\n\n' +
            'Selecciona el tipo de impuesto que deseas consultar:'
        ),
        { parse_mode: 'HTML', reply_markup: kb }
    );
}

async function showInvoicesListForClient(chatId: string, rucFilter: string | undefined, ctx: any) {
    await ctx.replyWithChatAction('typing');
    const invoices = await getRecentSriInvoices(10, rucFilter);
    if (!invoices || invoices.length === 0) {
        await ctx.reply('🧾 No se encontraron facturas autorizadas registradas.');
        return;
    }

    let msg = '🧾 <b>FACTURAS EMITIDAS AUTORIZADAS:</b>\n\n';
    const kb = new InlineKeyboard();
    invoices.forEach((inv: any) => {
        const sec = inv.secuencial;
        const total = Number(inv.total || 0).toFixed(2);
        const name = (inv.nombre_receptor || 'Cliente').substring(0, 18);
        msg += '• <b>No. ' + sec + '</b> - ' + name + ' ($' + total + ') [' + inv.fecha_emision + ']\n';
        kb.text('📥 RIDE PDF #' + sec, 'baku_inv_pdf:' + inv.clave_acceso)
          .text('📄 XML', 'baku_inv_xml:' + inv.clave_acceso).row();
    });
    kb.text('❌ Cerrar', 'baku_cancel');

    await ctx.reply(convertMarkdownToTelegramHtml(msg), {
        parse_mode: 'HTML',
        reply_markup: kb
    });
}

/**
 * Pre-AI shortcut engine. Returns true if the message was handled.
 * Uses inline keyboard buttons when multiple clients match — no context loss.
 */
async function tryDirectCommand(text: string, chatId: string, ctx: any): Promise<boolean> {
    const t = text.toLowerCase().trim();

    // Trigger operational menu
    if (['pagos', 'menú', 'menu', 'santiago', 'opciones', 'inicio', 'comenzar', 'baku', 'cliente', 'clientes'].includes(t)) {
        await showOperationalMenu(ctx);
        return true;
    }

    // Trigger internal management hub
    if (['gestion', 'gestión', 'gestion interna', 'gestión interna', 'alertas', 'inconsistencias', 'resolucion', 'resolución', 'claves'].includes(t)) {
        await showInternalManagementHub(ctx, false);
        return true;
    }

    // Trigger Facturadores & Software
    if (['facturadores', 'facturador', 'software', 'software facturación', 'software facturacion'].includes(t)) {
        await ctx.replyWithChatAction('typing');
        const f = await getFacturadoresSummary();
        const msg = 
            `💼 <b>CONTROL DE FACTURADORES & SOFTWARE ELECTRÓNICO</b>\n\n` +
            `👥 <b>Total Clientes en Sistema:</b> ${f.totalClients}\n` +
            `🔐 <b>Con Firma Guardada (.p12):</b> ${f.withSignatureCount}\n` +
            `⚠️ <b>Sin Firma Guardada:</b> ${f.sinFirmaCount} <i>(Controlables para planes/SRI)</i>\n` +
            `👔 <b>Particulares / Otro Contador:</b> ${f.externalAccountantCount}\n\n` +
            `📊 <b>Distribución por Facturador:</b>\n` +
            `• 🌟 <b>Talonario Amigo:</b> ${f.softwareBreakdown.talonario}\n` +
            `• 🏛️ <b>Facturador SRI Gratuito:</b> ${f.softwareBreakdown.sriGratuito} <i>(Ilimitado)</i>\n` +
            `• ⚡ <b>Ecuafact:</b> ${f.softwareBreakdown.ecuafact}\n` +
            `• 🛡️ <b>Zifact:</b> ${f.softwareBreakdown.zifact}\n` +
            `• 📦 <b>Otros / Locales:</b> ${f.softwareBreakdown.otros}\n\n` +
            (f.expiringPlans.length > 0 ? `⏰ <b>Planes por Vencer (<=30d):</b>\n` + f.expiringPlans.slice(0, 5).map((p: any) => `• ${p.name} (${p.software}): <b>${p.status}</b>`).join('\n') + '\n\n' : '✅ <i>No hay planes de software por vencer en los próximos 30 días.</i>\n\n') +
            (f.lowDocsPlans.length > 0 ? `📉 <b>Bajos en Comprobantes (<=15):</b>\n` + f.lowDocsPlans.slice(0, 5).map((p: any) => `• ${p.name}: Quedan <b>${p.remaining}</b> docs`).join('\n') + '\n\n' : '') +
            `💡 <i>Para consultar o copiar credenciales escribe:</i> <code>/credenciales [nombre o RUC]</code>`;
        const kb = new InlineKeyboard()
            .text('🔑 Consultar Credenciales', 'baku_cmd:get_credenciales')
            .text('✍️ Centro de Llenado', 'baku_cmd:llenado_summary').row()
            .text('🔄 Renovaciones Críticas', 'baku_cmd:renovaciones_summary')
            .text('🔙 Menú', 'baku_nav:home');
        await ctx.reply(msg, { parse_mode: 'HTML', reply_markup: kb });
        return true;
    }

    // Trigger Centro de Llenado
    if (['llenado', 'centro de llenado', 'llenado de facturas', 'facturas llenado'].includes(t)) {
        await ctx.replyWithChatAction('typing');
        const l = await getLlenadoSummary();
        const msg = 
            `✍️ <b>CENTRO DE LLENADO DE FACTURAS</b>\n\n` +
            `Control operativo y contable de emisión por cuenta del cliente:\n\n` +
            `📦 <b>Modalidades de Cobro:</b>\n` +
            `• 🌟 <b>Combo $10/mes:</b> ${l.comboCount} clientes <i>($5 decl + $5 fac, ej. Camba Paola)</i>\n` +
            `• 📦 <b>Pack $5/mes (hasta 5):</b> ${l.pack5Count} clientes\n` +
            `• 🎯 <b>Por Unidad ($2/fac):</b> ${l.unitCount} clientes <i>(ej. Pinea)</i>\n` +
            `• 🗓️ <b>Lote Semestral:</b> ${l.semestralCount} clientes <i>(ej. Wilmer - acumulado)</i>\n` +
            `• 🏛️ <b>SRI Gratuito / Directo:</b> ${l.freeCount} clientes\n\n` +
            `💰 <b>Ingreso Mensual Estimado Llenado:</b> <b>$${l.estimatedMonthlyRevenue.toFixed(2)} USD</b>\n\n` +
            (l.specialClients.length > 0 ? `👥 <b>Clientes Destacados en Servicio:</b>\n` + l.specialClients.map((c: any) => `• ${c.name}: <code>${c.mode}</code>`).join('\n') + '\n\n' : '') +
            `💡 <i>Para ver credenciales de acceso al software de un cliente:</i> <code>/credenciales [RUC]</code>`;
        const kb = new InlineKeyboard()
            .text('🔑 Consultar Credenciales', 'baku_cmd:get_credenciales')
            .text('💼 Facturadores & Software', 'baku_cmd:facturadores_summary').row()
            .text('🔙 Menú', 'baku_nav:home');
        await ctx.reply(msg, { parse_mode: 'HTML', reply_markup: kb });
        return true;
    }

    // Trigger Renovaciones & KYC
    if (['renovaciones', 'renovacion', 'renovación', 'vencimientos de planes', 'vencimientos planes', 'kyc'].includes(t)) {
        await ctx.replyWithChatAction('typing');
        const r = await getRenovacionesSummary();
        const msg = 
            `🔄 <b>PANEL DE RENOVACIONES CRÍTICAS & KYC</b>\n\n` +
            `Alertas oportunas para contactar al cliente antes de que interrumpa su facturación o declaraciones:\n\n` +
            `💻 <b>Planes de Facturador por Vencer (<=30d):</b>\n` +
            (r.expiringPlans.length > 0 ? r.expiringPlans.slice(0, 7).map((p: any) => `• <b>${p.name}</b> (${p.software}): ${p.diffDays <= 0 ? '⚠️ VENCIDO' : `⏳ ${p.diffDays} días`}`).join('\n') : '• ✅ Ninguno en riesgo.') + '\n\n' +
            `🔐 <b>Firmas Electrónicas por Vencer (<=30d):</b>\n` +
            (r.expiringSignatures.length > 0 ? r.expiringSignatures.slice(0, 7).map((s: any) => `• <b>${s.name}</b>: ${s.diffDays <= 0 ? '⚠️ CADUCADA' : `⏳ ${s.diffDays} días`}`).join('\n') : '• ✅ Todas al día.') + '\n\n' +
            `📜 <b>Certificados RUC Caducados / Por Renovar (>75d):</b>\n` +
            (r.expiringRucCerts.length > 0 ? r.expiringRucCerts.slice(0, 7).map((c: any) => `• <b>${c.name}</b>: <code>${c.status}</code> (${c.ageDays}d desde emisión)`).join('\n') : '• ✅ Todos vigentes.') + '\n\n' +
            `💡 <i>El Certificado de RUC del SRI tiene validez oficial de 3 meses (90 días).</i>`;
        const kb = new InlineKeyboard()
            .text('💼 Ver Facturadores', 'baku_cmd:facturadores_summary')
            .text('🔑 Credenciales', 'baku_cmd:get_credenciales').row()
            .text('🔙 Menú', 'baku_nav:home');
        await ctx.reply(msg, { parse_mode: 'HTML', reply_markup: kb });
        return true;
    }

    // Trigger proactive report
    if (['reporte', 'reporte matutino', 'forzar reporte', 'reporte proactivo', 'enviar reporte', 'reporte diario', '/reporte', '/reporte_diario', 'resumen diario', 'reporte operativo'].includes(t)) {
        await ctx.reply('⏳ Comandante, estoy preparando y consolidando el reporte operativo en tiempo real. Un momento...');
        await triggerProactiveReport(bot, chatId);
        return true;
    }

    // Stop identifier capture at " y " to avoid compound query false positives
    // e.g. "RUC de aleida y su clave" ➔ identifier = "aleida"
    const extractId = (raw: string): string => {
        let cleaned = raw.split(/\s+y\s+/)[0].trim();
        cleaned = cleaned.replace(/^(?:el\s+cliente|al\s+cliente|del\s+cliente|cliente|al|del|el|a)\s+/i, '').trim();
        return cleaned;
    };

    /** Handles a field read with inline disambiguation if needed */
    async function doFieldQuery(rawId: string, field: string): Promise<boolean> {
        const identifier = extractId(rawId);
        if (!identifier || identifier.length < 2) return false;
        const clients = await findClients(identifier, '*');
        if (clients.length === 0) {
            // Fallback: check SRI vault for 13-digit RUCs when field is 'sri_password'
            if (field === 'sri_password' && identifier.trim().length === 13 && /^\d+$/.test(identifier.trim())) {
                const backupCred = await get_sri_credential(identifier.trim());
                if (!backupCred.includes('\u274c No se encontr')) {
                    await ctx.reply(convertMarkdownToTelegramHtml(backupCred), { parse_mode: 'HTML' });
                    await saveMessage(chatId, 'user', text);
                    await saveMessage(chatId, 'assistant', backupCred);
                    return true;
                }
            }
            await ctx.reply(`\u274c No encontré ningún cliente con "${identifier}". Baku.`);
            return true;
        }
        if (clients.length === 1) {
            const client = clients[0];
            const result = await getClientField(client.ruc, field);
            await ctx.reply(convertMarkdownToTelegramHtml(result), { parse_mode: 'HTML' });
            
            // Save to chat history for subsequent context (e.g. "y la clave")
            await saveMessage(chatId, 'user', text);
            await saveMessage(chatId, 'assistant', result);
            
            // Si solicitó la clave de firma electrónica, enviamos también el archivo p12 adjunto
            if (field === 'electronicSignaturePassword') {
                try {
                    const { data: dbClient } = await supabase
                        .from('clients')
                        .select('signature_file')
                        .eq('id', client.id)
                        .single();

                    const sigFile = dbClient?.signature_file;
                    if (sigFile && sigFile.content && sigFile.name) {
                        const buffer = Buffer.from(sigFile.content, 'base64');
                        await ctx.replyWithDocument(new InputFile(buffer, sigFile.name), {
                            caption: `📂 Archivo de firma electrónica (.p12) de <b>${client.name}</b>`,
                            parse_mode: 'HTML'
                        });
                        console.log(`✅ Archivo de firma electrónica enviado para ${client.name}`);
                    }
                } catch (fileErr) {
                    console.error("Error al obtener o enviar el archivo de firma:", fileErr);
                }
            }
            return true;
        }
        // Multiple matches ➔ inline keyboard, preserves field context
        await showClientSelection(
            chatId, clients, 'field_query', { field },
            ctx, `🔍 Encontré <b>${clients.length}</b> clientes con "${identifier}". Selecciona el que necesitas:`
        );
        return true;
    }

    /** Handles a field write with inline disambiguation if needed */
    async function doFieldUpdate(rawId: string, field: string, value: string): Promise<boolean> {
        const identifier = extractId(rawId);
        if (!identifier || identifier.length < 2) return false;
        const clients = await findClients(identifier, 'id, name, ruc, trade_name');
        if (clients.length === 0) {
            await ctx.reply(`❌ No encontré "${identifier}". Baku.`);
            return true;
        }
        if (clients.length === 1) {
            const result = await quickUpdateClient(clients[0].ruc, field, value);
            let actionKb: InlineKeyboard | undefined = undefined;
            if (field === 'sri_password') {
                actionKb = new InlineKeyboard()
                    .text(`👤 Ver Expediente`, `baku_hub_profile:${clients[0].ruc}`)
                    .text(`🔑 Resolver Otra Clave`, 'baku_mgmt:missing_keys').row()
                    .text(`🧰 Gestión Interna`, 'baku_hub:internal_mgmt')
                    .text(`🏠 Menú Principal`, 'baku_nav:home');
            }
            await ctx.reply(convertMarkdownToTelegramHtml(result), { 
                parse_mode: 'HTML',
                reply_markup: actionKb
            });
            
            await saveMessage(chatId, 'user', text);
            await saveMessage(chatId, 'assistant', result);
            return true;
        }
        await showClientSelection(
            chatId, clients, 'field_query', { field, value },
            ctx, `🔍 Encontré <b>${clients.length}</b> coincidencias. ¿Cuál deseas editar?`
        );
        return true;
    }

    // --- FIELD WRITE shortcuts para CLAVE SRI (Evaluados antes para capturar asignaciones directas) ---
    // 1. "pon/edita/cambia/actualiza clave [sri] [de/a/al cliente] <cliente> a/:/= <clave>"
    const editClaveMatch = t.match(/(?:edita|editar|cambia|cambiar|actualiza|actualizar|pon|poner|asigna|asignar)\s+(?:la\s+)?clave\s*(?:sri)?\s*(?:de|a|al\s+cliente|del\s+cliente)?\s+(.+?)\s+(?:a|por|=|:)\s+(.+)/);
    if (editClaveMatch) return doFieldUpdate(editClaveMatch[1], 'sri_password', editClaveMatch[2].trim());

    // 2. Formato directo "clave [sri] [de/a/al cliente] <cliente> : / = <clave>"
    const directClaveAssign = t.match(/^(?:clave|clave\s+sri)\s+(?:de|a|del\s+cliente|al\s+cliente)?\s*(.+?)\s*[:=]\s*(.+)/);
    if (directClaveAssign) return doFieldUpdate(directClaveAssign[1], 'sri_password', directClaveAssign[2].trim());

    // 2b. Formato directo "credenciales [de] <cliente>" para Facturadores & Llenado
    const credsMatch = t.match(/^(?:credenciales|credencial|claves?\s+de\s+facturaci[oó]n|claves?\s+para\s+facturar|acceso\s+facturador)\s+(?:de|del\s+cliente|al\s+cliente)?\s*(.+)/);
    if (credsMatch) {
        await ctx.replyWithChatAction('typing');
        const id = extractId(credsMatch[1]);
        const res = await getClientFacturadorCredentials(id);
        if (!res.ok) {
            await ctx.reply(res.message);
        } else {
            const kb = new InlineKeyboard()
                .text('🔍 Buscar Otro', 'baku_cmd:get_credenciales')
                .text('💼 Facturadores', 'baku_cmd:facturadores_summary').row()
                .text('🔙 Menú', 'baku_nav:home');
            await ctx.reply(res.message, { parse_mode: 'HTML', reply_markup: kb, link_preview_options: { is_disabled: true } });
        }
        return true;
    }

    // 3. Formato natural "pon/poner clave [a/al cliente/de] <cliente> <clave>" (sin conector)
    const directPonClave = t.match(/^(?:pon|poner|asigna|asignar)\s+(?:la\s+)?clave\s*(?:sri)?\s*(?:a|al\s+cliente|de|del\s+cliente)?\s+(.+?)\s+([A-Za-z0-9_@#$%*!.-]{4,})$/);
    if (directPonClave) return doFieldUpdate(directPonClave[1], 'sri_password', directPonClave[2].trim());

    // --- FIELD READ shortcuts ---
    const claveMatch = t.match(/(?:clave\s*(?:sri)?|sri)\s+de\s+(.+)/);
    if (claveMatch) {
        const inner = claveMatch[1].trim();
        const spaceIdx = inner.lastIndexOf(' ');
        if (spaceIdx > 1) {
            const potentialId = inner.substring(0, spaceIdx).trim();
            const potentialKey = inner.substring(spaceIdx + 1).trim();
            if (potentialKey.length >= 4 && !['del', 'sri', 'favor', 'baku'].includes(potentialKey.toLowerCase())) {
                const candClients = await findClients(extractId(potentialId), 'id, name, ruc');
                if (candClients.length > 0) {
                    return doFieldUpdate(potentialId, 'sri_password', potentialKey);
                }
            }
        }
        return doFieldQuery(claveMatch[1], 'sri_password');
    }

    const iessMatch = t.match(/clave\s+iess\s+de\s+(.+)/);
    if (iessMatch) return doFieldQuery(iessMatch[1], 'iessPassword');

    const firmaMatch = t.match(/(?:clave\s+)?firma(?:\s+electr[oó]nica)?\s+de\s+(.+)/);
    if (firmaMatch) return doFieldQuery(firmaMatch[1], 'electronicSignaturePassword');

    const emailMatch = t.match(/(?:email|correo)\s+de\s+(.+)/);
    if (emailMatch) return doFieldQuery(emailMatch[1], 'email');

    const telMatch = t.match(/(?:tel[eé]fono|tel|cel(?:ular)?)\s+de\s+(.+)/);
    if (telMatch) return doFieldQuery(telMatch[1], 'phones');

    const rucMatch = t.match(/ruc\s+de\s+(.+)/);
    if (rucMatch) return doFieldQuery(rucMatch[1], 'ruc');

    const regimenMatch = t.match(/(?:r[eé]gimen|tipo)\s+de\s+(.+)/);
    if (regimenMatch) return doFieldQuery(regimenMatch[1], 'regime');

    const facturadorMatch = t.match(/(?:facturador|sistema\s+de\s+facturaci[oó]n)\s+de\s+(.+)/);
    if (facturadorMatch) return doFieldQuery(facturadorMatch[1], 'billing_system');

    const usrFactMatch = t.match(/usuario\s+(?:del\s+)?(?:facturador|sistema)\s+de\s+(.+)/);
    if (usrFactMatch) return doFieldQuery(usrFactMatch[1], 'billing_user');

    const claveFactMatch = t.match(/clave\s+(?:del\s+)?(?:facturador|sistema)\s+de\s+(.+)/);
    if (claveFactMatch) return doFieldQuery(claveFactMatch[1], 'billing_password');

    const precioFactMatch = t.match(/precio\s+(?:del\s+)?(?:facturador|sistema)\s+de\s+(.+)/);
    if (precioFactMatch) return doFieldQuery(precioFactMatch[1], 'billing_price');

    const vigenciaFactMatch = t.match(/(?:vigencia|caducidad|vencimiento)\s+(?:del\s+)?(?:facturador|sistema)\s+de\s+(.+)/);
    if (vigenciaFactMatch) return doFieldQuery(vigenciaFactMatch[1], 'billing_expiration');

    // --- OTHER FIELD WRITES ---

    const editEmailMatch = t.match(/(?:edita|cambia|actualiza)\s+(?:el\s+)?(?:email|correo)\s+de\s+(.+?)\s+(?:a|por|=)\s+(.+)/);
    if (editEmailMatch) return doFieldUpdate(editEmailMatch[1], 'email', editEmailMatch[2].trim());

    const editTelMatch = t.match(/(?:edita|cambia|actualiza)\s+(?:el\s+)?(?:tel[eé]fono|tel|cel(?:ular)?)\s+de\s+(.+?)\s+(?:a|por|=)\s+(.+)/);
    if (editTelMatch) return doFieldUpdate(editTelMatch[1], 'phones', editTelMatch[2].trim());

    const editFacturadorMatch = t.match(/(?:edita|cambia|actualiza|pon|poner)\s+(?:el\s+)?(?:facturador|sistema\s+de\s+facturaci[oó]n)\s+de\s+(.+?)\s+(?:a|por|=)\s+(.+)/);
    if (editFacturadorMatch) return doFieldUpdate(editFacturadorMatch[1], 'billing_system', editFacturadorMatch[2].trim());

    const editUsrFactMatch = t.match(/(?:edita|cambia|actualiza|pon|poner)\s+(?:el\s+)?usuario\s+(?:del\s+)?(?:facturador|sistema)\s+de\s+(.+?)\s+(?:a|por|=)\s+(.+)/);
    if (editUsrFactMatch) return doFieldUpdate(editUsrFactMatch[1], 'billing_user', editUsrFactMatch[2].trim());

    const editClaveFactMatch = t.match(/(?:edita|cambia|actualiza|pon|poner)\s+(?:la\s+)?clave\s+(?:del\s+)?(?:facturador|sistema)\s+de\s+(.+?)\s+(?:a|por|=)\s+(.+)/);
    if (editClaveFactMatch) return doFieldUpdate(editClaveFactMatch[1], 'billing_password', editClaveFactMatch[2].trim());

    const editPrecioFactMatch = t.match(/(?:edita|cambia|actualiza|pon|poner)\s+(?:el\s+)?precio\s+(?:del\s+)?(?:facturador|sistema)\s+de\s+(.+?)\s+(?:a|por|=)\s+(.+)/);
    if (editPrecioFactMatch) return doFieldUpdate(editPrecioFactMatch[1], 'billing_price', editPrecioFactMatch[2].trim());

    const editVigenciaFactMatch = t.match(/(?:edita|cambia|actualiza|pon|poner)\s+(?:la\s+)?(?:vigencia|caducidad|vencimiento)\s+(?:del\s+)?(?:facturador|sistema)\s+de\s+(.+?)\s+(?:a|por|=)\s+(.+)/);
    if (editVigenciaFactMatch) return doFieldUpdate(editVigenciaFactMatch[1], 'billing_expiration', editVigenciaFactMatch[2].trim());

    // --- PAYMENT shortcuts (interactive flow) ---
    const marcaPagoMatch = t.match(/(?:marca|registra|anota)\s+(?:como\s+)?(?:pagado|un\s+pago)\s+(?:de\s+|a\s+)?(.+)|(?:a\s+)?(.+?)\s+(?:ya\s+)?pag[oó]|cu[aá]nto\s+(?:me\s+)?debe\s+(.+)|qu[eé]\s+(?:meses\s+)?me\s+debe\s+(.+)/);
    const payClient = marcaPagoMatch ? (marcaPagoMatch[1] || marcaPagoMatch[2] || marcaPagoMatch[3] || marcaPagoMatch[4])?.trim() : null;
    if (payClient && payClient.length > 2) {
        const clients = await findClients(payClient, '*');
        await initiatePaymentFlow(chatId, clients, ctx);
        return true;
    }

    // --- PROOF shortcuts ---
    const comprobanteMatch = t.match(/(?:comprobante|ride|pdf)\s+(?:de\s+la\s+)?(?:declaraci[oó]n\s+)?de\s+(.+)/);
    if (comprobanteMatch) {
        const clients = await findClients(comprobanteMatch[1].trim(), 'id, name, ruc, trade_name');
        if (clients.length === 1) {
            const result = await getClientDeclarationProofsList(clients[0].ruc);
            await ctx.reply(convertMarkdownToTelegramHtml(result), { parse_mode: 'HTML' });
            return true;
        } else if (clients.length > 1) {
            await showClientSelection(
                chatId, clients, 'field_query', { field: 'sri_declaraciones' },
                ctx, `🔍 Encontré <b>${clients.length}</b> clientes. ¿De cuál deseas el comprobante?`
            );
            return true;
        } else {
             await ctx.reply(`❌ No encontré "${comprobanteMatch[1]}". Baku.`);
             return true;
        }
    }

    // --- INVOICE shortcuts ---
    const invoiceMatch = t.match(/(?:facturar|emitir\s+factura|factura|crear\s+factura)\s+(?:a|de|para)\s+(.+)/);
    if (invoiceMatch) {
        const clients = await findClients(invoiceMatch[1].trim(), '*');
        await initiateInvoiceFlow(chatId, clients, ctx);
        return true;
    }

    // --- REPORT shortcuts ---
    if (/(?:quien(?:es)?\s+(?:me\s+)?deb[e|en]|deudores|cartera\s+vencida|cobros\s+pendientes)/.test(t)) {
        const resultText = await getDebtorClients();
        await ctx.reply(convertMarkdownToTelegramHtml(resultText), { parse_mode: 'HTML' });
        await saveMessage(chatId, 'user', text);
        await saveMessage(chatId, 'assistant', resultText);
        return true;
    }
    if (/(?:quien(?:es)?\s+falt[a|an]|falta\s+declarar|pendientes\s+(?:de\s+)?(?:sri|declarar)|quien\s+no\s+ha\s+declarado|no\s+han\s+declarado)/.test(t)) {
        const resultText = await getClientsStatusReport();
        await ctx.reply(convertMarkdownToTelegramHtml(resultText), { parse_mode: 'HTML' });
        await saveMessage(chatId, 'user', text);
        await saveMessage(chatId, 'assistant', resultText);
        return true;
    }
    if (/(?:vencimiento|vence\s+(?:esta|la)\s+semana|pr[oó]ximos?\s+vencimientos?|cuando\s+vence)/.test(t)) {
        const resultText = await getUpcomingDeadlines();
        await ctx.reply(convertMarkdownToTelegramHtml(resultText), { parse_mode: 'HTML' });
        await saveMessage(chatId, 'user', text);
        await saveMessage(chatId, 'assistant', resultText);
        return true;
    }
    if (/(?:^resumen$|estado\s+general|c[oó]mo\s+va\s+(?:todo|la\s+cartera)|panorama\s+general|cu[aá]ntos\s+clientes)/.test(t)) {
        const resultText = await getDatabaseSummary();
        await ctx.reply(convertMarkdownToTelegramHtml(resultText), { parse_mode: 'HTML' });
        await saveMessage(chatId, 'user', text);
        await saveMessage(chatId, 'assistant', resultText);
        return true;
    }

    // --- PROFILE shortcuts ---
    const profileMatch = t.match(/(?:perfil|expediente|ficha)\s+(?:de\s+)?(.+)/);
    if (profileMatch) {
        const identifier = extractId(profileMatch[1]);
        if (identifier && identifier.length >= 2) {
            const clients = await findClients(identifier, '*');
            if (clients.length === 0) {
                await ctx.reply(`❌ No encontré ningún cliente con "${identifier}". Baku.`);
                return true;
            }
            if (clients.length === 1) {
                await showClientProfileCard(chatId, clients[0], ctx);
                return true;
            }
            await showClientSelection(
                chatId, clients, 'view_profile', {},
                ctx, `🔍 Encontré <b>${clients.length}</b> clientes con "${identifier}". Selecciona el que necesitas:`
            );
            return true;
        }
    }

    return false; // No shortcut matched — send to AI
}

export interface DialogState {
  type: 'mark_payment' | 'mark_declaration' | 'field_query' | 'view_profile' | 'edit_profile_field' | 'create_invoice' | 'browse_proofs' | 'upload_p12' | 'browse_invoices' | 'caja_movement' | 'sri_calc_custom' | 'share_portal' | 'get_credenciales';
  chatId: string;
  step: 'select_client' | 'ask_payment_period' | 'ask_payment_future_period' | 'confirm_payment' | 'ask_declaration_type' | 'ask_declaration_period' | 'ask_declaration_realizada' | 'ask_declaration_method' | 'confirm_declaration' | 'ask_client_name' | 'ask_field_value' | 'ask_invoice_concept' | 'ask_invoice_custom_concept' | 'ask_invoice_custom_amount' | 'ask_invoice_payment_method' | 'ask_p12_password' | 'choose_p12_mode' | 'ask_vault_info' | 'ask_caja_monto' | 'ask_caja_concepto' | 'ask_caja_forma' | 'ask_calc_meses' | 'ask_calc_ventas' | 'ask_portal_client';
  client?: any;
  candidates?: any[];
  data: {
    periods?: string[];
    method?: 'pdf' | 'click';
    type?: 'IVA' | 'RENTA';
    isFuture?: boolean;
    field?: string;    // For field_query/edit_profile_field: which field to read/write
    value?: any;       // For field_query/edit_profile_field: value to write (if update)
    invoiceConcept?: string; // For create_invoice
    invoiceAmount?: number;  // For create_invoice
    p12Base64?: string;
    p12FileName?: string;
    selectedType?: 'IVA' | 'RENTA';
    selectedYear?: string;
    cajaTipo?: 'ingreso' | 'egreso';
    cajaMonto?: number;
    cajaConcepto?: string;
    cajaForma?: 'efectivo' | 'transferencia' | 'tarjeta' | 'deposito';
    calcMonths?: number;
    calcType?: 'sin_ventas' | 'con_ventas';
  };
}

export const pendingDialogs = new Map<string, DialogState>();

function parsePeriods(input: string, isSemestral: boolean = false): string[] {
    const currentYear = new Date().getFullYear();
    const monthsMap: Record<string, string> = {
        enero: '01', febrero: '02', marzo: '03', abril: '04', mayo: '05', junio: '06',
        julio: '07', agosto: '08', septiembre: '09', setiembre: '09', octubre: '10',
        noviembre: '11', diciembre: '12'
    };

    const semestresMap: Record<string, string> = {
        'primer': '1S', '1er': '1S', '1': '1S', 'segundo': '2S', '2do': '2S', '2': '2S'
    };

    const parts = input.toLowerCase()
        .replace(/\by\b/g, ',')
        .split(',')
        .map(p => p.trim())
        .filter(p => p.length > 0);

    const results: string[] = [];

    for (const part of parts) {
        const yyyyMmMatch = part.match(/^(\d{4})-(\d{2})$/);
        if (yyyyMmMatch) {
            results.push(part);
            continue;
        }

        const yyyySemMatch = part.match(/^(\d{4})-(1s|2s)$/i);
        if (yyyySemMatch) {
            results.push(part.toUpperCase());
            continue;
        }

        if (/^\d{4}$/.test(part)) {
            results.push(part);
            continue;
        }

        const yearMatch = part.match(/\b(20\d{2})\b/);
        const year = yearMatch ? parseInt(yearMatch[1]) : currentYear;

        const cleanPart = part.replace(/\b20\d{2}\b/g, '').trim();

        if (isSemestral) {
            let foundSem = false;
            for (const [key, val] of Object.entries(semestresMap)) {
                if (cleanPart.includes(key) || cleanPart === val.toLowerCase() || cleanPart.includes(val.toLowerCase() + ' semestre')) {
                    results.push(`${year}-${val}`);
                    foundSem = true;
                    break;
                }
            }
            if (foundSem) continue;
        }

        let foundMonth = false;
        for (const [monthName, monthNum] of Object.entries(monthsMap)) {
            if (cleanPart.includes(monthName)) {
                results.push(`${year}-${monthNum}`);
                foundMonth = true;
                break;
            }
        }
        if (foundMonth) continue;

        const numMatch = cleanPart.match(/\b(\d{1,2})\b/);
        if (numMatch) {
            const num = parseInt(numMatch[1]);
            if (num >= 1 && num <= 12) {
                const padMonth = String(num).padStart(2, '0');
                results.push(`${year}-${padMonth}`);
                continue;
            }
        }
    }

    return [...new Set(results)];
}

async function initiatePaymentFlow(chatId: string, matches: any[], ctx: any) {
    if (matches.length === 0) {
        await ctx.reply("❌ No encontré ningún cliente que coincida con esa búsqueda. Baku.");
        return;
    }

    if (matches.length > 1) {
        await showClientSelection(
            chatId, matches, 'mark_payment', {},
            ctx, `🔍 Encontré *${matches.length}* clientes. ¿Para cuál es el pago?`
        );
        return;
    }

    await startPaymentFlowForClient(chatId, matches[0], ctx);
}

export async function startPaymentFlowForClient(chatId: string, client: any, ctx: any) {
    const regime = client.regime || 'Régimen General';
    const isPopular = esPopular(regime);
    const isEmprendedor = esEmprendedor(regime);
    const ivaFrequency = client.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));

    const declTable = Array.isArray(client.sri_declaraciones) ? client.sri_declaraciones : [];
    const declHist = Array.isArray(client.declaration_history) ? client.declaration_history : [];
    const allDecl = [...declTable, ...declHist];

    const tieneComprobanteLocal = (d: any) => {
        const pf = d?.proof_file;
        if (typeof pf === 'string') return pf.length > 0;
        if (pf && (pf.url || (typeof pf.content === 'string' && pf.content.length > 50))) return true;
        return !!(d?.pdfUrl || d?.pdf_url || d?.proofFile);
    };

    const esEnviada = (d: any) => d.status === 'Enviada' || d.status === 'Realizada' || d.status === 'completado' || d.isRealizada === true || tieneComprobanteLocal(d);

    const vistos = new Set<string>();
    const unpaid: { type: string; period: string }[] = [];
    allDecl.forEach((d: any) => {
        const tipo = (d.type || 'IVA').toUpperCase();
        const p = d.period || '';
        const clave = `${tipo}:${p}`;
        if (vistos.has(clave)) return;
        vistos.add(clave);
        if (!d.is_paid && d.status !== 'Pagada' && esEnviada(d)) {
            unpaid.push({ type: tipo, period: p });
        }
    });

    // Calcular período mensual activo anterior por si no tiene filas aún
    const now = new Date();
    const prevMonthPeriod = now.getMonth() === 0
        ? `${now.getFullYear() - 1}-12`
        : `${now.getFullYear()}-${String(now.getMonth()).padStart(2, '0')}`;
    
    let pendingMsg = "";
    if (unpaid.length > 0) {
        pendingMsg = `Tiene los siguientes periodos pendientes de pago registrados:\n` +
            unpaid.map((d: any) => `- **${d.type}** del periodo **${d.period}**`).join('\n') + `\n\n`;
    } else {
        pendingMsg = `No tiene periodos pendientes de pago registrados en su historial.\n\n`;
    }

    pendingDialogs.set(chatId, {
        type: 'mark_payment',
        chatId,
        step: 'ask_payment_period',
        client,
        data: {}
    });

    const kb = new InlineKeyboard();
    if (unpaid.length > 0) {
        unpaid.forEach((d: any) => {
            kb.text(`${d.type} ${d.period}`, `baku_pay:${client.ruc}:${d.type}:${d.period}`).row();
        });
        if (unpaid.length > 1) {
            kb.text(`💸 Pagar TODOS los ${unpaid.length} meses`, `baku_pay:${client.ruc}:HONORARIOS:todos`).row();
        }
    }
    // Si el mes anterior no está en la lista de impagos, ofrecer botón directo para comodidad
    if (!unpaid.some(u => u.period === prevMonthPeriod)) {
        kb.text(`⚡ Pagar IVA ${prevMonthPeriod} (Mes anterior)`, `baku_pay:${client.ruc}:IVA:${prevMonthPeriod}`).row();
    }
    kb.text(`❌ Cancelar`, `baku_cancel`);

    await ctx.reply(
        convertMarkdownToTelegramHtml(
            `👤 **Cliente:** ${client.name}\n` +
            `📅 **Frecuencia IVA:** ${ivaFrequency}\n` +
            `💼 **Régimen:** ${regime}\n\n` +
            pendingMsg +
            `Elige el periodo que deseas marcar como pagado, o escríbelo en el chat:`
        ),
        { parse_mode: 'HTML', reply_markup: kb }
    );
}

async function initiateInvoiceFlow(chatId: string, matches: any[], ctx: any) {
    if (matches.length === 0) {
        await ctx.reply("❌ No encontré ningún cliente que coincida con esa búsqueda. Baku.");
        return;
    }

    if (matches.length > 1) {
        await showClientSelection(
            chatId, matches, 'create_invoice', {},
            ctx, `🔍 Encontré <b>${matches.length}</b> clientes. ¿A cuál vas a facturar?`
        );
        return;
    }

    await startInvoiceFlowForClient(chatId, matches[0], ctx);
}

export async function startInvoiceFlowForClient(chatId: string, client: any, ctx: any) {
    // 🔥 Wake-up en caso de entrada directa (botón desde perfil del cliente)
    wakeUpFacturadorApi().catch(() => {});

    const history = client.sri_declaraciones || [];
    const unpaid = history.filter((d: any) => !d.is_paid && d.status !== 'Pendiente');
    
    pendingDialogs.set(chatId, {
        type: 'create_invoice',
        chatId,
        step: 'ask_invoice_concept',
        client,
        data: {}
    });

    const kb = new InlineKeyboard();
    if (unpaid.length > 0) {
        unpaid.forEach((d: any) => {
            kb.text(`Honorarios ${d.period} - $${d.fee || 0}`, `baku_inv_concept:Honorarios ${d.period}:${d.fee || 0}`).row();
        });
    }
    kb.text(`✏️ Detalle Personalizado`, `baku_inv_custom`).row();
    kb.text(`❌ Cancelar`, `baku_cancel`);

    await ctx.reply(
        convertMarkdownToTelegramHtml(
            `👤 **Cliente Seleccionado:** ${client.name}\n` +
            `🆕 **RUC:** ${client.ruc}\n\n` +
            `Elige el concepto a facturar de la lista de honorarios pendientes, o ingresa un detalle libre:`
        ),
        { parse_mode: 'HTML', reply_markup: kb }
    );
}

async function initiateDeclarationFlow(chatId: string, matches: any[], ctx: any) {
    if (matches.length === 0) {
        await ctx.reply("❌ No encontré ningún cliente que coincida con esa búsqueda. Baku.");
        return;
    }

    if (matches.length > 1) {
        await showClientSelection(
            chatId, matches, 'mark_declaration', {},
            ctx, `🔍 Encontré *${matches.length}* clientes. ¿Para cuál es la declaración?`
        );
        return;
    }

    await startDeclarationFlowForClient(chatId, matches[0], ctx);
}

export async function startDeclarationFlowForClient(chatId: string, client: any, ctx: any) {
    const regime = client.regime || 'Régimen General';
    const isPopular = esPopular(regime);
    const isEmprendedor = esEmprendedor(regime);
    const ivaFrequency = client.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));

    const history = client.sri_declaraciones || [];
    const pendingDec = history.filter((d: any) => d.status === 'Pendiente');

    pendingDialogs.set(chatId, {
        type: 'mark_declaration',
        chatId,
        step: 'ask_declaration_type',
        client,
        data: {}
    });

    const kb = new InlineKeyboard();
    if (pendingDec.length > 0) {
        pendingDec.forEach((d: any) => {
            kb.text(`Declarar ${d.type} ${d.period}`, `baku_dec_type:${client.ruc}:${d.type}:${d.period}`).row();
        });
    }
    kb.text(`Declarar IVA (Otro)`, `baku_dec_type:${client.ruc}:IVA`).row();
    kb.text(`Declarar RENTA (Otro)`, `baku_dec_type:${client.ruc}:RENTA`).row();
    kb.text(`❌ Cancelar`, `baku_cancel`);

    await ctx.reply(
        convertMarkdownToTelegramHtml(
            `👤 **Cliente:** ${client.name}\n` +
            `¿Qué declaración de impuestos deseas registrar? Elige una opción o escríbela en el chat.`
        ),
        { parse_mode: 'HTML', reply_markup: kb }
    );
}

async function handleDialogTriggers(chatId: string, text: string, ctx: any): Promise<boolean> {
    const t = text.toLowerCase().trim();

    if (t === 'cancelar' || t === 'salir') {
        if (pendingDialogs.has(chatId)) {
            pendingDialogs.delete(chatId);
            await ctx.reply("❌ Proceso interactivo cancelado. Baku.");
            return true;
        }
    }

    const isPaymentIntent = /(?:pag[oó]|cancel[oó]|liquid[oó]|pagar|cancelar|liquidar|registra pago|marca pago)/i.test(t) && 
        !/(?:quien|falta|debe|cuantos|reporte|resumen|vencimiento)/i.test(t);

    const isDeclarationIntent = /(?:declaraci[oó]n|declar[oó]|declarar|registra declaraci[oó]n|marca declaraci[oó]n)/i.test(t) &&
        !/(?:quien|falta|debe|cuantos|reporte|resumen|vencimiento)/i.test(t);

    if (isPaymentIntent) {
        let clientQuery = t
            .replace(/(?:me\s+)?(?:acaba\s+de\s+)?(?:cancel[oó]|pag[oó]|liquid[oó]|cancel[a]r?|pagar?)/g, '')
            .replace(/(?:marca|registra|anota)\s+(?:como\s+)?pagado\s+(?:a\s+)?/g, '')
            .replace(/(?:registra|marca|anota)\s+(?:el\s+)?pago\s+(?:de\s+)?/g, '')
            .replace(/(?:a\s+)/g, '')
            .trim();

        clientQuery = clientQuery.replace(/\s+/g, ' ');

        if (clientQuery.length > 2) {
            try {
                const matches = await findClients(clientQuery, '*');
                if (matches.length > 0) {
                    await initiatePaymentFlow(chatId, matches, ctx);
                    return true;
                }
            } catch (err) {
                console.error("Error finding clients for trigger:", err);
            }
        }
        
        pendingDialogs.set(chatId, {
            type: 'mark_payment',
            chatId,
            step: 'ask_client_name',
            data: {}
        });
        await ctx.reply("¿Para qué cliente deseas registrar el pago? (Escribe el nombre o RUC). Baku.");
        return true;
    }

    if (isDeclarationIntent) {
        let clientQuery = t
            .replace(/(?:declaraci[oó]n|declar[oó]|declarar)/g, '')
            .replace(/(?:marca|registra|anota)\s+declaraci[oó]n\s+(?:de\s+)?/g, '')
            .replace(/^de\s+/g, '')
            .trim();

        clientQuery = clientQuery.replace(/\s+/g, ' ');

        if (clientQuery.length > 2) {
            try {
                const matches = await findClients(clientQuery, '*');
                if (matches.length > 0) {
                    await initiateDeclarationFlow(chatId, matches, ctx);
                    return true;
                }
            } catch (err) {
                console.error("Error finding clients for trigger:", err);
            }
        }
        
        pendingDialogs.set(chatId, {
            type: 'mark_declaration',
            chatId,
            step: 'ask_client_name',
            data: {}
        });
        await ctx.reply("¿Para qué cliente deseas registrar la declaración? (Escribe el nombre o RUC). Baku.");
        return true;
    }

    return false;
}

async function handleDialogStep(chatId: string, text: string, ctx: any) {
    const dialog = pendingDialogs.get(chatId);
    if (!dialog) return;

    const t = text.toLowerCase().trim();

    if (t === 'cancelar' || t === 'salir') {
        pendingDialogs.delete(chatId);
        await ctx.reply("❌ Proceso interactivo cancelado. Baku.");
        return;
    }

    if (dialog.step === 'ask_client_name') {
        try {
            const matches = await findClients(text, '*');
            if (matches.length === 0) {
                await ctx.reply(`❌ No encontré ningún cliente con "${text}".\n\n💡 _Tip: Escribe SOLO el nombre (ej: "Juan") o RUC, sin otras palabras._\nEscribe **cancelar** para salir del modo registro. Baku.`);
                return;
            }
            if (dialog.type === 'mark_payment') {
                await initiatePaymentFlow(chatId, matches, ctx);
            } else if (dialog.type === 'mark_declaration') {
                await initiateDeclarationFlow(chatId, matches, ctx);
            } else if (dialog.type === 'create_invoice') {
                await initiateInvoiceFlow(chatId, matches, ctx);
            } else if (dialog.type === 'field_query') {
                const field = dialog.data.field!;
                if (matches.length > 1) {
                    await showClientSelection(
                        chatId, matches, 'field_query', dialog.data, ctx,
                        `🔍 Encontré <b>${matches.length}</b> clientes. Selecciona el correcto:`
                    );
                } else {
                    const client = matches[0];
                    if (dialog.data.value !== undefined) {
                        const result = await quickUpdateClient(client.ruc, field, dialog.data.value);
                        await ctx.reply(convertMarkdownToTelegramHtml(result), { parse_mode: 'HTML' });
                    } else {
                        const result = await getClientField(client.ruc, field);
                        await ctx.reply(convertMarkdownToTelegramHtml(result), { parse_mode: 'HTML' });
                    }
                    pendingDialogs.delete(chatId);
                }
            } else if (dialog.type === 'view_profile' as any) {
                if (matches.length > 1) {
                    await showClientSelection(
                        chatId, matches, 'view_profile', dialog.data, ctx,
                        `🔍 Encontré <b>${matches.length}</b> clientes. Selecciona el correcto:`
                    );
                } else {
                    const client = matches[0];
                    await showClientProfileCard(chatId, client, ctx);
                    pendingDialogs.delete(chatId);
                }
            } else if (dialog.type === 'upload_p12') {
                if (matches.length > 1) {
                    await showClientSelection(
                        chatId, matches, 'upload_p12', dialog.data, ctx,
                        `🔐 Encontré <b>${matches.length}</b> clientes. ¿A cuál asignamos la firma .p12?`
                    );
                } else {
                    const client = matches[0];
                    dialog.client = client;
                    dialog.step = 'ask_p12_password';
                    pendingDialogs.set(chatId, dialog);
                    await ctx.reply(`🔑 Ingresa la contraseña de la firma electrónica de **${client.name}**:`);
                }
            } else if (dialog.type === 'browse_proofs') {
                if (matches.length > 1) {
                    await showClientSelection(
                        chatId, matches, 'browse_proofs', dialog.data, ctx,
                        `📄 Encontré <b>${matches.length}</b> clientes. Selecciona el que deseas consultar:`
                    );
                } else {
                    const client = matches[0];
                    pendingDialogs.delete(chatId);
                    await showProofTypeSelector(chatId, client, ctx);
                }
            } else if (dialog.type === 'browse_invoices') {
                if (matches.length > 1) {
                    await showClientSelection(
                        chatId, matches, 'browse_invoices', dialog.data, ctx,
                        `🧾 Encontré <b>${matches.length}</b> clientes. Selecciona de cuál deseas las facturas:`
                    );
                } else {
                    const client = matches[0];
                    pendingDialogs.delete(chatId);
                    await showInvoicesListForClient(chatId, client.ruc, ctx);
                }
            } else if (dialog.type === 'get_credenciales') {
                if (matches.length > 1) {
                    await showClientSelection(
                        chatId, matches, 'get_credenciales', dialog.data, ctx,
                        `🔑 Encontré <b>${matches.length}</b> clientes. Selecciona el correcto para consultar credenciales:`
                    );
                } else {
                    const client = matches[0];
                    pendingDialogs.delete(chatId);
                    const res = await getClientFacturadorCredentials(client.ruc);
                    const kb = new InlineKeyboard()
                        .text('🔍 Buscar Otro', 'baku_cmd:get_credenciales')
                        .text('💼 Facturadores', 'baku_cmd:facturadores_summary').row()
                        .text('🔙 Menú', 'baku_nav:home');
                    await ctx.reply(res.message, { parse_mode: 'HTML', reply_markup: kb, link_preview_options: { is_disabled: true } });
                }
            }
        } catch (err: any) {
            await ctx.reply(`Error al buscar clientes: ${err.message}. Baku.`);
        }
        return;
    }

    if (dialog.step === 'ask_portal_client') {
        try {
            const matches = await findClients(text, '*');
            if (matches.length === 0) {
                await ctx.reply(`❌ No encontré ningún cliente con "${text}".\nEscribe **cancelar** para salir.`);
                return;
            }
            if (matches.length > 1) {
                await showClientSelection(
                    chatId, matches, 'share_portal', {}, ctx,
                    `🔗 Encontré <b>${matches.length}</b> clientes. ¿De cuál deseas generar el enlace?`
                );
            } else {
                const client = matches[0];
                pendingDialogs.delete(chatId);
                const shareText = getClientPortalShareText(client);
                const kb = new InlineKeyboard()
                    .text('📲 Hub Clientes', 'baku_hub:clients_crm')
                    .text('🔙 Menú', 'baku_nav:home');
                await ctx.reply(shareText, { parse_mode: 'HTML', reply_markup: kb });
            }
        } catch (e: any) {
            await ctx.reply(`Error buscando cliente: ${e.message}`);
        }
        return;
    }

    if (dialog.type === 'caja_movement' && dialog.step === 'ask_caja_monto') {
        const cleanAmount = parseFloat(text.replace(/[^0-9.]/g, ''));
        if (isNaN(cleanAmount) || cleanAmount <= 0) {
            await ctx.reply("❌ Por favor ingresa un monto numérico válido mayor a 0 (ej: 25.50):");
            return;
        }
        dialog.data.cajaMonto = cleanAmount;
        dialog.step = 'ask_caja_concepto';
        pendingDialogs.set(chatId, dialog);
        await ctx.reply(`📝 Ingresa el concepto o detalle para este ${dialog.data.cajaTipo} de **$${cleanAmount.toFixed(2)}** (ej: "Cobro de honorarios" o "Compra de suministros"):`);
        return;
    }

    if (dialog.type === 'caja_movement' && dialog.step === 'ask_caja_concepto') {
        dialog.data.cajaConcepto = text.trim();
        dialog.step = 'ask_caja_forma';
        pendingDialogs.set(chatId, dialog);

        const kb = new InlineKeyboard()
            .text('💵 Efectivo', 'baku_caja_pay:efectivo')
            .text('🏢 Transferencia / Depósito', 'baku_caja_pay:transferencia').row()
            .text('💳 Tarjeta', 'baku_caja_pay:tarjeta')
            .text('❌ Cancelar', 'baku_cancel');

        await ctx.reply(`💳 Selecciona la forma de pago para este ${dialog.data.cajaTipo}:`, { reply_markup: kb });
        return;
    }

    if (dialog.type === 'sri_calc_custom' && dialog.step === 'ask_calc_meses') {
        const months = parseInt(text.replace(/[^0-9]/g, ''), 10);
        if (isNaN(months) || months <= 0) {
            await ctx.reply("❌ Por favor ingresa un número de meses válido (ej: 3):");
            return;
        }
        dialog.data.calcMonths = months;
        const kb = new InlineKeyboard()
            .text('En Cero (Sin Ventas)', 'baku_calc_type:sin_ventas')
            .text('Con Ventas Declaradas', 'baku_calc_type:con_ventas').row()
            .text('❌ Cancelar', 'baku_cancel');

        await ctx.reply(`📊 ¿La declaración con **${months} mes(es)** de atraso tuvo ventas o fue en cero?`, { reply_markup: kb });
        return;
    }

    if (dialog.type === 'sri_calc_custom' && dialog.step === 'ask_calc_ventas') {
        const sales = parseFloat(text.replace(/[^0-9.]/g, '')) || 0;
        const months = dialog.data.calcMonths || 1;
        pendingDialogs.delete(chatId);

        const resultHtml = calculateSriPenaltyText(months, 'con_ventas', sales);
        const kb = new InlineKeyboard()
            .text('🧮 Otra Estimación', 'baku_sri:calculator')
            .text('🔙 Hub Tributario', 'baku_hub:sri');

        await ctx.reply(resultHtml, { parse_mode: 'HTML', reply_markup: kb });
        return;
    }

    if (dialog.type === 'upload_p12' && dialog.step === 'ask_p12_password') {
        const client = dialog.client;
        const password = text.trim();
        await ctx.replyWithChatAction('typing');
        const res = await saveClientSignatureP12(client.ruc, dialog.data.p12Base64!, dialog.data.p12FileName!, password);
        pendingDialogs.delete(chatId);
        await ctx.reply(convertMarkdownToTelegramHtml(res), { parse_mode: 'HTML' });
        return;
    }

    if (dialog.type === 'upload_p12' && dialog.step === 'ask_vault_info') {
        await ctx.replyWithChatAction('typing');
        const inputStr = text.trim();

        let extractedPassword = '';
        let extractedName = '';
        let extractedRuc = '';

        // Si el usuario ingresó: "Clave123 - Juan Perez" o "Clave123 - 0701234567001 - Juan Perez"
        const parts = inputStr.split(/[-;,]+/).map(p => p.trim()).filter(Boolean);
        if (parts.length >= 2) {
            extractedPassword = parts[0];
            for (let i = 1; i < parts.length; i++) {
                const part = parts[i];
                if (/^\d{10,13}$/.test(part)) {
                    extractedRuc = part;
                } else if (!extractedName) {
                    extractedName = part;
                }
            }
        } else {
            extractedPassword = inputStr;
        }

        // Si no se especificó nombre, limpiamos el nombre del archivo
        if (!extractedName) {
            const rawFileName = dialog.data.p12FileName || 'Titular';
            extractedName = rawFileName
                .replace(/\.(p12|pfx)$/i, '')
                .replace(/[_-]+/g, ' ')
                .trim();
        }

        const res = await saveStandaloneSignatureVault({
            name: extractedName,
            ruc: extractedRuc,
            base64Content: dialog.data.p12Base64!,
            fileName: dialog.data.p12FileName!,
            password: extractedPassword
        });

        pendingDialogs.delete(chatId);

        if (!res.ok) {
            await ctx.reply(res.message);
            return;
        }

        const kb = new InlineKeyboard()
            .text('📋 Ver Bóveda de Firmas', 'baku_cmd:browse_vault').row()
            .text('📥 Descargar Archivo .p12', `baku_dl_sig:${res.client?.id || res.client?.ruc}`).row()
            .text('🏠 Menú Principal', 'baku_nav:home');

        await ctx.reply(convertMarkdownToTelegramHtml(res.message), { parse_mode: 'HTML', reply_markup: kb });
        return;
    }

    if (dialog.step === 'select_client') {
        const idx = parseInt(t) - 1;
        if (dialog.candidates && !isNaN(idx) && idx >= 0 && idx < dialog.candidates.length) {
            const selected = dialog.candidates[idx];
            if (dialog.type === 'mark_payment') {
                await startPaymentFlowForClient(chatId, selected, ctx);
            } else if (dialog.type === 'create_invoice') {
                await startInvoiceFlowForClient(chatId, selected, ctx);
            } else {
                await startDeclarationFlowForClient(chatId, selected, ctx);
            }
        } else {
            await ctx.reply("⚠️ Selección inválida. Por favor, responde con el número de la lista (ej: 1) o escribe **cancelar** para salir.");
        }
        return;
    }

    if (dialog.type === 'create_invoice') {
        const client = dialog.client;
        if (dialog.step === 'ask_invoice_custom_concept') {
            dialog.data.invoiceConcept = text;
            dialog.step = 'ask_invoice_custom_amount';
            pendingDialogs.set(chatId, dialog);
            await ctx.reply("✍️ Ingresa el monto a facturar en USD (subtotal sin impuestos, ej: 150.00):");
            return;
        }

        if (dialog.step === 'ask_invoice_custom_amount') {
            const amount = parseFloat(text.replace(',', '.'));
            if (isNaN(amount) || amount <= 0) {
                await ctx.reply("⚠️ Monto inválido. Por favor escribe un valor numérico mayor a cero (ej: 150.00 o 45.50). Baku.");
                return;
            }
            dialog.data.invoiceAmount = amount;
            dialog.step = 'ask_invoice_payment_method';
            pendingDialogs.set(chatId, dialog);

            const kb = new InlineKeyboard()
                .text('💵 Efectivo (Sin Sist. Fin)', 'baku_inv_pay:01').row()
                .text('🏦 Transferencia/Depósito', 'baku_inv_pay:20').row()
                .text('💳 Tarjeta de Crédito', 'baku_inv_pay:19').row()
                .text('❌ Cancelar', 'baku_cancel');
                
            await ctx.reply(
                `¿Cuál será la forma de pago para la factura de ${client.name} ($${amount.toFixed(2)})?`,
                { reply_markup: kb }
            );
            return;
        }
    }

    if (dialog.type === 'mark_payment') {
        const client = dialog.client;
        const regime = client.regime || 'Régimen General';
        const isPopular = esPopular(regime);
        const isEmprendedor = esEmprendedor(regime);
        const ivaFrequency = client.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));
        const isSemestral = ivaFrequency === 'Semestral';

        if (dialog.step === 'ask_payment_period') {
            if (t === 'adelantado' || t === 'adelantados') {
                dialog.step = 'ask_payment_future_period';
                pendingDialogs.set(chatId, dialog);
                await ctx.reply("¿Qué periodo(s) deseas registrar como pagos por adelantado? (ej: \`2026-06, 2026-07\` o \`junio\`). Baku.");
                return;
            }

            const parsed = parsePeriods(text, isSemestral);
            if (parsed.length === 0) {
                await ctx.reply("⚠️ No pude identificar ningún periodo válido. Por favor, escribe un mes, año o formato válido (ej: \`2026-04\`, \`abril\`, \`primer semestre\`).");
                return;
            }

            dialog.data.periods = parsed;
            dialog.step = 'confirm_payment';
            pendingDialogs.set(chatId, dialog);

            await ctx.reply(
                `¿Confirmas el registro del pago de honorarios de **${client.name}** para el/los periodo(s): **${parsed.join(', ')}**?\n\n` +
                `Responde **SÍ** para guardar o **NO** para cancelar. Baku.`
            );
            return;
        }

        if (dialog.step === 'ask_payment_future_period') {
            const parsed = parsePeriods(text, isSemestral);
            if (parsed.length === 0) {
                await ctx.reply("⚠️ No pude identificar ningún periodo válido por adelantado. Por favor, escribe un mes o periodo válido (ej: \`2026-06\`).");
                return;
            }

            dialog.data.periods = parsed;
            dialog.data.isFuture = true;
            dialog.step = 'confirm_payment';
            pendingDialogs.set(chatId, dialog);

            await ctx.reply(
                `¿Confirmas el registro de pago **adelantado** de **${client.name}** para el/los periodo(s): **${parsed.join(', ')}**?\n\n` +
                `Responde **SÍ** para guardar o **NO** para cancelar. Baku.`
            );
            return;
        }

        if (dialog.step === 'confirm_payment') {
            if (t === 'sí' || t === 'si') {
                await ctx.replyWithChatAction('typing');
                try {
                    const result = await markPaymentsList(client.ruc, 'IVA', dialog.data.periods || []);
                    pendingDialogs.delete(chatId);
                    await ctx.reply(result);
                } catch (err: any) {
                    await ctx.reply(`Error al registrar pagos: ${err.message}. Baku.`);
                }
            } else if (t === 'no') {
                pendingDialogs.delete(chatId);
                await ctx.reply("❌ Registro de pago cancelado. Baku.");
            } else {
                await ctx.reply("Por favor responde **SÍ** o **NO** para confirmar o cancelar.");
            }
            return;
        }
    }

    if (dialog.type === 'mark_declaration') {
        const client = dialog.client;
        const regime = client.regime || 'Régimen General';
        const isPopular = esPopular(regime);
        const isEmprendedor = esEmprendedor(regime);
        const ivaFrequency = client.tax_profile?.ivaFrequency || (isEmprendedor ? 'Semestral' : (isPopular ? 'Ninguno' : 'Mensual'));
        const isSemestral = ivaFrequency === 'Semestral';

        if (dialog.step === 'ask_declaration_type') {
            if (t === 'iva') {
                dialog.data.type = 'IVA';
                dialog.step = 'ask_declaration_period';
                pendingDialogs.set(chatId, dialog);
                await ctx.reply(`¿Para qué periodo es la declaración de **IVA**? (ej: \`2026-04\` o \`abril\` para mensual, o \`primer semestre\` para semestral). Baku.`);
            } else if (t === 'renta') {
                dialog.data.type = 'RENTA';
                dialog.step = 'ask_declaration_period';
                pendingDialogs.set(chatId, dialog);
                await ctx.reply(`¿Para qué año/período es la declaración de **RENTA**? (ej: \`2025\` o \`2026\`). Baku.`);
            } else {
                await ctx.reply("⚠️ Tipo inválido. Por favor responde **IVA** o **RENTA**.");
            }
            return;
        }

        if (dialog.step === 'ask_declaration_period') {
            const parsed = parsePeriods(text, dialog.data.type === 'IVA' && isSemestral);
            if (parsed.length === 0) {
                await ctx.reply("⚠️ No pude identificar un período válido. Por favor intenta de nuevo (ej: \`2026-04\`, \`abril\`, o \`2025\`).");
                return;
            }

            dialog.data.periods = [parsed[0]];
            dialog.step = 'ask_declaration_realizada';
            pendingDialogs.set(chatId, dialog);
            await ctx.reply(`¿Esta declaración del periodo **${parsed[0]}** ya fue realizada y enviada al SRI? (Responde **SÍ** o **NO**). Baku.`);
            return;
        }

        if (dialog.step === 'ask_declaration_realizada') {
            if (t === 'sí' || t === 'si') {
                dialog.step = 'ask_declaration_method';
                pendingDialogs.set(chatId, dialog);
                await ctx.reply(
                    `¿Cómo se realizó la declaración?\n` +
                    `1. **PDF**: Por comprobante PDF oficial\n` +
                    `2. **Clic**: Manualmente con un clic\n\n` +
                    `Responde **PDF** o **CLIC**.`
                );
            } else if (t === 'no') {
                pendingDialogs.delete(chatId);
                await ctx.reply("Entendido. No registraré la declaración todavía. Baku.");
            } else {
                await ctx.reply("Por favor responde **SÍ** o **NO**.");
            }
            return;
        }

        if (dialog.step === 'ask_declaration_method') {
            if (t === 'pdf' || t === 'clic' || t === 'click') {
                dialog.data.method = (t === 'pdf') ? 'pdf' : 'click';
                dialog.step = 'confirm_declaration';
                pendingDialogs.set(chatId, dialog);
                await ctx.reply(
                    `¿Confirmas el registro de la declaración de **${dialog.data.type}** (${dialog.data.periods?.[0]}) de **${client.name}** como **Enviada** (vía ${dialog.data.method === 'pdf' ? 'PDF' : 'clic'})?\n\n` +
                    `Responde **SÍ** para guardar o **NO** para cancelar. Baku.`
                );
            } else {
                await ctx.reply("⚠️ Respuesta inválida. Por favor responde **PDF** o **CLIC**.");
            }
            return;
        }

        if (dialog.step === 'confirm_declaration') {
            if (t === 'sí' || t === 'si') {
                await ctx.replyWithChatAction('typing');
                try {
                    const period = dialog.data.periods?.[0] || '';
                    const result = await markDeclaration(client.ruc, dialog.data.type!, period, dialog.data.method!);
                    pendingDialogs.delete(chatId);
                    await ctx.reply(result);
                } catch (err: any) {
                    await ctx.reply(`Error al registrar declaración: ${err.message}. Baku.`);
                }
            } else if (t === 'no') {
                pendingDialogs.delete(chatId);
                await ctx.reply("❌ Registro de declaración cancelado. Baku.");
            } else {
                await ctx.reply("Por favor responde **SÍ** o **NO** para confirmar o cancelar.");
            }
            return;
        }
    }

    if (dialog.type === 'edit_profile_field') {
        if (dialog.step === 'ask_field_value') {
            await ctx.replyWithChatAction('typing');
            const client = dialog.client;
            const field = dialog.data.field!;

            try {
                // Perform the update
                const result = await quickUpdateClient(client.ruc, field, text);
                pendingDialogs.delete(chatId);
                
                let actionKb: InlineKeyboard | undefined = undefined;
                if (field === 'sri_password') {
                    actionKb = new InlineKeyboard()
                        .text(`👤 Ver Expediente`, `baku_hub_profile:${client.ruc}`)
                        .text(`🔑 Siguiente Clave Faltante`, 'baku_mgmt:missing_keys').row()
                        .text(`🧰 Gestión Interna`, 'baku_hub:internal_mgmt')
                        .text(`🏠 Menú Principal`, 'baku_nav:home');
                }

                await ctx.reply(convertMarkdownToTelegramHtml(result), { 
                    parse_mode: 'HTML',
                    reply_markup: actionKb
                });

                // Show the updated profile card again if not password (to avoid message clutter)
                if (field !== 'sri_password') {
                    const updatedClients = await findClients(client.ruc, '*');
                    if (updatedClients && updatedClients.length > 0) {
                        await showClientProfileCard(chatId, updatedClients[0], ctx);
                    }
                }
            } catch (err: any) {
                await ctx.reply(`❌ Error al actualizar el perfil: ${err.message}. Baku.`);
            }
            return;
        }
    }
}

// ─────────────────────────────────────────────────────────
// DEVOLUCIÓN DE IVA (tercera edad / discapacidad) — 21-dic-2026
// Lee la tabla nueva `devoluciones_iva` (la del menú de la web) y muestra
// los trámites por tocar (≤30 días o vencidos). La usan /devoluciones y el
// botón del Hub SRI.
// ─────────────────────────────────────────────────────────
export async function mostrarDevoluciones(ctx: any, isEdit: boolean = false): Promise<void> {
    try { await ctx.replyWithChatAction('typing'); } catch { /* sin chat action */ }
    const devs = await getDevolucionesIvaList();
    const porTocar = devolucionesPorTocar(devs.beneficiarios, 30);
    let msg = `👴 <b>DEVOLUCIÓN DE IVA — TERCERA EDAD Y DISCAPACIDAD</b>\n\n`;
    msg += `Beneficiarios activos: <b>${devs.total}</b>\n`;
    if (porTocar.length > 0) {
        msg += `🔔 <b>Trámites por tocar / vencidos (${porTocar.length}):</b>\n`;
        for (const b of porTocar.slice(0, 8)) {
            const tipo = b.tipo === 'discapacidad' ? `Discapacidad${b.porcentaje_discapacidad ? ` ${b.porcentaje_discapacidad}%` : ''}` : 'Adulto mayor';
            const cuando = b.dias < 0 ? `vencido ${Math.abs(b.dias)}d` : b.dias === 0 ? 'HOY' : `en ${b.dias}d`;
            msg += `  • <b>${b.nombre}</b> · <code>${b.documento}</code> · ${tipo} · ${cuando}\n`;
        }
        msg += '\n';
    }
    const kb = new InlineKeyboard();
    if (devs.beneficiarios.length === 0 && devs.clients.length === 0) {
        msg += `<i>No hay beneficiarios registrados todavía.</i>\n<i>Cárgalos desde la web: Más herramientas → Operaciones Tributarias → Devolución IVA.</i>\n`;
    } else if (devs.beneficiarios.length > 0) {
        for (const b of (porTocar.length > 0 ? porTocar : devs.beneficiarios).slice(0, 6)) {
            const shortName = b.nombre.length > 20 ? b.nombre.substring(0, 18) + '…' : b.nombre;
            kb.text(`👤 ${shortName}`, `baku_hub_profile:${b.documento}`).row();
        }
    } else {
        devs.clients.slice(0, 6).forEach((c: any) => {
            const nombre = String(c.name || c.nombre || c.ruc || '');
            const shortName = nombre.length > 20 ? nombre.substring(0, 18) + '…' : nombre;
            kb.text(`👤 ${shortName}`, `baku_hub_profile:${c.ruc || c.documento}`).row();
        });
    }
    kb.text('🔙 Hub Tributario', 'baku_hub:sri');

    if (isEdit) {
        try {
            await ctx.editMessageText(msg, { parse_mode: 'HTML', reply_markup: kb });
            return;
        } catch { /* mensaje igual o borrado */ }
    }
    await ctx.reply(msg, { parse_mode: 'HTML', reply_markup: kb });
}

bot.command('devoluciones', async (ctx) => {
    await mostrarDevoluciones(ctx, false);
});

// ─────────────────────────────────────────────────────────
// INLINE KEYBOARD CALLBACK HANDLER
// Handles button taps from client selection menus
// ─────────────────────────────────────────────────────────
bot.on('callback_query:data', async (ctx) => {
    const chatId = ctx.chat?.id.toString() || ctx.from.id.toString();
    const data = ctx.callbackQuery.data;

    // Always answer to dismiss the loading spinner on the button
    await ctx.answerCallbackQuery();

    if (data === 'baku_cancel') {
        pendingDialogs.delete(chatId);
        try { await ctx.editMessageText('❌ Operación cancelada. Baku.'); } catch(e) {}
        return;
    }

    if (await manejarCallbackCobro(ctx, data, chatId)) return;
    if (await manejarCallbackCierre(ctx, data)) return;
    if (await manejarCallbackPendiente(ctx, data)) return;
    if (await manejarCallbackClientes(ctx, data, (c) => showClientProfileCard(chatId, c, ctx))) return;

    if (data.startsWith(PREFIJO_BOTON_WEB)) {
        // Un atajo del menú empieza algo nuevo: no debe caer como respuesta de un diálogo a medias.
        pendingDialogs.delete(chatId);
        await ejecutarBotonWeb(bot, ctx, data.slice(PREFIJO_BOTON_WEB.length));
        return;
    }

    if (data.startsWith('baku_prof_edit:')) {
        const parts = data.split(':');
        const ruc = parts[1];
        const field = parts[2];

        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        
        // Fetch the client to have context
        const clients = await findClients(ruc, '*');
        if (!clients || clients.length === 0) {
            await ctx.reply("❌ Error: No se encontró al cliente. Baku.");
            return;
        }
        const client = clients[0];

        // If it's a select field, show specific options inline
        if (field === 'ivaFrequency') {
            pendingDialogs.set(chatId, {
                type: 'edit_profile_field',
                chatId,
                step: 'ask_field_value',
                client,
                data: { field }
            });
            const kb = new InlineKeyboard()
                .text('Mensual', 'baku_val_select:Mensual')
                .text('Semestral', 'baku_val_select:Semestral')
                .text('Ninguno', 'baku_val_select:Ninguno').row()
                .text('❌ Cancelar', 'baku_cancel');
            await ctx.reply(`🔄 Selecciona la nueva **Frecuencia de IVA** para **${client.name}**:`, {
                reply_markup: kb
            });
        } else if (field === 'regime') {
            pendingDialogs.set(chatId, {
                type: 'edit_profile_field',
                chatId,
                step: 'ask_field_value',
                client,
                data: { field }
            });
            const kb = new InlineKeyboard()
                .text('Régimen General', 'baku_val_select:Régimen General').row()
                .text('RIMPE Emprendedor', 'baku_val_select:RIMPE Emprendedor').row()
                .text('RIMPE Negocio Popular', 'baku_val_select:RIMPE Negocio Popular').row()
                .text('❌ Cancelar', 'baku_cancel');
            await ctx.reply(`⚖️ Selecciona el nuevo **Régimen Impositivo** para **${client.name}**:`, {
                reply_markup: kb
            });
        } else {
            pendingDialogs.set(chatId, {
                type: 'edit_profile_field',
                chatId,
                step: 'ask_field_value',
                client,
                data: { field }
            });
            const fieldLabel = FIELD_LABELS[field] || field;
            let promptText = `✍️ Escribe el nuevo valor para **${fieldLabel}** de **${client.name}**:`;
            if (field === 'clientStartPeriod') {
                promptText += `\n\n💡 _Formatos recomendados:_\n- **Mensual**: \`2026-05\` (Mayo 2026)\n- **Semestral**: \`2026-S1\` o \`2026-S2\``;
            }
            await ctx.reply(promptText);
        }
        return;
    }

    if (data.startsWith('baku_reveal_sri:')) {
        const ruc = data.substring('baku_reveal_sri:'.length);
        const clients = await findClients(ruc, '*');
        if (!clients || clients.length === 0) { await ctx.reply('❌ No encontré al cliente. Baku.'); return; }
        const pw = clients[0].sri_password;
        if (!pw) { await ctx.reply(`🔑 <b>${clients[0].name}</b> no tiene clave SRI registrada. Baku.`, { parse_mode: 'HTML' }); return; }
        await ctx.reply(`🔑 <b>Clave SRI de ${clients[0].name}:</b>\n<code>${pw}</code>\n\n⚠️ _Compártela solo de forma segura. Baku._`, { parse_mode: 'HTML' });
        return;
    }

    if (data.startsWith('baku_reveal_sig:')) {
        const ruc = data.substring('baku_reveal_sig:'.length);
        const clients = await findClients(ruc, '*');
        if (!clients || clients.length === 0) { await ctx.reply('❌ No encontré al cliente. Baku.'); return; }
        const pw = clients[0].signature_password;
        if (!pw) { await ctx.reply(`🔑 <b>${clients[0].name}</b> no tiene clave de firma registrada. Baku.`, { parse_mode: 'HTML' }); return; }
        await ctx.reply(`🔑 <b>Clave de Firma de ${clients[0].name}:</b>\n<code>${pw}</code>\n\n⚠️ _Compártela solo de forma segura. Baku._`, { parse_mode: 'HTML' });
        return;
    }

    if (data.startsWith('baku_val_select:')) {
        const value = data.replace('baku_val_select:', '');
        const dialog = pendingDialogs.get(chatId);
        
        if (!dialog || dialog.type !== 'edit_profile_field' || dialog.step !== 'ask_field_value') {
            try { await ctx.editMessageText('⚠️ Este menú ya expiró. Baku.'); } catch(e) {}
            return;
        }

        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        await ctx.replyWithChatAction('typing');

        const client = dialog.client;
        const field = dialog.data.field!;

        // Perform the update
        const result = await quickUpdateClient(client.ruc, field, value);
        pendingDialogs.delete(chatId);
        await ctx.reply(convertMarkdownToTelegramHtml(result), { parse_mode: 'HTML' });

        // Show the updated profile card again!
        const updatedClients = await findClients(client.ruc, '*');
        if (updatedClients.length > 0) {
            await showClientProfileCard(chatId, updatedClients[0], ctx);
        }
        return;
    }

    if (data.startsWith('baku_pay:')) {
        const parts = data.split(':');
        const ruc = parts[1];
        const type = parts[2] as 'IVA' | 'RENTA' | 'HONORARIOS';
        const period = parts[3];

        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        await ctx.replyWithChatAction('typing');

        pendingDialogs.delete(chatId);
        const result = await markPaymentAsPaid(ruc, type, period);
        limpiarCacheCierre();
        await ctx.reply(convertMarkdownToTelegramHtml(result), { parse_mode: 'HTML' });
        await saveMessage(chatId, 'user', `Marcar pago de ${type} (${period}) para cliente ${ruc}`);
        await saveMessage(chatId, 'assistant', result);
        return;
    }
    if (data.startsWith('baku_inv_concept:')) {
        const parts = data.split(':');
        const concept = parts[1];
        const amount = parseFloat(parts[2]) || 0;
        
        const dialog = pendingDialogs.get(chatId);
        if (!dialog || dialog.type !== 'create_invoice') return;
        
        dialog.data.invoiceConcept = concept;
        dialog.data.invoiceAmount = amount;
        dialog.step = 'ask_invoice_payment_method';
        
        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        
        const kb = new InlineKeyboard()
            .text('💵 Efectivo (Sin Sist. Fin)', `baku_inv_pay:01`).row()
            .text('🏢 Transferencia/Depósito', `baku_inv_pay:20`).row()
            .text('💳 Tarjeta de Crédito', `baku_inv_pay:19`).row()
            .text('❌ Cancelar', `baku_cancel`);
            
        await ctx.reply(`¿Cuál será la forma de pago para la factura de ${dialog.client.name}?`, { reply_markup: kb });
        return;
    }

    if (data === 'baku_inv_custom') {
        const dialog = pendingDialogs.get(chatId);
        if (!dialog || dialog.type !== 'create_invoice') return;
        
        dialog.step = 'ask_invoice_custom_concept';
        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        
        await ctx.reply(`✏️ Escribe el concepto o descripción que deseas facturar para ${dialog.client.name}:`);
        return;
    }

    if (data.startsWith('baku_ocr_invoice:')) {
        const parts = data.split(':');
        const ruc = parts[1];
        const amount = parseFloat(parts[2]) || 5.00;

        const clients = await findClients(ruc);
        if (clients.length === 0) {
            await ctx.reply("❌ No se encontró el cliente en la base de datos.");
            return;
        }
        const client = clients[0];

        pendingDialogs.set(chatId, {
            type: 'create_invoice',
            chatId,
            step: 'ask_invoice_payment_method',
            client,
            data: {
                invoiceConcept: 'Servicios Profesionales de Asesoría Contable',
                invoiceAmount: amount
            }
        });

        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}

        const kb = new InlineKeyboard()
            .text('🏢 Transferencia / Depósito (20)', `baku_inv_pay:20`).row()
            .text('💵 Efectivo (01)', `baku_inv_pay:01`).row()
            .text('💳 Tarjeta de Crédito (19)', `baku_inv_pay:19`).row()
            .text('❌ Cancelar', `baku_cancel`);

        await ctx.reply(
            `🧾 <b>EMITIR FACTURA SRI — COMPROBANTE SMART VISION</b>\n\n` +
            `👤 <b>Cliente:</b> ${client.name}\n` +
            `🆔 <b>RUC:</b> <code>${client.ruc}</code>\n` +
            `💰 <b>Monto Detectado:</b> $${amount.toFixed(2)} USD\n\n` +
            `Elige la forma de pago para procesar la factura electrónica en Render.com:`,
            { parse_mode: 'HTML', reply_markup: kb }
        );
        return;
    }

    if (data.startsWith('baku_inv_pay:')) {
        const parts = data.split(':');
        const paymentCode = parts[1];
        
        const dialog = pendingDialogs.get(chatId);
        if (!dialog || dialog.type !== 'create_invoice') return;
        
        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        
        const client = dialog.client;
        const concept = dialog.data.invoiceConcept || '';
        const amount = dialog.data.invoiceAmount || 0;
        
        // Wake-up ping al servidor (puede estar dormido en Render free tier)
        const wakeMsg = await ctx.reply(
            `⏳ *Conectando con el servidor de facturación SRI...*\n_(Si estuvo inactivo puede tomar hasta 30 segundos)_`,
            { parse_mode: 'Markdown' }
        );
        await wakeUpFacturadorApi();

        try {
            await ctx.api.editMessageText(
                chatId, wakeMsg.message_id,
                `⚙️ Generando y autorizando la factura para *${client.name}*...`,
                { parse_mode: 'Markdown' }
            );
        } catch(e) {}
        
        try {
            const result = await emitInvoice(client, concept, amount, paymentCode);
            
            const isRimpePopular = result.emisor.emisorRegimen === '3';
            const ivaRate = isRimpePopular ? 0.00 : 0.15;
            const ivaValue = Number((amount * ivaRate).toFixed(2));
            const total = Number((amount + ivaValue).toFixed(2));
            
            const totals = {
                subtotal15: isRimpePopular ? 0.00 : amount,
                subtotal0: isRimpePopular ? amount : 0.00,
                iva15: ivaValue,
                total: total
            };

            const pdfBuffer = await generateRidePdfBuffer(
                result.comprobante,
                result.emisor,
                {
                    razonSocial: client.name || client.trade_name,
                    identificacion: client.ruc,
                    direccion: client.address || 'Ecuador'
                },
                result.payload.data.detalle,
                totals
            );
            
            try { await ctx.api.deleteMessage(chatId, wakeMsg.message_id); } catch(e) {}
            
            await ctx.replyWithDocument(new InputFile(pdfBuffer, `RIDE_factura_${result.emisor.emisorEstab}_${result.emisor.emisorPtoEmi}_${result.comprobante.secuencial}.pdf`), {
                caption: `✅ Factura generada y autorizada con éxito.\n\n**Concepto:** ${concept}\n**Total:** $${total.toFixed(2)}` +
                    ((result as any).duplicate ? `\n\n🛡️ Este comprobante ya estaba autorizado previamente — no se re-envió al SRI.` : ''),
                parse_mode: 'Markdown'
            });
        } catch (error: any) {
            console.error('Error emitiendo factura:', error);
            try { await ctx.api.deleteMessage(chatId, wakeMsg.message_id); } catch(e) {}
            
            const httpStatus = error?.response?.status;
            if (httpStatus === 502 || httpStatus === 503 || httpStatus === 504) {
                await ctx.reply(
                    `❌ *El servidor de facturación no respondió (Error ${httpStatus}).*\n\n` +
                    `Esto ocurre cuando el servidor tardó demasiado en despertar. Espera 30 segundos e inténtalo de nuevo — ya debería estar activo.`,
                    { parse_mode: 'Markdown' }
                );
            } else {
                await ctx.reply(`❌ Error al emitir la factura:\n\`${error.message}\``, { parse_mode: 'Markdown' });
            }
        }
        
        pendingDialogs.delete(chatId);
        return;
    }

    if (data.startsWith('baku_dec_type:')) {
        const parts = data.split(':');
        const ruc = parts[1];
        const type = parts[2] as 'IVA' | 'RENTA';
        const period = parts[3];

        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}

        const dialog = pendingDialogs.get(chatId);
        if (!dialog || dialog.step !== 'ask_declaration_type') {
            await ctx.reply('⚠️ Este menú ya expiró. Por favor repite tu consulta. Baku.');
            return;
        }

        dialog.data.type = type;

        if (period) {
            dialog.data.periods = [period];
            dialog.step = 'ask_declaration_realizada';
            pendingDialogs.set(chatId, dialog);
            await ctx.reply(convertMarkdownToTelegramHtml(`¿Esta declaración de **${type}** del periodo **${period}** ya fue realizada y enviada al SRI? (Responde **SÍ** o **NO**). Baku.`), { parse_mode: 'HTML' });
        } else {
            dialog.step = 'ask_declaration_period';
            pendingDialogs.set(chatId, dialog);
            const periodExample = type === 'IVA' ? '(ej: `2026-04` o `abril`)' : '(ej: `2025`)';
            await ctx.reply(convertMarkdownToTelegramHtml(`¿Para qué periodo es la declaración de **${type}**? ${periodExample}. Baku.`), { parse_mode: 'HTML' });
        }
        return;
    }

    if (data.startsWith('baku_proof_type:')) {
        const parts = data.split(':');
        const ruc = parts[1];
        const type = parts[2] as 'IVA' | 'RENTA';

        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        await ctx.replyWithChatAction('typing');

        const years = await getDeclarationYears(ruc, type);
        if (years.length === 0) {
            await ctx.reply('📋 No se encontraron declaraciones registradas de ' + type + ' para este cliente.');
            return;
        }

        const kb = new InlineKeyboard();
        years.forEach(y => {
            kb.text('📅 Año ' + y, 'baku_proof_year:' + ruc + ':' + type + ':' + y).row();
        });
        kb.text('❌ Cancelar', 'baku_cancel');

        await ctx.reply(
            '📅 Selecciona el **año** de las declaraciones de **' + type + '**:',
            { reply_markup: kb }
        );
        return;
    }

    if (data.startsWith('baku_proof_year:')) {
        const parts = data.split(':');
        const ruc = parts[1];
        const type = parts[2] as 'IVA' | 'RENTA';
        const year = parts[3];

        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        await ctx.replyWithChatAction('typing');

        const proofs = await getDeclarationProofsByYear(ruc, type, year);
        if (proofs.length === 0) {
            await ctx.reply('📋 No se encontraron comprobantes para ' + type + ' del año ' + year + '.');
            return;
        }

        const kb = new InlineKeyboard();
        proofs.forEach(p => {
            kb.text('📄 ' + p.type + ' ' + p.period, 'baku_proof_dl:' + ruc + ':' + p.period + ':' + p.type).row();
        });
        kb.text('❌ Cancelar', 'baku_cancel');

        await ctx.reply(
            '📄 Comprobantes disponibles de **' + type + '** (' + year + '):\nPresiona un botón para descargar el PDF:',
            { reply_markup: kb }
        );
        return;
    }

    if (data.startsWith('baku_proof_dl:')) {
        const parts = data.split(':');
        const ruc = parts[1];
        const period = parts[2];
        const type = parts[3] as 'IVA' | 'RENTA';

        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        await ctx.replyWithChatAction('typing');

        const fileResult = await downloadClientProofFile(ruc, period, type);
        if (!fileResult || fileResult.error || !fileResult.contentBase64) {
            await ctx.reply('❌ ' + (fileResult?.error || 'No se pudo descargar el comprobante.'));
            return;
        }

        const buffer = Buffer.from(fileResult.contentBase64, 'base64');
        await ctx.replyWithDocument(new InputFile(buffer, fileResult.fileName), {
            caption: '📄 Comprobante de declaración de **' + type + '** (Periodo: ' + period + ')',
            parse_mode: 'Markdown'
        });
        return;
    }

    if (data.startsWith('baku_inv_pdf:')) {
        const key = data.replace('baku_inv_pdf:', '');
        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        await ctx.replyWithChatAction('typing');

        const { data: inv } = await supabase.from('sri_comprobantes').select('*').eq('clave_acceso', key).maybeSingle();
        if (!inv || !inv.xml) {
            await ctx.reply('❌ No se encontró el XML de la factura en el historial.');
            return;
        }

        const emisor = await getEmisorConfig();
        const pdfBuffer = await generateRidePdfBuffer(
            { secuencial: inv.secuencial, claveAcceso: inv.clave_acceso, fechaEmision: inv.fecha_emision, total: inv.total },
            emisor,
            { razonSocial: inv.nombre_receptor, identificacion: inv.ruc_receptor, direccion: 'Ecuador' },
            [{ codigoPrincipal: '001', descripcion: 'Facturación SRI', cantidad: '1.00', precioUnitario: Number(inv.total).toFixed(2), precioTotalSinImpuesto: Number(inv.total).toFixed(2), impuesto: { tarifa: '0', valor: '0.00' } }],
            { subtotal15: 0, subtotal0: Number(inv.total), iva15: 0, total: Number(inv.total) }
        );

        await ctx.replyWithDocument(new InputFile(pdfBuffer, 'RIDE_factura_' + inv.secuencial + '.pdf'), {
            caption: '🧾 Factura Autorizada No. ' + inv.secuencial + '\n**Receptor:** ' + inv.nombre_receptor + '\n**Total:** $' + inv.total,
            parse_mode: 'Markdown'
        });
        return;
    }

    if (data.startsWith('baku_inv_xml:')) {
        const key = data.replace('baku_inv_xml:', '');
        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        await ctx.replyWithChatAction('typing');

        const { data: inv } = await supabase.from('sri_comprobantes').select('*').eq('clave_acceso', key).maybeSingle();
        if (!inv || !inv.xml) {
            await ctx.reply('❌ No se encontró el XML de la factura.');
            return;
        }

        const xmlBuffer = Buffer.from(inv.xml, 'utf8');
        await ctx.replyWithDocument(new InputFile(xmlBuffer, 'factura_' + inv.secuencial + '.xml'), {
            caption: '📄 XML firmado No. ' + inv.secuencial
        });
        return;
    }

    if (data.startsWith('baku_hub_pay:')) {
        const ruc = data.replace('baku_hub_pay:', '');
        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        const clients = await findClients(ruc, '*');
        if (clients && clients.length > 0) {
            await initiatePaymentFlow(chatId, clients, ctx);
        }
        return;
    }

    if (data.startsWith('baku_hub_proofs:')) {
        const ruc = data.replace('baku_hub_proofs:', '');
        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        const clients = await findClients(ruc, '*');
        if (clients && clients.length > 0) {
            await showProofTypeSelector(chatId, clients[0], ctx);
        }
        return;
    }

    if (data.startsWith('baku_hub_p12:')) {
        const ruc = data.replace('baku_hub_p12:', '');
        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        const clients = await findClients(ruc, '*');
        if (clients && clients.length > 0) {
            const c = clients[0];
            const hasP12 = c.signature_file && c.signature_file.content;
            let msg = `🔐 <b>Firma Electrónica .p12 — ${c.name}</b>\n\n`;
            msg += `🔑 <b>Contraseña:</b> <code>${c.signature_password ? maskSecret(c.signature_password) : 'No asignada'}</code>\n`;
            msg += `⏳ <b>Vencimiento:</b> ${c.signature_expiration || 'No registrado'}\n`;
            msg += `📁 <b>Estado Archivo:</b> ${hasP12 ? '✅ Guardado en Bóveda (' + c.signature_file.name + ')' : '❌ No subido'}\n\n`;
            msg += `<i>Para actualizar la firma, simplemente adjunta el archivo .p12 o .pfx directamente en el chat.</i>`;
            await ctx.reply(convertMarkdownToTelegramHtml(msg), { parse_mode: 'HTML' });
            const p12BackKb = new InlineKeyboard()
                .text('🔙 Volver al Expediente', `baku_sel_direct:${ruc}`)
                .text('🔙 Menú', 'baku_nav:home');
            await ctx.reply('👆 Acciones del expediente:', { reply_markup: p12BackKb });
        }
        return;
    }

    if (data.startsWith('baku_hub_portal:')) {
        const ruc = data.replace('baku_hub_portal:', '');
        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        const clients = await findClients(ruc, '*');
        if (clients && clients.length > 0) {
            const c = clients[0];
            const portalUrl = `https://santiagocordova.com/portal?ruc=${c.ruc}`;
            let msg = `📲 <b>PORTAL INTERACTIVO DEL CLIENTE</b>\n\n`;
            msg += `👤 <b>Cliente:</b> ${c.name}\n`;
            msg += `🔗 <b>Enlace Seguro:</b> ${portalUrl}\n\n`;
            msg += `<b>Mensaje listo para enviar por WhatsApp:</b>\n`;
            msg += `<code>Estimado(a) ${c.name}, le compartimos el enlace seguro a su Portal de Cliente para consultar su información tributaria y comprobantes: ${portalUrl}</code>`;
            await ctx.reply(convertMarkdownToTelegramHtml(msg), { parse_mode: 'HTML' });
            const p12BackKb = new InlineKeyboard()
                .text('🔙 Volver al Expediente', `baku_sel_direct:${ruc}`)
                .text('🔙 Menú', 'baku_nav:home');
            await ctx.reply('👆 Acciones del expediente:', { reply_markup: p12BackKb });
        }
        return;
    }

    if (data.startsWith('baku_hub_edit:')) {
        const ruc = data.replace('baku_hub_edit:', '');
        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        const kb = new InlineKeyboard()
            .text('📅 Editar Inicio Oblig.', `baku_prof_edit:${ruc}:clientStartPeriod`).row()
            .text('🔄 Editar Frecuencia IVA', `baku_prof_edit:${ruc}:ivaFrequency`).row()
            .text('⚖️ Editar Régimen', `baku_prof_edit:${ruc}:regime`).row()
            .text('🔑 Editar Clave SRI', `baku_prof_edit:${ruc}:sri_password`).row()
            .text('📧 Editar Correo', `baku_prof_edit:${ruc}:email`).row()
            .text('📞 Editar Teléfono', `baku_prof_edit:${ruc}:phones`).row()
            .text('❌ Cancelar', 'baku_cancel');
        await ctx.reply('✏️ Selecciona el campo del perfil que deseas modificar:', { reply_markup: kb });
        return;
    }

    if (data.startsWith('baku_ocr_pay:')) {
        const parts = data.split(':');
        const ruc = parts[1];
        const amount = parseFloat(parts[2]) || 0;
        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        await ctx.replyWithChatAction('typing');

        const clients = await findClients(ruc, '*');
        if (!clients || clients.length === 0) {
            await ctx.reply('❌ No se encontró el cliente para procesar el pago.');
            return;
        }

        const client = clients[0];
        await markPaymentAsPaid(ruc, 'HONORARIOS');
        const replyMsg = `✅ <b>¡Pago de Honorarios Registrado Exitosamente!</b>\n\n` +
                       `👤 <b>Cliente:</b> ${client.name}\n` +
                       `🆔 <b>RUC:</b> <code>${client.ruc}</code>\n` +
                       (amount > 0 ? `💰 <b>Monto Conciliado:</b> $${amount.toFixed(2)}\n` : '') +
                       `📅 <b>Fecha:</b> ${new Date().toLocaleDateString()}\n\n` +
                       `⚡ Base de datos sincronizada en Supabase.`;
        
        await ctx.reply(replyMsg, { parse_mode: 'HTML' });
        return;
    }

    if (data.startsWith('baku_venc:')) {
        const ruc = data.replace('baku_venc:', '');
        const clients = await findClients(ruc, 'ruc, name, regime, tax_profile');
        const c = clients && clients[0];
        if (!c) { await ctx.reply('❌ No encontré ese cliente. Baku.'); return; }
        const { iva, renta } = periodosEnCurso(c.regime || '', c.tax_profile?.ivaFrequency);
        const linea = (etiqueta: string, periodo: string) => {
            try {
                const v = calcularVencimiento(c.ruc, periodo, c.regime || '');
                const nota = v.traslado ? ` <i>(el ${v.nominal.slice(8)} cae fin de semana: ${v.traslado})</i>` : '';
                return `• <b>${etiqueta} ${periodo}</b>: ${v.texto}${nota}`;
            } catch (e: any) {
                return `• <b>${etiqueta} ${periodo}</b>: ${e.message}`;
            }
        };
        const lineas = [
            `📅 <b>Vencimientos de ${c.name}</b>\n<code>${c.ruc}</code> · ${c.regime || 'Régimen General'}`,
            iva ? linea('IVA', iva) : '• <b>IVA</b>: no declara IVA',
            linea('Renta', renta),
            '\n<i>Feriados nacionales no considerados: si uno cae ese día, se corre al siguiente día hábil.</i>',
        ];
        await ctx.reply(lineas.join('\n'), {
            parse_mode: 'HTML',
            reply_markup: new InlineKeyboard().text('🔙 Volver al Expediente', `baku_hub_profile:${c.ruc}`),
        });
        return;
    }

    if (data.startsWith('baku_hub_profile:')) {
        const ruc = data.replace('baku_hub_profile:', '');
        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        // 21-dic-2026 · EGRESS: antes `findClients(ruc, '*')` bajaba TODO el
        // cuadro (`*`, con declaration_history/vault 6.5 MB+) y filtraba en JS.
        // Ahora se pide un cliente por RUC con las columnas que usa la ficha
        // (que incluye `sri_password`/`signature_password` — por eso no es la
        // lista ligera). Si el documento es una cédula (10 dígitos, devolución
        // IVA) se busca igual por RUC sin coincidir y se avisa.
        const cols = 'id,ruc,name,trade_name,email,phones,regime,tax_profile,sri_password,signature_password,signature_expiration,notes,clientStartPeriod,client_type,requires_declarations,company';
        const { data: unCliente } = await supabase
            .from('clients')
            .select(cols)
            .eq('ruc', ruc)
            .limit(1)
            .maybeSingle();
        if (unCliente) {
            await showClientProfileCard(chatId, unCliente, ctx);
        } else {
            // La devolución de IVA usa cédula como documento: puede no ser RUC.
            const kb = new InlineKeyboard().text('🔙 Hub Tributario', 'baku_hub:sri');
            await ctx.reply(
                `👤 No hay un cliente con RUC <code>${ruc}</code>.\n` +
                `Si es un beneficiario de <b>Devolución de IVA</b> (cédula), míralo en /devoluciones.`,
                { parse_mode: 'HTML', reply_markup: kb },
            );
        }
        return;
    }

    if (data.startsWith('baku_p12_mode:')) {
        const mode = data.replace('baku_p12_mode:', '');
        const dialog = pendingDialogs.get(chatId);
        if (!dialog || dialog.type !== 'upload_p12') {
            await ctx.reply('⚠️ La sesión de subida de firma expiró. Por favor envía el archivo .p12 nuevamente.');
            return;
        }

        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}

        if (mode === 'cancel') {
            pendingDialogs.delete(chatId);
            await ctx.reply('❌ Subida de firma cancelada.');
            return;
        }

        if (mode === 'contable') {
            dialog.step = 'ask_client_name';
            pendingDialogs.set(chatId, dialog);
            await ctx.reply('🏢 <b>Asignar a Cliente Contable</b>\n\n¿A qué cliente pertenece esta firma? (Escribe el nombre o RUC):', { parse_mode: 'HTML' });
            return;
        }

        if (mode === 'vault_only') {
            dialog.step = 'ask_vault_info';
            pendingDialogs.set(chatId, dialog);
            await ctx.reply(
                '🔐 <b>BÓVEDA DE RESPALDO (Sin Declaraciones SRI)</b>\n\n' +
                'Por favor escribe la <b>contraseña de la firma</b> y opcionalmente el <b>nombre o RUC del titular</b>.\n\n' +
                '<b>Ejemplos:</b>\n' +
                '• <code>MiClave123 - Juan Pérez</code>\n' +
                '• <code>MiClave123 - 0701234567001 - Juan Pérez</code>\n' +
                '• O simplemente escribe la clave si deseas usar el nombre del archivo.',
                { parse_mode: 'HTML' }
            );
            return;
        }
    }

    if (data.startsWith('baku_dl_sig:')) {
        const id = data.replace('baku_dl_sig:', '');
        await ctx.replyWithChatAction('upload_document');
        const res = await downloadSignatureFileBuffer(id);
        if (!res.ok || !res.buffer) {
            await ctx.reply(`❌ No se pudo descargar la firma: ${res.error || 'Archivo no disponible'}`);
            return;
        }

        await ctx.replyWithDocument(new InputFile(res.buffer, res.fileName!), {
            caption: `🔐 <b>Firma Electrónica (.p12)</b>\n\n` +
                     `👤 <b>Titular:</b> ${res.clientName}\n` +
                     `🔑 <b>Clave:</b> <code>${res.password || 'No registrada'}</code>\n\n` +
                     `<i>Archivo recuperado directamente de la Bóveda Segura de Baku.</i>`,
            parse_mode: 'HTML',
            reply_markup: new InlineKeyboard()
                .text('🔙 Bóveda de Firmas', 'baku_cmd:browse_vault')
                .text('🏠 Menú Principal', 'baku_nav:home')
        });
        return;
    }

    if (data.startsWith('baku_key_sig:')) {
        const id = data.replace('baku_key_sig:', '');
        const res = await downloadSignatureFileBuffer(id);
        if (!res.ok) {
            await ctx.reply(`❌ Error al consultar clave: ${res.error}`);
            return;
        }

        await ctx.reply(
            `🔑 <b>Clave de Firma Electrónica</b>\n\n` +
            `👤 <b>Titular:</b> ${res.clientName}\n` +
            `🔐 <b>Contraseña:</b> <code>${res.password || 'No registrada'}</code>`,
            {
                parse_mode: 'HTML',
                reply_markup: new InlineKeyboard()
                    .text('🔙 Bóveda de Firmas', 'baku_cmd:browse_vault')
                    .text('🏠 Menú Principal', 'baku_nav:home')
            }
        );
        return;
    }

    if (data.startsWith('baku_page_vault:')) {
        const page = parseInt(data.replace('baku_page_vault:', ''), 10) || 1;
        await showInteractiveSignaturesVault(ctx, page, true);
        return;
    }

    if (data.startsWith('baku_page_debt:')) {
        const page = parseInt(data.replace('baku_page_debt:', ''), 10) || 1;
        await showInteractiveDebtors(ctx, page, true);
        return;
    }

    // 🏛️ Baku 3.0 Hub Navigation
    if (data === 'baku_parte:hoy') {
        try {
            await enviarParte(ctx.api, chatId, 'manana');
        } catch (e: any) {
            console.error('❌ botón Parte de hoy:', e);
            await ctx.reply('No pude armar el parte ahora. Prueba /cierre mientras tanto.');
        }
        return;
    }

    if (data.startsWith('baku_hub:')) {
        const hub = data.replace('baku_hub:', '');
        if (hub === 'mas') {
            const texto = '➕ <b>Más opciones</b>\nSRI, finanzas, clientes, bóveda y facturación, gestión y estado de Baku.';
            try { await ctx.editMessageText(texto, { parse_mode: 'HTML', reply_markup: buildMasOpcionesKeyboard() }); }
            catch { await ctx.reply(texto, { parse_mode: 'HTML', reply_markup: buildMasOpcionesKeyboard() }); }
            return;
        }
        if (hub === 'sri') {
            await showSriHub(ctx, true);
            return;
        }
        if (hub === 'finances') {
            await showFinancesHub(ctx, true);
            return;
        }
        if (hub === 'vault_invoice') {
            await showVaultInvoiceHub(ctx, true);
            return;
        }
        if (hub === 'clients_crm') {
            await showClientsCrmHub(ctx, true);
            return;
        }
        if (hub === 'internal_mgmt') {
            await showInternalManagementHub(ctx, true);
            return;
        }
    }

    // 🧰 Centro de Gestión Interna & Alertas
    if (data === 'baku_mgmt:missing_keys') {
        await showMissingKeysWizard(ctx, 1, true);
        return;
    }

    if (data === 'baku_mgmt:expiring_sigs') {
        await showInteractiveSignaturesVault(ctx, 1, true);
        return;
    }

    if (data === 'baku_mgmt:incomplete') {
        await showIncompleteClientsWizard(ctx, 1, true);
        return;
    }

    if (data.startsWith('baku_page_miss_key:')) {
        const page = parseInt(data.replace('baku_page_miss_key:', ''), 10) || 1;
        await showMissingKeysWizard(ctx, page, true);
        return;
    }

    if (data.startsWith('baku_page_incomp:')) {
        const page = parseInt(data.replace('baku_page_incomp:', ''), 10) || 1;
        await showIncompleteClientsWizard(ctx, page, true);
        return;
    }

    if (data.startsWith('baku_set_key:')) {
        const ruc = data.replace('baku_set_key:', '');
        const clients = await findClients(ruc, '*');
        if (!clients || clients.length === 0) {
            await ctx.reply("❌ Error: No se encontró al cliente. Baku.");
            return;
        }
        const client = clients[0];
        pendingDialogs.set(chatId, {
            type: 'edit_profile_field',
            chatId,
            step: 'ask_field_value',
            client,
            data: { field: 'sri_password' }
        });

        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}

        const cancelKb = new InlineKeyboard().text('❌ Cancelar', 'baku_cancel');
        await ctx.reply(
            `✍️ Escribe a continuación la nueva <b>Clave SRI</b> para <b>${client.name}</b> (RUC <code>${client.ruc}</code>):\n\n` +
            `<i>(Simplemente escribe la contraseña y envíala en este chat)</i>`,
            { parse_mode: 'HTML', reply_markup: cancelKb }
        );
        return;
    }

    // 🧮 Hub Tributario: Calculadora y Sanciones
    if (data === 'baku_sri:calculator') {
        await showInteractivePenalties(ctx, true);
        return;
    }

    if (data.startsWith('baku_calc:')) {
        const parts = data.split(':');
        if (parts[1] === 'custom') {
            pendingDialogs.set(chatId, {
                type: 'sri_calc_custom',
                chatId,
                step: 'ask_calc_meses',
                data: {}
            });
            const kb = new InlineKeyboard().text('🔙 Cancelar', 'baku_cancel');
            await ctx.reply("🧮 <b>Cálculo Personalizado:</b>\n¿Cuántos meses de atraso tiene la declaración? (Escribe el número, ej: 3):", { parse_mode: 'HTML', reply_markup: kb });
            return;
        }
        const months = parseInt(parts[1], 10) || 1;
        const calcType = parts[2] as 'sin_ventas' | 'con_ventas';
        const sales = parseFloat(parts[3]) || 0;

        const resultHtml = calculateSriPenaltyText(months, calcType, sales);
        const kb = new InlineKeyboard()
            .text('🧮 Otra Estimación', 'baku_sri:calculator')
            .text('🔙 Hub Tributario', 'baku_hub:sri');

        try {
            await ctx.editMessageText(resultHtml, { parse_mode: 'HTML', reply_markup: kb });
            return;
        } catch(e) {}
        await ctx.reply(resultHtml, { parse_mode: 'HTML', reply_markup: kb });
        return;
    }

    if (data.startsWith('baku_calc_type:')) {
        const calcType = data.replace('baku_calc_type:', '') as 'sin_ventas' | 'con_ventas';
        const dialog = pendingDialogs.get(chatId);
        if (!dialog || dialog.type !== 'sri_calc_custom') return;

        dialog.data.calcType = calcType;
        if (calcType === 'sin_ventas') {
            pendingDialogs.delete(chatId);
            const resultHtml = calculateSriPenaltyText(dialog.data.calcMonths || 1, 'sin_ventas', 0);
            const kb = new InlineKeyboard()
                .text('🧮 Otra Estimación', 'baku_sri:calculator')
                .text('🔙 Hub Tributario', 'baku_hub:sri');
            await ctx.reply(resultHtml, { parse_mode: 'HTML', reply_markup: kb });
            return;
        } else {
            dialog.step = 'ask_calc_ventas';
            pendingDialogs.set(chatId, dialog);
            await ctx.reply("💵 Ingresa el valor total aproximado de ventas declaradas en ese período (Ejemplo: 2500):");
            return;
        }
    }

    // 📊 Hub Tributario: Matriz de Obligaciones
    if (data === 'baku_sri:matrix') {
        await mostrarCierre(ctx, true);
        return;
    }

    // 👴 Hub Tributario: Devoluciones de IVA
    if (data === 'baku_sri:devoluciones') {
        await mostrarDevoluciones(ctx, true);
        return;
    }

    // 💵 Hub Finanzas: Caja Chica
    if (data === 'baku_caja:balance') {
        await showCajaChicaBalance(ctx, true);
        return;
    }

    if (data === 'baku_caja:record') {
        const text = `➕ <b>REGISTRAR MOVIMIENTO DE CAJA CHICA</b>\n\n` +
                     `Selecciona el tipo de transacción a ingresar:`;
        const kb = new InlineKeyboard()
            .text('🟢 Ingreso (Cobro Honorarios / Efectivo)', 'baku_caja_add:ingreso').row()
            .text('🔴 Egreso (Gasto Oficina / Suministros)', 'baku_caja_add:egreso').row()
            .text('🔙 Hub Finanzas', 'baku_hub:finances');

        try {
            await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb });
            return;
        } catch (e) {}
        await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
        return;
    }

    if (data.startsWith('baku_caja_add:')) {
        const tipo = data.replace('baku_caja_add:', '') as 'ingreso' | 'egreso';
        pendingDialogs.set(chatId, {
            type: 'caja_movement',
            chatId,
            step: 'ask_caja_monto',
            data: { cajaTipo: tipo }
        });
        const kb = new InlineKeyboard().text('🔙 Cancelar', 'baku_cancel');
        await ctx.reply(`💵 ¿Cuál es el monto del **${tipo.toUpperCase()}**? (Ejemplo: 35.00):`, { reply_markup: kb });
        return;
    }

    if (data.startsWith('baku_caja_pay:')) {
        const forma = data.replace('baku_caja_pay:', '') as 'efectivo' | 'transferencia' | 'tarjeta';
        const dialog = pendingDialogs.get(chatId);
        if (!dialog || dialog.type !== 'caja_movement') return;

        const res = await recordCajaChicaMovement({
            tipo: dialog.data.cajaTipo || 'ingreso',
            monto: dialog.data.cajaMonto || 0,
            concepto: dialog.data.cajaConcepto || 'Movimiento contable',
            formaPago: forma
        });

        pendingDialogs.delete(chatId);
        const kb = new InlineKeyboard()
            .text('💵 Ver Saldo Actualizado', 'baku_caja:balance').row()
            .text('🔙 Hub Finanzas', 'baku_hub:finances');

        await ctx.reply(convertMarkdownToTelegramHtml(res.message), { parse_mode: 'HTML', reply_markup: kb });
        return;
    }

    // 📲 Hub CRM: Enlace Mágico y Tarjeta
    if (data === 'baku_crm:share_portal') {
        pendingDialogs.set(chatId, {
            type: 'share_portal',
            chatId,
            step: 'ask_portal_client',
            data: {}
        });
        const kb = new InlineKeyboard().text('🔙 Cancelar', 'baku_cancel');
        await ctx.reply("🔗 ¿De qué cliente deseas generar el Enlace Mágico del Portal? (Escribe el nombre o RUC):", { reply_markup: kb });
        return;
    }

    if (data === 'baku_crm:digital_card') {
        const cardText = getSantiagoExecutiveCard();
        const kb = new InlineKeyboard()
            .text('📲 Hub Clientes', 'baku_hub:clients_crm')
            .text('🔙 Menú', 'baku_nav:home');
        await ctx.reply(cardText, { parse_mode: 'HTML', reply_markup: kb });
        return;
    }

    if (data.startsWith('baku_nav:')) {
        const nav = data.replace('baku_nav:', '');
        if (nav === 'home') {
            await showMainMenu(ctx, true);
            return;
        }
        if (nav === 'deadlines') {
            await showInteractiveDeadlines(ctx, true);
            return;
        }
        if (nav === 'search') {
            pendingDialogs.set(chatId, {
                type: 'view_profile',
                chatId,
                step: 'ask_client_name',
                data: {}
            });
            const kb = new InlineKeyboard().text('🔙 Cancelar', 'baku_cancel');
            await ctx.reply("🔍 ¿Qué cliente deseas buscar? (Escribe el nombre o RUC):", { reply_markup: kb });
            return;
        }
        if (nav === 'pay_quick') {
            await showInteractiveDebtors(ctx, 1, true);
            return;
        }
        if (nav === 'sri_keys') {
            pendingDialogs.set(chatId, {
                type: 'field_query',
                chatId,
                step: 'ask_client_name',
                data: { field: 'sri_password' }
            });
            const kb = new InlineKeyboard().text('🔙 Cancelar', 'baku_cancel');
            await ctx.reply("🔑 ¿De qué cliente deseas consultar la clave SRI? (Escribe el nombre o RUC):", { reply_markup: kb });
            return;
        }
        if (nav === 'status') {
            const vStatus = await getVoiceStatus();
            let statusMsg = `⚡ <b>ESTADO OPERATIVO — BAKU 2.0</b>\n\n` +
                `🟢 <b>Servicio:</b> Activo y respondiendo\n` +
                `🌐 <b>Anti-Sleep:</b> Habilitado (Ping cada 9 min)\n` +
                `🎙️ <b>Voz (ElevenLabs):</b> ${vStatus.elevenLabs ? '✅ Conectada' : '⚠️ Sin clave'}\n` +
                `☁️ <b>TTS Respaldo:</b> ${vStatus.googleCloud ? '✅ Google Cloud Activo' : '⚠️ En reposo'}\n` +
                `🧠 <b>Motor IA:</b> Activo\n\n` +
                `<i>Todo el ecosistema contable está sincronizado con Supabase.</i>`;
            const kb = new InlineKeyboard()
                .text('🔄 Refrescar Menú', 'baku_nav:home')
                .text('📊 Resumen Cartera', 'baku_cmd:quick_report');
            await ctx.reply(statusMsg, { parse_mode: 'HTML', reply_markup: kb });
            return;
        }
    }

    if (data.startsWith('baku_cmd:')) {
        const cmd = data.replace('baku_cmd:', '');
        
        // Remove keyboard from the menu message
        try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
        
        if (cmd === 'debt_report') {
            await showInteractiveDebtors(ctx, 1, false);
            return;
        }

        if (cmd === 'deadlines') {
            await showInteractiveDeadlines(ctx, false);
            return;
        }

        if (cmd === 'browse_proofs') {
            pendingDialogs.set(chatId, {
                type: 'browse_proofs',
                chatId,
                step: 'ask_client_name',
                data: {}
            });
            await ctx.reply('📄 ¿De qué cliente deseas consultar comprobantes de declaración? (Escribe el nombre o RUC):');
            return;
        }

        if (cmd === 'browse_vault') {
            await showInteractiveSignaturesVault(ctx, 1, false);
            return;
        }

        if (cmd === 'upload_p12') {
            await ctx.reply('🔐 **Subida de Firma Electrónica (.p12)**\n\nPor favor adjunta o reenvía el archivo **.p12** o **.pfx** directamente a este chat de Telegram.');
            return;
        }

        if (cmd === 'browse_invoices') {
            await showInvoicesListForClient(chatId, undefined, ctx);
            return;
        }

        if (cmd === 'view_profile') {
            pendingDialogs.set(chatId, {
                type: 'view_profile',
                chatId,
                step: 'ask_client_name',
                data: {}
            });
            await ctx.reply("👤 ¿De qué cliente deseas ver el perfil y editar sus datos? (Escribe el nombre o RUC). Baku.");
        } else if (cmd === 'reg_payment') {
            pendingDialogs.set(chatId, {
                type: 'mark_payment',
                chatId,
                step: 'ask_client_name',
                data: {}
            });
            await ctx.reply("✍️ ¿Para qué cliente deseas registrar el pago? (Escribe el nombre o RUC). Baku.");
        } else if (cmd === 'see_sri_key') {
            pendingDialogs.set(chatId, {
                type: 'field_query',
                chatId,
                step: 'ask_client_name',
                data: { field: 'sri_password' }
            });
            await ctx.reply("🔍 ¿De qué cliente deseas consultar la clave SRI? (Escribe el nombre o RUC). Baku.");
        } else if (cmd === 'see_sig_key') {
            pendingDialogs.set(chatId, {
                type: 'field_query',
                chatId,
                step: 'ask_client_name',
                data: { field: 'electronicSignaturePassword' }
            });
            await ctx.reply("🔑 ¿De qué cliente deseas ver la clave de la firma electrónica? (Escribe el nombre o RUC). Baku.");
        } else if (cmd === 'download_p12') {
            pendingDialogs.set(chatId, {
                type: 'field_query',
                chatId,
                step: 'ask_client_name',
                data: { field: 'electronicSignaturePassword' }
            });
            await ctx.reply("📂 ¿De qué cliente deseas descargar la firma electrónica (.p12)? (Escribe el nombre o RUC). Baku.");
        } else if (cmd === 'check_expiry') {
            pendingDialogs.set(chatId, {
                type: 'field_query',
                chatId,
                step: 'ask_client_name',
                data: { field: 'signatureExpirationDate' }
            });
            await ctx.reply("📅 ¿De qué cliente deseas ver la fecha de caducidad de la firma? (Escribe el nombre o RUC). Baku.");
        } else if (cmd === 'download_proof') {
            pendingDialogs.set(chatId, {
                type: 'field_query',
                chatId,
                step: 'ask_client_name',
                data: { field: 'sri_declaraciones' }
            });
            await ctx.reply("📄 ¿De qué cliente deseas ver/descargar comprobantes de declaraciones? (Escribe el nombre o RUC). Baku.");
        } else if (cmd === 'create_invoice') {
            pendingDialogs.set(chatId, {
                type: 'create_invoice',
                chatId,
                step: 'ask_client_name',
                data: {}
            });
            await ctx.reply("🧾 ¿A qué cliente le deseas emitir la factura? (Escribe el nombre o RUC). Baku.");
        } else if (cmd === 'quick_report') {
            await ctx.replyWithChatAction('typing');
            const report = await generateDailyOperationalReport();
            await ctx.reply(report, { parse_mode: 'HTML', reply_markup: buildOperationalReportKeyboard() });
        } else if (cmd === 'facturadores_summary') {
            await ctx.replyWithChatAction('typing');
            const f = await getFacturadoresSummary();
            const text = 
                `💼 <b>CONTROL DE FACTURADORES & SOFTWARE ELECTRÓNICO</b>\n\n` +
                `👥 <b>Total Clientes en Sistema:</b> ${f.totalClients}\n` +
                `🔐 <b>Con Firma Guardada (.p12):</b> ${f.withSignatureCount}\n` +
                `⚠️ <b>Sin Firma Guardada:</b> ${f.sinFirmaCount} <i>(Controlables para planes/SRI)</i>\n` +
                `👔 <b>Particulares / Otro Contador:</b> ${f.externalAccountantCount}\n\n` +
                `📊 <b>Distribución por Facturador:</b>\n` +
                `• 🌟 <b>Talonario Amigo:</b> ${f.softwareBreakdown.talonario}\n` +
                `• 🏛️ <b>Facturador SRI Gratuito:</b> ${f.softwareBreakdown.sriGratuito} <i>(Ilimitado)</i>\n` +
                `• ⚡ <b>Ecuafact:</b> ${f.softwareBreakdown.ecuafact}\n` +
                `• 🛡️ <b>Zifact:</b> ${f.softwareBreakdown.zifact}\n` +
                `• 📦 <b>Otros / Locales:</b> ${f.softwareBreakdown.otros}\n\n` +
                (f.expiringPlans.length > 0 ? `⏰ <b>Planes por Vencer (<=30d):</b>\n` + f.expiringPlans.slice(0, 5).map((p: any) => `• ${p.name} (${p.software}): <b>${p.status}</b>`).join('\n') + '\n\n' : '✅ <i>No hay planes de software por vencer en los próximos 30 días.</i>\n\n') +
                (f.lowDocsPlans.length > 0 ? `📉 <b>Bajos en Comprobantes (<=15):</b>\n` + f.lowDocsPlans.slice(0, 5).map((p: any) => `• ${p.name}: Quedan <b>${p.remaining}</b> docs`).join('\n') + '\n\n' : '') +
                `💡 <i>Para consultar o copiar credenciales escribe:</i> <code>/credenciales [nombre o RUC]</code>`;

            const kb = new InlineKeyboard()
                .text('🔑 Consultar Credenciales', 'baku_cmd:get_credenciales')
                .text('✍️ Centro de Llenado', 'baku_cmd:llenado_summary').row()
                .text('🔄 Renovaciones Críticas', 'baku_cmd:renovaciones_summary')
                .text('🔙 Menú', 'baku_nav:home');

            await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
        } else if (cmd === 'llenado_summary') {
            await ctx.replyWithChatAction('typing');
            const l = await getLlenadoSummary();
            const text = 
                `✍️ <b>CENTRO DE LLENADO DE FACTURAS</b>\n\n` +
                `Control operativo y contable de emisión por cuenta del cliente:\n\n` +
                `📦 <b>Modalidades de Cobro:</b>\n` +
                `• 🌟 <b>Combo $10/mes:</b> ${l.comboCount} clientes <i>($5 decl + $5 fac, ej. Camba Paola)</i>\n` +
                `• 📦 <b>Pack $5/mes (hasta 5):</b> ${l.pack5Count} clientes\n` +
                `• 🎯 <b>Por Unidad ($2/fac):</b> ${l.unitCount} clientes <i>(ej. Pinea)</i>\n` +
                `• 🗓️ <b>Lote Semestral:</b> ${l.semestralCount} clientes <i>(ej. Wilmer - acumulado)</i>\n` +
                `• 🏛️ <b>SRI Gratuito / Directo:</b> ${l.freeCount} clientes\n\n` +
                `💰 <b>Ingreso Mensual Estimado Llenado:</b> <b>$${l.estimatedMonthlyRevenue.toFixed(2)} USD</b>\n\n` +
                (l.specialClients.length > 0 ? `👥 <b>Clientes Destacados en Servicio:</b>\n` + l.specialClients.map((c: any) => `• ${c.name}: <code>${c.mode}</code>`).join('\n') + '\n\n' : '') +
                `💡 <i>Para ver credenciales de acceso al software de un cliente:</i> <code>/credenciales [RUC]</code>`;

            const kb = new InlineKeyboard()
                .text('🔑 Consultar Credenciales', 'baku_cmd:get_credenciales')
                .text('💼 Facturadores & Software', 'baku_cmd:facturadores_summary').row()
                .text('🔙 Menú', 'baku_nav:home');

            await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
        } else if (cmd === 'renovaciones_summary') {
            await ctx.replyWithChatAction('typing');
            const r = await getRenovacionesSummary();
            const text = 
                `🔄 <b>PANEL DE RENOVACIONES CRÍTICAS & KYC</b>\n\n` +
                `Alertas oportunas para contactar al cliente antes de que interrumpa su facturación o declaraciones:\n\n` +
                `💻 <b>Planes de Facturador por Vencer (<=30d):</b>\n` +
                (r.expiringPlans.length > 0 ? r.expiringPlans.slice(0, 7).map((p: any) => `• <b>${p.name}</b> (${p.software}): ${p.diffDays <= 0 ? '⚠️ VENCIDO' : `⏳ ${p.diffDays} días`}`).join('\n') : '• ✅ Ninguno en riesgo.') + '\n\n' +
                `🔐 <b>Firmas Electrónicas por Vencer (<=30d):</b>\n` +
                (r.expiringSignatures.length > 0 ? r.expiringSignatures.slice(0, 7).map((s: any) => `• <b>${s.name}</b>: ${s.diffDays <= 0 ? '⚠️ CADUCADA' : `⏳ ${s.diffDays} días`}`).join('\n') : '• ✅ Todas al día.') + '\n\n' +
                `📜 <b>Certificados RUC Caducados / Por Renovar (>75d):</b>\n` +
                (r.expiringRucCerts.length > 0 ? r.expiringRucCerts.slice(0, 7).map((c: any) => `• <b>${c.name}</b>: <code>${c.status}</code> (${c.ageDays}d desde emisión)`).join('\n') : '• ✅ Todos vigentes.') + '\n\n' +
                `💡 <i>El Certificado de RUC del SRI tiene validez oficial de 3 meses (90 días).</i>`;

            const kb = new InlineKeyboard()
                .text('💼 Ver Facturadores', 'baku_cmd:facturadores_summary')
                .text('🔑 Credenciales', 'baku_cmd:get_credenciales').row()
                .text('🔙 Menú', 'baku_nav:home');

            await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
        } else if (cmd === 'get_credenciales') {
            pendingDialogs.set(chatId, {
                type: 'get_credenciales',
                chatId,
                step: 'ask_client_name',
                data: {}
            });
            const kb = new InlineKeyboard().text('🔙 Cancelar', 'baku_cancel');
            await ctx.reply('🔑 <b>CONSULTA DE CREDENCIALES NIVEL CONTADOR</b>\n\nEscribe el nombre o RUC del cliente para obtener sus claves de acceso al software, portal y SRI:', { parse_mode: 'HTML', reply_markup: kb });
        }
        return;
    }

    if (!data.startsWith('baku_sel:')) return;

    const ruc = data.replace('baku_sel:', '');
    const dialog = pendingDialogs.get(chatId);

    if (!dialog || dialog.step !== 'select_client') {
        try { await ctx.editMessageText('⚠️ Este menú ya expiró. Por favor repite tu consulta. Baku.'); } catch(e) {}
        return;
    }

    const client = dialog.candidates?.find(c => c.ruc === ruc);
    if (!client) {
        await ctx.reply('❌ Ocurrió un error al seleccionar el cliente. Baku.');
        return;
    }

    // Remove the inline keyboard from the original message to keep chat clean
    try { await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }); } catch(e) {}
    await ctx.reply(`✅ Seleccionado: <b>${client.name}</b>`, { parse_mode: 'HTML' });

    if (dialog.type === 'field_query') {
        const field = dialog.data.field!;
        if (field === 'sri_declaraciones') {
            const result = await getClientDeclarationProofsList(ruc);
            pendingDialogs.delete(chatId);
            await ctx.reply(convertMarkdownToTelegramHtml(result), { parse_mode: 'HTML' });
            await saveMessage(chatId, 'user', `Historial de declaraciones de ${client.name}`);
            await saveMessage(chatId, 'assistant', result);
        } else if (dialog.data.value !== undefined) {
            // Quick update flow
            const result = await quickUpdateClient(ruc, field, dialog.data.value);
            pendingDialogs.delete(chatId);
            await ctx.reply(convertMarkdownToTelegramHtml(result), { parse_mode: 'HTML' });
            await saveMessage(chatId, 'user', `Actualizar ${field} de ${client.name} a ${dialog.data.value}`);
            await saveMessage(chatId, 'assistant', result);
        } else {
            // Field read flow
            const result = await getClientField(ruc, field);
            pendingDialogs.delete(chatId);
            await ctx.reply(convertMarkdownToTelegramHtml(result), { parse_mode: 'HTML' });
            await saveMessage(chatId, 'user', `Ver ${field} de ${client.name}`);
            await saveMessage(chatId, 'assistant', result);
        }
    } else if (dialog.type === 'mark_payment') {
        await startPaymentFlowForClient(chatId, client, ctx);
    } else if (dialog.type === 'mark_declaration') {
        await startDeclarationFlowForClient(chatId, client, ctx);
    } else if (dialog.type === 'view_profile' as any) {
        pendingDialogs.delete(chatId);
        await showClientProfileCard(chatId, client, ctx);
    } else if (dialog.type === 'share_portal') {
        pendingDialogs.delete(chatId);
        const shareText = getClientPortalShareText(client);
        const kb = new InlineKeyboard()
            .text('📲 Hub Clientes', 'baku_hub:clients_crm')
            .text('🔙 Menú', 'baku_nav:home');
        await ctx.reply(shareText, { parse_mode: 'HTML', reply_markup: kb });
    } else if (dialog.type === 'get_credenciales') {
        pendingDialogs.delete(chatId);
        const res = await getClientFacturadorCredentials(client.ruc);
        const kb = new InlineKeyboard()
            .text('🔍 Buscar Otro Cliente', 'baku_cmd:get_credenciales')
            .text('💼 Facturadores', 'baku_cmd:facturadores_summary').row()
            .text('🔙 Menú', 'baku_nav:home');
        await ctx.reply(res.message, { parse_mode: 'HTML', reply_markup: kb, link_preview_options: { is_disabled: true } });
    }
});

// Handle all incoming text messages
bot.on('message:text', async (ctx) => {
  const chatId = ctx.chat.id.toString();
  const text = ctx.message.text.trim();

  // 0. «anota…» / «recuérdame…»: se guarda directo, sin IA, aunque haya un diálogo abierto.
  if (await intentarAnotar(ctx, text)) {
    pendingDialogs.delete(chatId);
    return;
  }
  if (/^\s*(?:mis\s+pendientes|qu[eé]\s+tengo\s+(?:pendiente|que\s+hacer)|qu[eé]\s+me\s+falta\s+hacer)\b/i.test(text)) {
    pendingDialogs.delete(chatId);
    await mostrarPendientes(ctx);
    return;
  }

  // 1. Try direct command (zero AI tokens — instant, with inline keyboard disambiguation)
  // This is placed FIRST so users can escape stuck dialogs by using a shortcut command.
  try {
    const beforeDialog = pendingDialogs.get(chatId);
    const directHandled = await tryDirectCommand(text, chatId, ctx);
    if (directHandled) {
        const afterDialog = pendingDialogs.get(chatId);
        if (beforeDialog && afterDialog === beforeDialog) {
            pendingDialogs.delete(chatId);
        }
        return;
    }
  } catch (err: any) {
    console.error(`❌ Error in direct command for chat ${chatId}:`, err);
  }

  // 2. Check if there is a pending dialog
  if (pendingDialogs.has(chatId)) {
      await handleDialogStep(chatId, text, ctx);
      return;
  }

  // 3. Check if a dialog is triggered by this message
  const triggered = await handleDialogTriggers(chatId, text, ctx);
  if (triggered) return;

  // Handle "SÍ GUARDAR" confirmation
  if (text.toUpperCase() === 'SÍ GUARDAR' || text.toUpperCase() === 'SI GUARDAR') {
    const pending = pendingPdfs.get(chatId);
    if (!pending) return ctx.reply("No tengo ningún documento pendiente por guardar.");

    await ctx.replyWithChatAction('typing');
    try {
      const { buffer, data } = pending;
      const folderName = `SantiagoBot/Clientes/${data.ruc}`;
      const fileName = `${data.type}_${data.period.replace(/\//g, '-')}.pdf`;
      
      // Upload to Drive
      const driveFile = await uploadToDrive(fileName, buffer, folderName);
      
      // Convert buffer to base64 for local database persistence
      const base64Content = buffer.toString('base64');
      const dbResult = await saveDeclarationPdf(
          data.ruc,
          data.type as 'IVA' | 'RENTA',
          data.period,
          fileName,
          buffer.length,
          base64Content,
          parseFloat(data.amount) || 0
      );
      
      const note = `Documento ${data.type} periodo ${data.period} cargado el ${new Date().toLocaleDateString()}. [Drive: ${driveFile.id}]`;
      await updateClientData(data.ruc, { notes: note, last_update: new Date().toISOString() });
      pendingPdfs.delete(chatId);
      await ctx.reply(`✅ ¡Todo listo, Santiago!\n\n1. Archivo guardado en Google Drive (${folderName}/${fileName})\n2. Supabase actualizado (${dbResult}).\n\n${STATUS_ICON}`);
    } catch (err: any) {
      await ctx.reply("Error guardando el documento: " + err.message);
    }
    return;
  }

  // 4. Full AI agent loop — show thinking indicator only here
  const thinkingMsg = await ctx.reply(`⚡ Procesando...`);
  try {
    const response = await processChatWithAgentLoop(chatId, text);
    try { await ctx.api.deleteMessage(chatId, thinkingMsg.message_id); } catch(e) {}
    await handleAgentResponse(ctx, response);
  } catch (err: any) {
    console.error(`❌ Error in agent loop for chat ${chatId}:`, err);
    try { await ctx.api.deleteMessage(chatId, thinkingMsg.message_id); } catch(e) {}
    await ctx.reply('⚠️ Santiago, he tenido un inconveniente técnico. Por favor, intenta de nuevo.');
  }
});

/**
 * Shared logic to send text/audio response
 */
async function handleAgentResponse(ctx: any, response: string) {
    const chatId = ctx.chat.id.toString();
    let isAudio = false;
    let textResponse = response;
    let audioResponse = response;
    
    // Check if the agent decided to reply with audio (be flexible with whitespace/case)
    if (response.toUpperCase().includes('[AUDIO]')) {
      isAudio = true;
      const parts = response.split(/\[AUDIO\]/i);
      textResponse = parts[0].trim();
      audioResponse = parts[1] ? parts[1].trim() : parts[0].trim();
    }

    const userText = (ctx.message?.text || ctx.message?.caption || "").toLowerCase();
    const isVoiceInput = !!(ctx.message && ctx.message.voice);

    console.log(`🎙️ handleAgentResponse | isVoiceInput: ${isVoiceInput} | LLM Response contains [AUDIO]: ${response.toUpperCase().includes('[AUDIO]')}`);

    if (userText.includes('audio') || userText.includes('nota de voz') || userText.includes('háblame') || userText.includes('hablame') || userText.includes('escuche') || userText.includes('escuchar')) {
      isAudio = true;
      console.log("🎙️ Forcing audio due to user keywords.");
    }
    
    // Force audio output if input was voice
    if (isVoiceInput) {
      isAudio = true;
      console.log("🎙️ Forcing audio due to voice input.");
    }

    console.log(`🎙️ Final isAudio decision: ${isAudio}`);

    // If audio is requested but there is no [AUDIO] tag, and the response is very long, we don't want to speak the whole thing
    if (isAudio && !response.toUpperCase().includes('[AUDIO]') && textResponse.length > 300) {
      audioResponse = "Santiago, te he dejado los detalles por escrito en Telegram para no dictarte una lista muy larga. Baku.";
    }

    // Send text response with icon
    await ctx.reply(`${textResponse}\n\n${STATUS_ICON}`);
    
    // Send audio if requested OR if input was voice (forced audio)
    if (isAudio) {
      console.log("🎙️ Attempting record_voice action...");
      await ctx.replyWithChatAction('record_voice');
      try {
        console.log(`🎙️ Generating TTS for: "${audioResponse.substring(0, 60)}..."`);
        const voiceInputFile = await textToSpeech(audioResponse);
        console.log("🎙️ Sending voice message...");
        await ctx.replyWithAudio(voiceInputFile, { caption: "Baku Voice" });
      } catch (ttsErr: any) {
        console.error("⚠️ TTS Error:", ttsErr.message);
        // Better error reporting for audio failures
        const errorNote = isVoiceInput 
          ? "🎙️ (Santiago, he transcrito tu audio arriba, pero no pude generar mi respuesta en voz por un error técnico. Baku.)"
          : "🎙️ (Nota: No pude generar el audio solicitado por un error técnico. Baku.)";
        
        await ctx.reply(errorNote);
      }
    }
}

// Handle incoming documents (PDFs)
bot.on('message:document', async (ctx) => {
    const chatId = ctx.chat.id.toString();
    const doc = ctx.message.document;
    if (!doc) return;

    const fileName = doc.file_name || 'documento';
    const isP12 = fileName.endsWith('.p12') || fileName.endsWith('.pfx');
    const isPdf = fileName.toLowerCase().endsWith('.pdf');

    await ctx.replyWithChatAction('typing');
    try {
        const fileObj = await ctx.api.getFile(doc.file_id);
        if (!fileObj.file_path) throw new Error('No se pudo obtener la ruta del archivo en Telegram');
        
        const fileUrl = 'https://api.telegram.org/file/bot' + TELEGRAM_BOT_TOKEN + '/' + fileObj.file_path;
        const response = await axios.get(fileUrl, { responseType: 'arraybuffer' });
        const buffer = Buffer.from(response.data);

        if (isP12) {
            const base64Content = buffer.toString('base64');
            pendingDialogs.set(chatId, {
                type: 'upload_p12',
                chatId,
                step: 'choose_p12_mode',
                data: {
                    p12Base64: base64Content,
                    p12FileName: fileName
                }
            });

            const kb = new InlineKeyboard()
                .text('🏢 Asignar a Cliente Contable', 'baku_p12_mode:contable').row()
                .text('🔐 Solo Guardar en Bóveda (Respaldo)', 'baku_p12_mode:vault_only').row()
                .text('❌ Cancelar', 'baku_p12_mode:cancel');

            await ctx.reply(
                `🔐 <b>Firma Electrónica Recibida:</b> <code>${fileName}</code>\n\n` +
                `¿Cómo deseas registrar este certificado digital?\n\n` +
                `• <b>🏢 Cliente Contable:</b> Se vincula a un cliente para facturación y declaraciones SRI.\n` +
                `• <b>🔐 Solo Respaldo en Bóveda:</b> Custodia segura sin generar declaraciones SRI, ni alertas de IVA/Renta ni cobros contables.`,
                { parse_mode: 'HTML', reply_markup: kb }
            );
        } else if (isPdf) {
            const resText = await processAndSaveDeclarationPdf(buffer, fileName);
            await ctx.reply(convertMarkdownToTelegramHtml(resText), { parse_mode: 'HTML' });
        } else {
            await ctx.reply('📁 Archivo **' + fileName + '** recibido.');
        }
    } catch (err: any) {
        console.error('Error al procesar documento enviado:', err);
        await ctx.reply('❌ Error al procesar el archivo: ' + err.message);
    }
});

// Handle incoming photos (Smart Vision OCR para comprobantes de pago)
bot.on('message:photo', async (ctx) => {
    const chatId = ctx.chat.id.toString();
    const photos = ctx.message.photo;
    if (!photos || photos.length === 0) return;

    // Pick highest resolution photo
    const photo = photos[photos.length - 1];

    await ctx.replyWithChatAction('typing');
    try {
        const fileObj = await ctx.api.getFile(photo.file_id);
        if (!fileObj.file_path) throw new Error('No se pudo obtener la ruta de la foto en Telegram');

        const fileUrl = 'https://api.telegram.org/file/bot' + TELEGRAM_BOT_TOKEN + '/' + fileObj.file_path;
        const response = await axios.get(fileUrl, { responseType: 'arraybuffer' });
        const buffer = Buffer.from(response.data);

        const ocrResult = await processPaymentReceipt(buffer, 'image/jpeg');

        if (ocrResult.client) {
            const kb = new InlineKeyboard();
            const amount = ocrResult.extracted?.amount || 0;
            kb.text(`✅ Registrar Pago ($${amount > 0 ? amount.toFixed(2) : 'OK'})`, `baku_ocr_pay:${ocrResult.client.ruc}:${amount}`).row();
            kb.text(`🧾 Facturar SRI al Instante ($${amount > 0 ? amount.toFixed(2) : 'OK'})`, `baku_ocr_invoice:${ocrResult.client.ruc}:${amount}`).row();
            kb.text(`👤 Ver Expediente 360°`, `baku_hub_profile:${ocrResult.client.ruc}`);
            kb.text(`❌ Descartar`, 'baku_cancel');

            await ctx.reply(convertMarkdownToTelegramHtml(ocrResult.message), {
                parse_mode: 'HTML',
                reply_markup: kb
            });
        } else if (ocrResult.candidates && ocrResult.candidates.length > 0) {
            const kb = buildClientKeyboard(ocrResult.candidates);
            await ctx.reply(convertMarkdownToTelegramHtml(ocrResult.message), {
                parse_mode: 'HTML',
                reply_markup: kb
            });
        } else {
            await ctx.reply(convertMarkdownToTelegramHtml(ocrResult.message), {
                parse_mode: 'HTML'
            });
        }
    } catch (err: any) {
        console.error('Error al procesar foto recibida:', err);
        await ctx.reply('⚠️ Error procesando la imagen con Smart Vision OCR: ' + err.message);
    }
});

// Handle incoming voice notes (Groq Whisper STT + TTS response)
bot.on('message:voice', async (ctx) => {
    const chatId = ctx.chat.id.toString();
    const voice = ctx.message.voice;
    if (!voice) return;

    await ctx.replyWithChatAction('typing');
    try {
        const fileObj = await ctx.api.getFile(voice.file_id);
        if (!fileObj.file_path) throw new Error('No se pudo obtener la ruta del audio en Telegram');

        const fileUrl = 'https://api.telegram.org/file/bot' + TELEGRAM_BOT_TOKEN + '/' + fileObj.file_path;
        const transcribedText = await transcribeAudioUrl(fileUrl);

        if (!transcribedText || transcribedText.trim().length === 0) {
            await ctx.reply('🎙️ No pude reconocer lo que dijiste en el audio. ¿Podrías repetir o escribirlo?');
            return;
        }

        console.log(`🎙️ [Voice STT] Mensaje transcrito de ${chatId}: "${transcribedText}"`);
        await ctx.reply(`🎙️ <i>"${transcribedText}"</i>`, { parse_mode: 'HTML' });

        // 0. «recuérdame…» / «anota…» por voz: directo a pendientes, sin IA (23-nov-2026).
        if (await intentarAnotar(ctx, transcribedText)) {
            pendingDialogs.delete(chatId);
            return;
        }
        if (/^\s*(?:mis\s+pendientes|qu[eé]\s+tengo\s+(?:pendiente|que\s+hacer))\b/i.test(transcribedText)) {
            await mostrarPendientes(ctx);
            return;
        }

        // 1. Try direct command
        const directHandled = await tryDirectCommand(transcribedText, chatId, ctx);
        if (directHandled) return;

        // 2. Try pending dialog
        if (pendingDialogs.has(chatId)) {
            await handleDialogStep(chatId, transcribedText, ctx);
            return;
        }

        // 3. Process via AI Agent
        const thinkingMsg = await ctx.reply(`⚡ Baku pensando...`);
        try {
            const response = await processChatWithAgentLoop(chatId, transcribedText);
            try { await ctx.api.deleteMessage(chatId, thinkingMsg.message_id); } catch(e) {}
            await handleAgentResponse(ctx, response);
        } catch (agentErr: any) {
            try { await ctx.api.deleteMessage(chatId, thinkingMsg.message_id); } catch(e) {}
            await ctx.reply('⚠️ Ocurrió un error al procesar tu solicitud por voz: ' + agentErr.message);
        }
    } catch (err: any) {
        console.error('Error al procesar nota de voz:', err);
        await ctx.reply('⚠️ Error procesando nota de voz: ' + err.message);
    }
});

// ==========================================
// 🚀 HTTP SERVER (Health Checks for Render) & BOT STARTUP
// ==========================================
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// La web lee el estado de Baku desde el navegador: CORS sólo para sus dominios y
// sólo en las rutas de lectura sin secretos. Antes no había CORS y la tarjeta
// de canales de Ajustes no podía leer /notificaciones/estado.
app.use((req, res, next) => {
    const origen = req.headers.origin;
    if (req.method === 'GET' && ['/', '/estado', '/notificaciones/estado'].includes(req.path) && origenPermitido(origen)) {
        res.setHeader('Access-Control-Allow-Origin', String(origen));
        res.setHeader('Vary', 'Origin');
    }
    next();
});

// Health check endpoint for Render
app.get('/', (req, res) => {
    res.json({
        status: 'online',
        service: 'Baku Telegram Bot',
        timestamp: new Date().toISOString()
    });
});

// Estado para la pantalla del bot en la web (sin secretos).
app.get('/estado', async (_req, res) => {
    let modelo: string | null = null;
    try { modelo = (await modelosGemini()).principal; } catch { /* sin IA */ }
    res.json({
        ok: true,
        servicio: 'Baku',
        version: (process.env.RENDER_GIT_COMMIT || '').slice(0, 7) || null,
        enLineaDesde: INICIO.toISOString(),
        minutosEnLinea: Math.round((Date.now() - INICIO.getTime()) / 60000),
        correo: { tokenConfigurado: Boolean(process.env.EMAIL_ROUTE_TOKEN) },
        ia: { gemini: modelo },
        agenda: agendaConFechas(),
        // 21-dic-2026 · Estado real del bot de Telegram (por qué no responde).
        telegram: {
            estado: botEstado,               // 'iniciando' | 'en_linea' | 'token_invalido' | 'conflicto_409' | 'error'
            error: botError,
            escuchando: botEstado === 'en_linea',
        },
    });
});

app.get('/health', (req, res) => {
    res.status(200).send('OK');
});

// Las rutas que mandan correo exigen el token SIEMPRE. Sin EMAIL_ROUTE_TOKEN en el
// servidor no quedan abiertas: responden 503 hasta que se configure.
function rutaAutorizada(req: express.Request, res: express.Response): boolean {
    const esperado = String(process.env.EMAIL_ROUTE_TOKEN || '');
    if (!esperado) {
        res.status(503).json({ ok: false, error: 'falta EMAIL_ROUTE_TOKEN en el servidor' });
        return false;
    }
    const recibido = Buffer.from(String(req.headers.authorization || ''));
    const correcto = Buffer.from(`Bearer ${esperado}`);
    if (recibido.length !== correcto.length || !timingSafeEqual(recibido, correcto)) {
        res.status(401).json({ ok: false, error: 'no autorizado' });
        return false;
    }
    return true;
}

// Despacho manual de la bandeja de notificaciones (para probar o forzar).
// Estado de los canales para la pantalla de Ajustes (sin secretos).
app.get('/notificaciones/estado', async (_req, res) => {
    try {
        return res.json({ ok: true, ...(await estadoCanales()) });
    } catch (e: any) {
        return res.status(500).json({ ok: false, error: e?.message || String(e) });
    }
});

app.post('/notificaciones/despachar', async (req, res) => {
    if (!rutaAutorizada(req, res)) return;
    try {
        const r = await despacharNotificaciones();
        return res.json({ ok: true, ...r });
    } catch (e: any) {
        return res.status(500).json({ ok: false, error: e?.message || String(e) });
    }
});

// ── Enviar la copia del comprobante al cliente ──────────────────────────────
// La llama la extensión 01 después de subir el PDF. Usa el Gmail que ya está
// autorizado para este bot (mismo chatId de siempre).
app.post('/email/declaracion', async (req, res) => {
    try {
        if (!rutaAutorizada(req, res)) return;

        const cuerpo: any = req.body || {};
        const to = String(cuerpo.to || '').trim();
        const pdfUrl = String(cuerpo.pdfUrl || '').trim();
        const chatId = String(cuerpo.chatId || process.env.EMAIL_CHAT_ID || '').trim();

        if (!to || !pdfUrl) return res.status(400).json({ ok: false, error: 'faltan to o pdfUrl' });
        if (!chatId) return res.status(400).json({ ok: false, error: 'falta chatId (EMAIL_CHAT_ID)' });

        const pdfRes = await fetch(pdfUrl);
        if (!pdfRes.ok) {
            return res.status(502).json({ ok: false, error: `no pude bajar el PDF (${pdfRes.status})` });
        }
        const buffer = Buffer.from(await pdfRes.arrayBuffer());

        const periodo = String(cuerpo.periodo || '');
        const nombre = String(cuerpo.nombre || '');
        const archivo = `Declaracion_IVA_${periodo}_${nombre}`.replace(/[^\w.\-]+/g, '_') + '.pdf';

        const enviado = await sendEmailWithAttachment(
            chatId,
            to,
            String(cuerpo.subject || `Declaración de IVA ${periodo}`),
            String(cuerpo.text || ''),
            { filename: archivo, contentBase64: buffer.toString('base64'), mimeType: 'application/pdf' },
        );

        console.log(`[CORREO] Comprobante ${periodo} de ${nombre || to} enviado a ${to}.`);
        return res.json({ ok: true, detalle: enviado });
    } catch (e: any) {
        console.error('[CORREO] Error enviando el comprobante:', e);
        return res.status(500).json({ ok: false, error: e?.message || String(e) });
    }
});

// Start Express HTTP Server (prevents Render "No open ports detected" shutdown)
app.listen(PORT, () => {
    console.log(`🌐 Web server listening on port ${PORT} for Render health checks.`);
    if (!process.env.EMAIL_ROUTE_TOKEN) {
        console.warn('⚠️ EMAIL_ROUTE_TOKEN no está definido: /email/declaracion y /notificaciones/despachar responden 503 hasta configurarlo.');
    }
});

// Bandeja de notificaciones: cada minuto toma pendientes y programadas vencidas.
if (process.env.NOTIF_DISPATCHER !== 'off') {
    iniciarDespachador(60_000);
}

// ==========================================
// 🛡️ ANTI-SLEEP ENGINE FOR RENDER (Keep-Alive)
// ==========================================
function startAntiSleepWorker() {
    const targetUrl = process.env.RENDER_EXTERNAL_URL || 'https://santiagocordova.onrender.com';
    const intervalMinutes = 9; // Render duerme a los 15 min, 9 min garantiza 24/7 activo

    console.log(`🛡️ Anti-Sleep Engine activado: auto-ping cada ${intervalMinutes} min a ${targetUrl}/health`);

    setInterval(async () => {
        try {
            const res = await axios.get(`${targetUrl}/health`, { timeout: 8000 });
            if (res.status === 200) {
                console.log(`💓 [Anti-Sleep] Keep-alive OK [${new Date().toLocaleTimeString()}]`);
            }
        } catch (e: any) {
            // Silencioso si está en local o arrancando
        }
    }, intervalMinutes * 60 * 1000).unref();
}

startAntiSleepWorker();

// Start Cron Jobs
try {
    startCronJobs(bot);
    console.log('⏰ Cron jobs initialized.');
} catch (cronErr) {
    console.error('⚠️ Error starting cron jobs:', cronErr);
}

// Arranque del long polling con recuperación.
//
// En cada despliegue Render levanta la instancia nueva antes de apagar la vieja:
// durante unos segundos las dos piden getUpdates y Telegram responde 409 a una.
// Antes nadie reintentaba: si el 409 le tocaba a la NUEVA, Baku quedaba mudo
// hasta el próximo reinicio. Ahora la vieja se detiene ordenadamente con SIGTERM
// y la nueva reintenta el 409 con espera creciente.
let apagando = false;
let estuvoEnLinea = false; // si ya estuvo en línea y llega un 409, es que arrancó una instancia más nueva
let botEstado: 'iniciando' | 'en_linea' | 'token_invalido' | 'conflicto_409' | 'error' = 'iniciando';
let botError: string | null = null;
const REINTENTOS_409 = [5, 10, 20, 30, 60, 60, 60]; // segundos (~4 min en total)

async function apagarOrdenado(senal: string) {
    if (apagando) return;
    apagando = true;
    console.log(`👋 ${senal} recibido: deteniendo Baku ordenadamente…`);
    try { await bot.stop(); } catch { /* ya estaba detenido */ }
    process.exit(0);
}
process.once('SIGTERM', () => { void apagarOrdenado('SIGTERM'); });
process.once('SIGINT', () => { void apagarOrdenado('SIGINT'); });

async function launchBot(intento = 0): Promise<void> {
    if (apagando) return;
    console.log(intento ? `🚀 Reintentando iniciar Baku (intento ${intento + 1})…` : '🚀 Iniciando Telegram Bot (Baku)...');
    try {
        // Elimina posibles webhooks previos que causan conflictos 409
        await bot.api.deleteWebhook({ drop_pending_updates: false });
        const me = await bot.api.getMe();
        console.log(`🤖 Bot @${me.username} (ID: ${me.id}) autenticado con éxito.`);

        // Autocompletado al tipear "/".
        await bot.api.setMyCommands(COMANDOS_MENU)
            .catch(e => console.warn('⚠️ No se pudieron registrar los comandos en Telegram:', e?.message));

        await bot.start({
            onStart: (botInfo) => {
                estuvoEnLinea = true;
                botEstado = 'en_linea';
                botError = null;
                console.log(`✅ ¡Bot @${botInfo.username} en línea y listo para recibir mensajes!`);
            }
        });
    } catch (err: any) {
        if (apagando) return; // el 409 de la instancia que se está apagando no es un error
        if (estuvoEnLinea && String(err?.message || err).includes('409')) {
            // Una instancia más nueva tomó el control (despliegue): ésta se retira en vez de
            // pelear por getUpdates. Render la apaga enseguida con SIGTERM.
            console.log('👋 409 tras estar en línea: arrancó una instancia más nueva. Esta se retira.');
            apagando = true;
            botEstado = 'conflicto_409';
            return;
        }
        const msg = String(err?.message || err);
        if (msg.includes('401')) {
            // 21-dic-2026 · Antes se quedaba mudo para siempre (return sin reintento):
            // el proceso vivía pero no escuchaba. Ahora se marca el estado y se
            // reintenta cada 60 s por si el token se corrige en Render sin redeploy.
            botEstado = 'token_invalido';
            botError = 'TELEGRAM_BOT_TOKEN inválido (401). Revisa el valor en Render → Environment y guarda el bot correcto.';
            console.error('🔑 ERROR 401: El TELEGRAM_BOT_TOKEN es inválido o no está configurado. Reintentando cada 60 s…');
            setTimeout(() => { void launchBot(0); }, 60_000);
            return;
        }
        const espera = REINTENTOS_409[intento];
        if (msg.includes('409') && espera !== undefined) {
            botEstado = 'conflicto_409';
            botError = 'Otra instancia del bot está conectada (409). Reintentando…';
            console.warn(`⏳ 409: otra instancia todavía está conectada (normal durante un despliegue). Reintento en ${espera}s.`);
            setTimeout(() => { void launchBot(intento + 1); }, espera * 1000);
            return;
        }
        botEstado = 'error';
        botError = msg.slice(0, 300);
        console.error('❌ Error crítico al iniciar Telegram bot:', msg);
        if (msg.includes('409')) {
            console.error('⚠️ ERROR 409 persistente: hay otra instancia del bot o un webhook activo fuera de Render.');
        }
        // Reintento general tras 60 s para que Baku no quede mudo hasta el próximo deploy.
        setTimeout(() => { void launchBot(0); }, 60_000);
    }
}

void launchBot();