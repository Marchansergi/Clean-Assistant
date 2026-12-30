// Compila los tests con esbuild y los ejecuta con el corredor de Node.
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist-test');
fs.rmSync(out, { recursive: true, force: true });
const tests = fs.readdirSync(path.join(root, 'tests')).filter((f) => f.endsWith('.test.ts'));
await build({
  bundle: true, platform: 'node', format: 'cjs', target: 'es2022', logLevel: 'warning', alias: { electron: path.join(root, 'scripts/dev/electron-stub.ts') }, loader: { '.cs': 'text' },
  entryPoints: tests.map((f) => path.join(root, 'tests', f)), outdir: out,
});
const r = spawnSync(process.execPath, ['--test', ...tests.map((f) => path.join(out, f.replace(/\.ts$/, '.js')))], { stdio: 'inherit' });
fs.rmSync(out, { recursive: true, force: true });
process.exit(r.status ?? 1);
