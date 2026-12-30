// Compila el ayudante nativo con el compilador de C# que trae Windows, para incluirlo ya listo en el instalador.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'build', 'native');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
if (process.platform !== 'win32') {
  console.log('Fuera de Windows no se compila el ayudante: la app lo hará en su primer arranque.');
  process.exit(0);
}
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'native', 'csc-args.json'), 'utf8'));
const fw = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const r = spawnSync(path.join(fw, 'csc.exe'), [
  ...cfg.flags, `/out:${path.join(out, cfg.exe)}`, `/lib:${fw},${path.join(fw, 'WPF')}`, ...cfg.refs.map((x) => `/r:${x}`), path.join(root, 'native', 'Helper.cs'),
], { encoding: 'utf8' });
if (r.stdout) console.log(r.stdout);
if (r.status !== 0) {
  for (const l of r.stdout.split('\n').filter((x) => /error/i.test(x)).slice(0, 9)) console.log(`::error::${l.trim()}`);
  process.exit(1);
}
console.log(`Ayudante compilado (${Math.round(fs.statSync(path.join(out, cfg.exe)).size / 1024)} KB)`);
