const path = require('path');
const B = require('@whiskeysockets/baileys');
const makeWASocket = B.default || B.makeWASocket;
const { useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason } = B;
const STATUS = { 0: 'ERROR', 1: 'PENDING', 2: 'SERVER_ACK', 3: 'DELIVERY_ACK', 4: 'READ', 5: 'PLAYED' };
(async () => {
  const { state, saveCreds } = await useMultiFileAuthState(path.resolve(__dirname, 'auth_info'));
  const { version } = await fetchLatestBaileysVersion();
  console.log('baileys version:', require('@whiskeysockets/baileys/package.json').version, 'WA:', JSON.stringify(version));
  const sock = makeWASocket({ version, auth: state, printQRInTerminal: false, logger: require('pino')({ level: 'silent' }) });
  sock.ev.on('creds.update', saveCreds);
  const enviados = new Map();
  sock.ev.on('messages.update', (updates) => {
    for (const u of updates) {
      const id = u.key && u.key.id;
      if (!id) continue;
      if (enviados.has(id)) console.log(new Date().toISOString().slice(11,19), 'UPDATE', enviados.get(id), '->', STATUS[u.update.status] || u.update.status);
    }
  });
  sock.ev.on('message-receipt.update', (rs) => {
    for (const r of rs) { const id = r.key && r.key.id; if (enviados.has(id)) console.log(new Date().toISOString().slice(11,19), 'RECEIPT', enviados.get(id), '->', STATUS[r.receipt.receiptType] || JSON.stringify(r.receipt)); }
  });
  sock.ev.on('connection.update', async (u) => {
    if (u.connection === 'open') {
      console.log('OPEN user=', JSON.stringify(sock.user));
      const me = sock.user || {};
      const lid = String(me.lid || '').split(':')[0];
      const pn = String(me.id || '').split(':')[0].split('@')[0];
      console.log('lid=', lid, 'pn=', pn);
      for (const [nombre, jid] of [['self-lid', lid ? lid + '@lid' : ''], ['self-pn', pn ? pn + '@s.whatsapp.net' : '']]) {
        if (!jid) continue;
        try {
          const r = await sock.sendMessage(jid, { text: 'DIAGNOSTICO DE ENTREGA (' + nombre + ') ' + new Date().toLocaleTimeString('es-EC') });
          if (r && r.key && r.key.id) { enviados.set(r.key.id, nombre); console.log('ENVIADO', nombre, jid, 'id=', r.key.id); }
        } catch (e) { console.log('ERROR ENVIO', nombre, e && e.message); }
      }
      setTimeout(() => { console.log('FIN'); process.exit(0); }, 45000);
    }
    if (u.connection === 'close') console.log('CLOSE', JSON.stringify(u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output));
  });
  setTimeout(() => { console.log('timeout'); process.exit(2); }, 90000);
})();
