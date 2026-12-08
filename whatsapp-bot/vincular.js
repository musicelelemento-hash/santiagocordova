/**
 * Vincular una sesión NUEVA de WhatsApp (reemplaza la actual, que quedó
 * corrupta: "Failed to decrypt ... MessageCounterError" => los mensajes salen
 * con una sola flechita y los clientes no los reciben, y el bot no puede leer
 * lo que le escriben).
 *
 * Uso: doble clic en VINCULAR_WHATSAPP.bat (recomendado) o `node vincular.js`.
 *
 * Deja la sesión vieja respaldada en `auth_info.viejo-<fecha>` y crea una
 * nueva en `auth_info`. Al terminar, arranca el bot.
 */
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const readline = require('readline');
const pino = require('pino');
const B = require('@whiskeysockets/baileys');
const makeWASocket = B.default || B.makeWASocket;
const { useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason } = B;
const qrcode = require('qrcode-terminal');

const TELEFONO_POR_DEFECTO = '593978980722';
const DIR_AUTH = path.resolve(__dirname, 'auth_info');

function respaldarSesionVieja() {
  if (!fs.existsSync(DIR_AUTH)) return;
  const destino = path.resolve(__dirname, 'auth_info.viejo-' + new Date().toISOString().replace(/[:.]/g, '-'));
  fs.renameSync(DIR_AUTH, destino);
  console.log('📦 Sesión vieja respaldada en:', destino);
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

/**
 * Manda un texto al propio chat ("Mensaje a mí mismo") y espera el acuse de
 * entrega (doble flechita). No hace falta que nadie lo lea: si el celular
 * confirma la entrega, la sesión quedó sana.
 */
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
      /* el emisor ya se cerró */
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
    console.log('   Mensaje de prueba enviado a tu propio chat (id ' + idEnviado + ').');
  } catch (e) {
    return 'error al enviar: ' + (e && e.message);
  }
  return espera;
}

(async () => {
  const porArgumento = String(process.argv[2] || '').replace(/\D/g, '');
  const porVariable = String(process.env.WA_PHONE || '').replace(/\D/g, '');
  let telefono = porArgumento || porVariable || TELEFONO_POR_DEFECTO;
  if (process.stdin.isTTY && !porArgumento && !porVariable) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    telefono = await new Promise((resolve) => {
      rl.question(
        `Número de WhatsApp Business, sólo dígitos (Enter = ${TELEFONO_POR_DEFECTO}): `,
        (respuesta) => {
          const limpio = String(respuesta || '').replace(/\D/g, '');
          rl.close();
          resolve(limpio || TELEFONO_POR_DEFECTO);
        },
      );
    });
  }
  console.log('Número a vincular:', telefono);

  // El proceso tiene que quedar vivo esperando el código aunque no haya TTY.
  const keepAlive = setInterval(() => {}, 15_000);

  respaldarSesionVieja();

  const { state, saveCreds } = await useMultiFileAuthState(DIR_AUTH);
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    logger: pino({ level: 'silent' }),
    browser: ['SC TRIBUTARIO', 'Chrome', '126.0'],
  });

  let pedido = false;
  let vinculado = false;

  sock.ev.on('creds.update', saveCreds);

  const pedirCodigo = async () => {
    if (pedido) return;
    pedido = true;
    try {
      const codigo = await sock.requestPairingCode(telefono);
      const bonito = String(codigo || '').length === 8 ? `${codigo.slice(0, 4)}-${codigo.slice(4)}` : codigo;
      console.log('\n=====================================================');
      console.log(`   CÓDIGO DE VINCULACIÓN:   ${bonito}`);
      console.log('=====================================================');
      console.log('En el CELULAR del número ' + telefono + ':');
      console.log('  WhatsApp Business  →  ⋮ (menú)  →  Dispositivos vinculados');
      console.log('  →  Vincular dispositivo  →  "Vincular con número de teléfono"');
      console.log('  →  escribí el código de arriba.');
      console.log('\nEl código caduca rápido: tené el celular a mano ANTES de leerlo.');
      console.log('Esperando la vinculación (hasta 5 minutos)...\n');
      // Si el código caduca, se pide otro y se muestra el nuevo.
      let refrescos = 0;
      const refrescar = setInterval(async () => {
        if (vinculado || refrescos >= 3) {
          clearInterval(refrescar);
          return;
        }
        refrescos++;
        try {
          const nuevo = await sock.requestPairingCode(telefono);
          const lindo = String(nuevo || '').length === 8 ? `${nuevo.slice(0, 4)}-${nuevo.slice(4)}` : nuevo;
          console.log(`\n⏳ Código anterior caducado. NUEVO CÓDIGO: ${lindo}  (usá éste)\n`);
        } catch {
          clearInterval(refrescar);
        }
      }, 90_000);
    } catch (e) {
      console.error('❌ No se pudo pedir el código de vinculación:', e && e.message);
      console.error('   Probá de nuevo o usá el QR que aparece arriba.');
    }
  };

  sock.ev.on('connection.update', async (u) => {
    if (u.qr) {
      console.log('\n📱 Si el código no anda, escaneá este QR desde el celular:');
      qrcode.generate(u.qr, { small: true });
      await pedirCodigo();
    }
    if (u.connection === 'open') {
      vinculado = true;
      console.log('\n✅ WhatsApp vinculado correctamente con la sesión NUEVA.');
      const entrega = await probarEntrega(sock);
      if (entrega === 'ok') {
        console.log('✅ PRUEBA DE ENTREGA: el mensaje llegó al celular (doble flechita). La sesión quedó sana.');
      } else if (entrega === 'sin-ack') {
        console.log('⚠️ PRUEBA DE ENTREGA: el servidor aceptó el mensaje pero el celular no confirmó en 20s.');
        console.log('   Revisá en "Mensaje a mí mismo" si llegó el texto de prueba.');
      } else {
        console.log('⚠️ No se pudo hacer la prueba de entrega:', entrega);
      }
      setTimeout(() => {
        arrancarBot();
        process.exit(0);
      }, 2500);
    }
    if (u.connection === 'close') {
      const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output && u.lastDisconnect.error.output.statusCode;
      console.log('🔌 Conexión cerrada:', code);
      const loggedOut = DisconnectReason && DisconnectReason.loggedOut;
      if (code === loggedOut) process.exit(1);
    }
  });

  setTimeout(() => {
    if (!vinculado) {
      console.log('\n⏱️ Tiempo agotado. Volvé a ejecutar VINCULAR_WHATSAPP.bat cuando estés listo.');
      clearInterval(keepAlive);
      process.exit(1);
    }
  }, 300_000);
})().catch((e) => {
  console.error('❌ Error vinculando:', e && (e.stack || e.message || e));
  process.exit(1);
});
