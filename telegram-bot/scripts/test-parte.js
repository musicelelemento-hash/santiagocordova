// Prueba src/parte_diario.ts con clientes inventados y fechas fijas, sin red: `npm test`.
// Cuida que el parte ponga a cada cliente en el grupo correcto (vence hoy, mañana,
// esta semana, vencido), que respete el traslado por fin de semana y feriado, y que
// no mezcle «falta el comprobante» con «falta avisar por WhatsApp».
const path = require('path');
const botDir = path.resolve(__dirname, '..');

process.env.SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_KEY = 'prueba';

require(path.join(botDir, 'node_modules', 'ts-node')).register({
    project: path.join(botDir, 'tsconfig.json'),
    transpileOnly: true,
});

const { clasificarCierre } = require(path.join(botDir, 'src', 'cierre.ts'));
const P = require(path.join(botDir, 'src', 'parte_diario.ts'));

let mal = 0;
function ver(nombre, cond, detalle) {
    if (!cond) mal++;
    console.log(`${cond ? 'OK  ' : 'MAL '} ${nombre}${cond ? '' : ' -> ' + JSON.stringify(detalle)}`);
}

const pdf = { url: 'https://r2.example/comprobante.pdf' };
// El 9.º dígito (posición 8) fija el día: 8→24, 9→26, 0→28, 7→22.
const C = (dig, name, extra = {}) => ({ ruc: `07000000${dig}0001`, name, regime: 'Régimen General', is_deleted: false, sri_declaraciones: [], ...extra });
const D = (period, extra = {}) => ({ type: 'IVA', period, status: 'Pendiente', is_paid: false, ...extra });

const clientes = [
    C('8', 'VENCE 24'),                                                     // nov-2026: martes 24
    C('9', 'VENCE 26'),                                                     // jueves 26
    C('0', 'VENCE 28'),                                                     // sábado 28 → lunes 30
    C('7', 'VENCE 22'),                                                     // domingo 22 → lunes 23
    C('1', 'SIN PDF', { sri_declaraciones: [D('2026-10', { status: 'Enviada' })] }),
    C('2', 'SIN AVISO', { sri_declaraciones: [D('2026-10', { status: 'Enviada', proof_file: pdf })] }),
    C('3', 'AVISADO', {
        sri_declaraciones: [D('2026-10', { status: 'Pagada', is_paid: true, proof_file: pdf })],
        declaration_history: [{ period: '2026-10', type: 'IVA', status: 'Pagada', isNotifiedWhatsApp: true }],
    }),
];

const firmas = [
    { name: 'FIRMA 3', ruc: '0700000030001', daysRemaining: 3 },
    { name: 'FIRMA 40', ruc: '0700000040001', daysRemaining: 40 },
    { name: 'FIRMA ?', ruc: '0700000050001', daysRemaining: null },
];

const nombres = (xs) => xs.map((x) => x.name).sort();

// Martes 24-nov-2026
{
    const hoy = new Date(2026, 10, 24);
    const p = P.armarParte(clasificarCierre(clientes, hoy), hoy, [], firmas);
    ver('martes 24: vence hoy el dígito 8', JSON.stringify(nombres(p.vencenHoy)) === JSON.stringify(['VENCE 24']), nombres(p.vencenHoy));
    ver('martes 24: mañana nadie', p.manana.length === 0, nombres(p.manana));
    ver('martes 24: semana = 26 y 28 (trasladado al lunes 30)', JSON.stringify(nombres(p.semana)) === JSON.stringify(['VENCE 26', 'VENCE 28']), p.semana);
    ver('martes 24: el 28 cae sábado y se traslada al 30', p.semana.find((i) => i.name === 'VENCE 28')?.fecha === '2026-11-30', p.semana);
    ver('martes 24: vencido el dígito 7 (domingo 22 → lunes 23)', JSON.stringify(nombres(p.vencidos)) === JSON.stringify(['VENCE 22']), p.vencidos);
    ver('declarado sin PDF va a «sin comprobante», no a «sin avisar»', JSON.stringify(nombres(p.sinComprobante)) === JSON.stringify(['SIN PDF']), nombres(p.sinComprobante));
    ver('declarado con PDF sin avisar va a «falta WhatsApp»', JSON.stringify(nombres(p.sinAvisar)) === JSON.stringify(['SIN AVISO']), nombres(p.sinAvisar));
    ver('el avisado por WhatsApp no aparece en ningún grupo', ![...p.sinAvisar, ...p.sinComprobante].some((f) => f.name === 'AVISADO'));
    ver('firmas: sólo la que vence en ≤15 días', JSON.stringify(p.firmas.map((f) => f.name)) === JSON.stringify(['FIRMA 3']), p.firmas);
    const t = P.textoParte(p, hoy);
    ver('el texto trae «Vencen HOY» y la nota de feriados', t.includes('Vencen HOY') && t.includes('FERIADOS_EC'), t);
    ver('recordatorio de la tarde se envía (algo vence hoy)', (P.textoTarde(p) || '').includes('VENCE 24'));
}

// Miércoles 25-nov-2026, con feriado inventado el jueves 26
{
    const hoy = new Date(2026, 10, 25);
    const sinFeriado = P.armarParte(clasificarCierre(clientes, hoy), hoy, [], []);
    ver('miércoles 25: mañana vence el dígito 9', JSON.stringify(nombres(sinFeriado.manana)) === JSON.stringify(['VENCE 26']), sinFeriado.manana);
    ver('miércoles 25: la tarde no molesta (nada vence hoy)', P.textoTarde(sinFeriado) === null);
    const conFeriado = P.armarParte(clasificarCierre(clientes, hoy), hoy, ['2026-11-26'], []);
    ver('con feriado el 26, el dígito 9 pasa al viernes 27', conFeriado.manana.length === 0 && conFeriado.semana.find((i) => i.name === 'VENCE 26')?.fecha === '2026-11-27', conFeriado.semana);
    ver('con feriados cargados no aparece la nota de FERIADOS_EC', !P.textoParte(conFeriado, hoy).includes('FERIADOS_EC'));
}

// Todo al día
{
    const hoy = new Date(2026, 10, 24);
    const p = P.armarParte(clasificarCierre([clientes[6]], hoy), hoy, [], []);
    ver('sin pendientes dice «Todo al día»', P.textoParte(p, hoy).includes('Todo al día'));
}

ver('FERIADOS_EC ignora valores mal escritos', JSON.stringify(P.feriadosConfigurados(' 2026-12-25, 25/12/2026 ,2027-01-01')) === JSON.stringify(['2026-12-25', '2027-01-01']));

{
    // Errores de la web: agrupa mensajes repetidos y sólo aparece si hay alguno.
    const hoy = new Date(2026, 10, 24);
    const r = P.resumirErroresWeb([{ message: 'A falla' }, { message: 'A falla' }, { message: 'B falla' }, { message: null }]);
    ver('errores web: cuenta todos y lista los distintos', r.total === 4 && JSON.stringify(r.mensajes) === JSON.stringify(['A falla', 'B falla']), r);
    const p = P.armarParte(clasificarCierre([clientes[6]], hoy), hoy, [], []);
    ver('sin errores web no aparece el bloque', !P.textoParte(p, hoy).includes('La web anotó'));
    p.erroresWeb = r;
    const t = P.textoParte(p, hoy);
    ver('con errores web aparece el bloque y ya no dice «Todo al día»', t.includes('La web anotó 4 errores') && !t.includes('Todo al día'), t);
    p.erroresWeb = { total: 1, mensajes: ['<script>'] };
    ver('el mensaje del error se escapa (HTML de Telegram)', P.textoParte(p, hoy).includes('&lt;script&gt;'));
}

{
    // Pendientes de Santiago: salen primero en la mañana y la tarde pregunta si ya los hizo.
    const hoy = new Date(2026, 10, 24);
    const p = P.armarParte(clasificarCierre([clientes[6]], hoy), hoy, [], []);
    ver('sin pendientes no hay bloque ni pregunta a la tarde', !P.textoParte(p, hoy).includes('Tus pendientes') && P.textoTarde(p) === null);
    p.misPendientes = [{ id: 't1', title: 'Llamar al SRI', due_date: '2026-11-24T15:00:00.000Z', status: 'Pendiente' }];
    const t = P.textoParte(p, hoy);
    ver('con pendientes aparece «Tus pendientes de hoy» antes que el resto', t.includes('Tus pendientes de hoy (1)') && t.indexOf('Tus pendientes') < t.indexOf('Todo al día') || !t.includes('Todo al día'), t);
    ver('la tarde pregunta «¿Ya hiciste esto de hoy?»', (P.textoTarde(p) || '').includes('¿Ya hiciste esto de hoy?'));
    ver('botón «Mis pendientes» en el parte', JSON.stringify(P.botonesParte(p)).includes('baku_tarea:lista'));
}

{
    // 23-nov-2026: el parte reemplaza al reporte de las 03:30 → trae claves, fichas y estado.
    const hoy = new Date(2026, 10, 24);
    const p = P.armarParte(clasificarCierre([clientes[6]], hoy), hoy, [], []);
    p.reporte = {
        hoy, periodoIva: '2026-10', semestre: '2026-S1', proximoSemestral: 'enero', mensualAlDia: 51, mensualPendientes: [],
        semestralAlDia: 62, semestralPendientes: 10, clavesVerificadas: 46,
        clavesConProblema: [{ name: 'ARMIJOS NIEVES BRYAN', ruc: '0705832137001', reason: 'Clave rechazada por el SRI' }],
        proximos5: [], porCobrar: 1186, deudores: [{ name: 'PINEDA NARVAEZ HENRY', debt: 65 }], pendientesTareas: 3, fichasRucDanado: [],
    };
    const t = P.textoParte(p, hoy);
    ver('parte con reporte: trae «Claves y fichas» y «Estado»', t.includes('Claves y fichas') && t.includes('Claves del SRI que no entran') && t.includes('📊 <b>Estado</b>') && t.includes('$1.186'), t);
    ver('con claves rotas ya no dice «Todo al día»', !t.includes('Todo al día'));
    ver('el estado del parte no repite «Tus pendientes abiertos» (el parte tiene su bloque)', !t.includes('Tus pendientes abiertos'));
    p.reporte.clavesConProblema = [];
    ver('sin nada que atender: «Todo al día» + estado igual', P.textoParte(p, hoy).includes('Todo al día') && P.textoParte(p, hoy).includes('Estado'));
}

// ── 22-dic-2026 · obligacionesSegunRegimenBot (ficha de Baku) ──────────────
{
    const D = require(path.join(botDir, 'src', 'database_ops.ts'));
    const pop = D.obligacionesSegunRegimenBot({ ruc: '0700000000001', regime: 'RIMPE Negocio Popular', tax_profile: { ivaFrequency: 'Ninguno', requiresAnnualRenta: true } });
    ver('obligaciones Popular: solo Renta anual', pop.map(o => o.key).join(',') === 'RENTA', pop);
    const emp = D.obligacionesSegunRegimenBot({ ruc: '0700000000001', regime: 'RIMPE Emprendedor', tax_profile: { ivaFrequency: 'Semestral' } });
    ver('obligaciones Emprendedor: IVA semestral + Renta', emp.map(o => o.key).join(',') === 'IVA_SEMESTRAL,RENTA', emp);
    const gen = D.obligacionesSegunRegimenBot({ ruc: '0700000000001', regime: 'Régimen General', tax_profile: { ivaFrequency: 'Mensual', requiresAnnualRenta: true } });
    ver('obligaciones General: IVA mensual + Renta', gen.map(o => o.key).join(',') === 'IVA_MENSUAL,RENTA', gen);
    const empPase = D.obligacionesSegunRegimenBot({ ruc: '0700000000001', regime: 'RIMPE Emprendedor', tax_profile: { ivaFrequency: 'Semestral', ivaCambioMensualDesde: '2020-01-01' } });
    ver('Emprendedor con pase activo: IVA mensual', empPase.map(o => o.key)[0] === 'IVA_MENSUAL', empPase);
    const cia = D.obligacionesSegunRegimenBot({ ruc: '0790123456001', regime: 'Régimen General', tax_profile: { ivaFrequency: 'Mensual', requiresIce: true, requiresAnexoPvp: true, hasActiveDevolucionIva: true } });
    const k = cia.map(o => o.key);
    ver('compañía: ATS + SCVS + EEFF, extras ICE/PVP/Devolución', ['ATS','SCVS','EEFF','ICE','ANEXO_ICE','ANEXO_PVP','DEVOLUCION_IVA'].every(x => k.includes(x)), k);
    const pase = D.cambioAMensualBot({ tax_profile: { ivaCambioMensualDesde: '2027-08-13' } }, new Date(2027, 7, 12));
    ver('cambioAMensualBot: un día antes no activo', pase && pase.activo === false && pase.dias === 1, pase);
    ver('cambioAMensualBot: el día mismo activo', D.cambioAMensualBot({ tax_profile: { ivaCambioMensualDesde: '2027-08-13' } }, new Date(2027, 7, 13))?.activo === true);
}

// ── 21-dic-2026 · cambiosMensualesProximos (pase a IVA mensual) ────────────
{
    const { cambiosMensualesProximos } = require(path.join(botDir, 'src', 'database_ops.ts'));
    const hoy = new Date(2026, 11, 21); // 21-dic-2026
    const lista = [
        { ruc: '1', name: 'A PASO', tax_profile: { ivaCambioMensualDesde: '2026-12-01' } },
        { ruc: '2', name: 'B HOY', tax_profile: { ivaCambioMensualDesde: '2026-12-21' } },
        { ruc: '3', name: 'C EN 15', tax_profile: { ivaCambioMensualDesde: '2027-01-05' } },
        { ruc: '4', name: 'D LEJOS', tax_profile: { ivaCambioMensualDesde: '2027-06-01' } },
        { ruc: '5', name: 'E SIN', tax_profile: {} },
    ];
    const r = cambiosMensualesProximos(lista, 30, hoy);
    ver('cambiosMensualesProximos: pasado/hoy/15d entran; lejos y sin fecha no',
        r.length === 3 && r[0].name === 'A PASO' && r[0].dias === -20 && r[1].dias === 0 && r[2].dias === 15,
        r.map(x => `${x.name}:${x.dias}`));
}

// ── 21-dic-2026 · devolucionesPorTocar (regla pura de fechas) ──────────────
{
    const { devolucionesPorTocar } = require(path.join(botDir, 'src', 'database_ops.ts'));
    const hoy = new Date(2026, 11, 21); // 21-dic-2026
    const lista = [
        { nombre: 'A VENCIDO', documento: '1', tipo: 'adulto_mayor', proximo_tramite: '2026-12-10' },
        { nombre: 'B HOY', documento: '2', tipo: 'adulto_mayor', proximo_tramite: '2026-12-21' },
        { nombre: 'C CERCA', documento: '3', tipo: 'discapacidad', porcentaje_discapacidad: 40, proximo_tramite: '2027-01-05' },
        { nombre: 'D LEJOS', documento: '4', tipo: 'adulto_mayor', proximo_tramite: '2027-06-01' },
        { nombre: 'E SIN FECHA', documento: '5', tipo: 'adulto_mayor', proximo_tramite: null },
    ];
    const porTocar = devolucionesPorTocar(lista, 30, hoy);
    ver('devolucionesPorTocar: vencido/hoy/15d entran; lejos/sin fecha no', porTocar.length === 3 && porTocar[0].nombre === 'A VENCIDO' && porTocar[0].dias === -11 && porTocar[1].dias === 0 && porTocar[2].dias === 15, porTocar.map(x => `${x.nombre}:${x.dias}`));
}

// ── 21-dic-2026 · Devolución de IVA por tocar en el parte ──────────────────
{
    const hoy = new Date(2026, 11, 21); // 21-dic-2026
    const p = P.armarParte(clasificarCierre(clientes, hoy), hoy, []);
    p.devoluciones = [{ nombre: 'MARÍA PÉREZ', documento: '0701234567', dias: 5 }, { nombre: 'JUAN RAMOS', documento: '0790123456', dias: -2 }];
    const t = P.textoParte(p, hoy);
    ver('el parte trae «Devolución de IVA por tocar»', t.includes('Devolución de IVA por tocar') && t.includes('MARÍA PÉREZ') && t.includes('en 5d'), t);
    ver('devolución vencida se marca como «vencido»', t.includes('JUAN RAMOS') && t.includes('vencido 2d'), t);
    const kb = P.botonesParte(p);
    ver('botón «Devolución IVA» en el parte', JSON.stringify(kb).includes('baku_sri:devoluciones'));
}

// ── 21-dic-2026 · bloque «Pase a IVA mensual» en el parte ──────────────────
{
    const hoy = new Date(2026, 11, 21);
    const p = P.armarParte(clasificarCierre(clientes, hoy), hoy, []);
    p.cambiosMensuales = [
        { name: 'GODOY ASANZA LUIS JAVIER', ruc: '0705413466001', desde: '2027-08-13', dias: 15 },
        { name: 'YA MENSUAL', ruc: '0705413466002', desde: '2026-12-01', dias: -5 },
    ];
    const t = P.textoParte(p, hoy);
    ver('el parte trae «Pase a IVA mensual»', t.includes('Pase a IVA mensual') && t.includes('GODOY') && t.includes('en 15d (2027-08-13)'), t);
    ver('pase ya pasado dice «ya es mensual (desde …)»', t.includes('YA MENSUAL') && t.includes('ya es mensual (desde 2026-12-01)'), t);
}

console.log(mal ? `\n${mal} prueba(s) MAL` : '\nTodas las pruebas del parte diario OK');
process.exit(mal ? 1 : 0);
