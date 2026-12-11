import { Client } from '../types';
import { getClientIvaFrequency } from './sri';

/**
 * Bridge para comunicarse con la extensión de Chrome "SRI Auto-fill".
 * Envía un mensaje que la extensión puede capturar mediante un content script.
 */
export const parsePeriodToWorkflowPeriod = (targetPeriod?: { year: number; monthIndex: number } | string): { year: number; monthIndex: number; periodStr: string; semester?: 'S1' | 'S2' } | null => {
  if (!targetPeriod) return null;
  if (typeof targetPeriod === 'object' && targetPeriod.year && typeof targetPeriod.monthIndex === 'number') {
    const periodStr = `${targetPeriod.year}-${String(targetPeriod.monthIndex + 1).padStart(2, '0')}`;
    return { year: targetPeriod.year, monthIndex: targetPeriod.monthIndex, periodStr };
  }
  if (typeof targetPeriod === 'string') {
    const clean = targetPeriod.split(':')[0].trim();
    // Semestral: 2026-S1 / 2026-S2
    const semestral = clean.match(/^(\d{4})-S([12])$/i);
    if (semestral) {
      const year = parseInt(semestral[1], 10);
      const semester = `S${semestral[2]}` as 'S1' | 'S2';
      // monthIndex 6 = julio (cierre S1), 0 = enero (cierre S2 del año anterior)
      return {
        year,
        monthIndex: semester === 'S1' ? 6 : 0,
        periodStr: `${year}-${semester}`,
        semester,
      };
    }
    const match = clean.match(/^(\d{4})-(\d{2})$/);
    if (match) {
      const year = parseInt(match[1], 10);
      const monthIndex = parseInt(match[2], 10) - 1;
      return { year, monthIndex, periodStr: clean };
    }
  }
  return null;
};

export const sendToSRIExtension = (client: Client, targetPeriod?: { year: number; monthIndex: number } | string) => {
  if (!client.ruc || !client.sriPassword) {
    console.warn("Faltan credenciales para el autocompletado.");
    return;
  }

  const parsedPeriod = parsePeriodToWorkflowPeriod(targetPeriod);

  // Estructura de datos para la extensión
  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_AUTOFILL_DATA',
    data: {
      ruc: client.ruc,
      name: client.name || (client as any).razonSocial || 'Cliente SRI',
      password: client.sriPassword,
      pdfStatus: (client as any).pdfDeclarationStatus || (client as any).pdfStatus || ((client as any).hasPdf ? 'CON_PDF' : 'SIN_PDF'),
      declarationsHistory: client.declarations || [],
      period: parsedPeriod ? parsedPeriod.periodStr : undefined,
      workflowPeriod: parsedPeriod ? { year: parsedPeriod.year, monthIndex: parsedPeriod.monthIndex } : undefined,
      timestamp: new Date().getTime()
    }
  };

  // 1. Enviamos mediante PostMessage (estándar para hablar con content scripts)
  window.postMessage(payload, "*");

  // 2. Disparamos un evento personalizado por si la extensión usa EventListeners
  const event = new CustomEvent('sriAutofillReady', { detail: payload.data });
  window.dispatchEvent(event);

  // 3. Opcional: Guardamos en una clave temporal de localStorage que la extensión pueda leer
  // (Muchas extensiones usan este método para persistencia entre dominios si tienen permisos)
  localStorage.setItem('_sri_autofill_pending', JSON.stringify(payload.data));
  localStorage.setItem('sri_active_credentials', JSON.stringify(payload.data));
};

/**
 * Pide a la extensión 01 que ABRA el SRI con este cliente y verifique la clave.
 * No declara nada: `pendingAction: 'probar_clave'` entra y sale.
 */
export const probarAccesoCliente = (client: Client): boolean => {
  if (!client.ruc || !client.sriPassword) {
    console.warn('[PROBAR ACCESO] Faltan RUC o clave SRI.');
    return false;
  }
  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_AUTOFILL_DATA',
    data: {
      ruc: client.ruc,
      name: client.name || (client as any).razonSocial || 'Cliente SRI',
      password: client.sriPassword,
      pendingAction: 'probar_clave',
      soloEstarAdentro: true,
      timestamp: Date.now(),
    },
  };
  window.postMessage(payload, '*');
  try {
    localStorage.setItem('_sri_autofill_pending', JSON.stringify(payload.data));
    localStorage.setItem('sri_active_credentials', JSON.stringify(payload.data));
  } catch { /* sin storage no pasa nada */ }
  return true;
};

/**
 * Entra al SRI con el cliente y se queda adentro: no prueba la clave, no
 * declara, no extrae nada. Es el acceso rápido para mirar el portal.
 */
export const entrarAlSriSinDeclarar = (client: Client): boolean => {
  if (!client.ruc || !client.sriPassword) return false;
  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_AUTOFILL_DATA',
    data: {
      ruc: client.ruc,
      name: client.name || (client as any).razonSocial || 'Cliente SRI',
      password: client.sriPassword,
      pendingAction: 'solo_perfil',
      soloEstarAdentro: true,
      timestamp: Date.now(),
    },
  };
  window.postMessage(payload, '*');
  try {
    localStorage.setItem('_sri_autofill_pending', JSON.stringify(payload.data));
    localStorage.setItem('sri_active_credentials', JSON.stringify(payload.data));
  } catch { /* sin storage no pasa nada */ }
  return true;
};

/**
 * Espera el veredicto de la extensión: lee `sriCredencial` del cliente en
 * Supabase hasta que cambie (la extensión lo escribe al entrar o al fallar).
 */
export const esperarResultadoAcceso = async (
  ruc: string,
  desdeMs: number,
  timeoutMs = 60000,
): Promise<{ ok: boolean; motivo: string } | null> => {
  const { supabase } = await import('./supabase');
  const limite = desdeMs + timeoutMs;
  while (Date.now() < limite) {
    const { data } = await supabase
      .from('clients')
      .select('tax_profile')
      .eq('ruc', ruc)
      .maybeSingle();
    const cred = (data?.tax_profile as any)?.sriCredencial;
    const cuando = cred?.cuando ? new Date(cred.cuando).getTime() : 0;
    if (cred?.estado && cuando >= desdeMs - 5000) {
      return { ok: cred.estado === 'ok', motivo: cred.motivo || cred.estado };
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
  return null;
};

/**
 * Pide a la extensión 01 que suba el Anexo ICE: deja el pendiente, abre la
 * pantalla de Anexos del SRI y la extensión arma el ZIP y lo sube.
 */
export const subirAnexoIceAlSri = (client: Client, periodo: string): boolean => {
  if (!client.ruc || !client.sriPassword) return false;
  const [anio, mes] = String(periodo).split('-').map(Number);
  if (!anio || !mes) return false;
  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_SUBIR_ANEXO',
    data: { ruc: client.ruc, nombre: client.name, password: client.sriPassword, anio, mes },
  };
  window.postMessage(payload, '*');
  return true;
};

/**
 * Pide a la extensión preparar la declaración ICE en cero: abre el wizard y
 * elige la obligación 3031. El envío final lo confirma el usuario en el SRI.
 */
export const declararIceEnCero = (client: Client, periodo: string): boolean => {
  if (!client.ruc || !client.sriPassword) return false;
  const [anio, mes] = String(periodo).split('-').map(Number);
  if (!anio || !mes) return false;
  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_DECLARAR_ICE',
    data: { ruc: client.ruc, nombre: client.name, password: client.sriPassword, anio, mes },
  };
  window.postMessage(payload, '*');
  return true;
};

/**
 * Espera a que la extensión marque el anexo como presentado en Supabase.
 * Devuelve la marca o null si no llegó a tiempo.
 */
export const esperarAnexoPresentado = async (
  ruc: string,
  periodo: string,
  timeoutMs = 90000,
): Promise<{ cuando: string } | null> => {
  const { supabase } = await import('./supabase');
  const limite = Date.now() + timeoutMs;
  while (Date.now() < limite) {
    const { data } = await supabase.from('clients').select('tax_profile').eq('ruc', ruc).maybeSingle();
    const marca = (data?.tax_profile as any)?.ice_anexos?.[periodo];
    if (marca) return { cuando: marca.cuando || new Date().toISOString() };
    await new Promise((r) => setTimeout(r, 4000));
  }
  return null;
};

/**
 * Abre el módulo de Anexos del SRI en el anexo indicado (ATS, APS o ADI).
 * La extensión abre la pestaña y, si hace falta, entra con las credenciales.
 */
export const abrirAnexoSri = (client: Client, tipo: 'ATS' | 'APS' | 'ADI'): boolean => {
  if (!client.ruc) return false;
  window.postMessage({
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_ABRIR_ANEXO',
    data: { ruc: client.ruc, nombre: client.name, password: client.sriPassword, tipo },
  }, '*');
  return true;
};

export const transformPasswordForSri = (oldPass: string): string => {
  if (!oldPass) return '';
  const trimmed = oldPass.trim();
  return trimmed + '@';
};

export const sendSRIPasswordChangeToExtension = (ruc: string, oldPassword: string, newPassword: string) => {
  if (!ruc || !oldPassword) {
    console.warn("Faltan credenciales para el cambio de clave SRI.");
    return;
  }

  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_CHANGE_PASSWORD_DATA',
    data: {
      ruc,
      oldPassword,
      newPassword,
      timestamp: new Date().getTime()
    }
  };

  window.postMessage(payload, "*");
  const event = new CustomEvent('sriChangePasswordReady', { detail: payload.data });
  window.dispatchEvent(event);
  localStorage.setItem('_sri_change_password_pending', JSON.stringify(payload.data));
  console.log("🔑 Cambio de Clave SRI enviado a la extensión para RUC:", ruc);
};

/**
 * Pide a la extensión que SOLO recupere el comprobante de una declaración ya
 * presentada (no vuelve a declarar). Se usa desde la Bóveda cuando el cliente
 * quedó sin PDF.
 */
export const sendRecoverProofToExtension = (client: Client, period: string) => {
  if (!client.ruc || !client.sriPassword) {
    console.warn('Faltan credenciales para recuperar el comprobante.');
    return;
  }
  const [y, m] = String(period).split('-').map(Number);
  const data = {
    ruc: client.ruc,
    name: client.name || (client as any).razonSocial || 'Cliente SRI',
    password: client.sriPassword,
    soloEstarAdentro: true,
    mode: 'recover_proof',
    pendingAction: 'recuperar_comprobante',
    recuperarComprobante: {
      ruc: client.ruc,
      nombre: client.name,
      periodo: { year: y, monthIndex: (m || 1) - 1 },
      per: period,
      intentos: 0
    },
    timestamp: Date.now()
  };
  const payload = { source: 'SC_PRO_DASHBOARD', type: 'SRI_AUTOFILL_DATA', data };
  window.postMessage(payload, '*');
  window.dispatchEvent(new CustomEvent('sriEnterPortalSession', { detail: data }));
  try {
    localStorage.setItem('_sri_autofill_pending', JSON.stringify(data));
    localStorage.setItem('sri_active_credentials', JSON.stringify(data));
  } catch (e) { /* sin storage no hay respaldo, pero el mensaje ya salió */ }
};

export const sendFullClientsMatrixToExtension = (clients: Client[]) => {
  if (!Array.isArray(clients) || clients.length === 0) return;
  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_FULL_MATRIX_DATA',
    data: clients
  };
  window.postMessage(payload, "*");
  try {
    localStorage.setItem('sc_clients_history', JSON.stringify(clients));
  } catch (e) {}
  console.log("⚡ Matriz completa de clientes enviada a la extensión:", clients.length);
};

export const sendBatchDeclarationToExtension = (
  clients: Client[], 
  declarationType: 'mensual' | 'semestral' | 'renta' = 'mensual',
  mode: 'declare' | 'recover_pdf_only' = 'declare',
  targetPeriod?: { year: number; monthIndex: number } | string
) => {
  if (!Array.isArray(clients) || clients.length === 0) return;
  
  const parsedPeriod = parsePeriodToWorkflowPeriod(targetPeriod);
  const pStr = parsedPeriod?.periodStr || '';

  // 🛡️ Filtro estricto preventivo en la Web:
  // Si el cliente ya tiene comprobante guardado para este período, NUNCA debe entrar al lote.
  // Evita entrar a su perfil, descargar y gastar tokens innecesariamente (ej. Camba Paola).
  const validBatchClients = clients.filter(c => {
    if (!c || !c.ruc) return false;
    const decls: any[] = c.declarations || (c as any).declaration_history || [];
    const hasProof = decls.some((d: any) => 
      d && (d.proof_file?.url || d.proof_file?.name || d.pdfUrl) && String(d.period || '').includes(pStr)
    );
    const isDeclared = decls.some((d: any) => 
      d && String(d.period || '').includes(pStr) && (d.status === 'Enviada' || d.status === 'Pagada' || !!d.proof_file)
    );

    if (mode === 'declare' && hasProof) {
      console.log(`🛡️ [BRIDGE BUCLE] ${c.name || c.ruc} ya tiene comprobante para ${pStr}. Omitido preventivamente.`);
      return false;
    }
    if (mode === 'recover_pdf_only' && hasProof) {
      console.log(`🛡️ [BRIDGE BUCLE] ${c.name || c.ruc} ya posee PDF oficial en la nube para ${pStr}. Omitido.`);
      return false;
    }
    return true;
  });

  if (validBatchClients.length === 0) {
    console.log(`🎉 [BRIDGE BUCLE] Todos los ${clients.length} clientes evaluados ya tienen su comprobante para ${pStr || 'el período actual'}. No hay nada pendiente que enviar.`);
    return;
  }

  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_START_BATCH_DECLARATION',
    data: {
      declarationType,
      mode,
      targetPeriod: parsedPeriod ? parsedPeriod.periodStr : undefined,
      semester: parsedPeriod?.semester,
      workflowPeriod: parsedPeriod ? { year: parsedPeriod.year, monthIndex: parsedPeriod.monthIndex } : undefined,
      clients: validBatchClients.map(c => {
        const decls: any[] = c.declarations || (c as any).declaration_history || [];
        const hasProof = pStr ? decls.some((d: any) => d && (d.proof_file?.url || d.proof_file?.name || d.pdfUrl) && String(d.period || '').includes(pStr)) : false;
        return {
          id: c.id,
          ruc: c.ruc,
          name: c.name,
          sriPassword: c.sriPassword,
          regime: c.regime,
          ivaFrequency: getClientIvaFrequency(c),
          clientStartPeriod: (c as any).clientStartPeriod || (c as any).taxProfile?.clientStartPeriod || '',
          declarations: decls,
          hasPdf: hasProof,
          isDeclared: decls.some((d: any) => d && String(d.period || '').includes(pStr) && (d.status === 'Enviada' || d.status === 'Pagada'))
        };
      }),
      timestamp: new Date().getTime()
    }
  };

  window.postMessage(payload, "*");
  localStorage.setItem('sc_batch_declaration_queue', JSON.stringify(payload.data));
  console.log(`🚀 Lote (${declarationType}, modo: ${mode}${parsedPeriod ? `, período: ${parsedPeriod.periodStr}` : ''}) enviado a la extensión:`, validBatchClients.length, "clientes (se excluyeron", clients.length - validBatchClients.length, "ya completados).");
};

/**
 * 🌐 Enviar credenciales a la extensión para entrar y QUEDARSE adentro del perfil del SRI
 * sin ejecutar ninguna automatización de declaraciones ni descargas en bucle.
 */
export const sendDirectLoginToExtension = (client: Client) => {
  if (!client.ruc || !client.sriPassword) {
    console.warn("Faltan credenciales para ingresar al portal SRI.");
    return;
  }

  // El content script de la extensión escucha `SRI_AUTOFILL_DATA`; el viejo
  // `SRI_ENTER_PORTAL_SESSION` no lo manejaba nadie y el botón no hacía nada.
  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_AUTOFILL_DATA',
    data: {
      ruc: client.ruc,
      name: client.name || (client as any).razonSocial || 'Cliente SRI',
      password: client.sriPassword,
      soloEstarAdentro: true,
      pendingAction: 'solo_perfil',
      timestamp: Date.now()
    }
  };

  // 1. PostMessage hacia content scripts de la extensión
  window.postMessage(payload, "*");

  // 2. Evento personalizado
  window.dispatchEvent(new CustomEvent('sriEnterPortalSession', { detail: payload.data }));

  // 3. LocalStorage de respaldo
  try {
    localStorage.setItem('_sri_autofill_pending', JSON.stringify(payload.data));
    localStorage.setItem('sri_active_credentials', JSON.stringify(payload.data));
    // Guardar para portapapeles rápido
    navigator.clipboard.writeText(`${client.ruc}\t${client.sriPassword}`).catch(() => {});
  } catch (e) {}

  console.log(`🌐 [Sesión Directa SRI] Solicitud de ingreso enviada a Nueva Luz 3.0 para ${client.name} (${client.ruc}).`);
  window.open('https://srienlinea.sri.gob.ec/sri-en-linea/inicio/NAT', '_blank');
};

export const listenForDeclarationCompleted = (onCompleted: (data: { ruc: string; success: boolean; pdfUrl?: string; timestamp: number }) => void) => {
  const handler = (event: MessageEvent) => {
    if (event.source !== window) return;
    const data = event.data;
    if (data && data.source === 'SC_PRO_EXTENSION' && data.type === 'SRI_DECLARATION_COMPLETED_SYNC') {
      console.log("✅ Declaración completada recibida desde la extensión para RUC:", data.data?.ruc);
      onCompleted(data.data);
    }
  };

  window.addEventListener('message', handler);
  return () => window.removeEventListener('message', handler);
};

export const sendBatchKeyVerificationToExtension = (clients: Client[]) => {
  if (!Array.isArray(clients) || clients.length === 0) return;

  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_START_BATCH_DECLARATION',
    data: {
      declarationType: 'mensual',
      mode: 'probar_clave',
      testKeysOnly: true,
      clients: clients.map(c => ({
        id: c.id,
        ruc: c.ruc,
        name: c.name,
        sriPassword: c.sriPassword,
        soloProbarClave: true
      })),
      timestamp: Date.now()
    }
  };

  window.postMessage(payload, "*");
  try {
    localStorage.setItem('sc_batch_key_test_queue', JSON.stringify(payload.data));
  } catch (e) {}
  console.log(`🔑 [Pre-Vuelo Claves] Lote de prueba de claves enviado a la extensión: ${clients.length} clientes.`);
};

export const requestPruebaClavesFromExtension = () => {
  window.postMessage({
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_REQUEST_PRUEBA_CLAVES'
  }, "*");
};

export type LoopControlAction = 'pausar' | 'detener' | 'reanudar';

/**
 * 🎛️ Control del bucle desde la web: pausar, reanudar o cortar una corrida
 * que ya está andando en el portal.
 *
 * Antes la web sólo podía ARRANCAR un lote. Si a mitad de los 40 clientes había
 * que parar, la única salida era ir al portal y buscar el botón del HUD — que
 * es exactamente lo que no se puede hacer desde un cyber en Venecia.
 *
 * `reanudar` viaja como `SRI_RESUME_BATCH`, que es el camino que ya está
 * probado (rearma el cliente actual, respeta `sc_declaraciones_locales` y
 * despierta el portal). `pausar` y `detener` van como `SRI_LOOP_CONTROL` y
 * escriben el semáforo `sc_loop` con las mismas reglas que usa la extensión:
 * pausar termina el cliente en curso y NO salta al siguiente; detener corta y
 * descarta la acción a medias.
 */
export const sendLoopControlToExtension = (
  accion: LoopControlAction,
  motivo = 'Pedido desde la web SantiagoCordova.com'
) => {
  if (accion === 'reanudar') {
    window.postMessage({ source: 'SC_PRO_DASHBOARD', type: 'SRI_RESUME_BATCH' }, "*");
    console.log('▶️ [Bucle] Reanudación pedida desde la web.');
    return;
  }

  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_LOOP_CONTROL',
    data: { accion, motivo, timestamp: Date.now() }
  };
  window.postMessage(payload, "*");
  try {
    localStorage.setItem('sc_loop_control_pendiente', JSON.stringify(payload.data));
  } catch (e) { /* sin almacén: el postMessage igual viaja */ }
  console.log(`🎛️ [Bucle] Orden «${accion}» enviada a Nueva Luz 3.0.`);
};

export const openSRIPortal = (url?: string) => {
  window.open(url || 'https://srienlinea.sri.gob.ec/sri-en-linea/inicio/NAT', '_blank');
};

export const sendZifactAutoLoginToExtension = (data: { username: string; password: string; clientName?: string }) => {
  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'ZIFAC_AUTOFILL_DATA',
    data: {
      username: data.username,
      password: data.password,
      clientName: data.clientName || '',
      timestamp: Date.now()
    }
  };

  window.postMessage(payload, "*");
  window.dispatchEvent(new CustomEvent('zifactAutofillReady', { detail: payload.data }));
  try {
    localStorage.setItem('_zifact_autofill_pending', JSON.stringify(payload.data));
  } catch (e) {}
  console.log(`⚡ [Auto-Login Zifact] Solicitud enviada a la extensión para ${data.clientName || data.username}.`);
};

export const enterZifactDirect = (client: Client) => {
  const plan = client.billingPlan || client.facturadorConfig || {};
  const user = plan.username || client.ruc;
  const pwd = plan.password || client.sriPassword;

  if (!user || !pwd) {
    return { success: false, reason: 'missing_credentials' as const };
  }

  sendZifactAutoLoginToExtension({
    username: user,
    password: pwd,
    clientName: client.tradeName || client.name
  });

  // Respaldo de seguridad con hash (#autologin=base64), no se envía al servidor web
  let targetUrl = 'https://zifact.com/login';
  try {
    const b64 = btoa(unescape(encodeURIComponent(JSON.stringify({
      username: user,
      password: pwd,
      clientName: client.tradeName || client.name
    }))));
    targetUrl += `#autologin=${b64}`;
  } catch (e) {}

  window.open(targetUrl, '_blank');
  return { success: true };
};

export const enterEcuafactDirect = (client: Client) => {
  const plan = client.billingPlan || client.facturadorConfig || {};
  const user = plan.username || client.ruc;
  const pwd = plan.password || client.sriPassword;

  if (!user) {
    return { success: false, reason: 'missing_credentials' as const };
  }

  // Copiar al portapapeles para acceso inmediato
  if (pwd) {
    try {
      navigator.clipboard.writeText(`${user}\t${pwd}`);
    } catch (e) {}
  }

  // Notificar por postMessage a la extensión o ventanas escuchando
  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'ECUAFACT_AUTOFILL_DATA',
    data: {
      username: user,
      password: pwd || '',
      clientName: client.tradeName || client.name,
      ruc: client.ruc,
      timestamp: Date.now()
    }
  };
  window.postMessage(payload, "*");
  window.dispatchEvent(new CustomEvent('ecuafactAutofillReady', { detail: payload.data }));

  const targetUrl = plan.url || 'https://app.ecuafact.com';
  window.open(targetUrl, '_blank');
  return { success: true, username: user, hasPassword: !!pwd };
};

export const enterTalonarioDirect = (client: Client) => {
  const plan = client.billingPlan || client.facturadorConfig || {};
  const user = plan.username || client.ruc;
  const pwd = plan.password || client.sriPassword;

  if (!user) {
    return { success: false, reason: 'missing_credentials' as const };
  }

  if (pwd) {
    try {
      navigator.clipboard.writeText(`${user}\t${pwd}`);
    } catch (e) {}
  }

  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'TALONARIO_AUTOFILL_DATA',
    data: {
      username: user,
      password: pwd || '',
      clientName: client.tradeName || client.name,
      ruc: client.ruc,
      timestamp: Date.now()
    }
  };
  window.postMessage(payload, "*");
  window.dispatchEvent(new CustomEvent('talonarioAutofillReady', { detail: payload.data }));

  let targetUrl = plan.url || 'https://talonarioamigo.santiagocordova.com';
  // Respaldo hash para auto-login si la web lo soporta
  if (pwd) {
    try {
      const b64 = btoa(unescape(encodeURIComponent(JSON.stringify({ username: user, password: pwd }))));
      targetUrl += `#autologin=${b64}`;
    } catch (e) {}
  }

  window.open(targetUrl, '_blank');
  return { success: true, username: user, hasPassword: !!pwd };
};

export const enterSriDirect = (client: Client) => {
  if (!client.ruc) {
    return { success: false, reason: 'missing_credentials' as const };
  }

  const pwd = client.sriPassword || '';

  // 1. Envío a la extensión Nueva Luz 3.0 para sesión automática y detenerse en el perfil
  const payload = {
    source: 'SC_PRO_DASHBOARD',
    type: 'SRI_AUTOFILL_DATA',
    data: {
      ruc: client.ruc,
      name: client.tradeName || client.name,
      password: pwd,
      soloEstarAdentro: true,
      pendingAction: 'solo_perfil',
      timestamp: Date.now()
    }
  };
  window.postMessage(payload, "*");
  window.dispatchEvent(new CustomEvent('sriEnterPortalReady', { detail: payload.data }));

  // 2. Copiar clave al portapapeles como respaldo
  if (pwd) {
    try {
      navigator.clipboard.writeText(pwd);
    } catch (e) {}
  }

  const targetUrl = 'https://srienlinea.sri.gob.ec/tuportal-internet/';
  window.open(targetUrl, '_blank');
  return { success: true, username: client.ruc, hasPassword: !!pwd };
};

export const enterFacturadorDirect = (client: Client) => {
  const plan = client.billingPlan || client.facturadorConfig || {};
  const prog = (plan.programName || '').toLowerCase();
  const url = (plan.url || '').toLowerCase();

  if (prog.includes('zifac') || url.includes('zifact')) {
    return { ...enterZifactDirect(client), provider: 'zifact' as const };
  }
  if (prog.includes('talonario') || url.includes('talonarioamigo')) {
    return { ...enterTalonarioDirect(client), provider: 'talonario' as const };
  }
  if (prog.includes('sri') || url.includes('sri.gob.ec')) {
    return { ...enterSriDirect(client), provider: 'sri' as const };
  }
  if (prog.includes('ecuafact') || url.includes('ecuafact')) {
    return { ...enterEcuafactDirect(client), provider: 'ecuafact' as const };
  }

  // Facturador genérico
  const user = plan.username || client.ruc;
  const pwd = plan.password || client.sriPassword;
  if (pwd) {
    try {
      navigator.clipboard.writeText(`${user}\t${pwd}`);
    } catch (e) {}
  }
  const target = plan.url || 'https://app.ecuafact.com';
  window.open(target, '_blank');
  return { success: true, provider: 'default' as const, username: user, hasPassword: !!pwd };
};

/**
 * Publica el RESUMEN DEL MES hacia la extensión (popup) para que la línea de
 * estado use los MISMOS números que la web, no los de su caché.
 */
export const publicarEstadoMes = (estado: {
    periodo: string;
    pendientes: number;
    conComprobante: number;
    errores: number;
    atsPendientes?: number;
    atsDetalle?: Array<{ ruc: string; name: string; periodo: string }>;
    total?: number;
}) => {
    try {
        window.postMessage({ source: 'SC_PRO_DASHBOARD', type: 'SRI_ESTADO_MES', data: { ...estado, cuando: Date.now() } }, '*');
    } catch { /* sin bridge no pasa nada */ }
};

/**
 * Avisa a la extensión que la clave de UN cliente cambió.
 *
 * Sin esto, la caché del popup seguía con la clave vieja (la del bloqueo)
 * aunque en Supabase ya estuviera la nueva, y el cliente no aparecía para
 * correr. El bridge actualiza la caché y limpia las marcas de error.
 */
export const publicarCredencialActualizada = (client: Client) => {
    if (!client?.ruc) return false;
    try {
        window.postMessage({
            source: 'SC_PRO_DASHBOARD',
            type: 'SRI_CLIENT_UPDATED',
            data: {
                ruc: client.ruc,
                name: client.name || '',
                password: client.sriPassword || '',
                taxProfile: (client as any).taxProfile || null,
            },
        }, '*');
        return true;
    } catch {
        return false;
    }
};
