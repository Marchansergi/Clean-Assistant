import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { UiElement } from '../engine/match';
import type { WindowInfo } from '../engine/observe';
import HELPER_SOURCE from '../../../native/Helper.cs';
import CSC from '../../../native/csc-args.json';
import { keyToken } from './keys';

export type MouseButton = 'left' | 'right' | 'middle';
export interface Rect { x: number; y: number; w: number; h: number }

export interface UiDump {
  win: WindowInfo | null;
  els: UiElement[];
  /** Globos, menús y diálogos de la misma app que están por delante. */
  pops: Rect[];
  /** La app no respondió a tiempo: la lista puede estar incompleta. */
  late: boolean;
  ms: number;
}

const EXE = CSC.exe;

/** csc.exe viene con Windows 10 y 11 (.NET Framework 4): permite compilar el ayudante sin instalar nada. */
export function compileHelper(source: string, outExe: string) {
  const fw = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const wpf = path.join(fw, 'WPF');
  const r = spawnSync(path.join(fw, 'csc.exe'), [
    ...CSC.flags, `/out:${outExe}`, `/lib:${fw},${wpf}`, ...CSC.refs.map((r) => `/r:${r}`), source,
  ], { windowsHide: true, encoding: 'utf8' });
  if (r.error) throw new Error(`No se pudo ejecutar el compilador de Windows: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`No se pudo preparar el ayudante nativo: ${(r.stdout || r.stderr).slice(0, 800)}`);
}

/** El .exe que viene con el instalador o, si se ejecuta desde el código, uno compilado y guardado en caché. */
function windowsHelper(): string {
  const bundled = path.join(process.resourcesPath ?? '', 'native', EXE);
  if (app.isPackaged && fs.existsSync(bundled)) return bundled;
  const hash = crypto.createHash('sha256').update(HELPER_SOURCE).digest('hex').slice(0, 12);
  const dir = path.join(app.getPath('userData'), 'native', hash);
  const exe = path.join(dir, EXE);
  if (!fs.existsSync(exe)) {
    fs.mkdirSync(dir, { recursive: true });
    const src = path.join(dir, 'Helper.cs');
    fs.writeFileSync(src, `\ufeff${HELPER_SOURCE}`, 'utf8');
    compileHelper(src, `${exe}.tmp.exe`);
    fs.renameSync(`${exe}.tmp.exe`, exe);
  }
  return exe;
}

type RawEl = [string, string, number, number, number, number, string, string, number?];

/**
 * Cliente del ayudante nativo: ratón, teclado, ventanas, controles y capturas. Las coordenadas son siempre
 * píxeles físicos del escritorio. Si el proceso muere, se vuelve a arrancar en la siguiente orden.
 */
export class NativeHelper {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<void> | null = null;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private buffer = '';
  private watching = false;

  /** La persona ha pulsado Esc dos veces seguidas. */
  onEscape: () => void = () => undefined;

  /** Solo para desarrollo: en Linux se puede usar un ayudante equivalente (scripts/dev/linux-helper.py). */
  static get supported() {
    return process.platform === 'win32' || !!process.env.CLEAN_ASSISTANT_HELPER;
  }

  private command(): [string, string[]] {
    const dev = process.env.CLEAN_ASSISTANT_HELPER;
    if (dev) return [dev, []];
    if (process.platform !== 'win32') throw new Error('Controlar el ordenador solo está disponible en Windows.');
    return [windowsHelper(), []];
  }

  start(): Promise<void> {
    if (this.starting) return this.starting;
    const p = new Promise<void>((resolve, reject) => {
      const [cmd, args] = this.command();
      const proc = spawn(cmd, args, { windowsHide: true });
      this.proc = proc;
      this.buffer = '';
      let ready = false;
      let stderr = '';
      const timer = setTimeout(() => {
        reject(new Error('El ayudante nativo no arrancó a tiempo.'));
        proc.kill();
      }, 15000);
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk: string) => {
        this.buffer += chunk;
        let nl: number;
        while ((nl = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, nl);
          this.buffer = this.buffer.slice(nl + 1);
          if (!line.trim()) continue;
          const m = JSON.parse(line) as { id?: number; ok?: boolean; r?: unknown; err?: string; ev?: string };
          if (m.ev === 'ready') {
            ready = true;
            clearTimeout(timer);
            void this.call('hello', { skip: [process.pid, proc.pid] });
            if (this.watching) void this.call('watch', { on: true });
            resolve();
          } else if (m.ev === 'esc2') {
            this.onEscape();
          } else if (m.id !== undefined) {
            const q = this.pending.get(m.id);
            this.pending.delete(m.id);
            if (m.ok) q?.resolve(m.r);
            else q?.reject(new Error(m.err || 'Error del ayudante nativo'));
          }
        }
      });
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (d: string) => (stderr = (stderr + d).slice(-2000)));
      const down = (e: Error) => {
        clearTimeout(timer);
        if (this.proc !== proc) return;
        this.proc = null;
        this.starting = null;
        if (!ready) reject(e);
        for (const q of this.pending.values()) q.reject(e);
        this.pending.clear();
      };
      proc.on('error', down);
      proc.on('exit', (code) => down(new Error(`El ayudante nativo se cerró (código ${code}). ${stderr.slice(-400)}`)));
      proc.stdin.on('error', () => undefined);
    });
    this.starting = p;
    p.catch(() => {
      if (this.starting === p) this.starting = null;
    });
    return p;
  }

  private call<T = unknown>(op: string, args: object = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (!this.proc) return reject(new Error('El ayudante nativo no está en marcha.'));
      const id = this.nextId++;
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.proc.stdin.write(`${JSON.stringify({ id, op, ...args })}\n`);
    });
  }

  private async cmd<T = unknown>(op: string, args: object = {}): Promise<T> {
    await this.start();
    return this.call<T>(op, args);
  }

  async cursorPos() {
    const [x, y] = await this.cmd<[number, number]>('pos');
    return { x, y };
  }
  move(x: number, y: number) { return this.cmd('move', { x: Math.round(x), y: Math.round(y) }); }
  down(button: MouseButton) { return this.cmd('down', { button }); }
  up(button: MouseButton) { return this.cmd('up', { button }); }
  click(o: { x: number; y: number; button: MouseButton; count: number; mods: string[]; restore: boolean; dwell?: number }) {
    return this.cmd('click', { ...o, mods: o.mods.map(keyToken) });
  }
  /** clicks > 0 = arriba o derecha. */
  async wheel(clicks: number, horizontal: boolean) {
    if (clicks) await this.cmd('wheel', { clicks: Math.round(clicks), h: horizontal });
  }
  async keysDown(keys: string[]) { if (keys.length) await this.cmd('keydown', { keys: keys.map(keyToken) }); }
  async keysUp(keys: string[]) { if (keys.length) await this.cmd('keyup', { keys: keys.map(keyToken) }); }
  combo(keys: string[], repeat = 1) { return this.cmd('combo', { keys: keys.map(keyToken), repeat: Math.max(1, Math.min(100, repeat)) }); }
  type(text: string, delay: number) { return this.cmd('type', { text, delay: Math.max(0, Math.round(delay)) }); }
  async releaseAll() { if (this.proc) await this.call('release').catch(() => undefined); }

  shot(r: Rect, outW: number, outH: number, quality = 78) {
    return this.cmd<string>('shot', { ...r, ow: outW, oh: outH, q: quality });
  }
  settle(r: Rect, o: { begin: number; quiet: number; max: number; masks?: Rect[] }) {
    return this.cmd<{ ms: number; changed: boolean }>('settle', { ...r, begin: o.begin, quiet: o.quiet, max: o.max, masks: (o.masks ?? []).map((m) => [m.x, m.y, m.w, m.h]) });
  }

  windows() { return this.cmd<WindowInfo[]>('windows'); }
  focus(h: number) { return this.cmd<boolean>('focus', { h }); }
  async ui(o: { h?: number; text?: boolean; max?: number; timeout?: number } = {}): Promise<UiDump> {
    const r = await this.cmd<{ win: WindowInfo | null; els: RawEl[]; pops?: number[][]; late: boolean; ms: number }>('ui', { h: o.h ?? 0, text: o.text ?? true, max: o.max ?? 160, timeout: o.timeout ?? 1500 });
    return { ...r, late: !!r.late, pops: (r.pops ?? []).map(([x, y, w, h]) => ({ x, y, w, h })), els: r.els.map(([name, role, x, y, w, h, flags, value, pop]) => ({ name, role, x, y, w, h, flags, value: value ?? '', pop: pop ?? 0 })) };
  }
  at(x: number, y: number) { return this.cmd<{ name: string; role: string; password: boolean } | null>('at', { x: Math.round(x), y: Math.round(y) }); }
  focused() { return this.cmd<{ name: string; role: string; password: boolean } | null>('focused'); }
  async apps() { return (await this.cmd<[string, string][]>('apps')).map(([name, id]) => ({ name, id })); }
  launch(kind: 'app' | 'url' | 'browser', target: string) { return this.cmd('launch', { kind, target }); }

  async watchEscape(on: boolean) {
    this.watching = on;
    if (this.proc) await this.call('watch', { on }).catch(() => undefined);
  }

  dispose() {
    const p = this.proc;
    this.proc = null;
    this.starting = null;
    p?.kill();
  }
}
