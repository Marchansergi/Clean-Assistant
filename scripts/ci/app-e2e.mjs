// La app entera, de verdad: Electron, notch, cursor y ayudante nativo, con un Claude simulado que manda los planes.
// Funciona en Windows (CI) y, con el ayudante de desarrollo, en Linux.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { check, finish, image, info } from './report.mjs';

const root = process.cwd();
const win = process.platform === 'win32';
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-assistant-e2e-'));
const got = [];
const server = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  if (u.pathname === '/log') {
    got.push(decodeURIComponent(u.search.slice(1)));
    return r.end('ok');
  }
  r.setHeader('content-type', 'text/html; charset=utf-8');
  r.end(fs.readFileSync(path.join(root, 'tests/fixtures/form.html')));
}).listen(0);
await new Promise((r) => server.once('listening', r));
const url = `http://localhost:${server.address().port}/form.html`;
const PORT = 9444;

const plans = {
  reserva: [[`open ${url}`, 'fill "Nombre completo" = Marta Ruiz', 'click "Terraza"', 'fill "Fecha" = 15/01/2027', 'fill "Comentarios" = una trona', 'click "Reservar mesa"', 'wait "Reserva confirmada"']],
  imposible: [['click "Botón que no existe"']],
  borrar: [['click "Eliminar reserva"']],
  clave: [['fill "Contraseña" = secreta123']],
  larga: [['wait 60']],
};
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ version: 2, welcomed: true, voiceReplies: false, sounds: false, learn: false, claudeCliPath: path.join(root, 'tests/fixtures', win ? 'fake-claude.cmd' : 'fake-claude.sh') }));

const electron = win ? path.join(root, 'node_modules/electron/dist/electron.exe') : path.join(root, 'node_modules/electron/dist/electron');
let log = '';
const app = spawn(electron, [...(win ? [] : ['--no-sandbox', '--disable-gpu']), `--user-data-dir=${data}`, `--remote-debugging-port=${PORT}`, '.'], { cwd: root, env: { ...process.env, FAKE_PLANS: JSON.stringify(plans) } });
app.stdout.on('data', (d) => (log += d));
app.stderr.on('data', (d) => (log += d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, every = 100) {
  const t0 = Date.now();
  for (;;) {
    const r = await fn().catch(() => null);
    if (r || Date.now() - t0 > ms) return r;
    await sleep(every);
  }
}
const target = await until(async () => (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.url.includes('/widget/')), 30000, 300);
check('la app arranca y pinta el notch', !!target);
if (target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const wait = new Map();
  ws.onmessage = (m) => { const o = JSON.parse(m.data); wait.get(o.id)?.(o); };
  const js = async (expression) => {
    const i = ++id;
    ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    const r = await new Promise((res) => wait.set(i, res));
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'error en la vista');
    return r.result?.result?.value;
  };
  const running = () => js('document.body.classList.contains("running")');
  const mode = () => js('document.getElementById("notch").dataset.mode');
  const agent = await until(() => js('window.api.getSettings().then((s) => s.activeAgentId)'), 10000);
  const run = async (text, ms = 45000) => {
    const t0 = Date.now();
    await js(`window.api.runTask(${JSON.stringify(agent)}, ${JSON.stringify(text)})`);
    await until(running, 3000, 30);
    await until(async () => !(await running()), ms, 50);
    return Date.now() - t0;
  };
  const card = async () => (await js('(document.querySelector(".steps-sum")?.click(), new Promise((r) => setTimeout(() => r(document.querySelector(".card")?.innerText ?? ""), 250)))')).replace(/\n+/g, ' / ').slice(0, 1100);
  await sleep(1500);

  const models = await until(() => js('window.api.getSettings().then((s) => s.claudeModels.length)'), 15000);
  check('se conecta con Claude Code y recibe la lista de modelos', models > 0);

  let ms = await run('haz la reserva');
  info(`${ms} ms\n${await card()}`);
  check('rellena y envía un formulario en el navegador', got.at(-1) === 'RESERVA Marta Ruiz | 1 | 15/01/2027 | terraza | una trona', `${got.at(-1)} en ${ms} ms`);
  got.length = 0;
  ms = await run('repite la reserva');
  check('y otra vez, con la página ya abierta', got.at(-1) === 'RESERVA Marta Ruiz | 1 | 15/01/2027 | terraza | una trona', `${ms} ms`);
  check('enseña el resultado en el notch', ['toast', 'peek'].includes(await mode()), await mode());

  ms = await run('algo imposible', 20000);
  check('si algo no existe, se rinde pronto y lo cuenta', /no encuentro/.test(await card()) && ms < 12000, `${ms} ms`);

  // Lo delicado pide permiso, lo diga el modelo o no.
  for (const [boton, espera] of [['askNo', 0], ['askYes', 1]]) {
    got.length = 0;
    await js(`window.api.runTask(${JSON.stringify(agent)}, 'quiero borrar esto')`);
    const asked = await until(async () => (await mode()) === 'ask', 8000, 40);
    const before = got.length;
    await sleep(500);
    await js(`document.getElementById('${boton}').click()`);
    await until(async () => !(await running()), 8000, 40);
    await sleep(200);
    check(espera ? 'borrar: con tu permiso, lo hace' : 'borrar: pregunta antes, y con un «No» no lo hace', asked && before === 0 && got.length === espera, `${got}`);
  }
  got.length = 0;
  await run('pon mi clave', 15000);
  check('nunca escribe en un campo de contraseña', !got.length && /contraseña: pide al usuario/.test(await card()));

  if (win) {
    ms = await run('abre Paint', 20000);
    check('abre una app al instante, sin IA', /Paint, listo/.test(await card()) && ms < 9000, `${ms} ms — ${(await card()).slice(0, 160)}`);
  }

  await js(`window.api.runTask(${JSON.stringify(agent)}, 'tarea larga')`);
  await until(running, 3000, 30);
  await sleep(700);
  const t0 = Date.now();
  await js('window.api.stopTask()');
  await until(async () => !(await running()), 8000, 20);
  check('para al momento', Date.now() - t0 < 1500, `${Date.now() - t0} ms`);

  // Abrirlo como lo harías tú: llevando el ratón arriba y pulsando. (En Linux, Electron no informa del ratón fuera
  // de sus ventanas, así que allí se abre por código.)
  const helper = spawn(win ? path.join(root, 'build/native/CleanAssistantHelper.exe') : process.env.CLEAN_ASSISTANT_HELPER, []);
  let hid = 0;
  const native = (op, a = {}) => { helper.stdin.write(`${JSON.stringify({ id: ++hid, op, ...a })}\n`); return sleep(350); };
  await sleep(1500);
  const w = await js('Math.round(screen.width * devicePixelRatio)');
  await native('move', { x: Math.round(w / 2), y: 300 });
  await until(async () => ['idle'].includes(await mode()), 20000, 100);
  await native('move', { x: Math.round(w / 2), y: 8 });
  if (win) {
    check('se asoma al acercar el ratón', (await mode()) === 'peek', await mode());
    await native('click', { x: Math.round(w / 2), y: 10, button: 'left', count: 1, mods: [], restore: false, dwell: 30 });
  } else await js('window.api.setExpanded(true)');
  await sleep(900);
  check('se abre al pulsarlo', (await mode()) === 'open', await mode());
  await sleep(900);
  check('y se queda abierto', (await mode()) === 'open', await mode());
  check('el cuadro de texto tiene el foco', await js('document.hasFocus() && document.activeElement?.id === "prompt"'));
  const rect = await js('JSON.stringify(document.getElementById("notch").getBoundingClientRect())');
  info(`notch abierto: ${rect}`);
  await native('move', { x: 5, y: 600 });
  await js('window.api.setExpanded(false)');
  await sleep(700);
  check('se recoge', (await mode()) === 'idle', await mode());
  helper.kill();
  ws.close();
}
if (win) {
  const { spawnSync } = await import('node:child_process');
  spawnSync('powershell', ['-NoProfile', '-Command', "Add-Type -AssemblyName System.Drawing,System.Windows.Forms; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; $g=[Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0,0,0,0,$i.Size); $s=New-Object Drawing.Bitmap $i,512,384; $c=[Drawing.Imaging.ImageCodecInfo]::GetImageEncoders()|?{$_.MimeType -eq 'image/jpeg'}; $p=New-Object Drawing.Imaging.EncoderParameters 1; $p.Param[0]=New-Object Drawing.Imaging.EncoderParameter ([Drawing.Imaging.Encoder]::Quality),40L; $s.Save('app.jpg',$c,$p)"]);
  image('La app en Windows', 'app.jpg');
}
if (process.exitCode || log.includes('Error')) info(`registro:\n${log.slice(-1500)}`);
finish('App completa');
server.close();
app.kill();
setTimeout(() => process.exit(process.exitCode), 800);
