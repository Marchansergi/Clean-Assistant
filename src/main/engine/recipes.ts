// Memoria de recetas: cuando una tarea sale bien, se guardan los pasos que funcionaron. La próxima vez que
// pidas algo parecido el modelo los recibe de entrada y suele resolverlo en una sola llamada.
// Lo que se escribió (mensajes, búsquedas…) NO se guarda: se sustituye por "…".
import fs from 'node:fs';
import path from 'node:path';
import { plain } from './steps';

export interface Recipe {
  task: string;
  steps: string[];
  app: string;
  uses: number;
  at: number;
}

const STOP = new Set('a al de del el la los las un una en y o que me mi por para con lo le su se es the to of and in on my please'.split(' '));
const tokens = (s: string) => new Set(plain(s).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w)));

export function similarity(a: string, b: string): number {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.size || !y.size) return 0;
  let hit = 0;
  for (const w of x) if (y.has(w)) hit++;
  return hit / Math.sqrt(x.size * y.size);
}

/** Quita de los pasos lo que se escribió y las referencias que solo valían en aquel momento. */
export function redact(steps: string[]): string[] {
  return steps
    .map((s) => s.replace(/^(\s*type)\s[\s\S]*?(\n*)$/i, '$1 …$2').replace(/^(\s*fill\s+(?:"[^"]*"|#\d+)\s*=)[\s\S]*?(\n*)$/i, '$1 …$2'))
    .filter((s) => !/#\d+/.test(s) && !/^\s*(look|read|wait\s+\d)/i.test(s));
}

export class RecipeBook {
  private list: Recipe[] | null = null;

  constructor(private file: string, private max = 80) {}

  private load(): Recipe[] {
    if (!this.list) {
      try {
        const j = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Recipe[];
        this.list = Array.isArray(j) ? j.filter((r) => r && typeof r.task === 'string' && Array.isArray(r.steps)) : [];
      } catch {
        this.list = [];
      }
    }
    return this.list;
  }

  find(task: string, n = 2): Recipe[] {
    return this.load()
      .map((r) => ({ r, s: similarity(task, r.task) }))
      .filter((x) => x.s >= 0.45)
      .sort((a, b) => b.s - a.s || b.r.at - a.r.at)
      .slice(0, n)
      .map((x) => x.r);
  }

  learn(task: string, rawSteps: string[], app: string) {
    const steps = redact(rawSteps).slice(0, 14);
    const t = task.replace(/\s+/g, ' ').trim().slice(0, 160);
    if (steps.length < 2 || !t) return;
    const list = this.load();
    const same = list.find((r) => similarity(r.task, t) > 0.92);
    if (same) Object.assign(same, { task: t, steps, app, uses: same.uses + 1, at: Date.now() });
    else list.push({ task: t, steps, app, uses: 1, at: Date.now() });
    list.sort((a, b) => b.at - a.at);
    list.length = Math.min(list.length, this.max);
    this.save();
  }

  count() {
    return this.load().length;
  }

  clear() {
    this.list = [];
    this.save();
  }

  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.list, null, 1), 'utf8');
  }
}
