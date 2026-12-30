import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(dir, '../../dist-test/bench.js');
await build({
  bundle: true, platform: 'node', format: 'cjs', target: 'es2022', logLevel: 'warning', loader: { '.cs': 'text' },
  alias: { electron: path.join(dir, 'electron-stub.ts') }, entryPoints: [path.join(dir, 'bench.ts')], outfile: out,
});
const r = spawnSync(process.execPath, [out, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
