// Mide tareas reales de principio a fin con el motor de la app y el Claude Code instalado (solo desarrollo).
//   node scripts/dev/bench.mjs haiku "Abre Spotify y pon lofi" "…"
import path from 'node:path';
import { ClaudePool } from '../../src/main/agents/claude-session';
import { Runner } from '../../src/main/agents/runner';
import { Desktop } from '../../src/main/desktop';
import { RecipeBook } from '../../src/main/engine/recipes';
import { NativeHelper } from '../../src/main/native/helper';
import { getSettings, saveSettings } from '../../src/main/settings';
import type { AgentEvent, Effort } from '../../src/shared/types';

const [model, ...tasks] = process.argv.slice(2);
const effort = (process.env.BENCH_EFFORT ?? 'low') as Effort;
const learn = process.env.BENCH_LEARN === '1';
let t0 = 0;
const at = () => `${((Date.now() - t0) / 1000).toFixed(2).padStart(6)}s`;
const helper = new NativeHelper();

const desktop = new Desktop({
  helper,
  settings: getSettings,
  overlay: () => undefined,
  onScreenChange: () => undefined,
  confirm: async (title) => {
    console.log(`${at()}  ¿permiso? ${title} → sí`);
    return true;
  },
  onStep: (s) => s.state !== 'run' && console.log(`${at()}  ${s.state === 'ok' ? '·' : '✗'} ${s.label} (${s.ms} ms)`),
  ownRects: () => [],
  passThrough: () => undefined,
  beforeKeys: async () => undefined,
});
if (process.env.BENCH_DEBUG) {
  const run = desktop.run.bind(desktop);
  desktop.run = async (plan, see) => {
    const r = await run(plan, see);
    console.log(`${at()}  PLAN ${JSON.stringify(plan.lines)}\n${r.text.split('\n').map((l) => `          | ${l.slice(0, 150)}`).join('\n')}${r.image ? '\n          | [imagen]' : ''}`);
    return r;
  };
}
const pool = new ClaudePool(desktop, () => undefined, () => undefined);
const base = getSettings();
saveSettings({ ...base, learn, confirmMode: 'smart', agents: [{ ...base.agents[0], provider: 'claude-code', model, effort }] });
const agent = getSettings().agents[0];

let text = '';
let first = 0;
const runner = new Runner({
  desktop,
  pool,
  recipes: new RecipeBook(path.join(process.env.BENCH_DATA ?? '/tmp/clean-assistant-bench', 'recipes.json')),
  emit: (_a, _t, e: AgentEvent) => {
    if (!first && (e.type === 'step' || e.type === 'text')) first = Date.now() - t0;
    if (e.type === 'text') text += e.text;
    if (e.type === 'error') console.log(`${at()}  ERROR ${e.text}`);
    if (e.type === 'done') console.log(`${at()}  ✓ ${e.calls} llamadas · «${e.text}»`);
  },
  state: () => undefined,
  confirm: async () => true,
  onRunChange: () => undefined,
});

void (async () => {
  t0 = Date.now();
  await helper.start();
  await runner.warm(agent.id);
  console.log(`preparado en ${Date.now() - t0} ms · ${model} · ${effort}`);
  for (const task of tasks) {
    console.log(`\n▶ ${task}`);
    text = '';
    first = 0;
    t0 = Date.now();
    await runner.run(agent.id, task);
    await new Promise((r) => setTimeout(r, 1500)); // nadie encadena dos órdenes sin una pausa
  }
  pool.dispose();
  helper.dispose();
  setTimeout(() => process.exit(0), 600);
})();
