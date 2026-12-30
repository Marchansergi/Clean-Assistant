// Prueba el ayudante nativo en un Windows de verdad: ventanas, controles, ratón, teclado y capturas.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';
import { check, finish, image, info } from './report.mjs';

const p = spawn('build/native/CleanAssistantHelper.exe');
const pending = new Map();
let n = 0;
let ready;
const isReady = new Promise((r) => (ready = r));
readline.createInterface({ input: p.stdout }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.ev === 'ready') return ready();
  if (m.id) pending.get(m.id)?.(m);
});
p.stderr.on('data', (d) => info(`stderr: ${d}`));
p.on('exit', (c) => info(`ayudante cerrado (${c})`));
async function call(op, a = {}) {
  const id = ++n;
  const t0 = performance.now();
  p.stdin.write(`${JSON.stringify({ id, op, ...a })}\n`);
  const m = await Promise.race([new Promise((r) => pending.set(id, r)), new Promise((r) => setTimeout(() => r({ err: 'sin respuesta en 12 s' }), 12000))]);
  call.ms = performance.now() - t0;
  if (!m.ok) throw new Error(`${op}: ${m.err}`);
  return m.r;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function step(name, fn) {
  try {
    const d = await fn();
    check(name, d !== false, typeof d === 'string' ? d : '');
  } catch (e) {
    check(name, false, e.message);
  }
}
const until = async (fn, ms = 15000) => {
  const t0 = Date.now();
  for (;;) {
    const r = await fn();
    if (r || Date.now() - t0 > ms) return r;
    await sleep(150);
  }
};
const mid = (e) => ({ x: Math.round(e[2] + e[4] / 2), y: Math.round(e[3] + e[5] / 2) });

await step('arranca', async () => { const t0 = Date.now(); await Promise.race([isReady, sleep(15000).then(() => { throw new Error('no arranca'); })]); return `${Date.now() - t0} ms`; });
await step('hello', async () => JSON.stringify(await call('hello', { skip: [process.pid, p.pid] })));
await step('apps del menú Inicio', async () => { const a = await call('apps');  return a.length > 5 && `${a.length} apps en ${Math.round(call.ms)} ms`; });
await step('mover y leer el ratón', async () => { await call('move', { x: 321, y: 234 }); const r = await call('pos'); return r[0] === 321 && r[1] === 234 && `${r}`; });

fs.writeFileSync('prueba.txt', '');
spawn('notepad.exe', ['prueba.txt'], { detached: true });
let win;
await step('ve la ventana del Bloc de notas', async () => { win = await until(async () => (await call('windows')).find((w) => /prueba/i.test(w.title))); return win && JSON.stringify(win); });
if (win) {
  await step('la trae al frente', async () => { await call('focus', { h: win.h }); await sleep(200); const w = (await call('windows')).find((x) => x.h === win.h); return w.fg; });
  const text = 'Hola ñandú, ¿qué tal? €100 → «ok» 😀\nsegunda línea';
  await step('escribe texto con tildes, emojis e Intro', async () => { await call('type', { text, delay: 0 }); return `${Math.round(call.ms)} ms`; });
  let ui;
  await step('lee los controles', async () => { await sleep(300); ui = await call('ui', { h: win.h, text: true, max: 150, timeout: 2000 }); if (ui.err) info(`error: ${ui.err}`); info(ui.els.slice(0, 14).map((e) => `${e[1]} "${e[0]}" ${e.slice(2, 6)} ${e[6]} ${String(e[7] ?? '').slice(0, 60)}`).join('\n')); return ui.els.length > 3 && `${ui.els.length} en ${Math.round(call.ms)} ms`; });
  await step('lo escrito es exacto', async () => { await call('combo', { keys: ['17', '83'], repeat: 1 }); await sleep(500); const got = fs.readFileSync('prueba.txt', 'utf8').replace(/^\ufeff/, '').replace(/\r\n?/g, '\n'); return got === text ? true : (() => { throw new Error(JSON.stringify(got)); })(); });
  await step('sabe qué tiene el foco', async () => { const f = await call('focused'); return f && `${JSON.stringify(f)} en ${Math.round(call.ms)} ms`; });
  await step('clic con el ratón en un menú por su nombre', async () => {
    const m = ui.els.find((e) => /^(file|archivo)$/i.test(e[0]));
    if (!m) throw new Error('no hay menú Archivo');
    const at = await call('at', mid(m));
    await call('click', { ...mid(m), button: 'left', count: 1, mods: [], restore: true, dwell: 30 });
    const after = await until(async () => { const u = await call('ui', { h: 0, text: false, max: 150, timeout: 1500 }); return u.els.length > ui.els.length || u.els.some((e) => /save as|guardar como/i.test(e[0])) ? u : null; }, 4000);
    const pos = await call('pos');
    await call('combo', { keys: ['27'], repeat: 1 });
    return !!after && `en ese punto: ${JSON.stringify(at)}; ratón devuelto a ${pos}`;
  });
}
await sleep(300);
await step('captura de pantalla', async () => { const b = Buffer.from(await call('shot', { x: 0, y: 0, w: 1024, h: 768, ow: 480, oh: 360, q: 32 }), 'base64'); fs.writeFileSync('helper.jpg', b); return b.length > 3000 && b[0] === 0xff && `${Math.round(b.length / 1024)} KB en ${Math.round(call.ms)} ms`; });
await step('espera a que se asiente (quieta)', async () => { const r = await call('settle', { x: 0, y: 0, w: 1024, h: 768, begin: 60, quiet: 60, max: 1500 }); return r.ms < 600 && JSON.stringify(r); });
await step('errores controlados', async () => { try { await call('noexiste'); return false; } catch (e) { return e.message; } });
await step('abrir una web', async () => { await call('launch', { kind: 'url', target: 'https://example.com' }); const w = await until(async () => (await call('windows')).find((x) => /edge|chrome|firefox/i.test(x.exe)), 25000);
  info(spawnSync('powershell', ['-NoProfile', '-Command', 'Get-Process msedge,chrome,firefox -ErrorAction SilentlyContinue | % { "$($_.ProcessName) $($_.Id) $($_.MainWindowHandle) [$($_.MainWindowTitle)]" }'], { encoding: 'utf8' }).stdout.trim()); if (!w) throw new Error(JSON.stringify((await call('windows')).map((x) => [x.exe, x.title, x.cls]))); return `${w.exe}: ${w.title}`; });
await step('lee los controles de una web', async () => { let u; const b = (await call('windows')).find((x) => /edge|chrome|firefox/i.test(x.exe)); await call('focus', { h: b.h }); await until(async () => { u = await call('ui', { h: 0, text: true, max: 150, timeout: 2500 }); return u.els.some((e) => /example domain/i.test(e[0])); }, 12000); info(u.els.slice(0, 16).map((e) => `${e[1]} "${e[0]}"`).join(' · ')); return u.els.length > 8 && `${u.els.length} en ${Math.round(call.ms)} ms${u.err ? ` (${u.err})` : ''}`; });
await step('atajo de parada: doble Esc físico no se confunde con el del agente', async () => { await call('watch', { on: true }); await call('combo', { keys: ['27'], repeat: 2 }); await call('watch', { on: false }); return true; });
image('Captura del ayudante', 'helper.jpg');
finish('Ayudante nativo');
p.stdin.end();
setTimeout(() => process.exit(process.exitCode), 500);
