/**
 * Vinculación de WhatsApp por QR grande en el navegador.
 *
 * Abre una página local (http://127.0.0.1:3998) con el QR que se renueva solo,
 * para escanearlo desde WhatsApp Business sin pelear con códigos que caducan.
 * La sesión vieja se respalda y, al vincular, prueba la entrega y arranca el bot.
 *
 * Uso: doble clic en VINCULAR_CON_QR.bat
 */
const http = require('http');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const pino = require('pino');
const QRCode = require('qrcode');
const B = require('@whiskeysockets/baileys');

const makeWASocket = B.default || B.makeWASocket;
const { useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason } = B;

const PUERTO = 3998;
const DIR_AUTH = path.resolve(__dirname, 'auth_info');
const STATUS_TIMEOUT_MS = 25_000;

let qrActual = '';
let qrTs = 0;
let estado = 'iniciando'; // iniciando | esperando | vinculado | error
let mensaje = 'Preparando la vinculación…';
let sockActual = null;
let reintentos = 0;

function respaldarSesionVieja() {
  if (!fs.existsSync(DIR_AUTH)) return;
  const destino = path.resolve(
    __dirname,
    'auth_info.viejo-' + new Date().toISOString().replace(/[:.]/g, '-'),
  );
  try {
    fs.renameSync(DIR_AUTH, destino);
    console.log('📦 Sesión vieja respaldada en:', destino);
  } catch (e) {
    console.log('⚠️ No se pudo respaldar la sesión vieja:', e && e.message);
  }
}

function arrancarBot() {
  console.log('🚀 Arrancando el bot con la sesión nueva...');
  const hijo = spawn(process.execPath, [path.resolve(__dirname, 'dist/index.js')], {
    cwd: __dirname,
    detached: true,
    stdio: 'ignore',
  });
  hijo.unref();
}

const PAGINA = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vincular WhatsApp — SC TRIBUTARIO</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; background: #0b1220; color: #e2e8f0; font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
         display: flex; flex-direction: column; align-items: center; padding: 28px 16px 40px; }
  h1 { font-size: 20px; margin: 0 0 6px; letter-spacing: .2px; }
  .sub { color: #94a3b8; font-size: 13px; margin-bottom: 18px; text-align: center; }
  ol { max-width: 560px; font-size: 14px; line-height: 1.65; color: #cbd5e1; padding-left: 22px; margin: 0 0 18px; }
  b { color: #fff; }
  #marco { background: #fff; padding: 14px; border-radius: 16px; box-shadow: 0 18px 50px rgba(0,0,0,.45); }
  #qr { display: block; width: 400px; height: 400px; image-rendering: pixelated; }
  #estado { margin-top: 18px; font-size: 14px; font-weight: 600; }
  .ok { color: #34d399; } .espera { color: #fbbf24; } .err { color: #fb7185; }
  .nota { max-width: 560px; margin-top: 14px; font-size: 12px; color: #64748b; text-align: center; line-height: 1.5; }
</style>
</head>
<body>
  <h1>Vincular WhatsApp — SC TRIBUTARIO</h1>
  <div class="sub">El código de abajo se renueva solo. Escanealo desde el celular del estudio.</div>
  <ol>
    <li>En el celular: <b>WhatsApp Business → ⋮ (menú) → Dispositivos vinculados</b>.</li>
    <li>Si hay sesiones viejas, <b>cerralas</b> (dejá sólo el teléfono).</li>
    <li>Tocá <b>Vincular dispositivo</b> y apuntá la cámara a este código.</li>
  </ol>
  <div id="marco"><img id="qr" src="/qr.png" alt="QR de WhatsApp"></div>
  <div id="estado" class="espera">Esperando el escaneo…</div>
  <div class="nota">Cuando termine, esta ventana queda en “Vinculado” y el bot arranca solo.
  Si el QR no aparece o se queda viejo, esperá unos segundos: se renueva cada 20 segundos.</div>
<script>
  const img = document.getElementById('qr');
  const estadoEl = document.getElementById('estado');
  let ultimoAviso = '';
  let estadoActual = 'esperando';
  let vinculado = false;
  const marco = document.getElementById('marco');
  setInterval(() => {
    fetch('/estado').then(r => r.json()).then(j => {
      estadoActual = j.estado;
      if (j.mensaje !== ultimoAviso) {
        ultimoAviso = j.mensaje;
        estadoEl.textContent = j.mensaje;
        estadoEl.className = j.estado === 'vinculado' ? 'ok' : (j.estado === 'error' ? 'err' : 'espera');
      }
      if (j.estado === 'vinculado') {
        vinculado = true;
        img.style.display = 'none';
        marco.style.padding = '0';
        marco.style.background = 'transparent';
        marco.style.boxShadow = 'none';
      }
    }).catch(() => {
      if (estadoActual === 'vinculado' || vinculado) {
        estadoEl.textContent = '✅ Vinculado. El bot ya está corriendo: podés cerrar esta ventana.';
        estadoEl.className = 'ok';
      } else {
        estadoEl.textContent = 'El servidor local se cerró. Revisá la ventana negra.';
        estadoEl.className = 'err';
      }
    });
  }, 1500);
  setInterval(() => {
    if (vinculado) return;
    fetch('/qr.png', { cache: 'no-store' }).then(r => {
      if (r.ok) return r.blob();
      return null;
    }).then(blob => {
      if (blob) img.src = URL.createObjectURL(blob);
    }).catch(() => {});
  }, 2000);
</script>
</body>
</html>`;

async function probarEntrega(sock) {
  const me = sock.user || {};
  const lid = String(me.lid || '').split(':')[0].replace(/@lid$/, '');
  const target = lid ? `${lid}@lid` : '';
  if (!target) return 'sin-jid';
  let idEnviado = null;
  const quitar = (fn) => {
    try {
      if (sock.ev && typeof sock.ev.off === 'function') sock.ev.off('messages.update', fn);
    } catch {
      /* sin emisor */
    }
  };
  const espera = new Promise((resolve) => {
    const revisar = (updates) => {
      for (const u of updates) {
        if (u && u.key && u.key.id === idEnviado && u.update && Number(u.update.status) >= 3) {
          quitar(revisar);
          resolve('ok');
        }
      }
    };
    sock.ev.on('messages.update', revisar);
    setTimeout(() => {
      quitar(revisar);
      resolve('sin-ack');
    }, 20_000);
  });
  try {
    const enviado = await sock.sendMessage(target, {
      text: 'PRUEBA DE ENTREGA — sesión nueva de SC TRIBUTARIO. Si ves esto con doble flechita, ya funciona.',
    });
    idEnviado = enviado && enviado.key && enviado.key.id;
    mensaje = 'Vinculado. Probando la entrega…';
    console.log('   Prueba de entrega enviada a tu propio chat (id ' + idEnviado + ').');
  } catch (e) {
    return 'error al enviar: ' + (e && e.message);
  }
  return espera;
}

async function iniciar() {
  const { state, saveCreds } = await useMultiFileAuthState(DIR_AUTH);
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    logger: pino({ level: 'silent' }),
    browser: ['SC TRIBUTARIO', 'Chrome', '126.0'],
  });
  sockActual = sock;

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (u) => {
    if (u.qr) {
      qrActual = u.qr;
      qrTs = Date.now();
      estado = 'esperando';
      mensaje = 'Escaneá el código desde WhatsApp Business (Dispositivos vinculados).';
      console.log('📱 QR disponible en http://127.0.0.1:' + PUERTO);
    }
    if (u.connection === 'open') {
      estado = 'vinculado';
      mensaje = 'Vinculado. Probando la entrega; en unos segundos arranca el bot.';
      console.log('\n✅ WhatsApp vinculado correctamente con la sesión NUEVA.');
      const entrega = await probarEntrega(sock);
      if (entrega === 'ok') {
        mensaje = 'Vinculado y ENTREGA CONFIRMADA (doble flechita). El bot arranca ahora.';
        console.log('✅ PRUEBA DE ENTREGA: entregado (doble flechita). Sesión sana.');
      } else if (entrega === 'sin-ack') {
        mensaje = 'Vinculado, pero el celular no confirmó la entrega en 20 s. Mirá “Mensaje a mí mismo”.';
        console.log('⚠️ Prueba de entrega sin acuse en 20s. Revisá el chat "Mensaje a mí mismo".');
      } else {
        mensaje = 'Vinculado. No se pudo hacer la prueba de entrega: ' + entrega;
        console.log('⚠️ No se pudo hacer la prueba de entrega:', entrega);
      }
      setTimeout(() => {
        // Se arranca el bot, pero la página sigue viva un rato para que se vea
        // el "Vinculado" (no se cierra de golpe: antes el navegador mostraba
        // "servidor local cerrado" y asustaba).
        arrancarBot();
        console.log('🚀 Bot arrancado. La página queda mostrando el resultado 90s; podés cerrarla.');
      }, 3000);
      setTimeout(() => process.exit(0), 90_000);
    }
    if (u.connection === 'close') {
      const code =
        u.lastDisconnect &&
        u.lastDisconnect.error &&
        u.lastDisconnect.error.output &&
        u.lastDisconnect.error.output.statusCode;
      console.log('🔌 Conexión cerrada:', code);
      qrActual = '';
      if (estado !== 'vinculado') {
        if (code === (DisconnectReason && DisconnectReason.loggedOut)) {
          estado = 'error';
          mensaje = 'La sesión quedó cerrada (401). Volvé a ejecutar VINCULAR_CON_QR.bat.';
        } else if (reintentos < 8) {
          reintentos++;
          estado = 'esperando';
          mensaje = 'Reconectando para mostrar un QR nuevo… (' + reintentos + ')';
          setTimeout(() => {
            iniciar().catch((e) => console.log('Error reiniciando:', e && e.message));
          }, 2500);
        } else {
          estado = 'error';
          mensaje = 'No se pudo mantener la conexión. Cerrá esta ventana y volvé a intentar.';
        }
      }
    }
  });
}

const servidor = http.createServer(async (req, res) => {
  try {
    const url = String(req.url || '/');
    if (url.startsWith('/qr.png')) {
      if (!qrActual || Date.now() - qrTs > STATUS_TIMEOUT_MS) {
        res.writeHead(204);
        res.end();
        return;
      }
      const png = await QRCode.toBuffer(qrActual, {
        type: 'png',
        width: 420,
        margin: 2,
        errorCorrectionLevel: 'M',
      });
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      res.end(png);
      return;
    }
    if (url.startsWith('/estado')) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ estado, mensaje, hayQr: Boolean(qrActual) }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(PAGINA);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Error: ' + (e && e.message));
  }
});

servidor.listen(PUERTO, '127.0.0.1', () => {
  console.log('\n=============================================================');
  console.log('   ABRÍ ESTA PÁGINA EN EL NAVEGADOR:');
  console.log(`   http://127.0.0.1:${PUERTO}`);
  console.log('=============================================================');
  console.log('   Escaneá el QR con WhatsApp Business → Dispositivos vinculados.');
  console.log('   Si no se abre sola, copiá la dirección de arriba en Chrome.');
  console.log('=============================================================\n');
  try {
    spawn('cmd', ['/c', 'start', '', `http://127.0.0.1:${PUERTO}`], {
      detached: true,
      stdio: 'ignore',
    }).unref();
  } catch {
    /* el usuario la abre a mano */
  }
});

respaldarSesionVieja();
iniciar().catch((e) => {
  console.error('❌ Error iniciando la vinculación:', e && (e.stack || e.message));
  estado = 'error';
  mensaje = 'Error iniciando: ' + (e && e.message);
});

setTimeout(() => {
  if (estado !== 'vinculado') {
    console.log('\n⏱️ 10 minutos sin vincular. Cerrá esta ventana y volvé a ejecutar VINCULAR_CON_QR.bat.');
    process.exit(1);
  }
}, 10 * 60_000);
