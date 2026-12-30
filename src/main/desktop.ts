import type { OverlayMsg, Settings, StepIcon, StepState } from '../shared/types';
import type { AppEntry, Intent } from './engine/intents';
import { asUrl, matchApp } from './engine/intents';
import { clickPoint, fieldFor, findByName, similarNames, type UiElement } from './engine/match';
import { appName, formatObservation, tidy, type WindowInfo } from './engine/observe';
import { StepError, describeStep, enterSends, isPassive, isSensitive, parseStep, plain, type Step, type Target } from './engine/steps';
import { splitCombo } from './native/keys';
import type { MouseButton, NativeHelper, Rect, UiDump } from './native/helper';
import { describeDisplays, displayIndexAt, geometry, modelToPhys, physToDip, physToModel, screenRect, screenshot, zoom, type Geometry, type Shot } from './screen-capture';

/** Acción suelta del "computer use" nativo de cada proveedor. Coordenadas en espacio de modelo. */
export type Action =
  | { kind: 'screenshot' }
  | { kind: 'zoom'; region: [number, number, number, number] }
  | { kind: 'click'; x?: number; y?: number; button: MouseButton; count: number; modifiers: string[] }
  | { kind: 'move'; x: number; y: number }
  | { kind: 'drag'; path: { x: number; y: number }[]; modifiers: string[] }
  | { kind: 'mouse_down' }
  | { kind: 'mouse_up' }
  | { kind: 'cursor_position' }
  | { kind: 'scroll'; x?: number; y?: number; direction: 'up' | 'down' | 'left' | 'right'; amount: number; modifiers: string[] }
  | { kind: 'type'; text: string }
  | { kind: 'key'; keys: string[]; repeat: number }
  | { kind: 'hold_key'; keys: string[]; seconds: number }
  | { kind: 'wait'; seconds: number };

export interface ActionResult {
  text?: string;
  image?: Shot;
}

export type See = 'auto' | 'image' | 'text' | 'none';

export interface PlanResult {
  text: string;
  image?: Shot;
  isError: boolean;
}

export class StopError extends Error {
  constructor() {
    super('Detenido por el usuario.');
  }
}

export class DeniedError extends Error {
  constructor() {
    super('El usuario no ha permitido esta acción.');
  }
}

export interface DesktopDeps {
  helper: NativeHelper;
  settings: () => Settings;
  /** Mensaje para la capa del cursor de una pantalla (sin pantalla = todas). */
  overlay: (msg: OverlayMsg, displayId?: number) => void;
  onScreenChange: (fromDisplayId: number, toDisplayId: number) => void;
  confirm: (title: string, detail: string) => Promise<boolean>;
  onStep: (s: { id: number; label: string; icon: StepIcon; state: StepState; ms?: number }) => void;
  /** Zonas de la pantalla que tapa el notch (píxeles físicos). */
  ownRects: () => Rect[];
  /** Deja que un clic atraviese el notch para llegar a lo que hay debajo. */
  passThrough: (on: boolean) => void;
  /** Se llama antes de usar el teclado, para que no acabe escribiendo en el propio notch. */
  beforeKeys: () => Promise<void>;
}

/** Ritmo visual: cuánto tarda el cursor en llegar y cuánto se le espera. */
const PACE = {
  turbo: { fly: 120, wait: 35 },
  normal: { fly: 260, wait: 170 },
  cine: { fly: 520, wait: 520 },
} as const;

const APP_SCHEMES = /^(?:https?|spotify|ms-settings|mailto|whatsapp|discord|steam|tg|zoommtg|msteams|vscode|obsidian|notion):/i;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new StopError());
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new StopError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

const secs = (ms: number) => `${(ms / 1000).toFixed(1).replace('.', ',')} s`;

/** Cola de pasos que puede crecer mientras se ejecuta: el modelo sigue escribiendo y la app ya va haciendo. */
export class Plan {
  readonly lines: string[] = [];
  private closed = false;
  private wake: (() => void) | null = null;

  push(line: string) {
    this.lines.push(line);
    this.wake?.();
  }
  close() {
    this.closed = true;
    this.wake?.();
  }
  /** El paso `i`, en cuanto exista; null si el plan ha terminado. */
  async at(i: number): Promise<string | null> {
    while (i >= this.lines.length) {
      if (this.closed) return null;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
    return this.lines[i];
  }
}

interface Resolved {
  x: number;
  y: number;
  name: string;
  role: string;
  password: boolean;
}

/** Ejecuta en el escritorio real lo que piden los agentes, con el cursor animado, los permisos y las paradas. */
export class Desktop {
  private signal: AbortSignal | undefined;
  private dipCursor: { x: number; y: number } | null = null;
  /** Pantalla en la que trabaja el agente ahora mismo (0 = principal). */
  private screenIndex = 0;
  /** Controles de la última observación: a ellos apuntan los "#número" del modelo. */
  private refs: UiElement[] = [];
  private lastDump: UiDump | null = null;
  /** Algo ha podido cambiar en pantalla desde la última lectura. */
  private dirty = true;
  /** Se acaba de abrir una app o una página: puede seguir cargando. */
  private loading = false;
  /** La app enseña el contenido de sus campos: si uno sale vacío es que lo está. */
  private knowsValues = false;
  private warnings: string[] = [];
  private stepId = 0;
  private busy: Promise<unknown> = Promise.resolve();
  private appsCache: { at: number; list: AppEntry[] } | null = null;
  /** Pasos que han salido bien en esta tarea (para la memoria de recetas). */
  readonly done: string[] = [];

  constructor(private deps: DesktopDeps) {}

  /** Cada tarea empieza en la pantalla principal y sin nada aprendido de la anterior. */
  bind(signal: AbortSignal) {
    this.signal = signal;
    this.screenIndex = 0;
    this.dipCursor = null;
    this.dirty = true;
    this.lastDump = null;
    this.done.length = 0;
  }

  geometry(): Geometry {
    const s = this.deps.settings();
    return geometry(s.captureMaxEdge, s.multiScreen ? this.screenIndex : 0);
  }

  screens(): string[] {
    const all = describeDisplays();
    return this.deps.settings().multiScreen ? all : all.slice(0, 1);
  }

  get activeDisplayId(): number {
    return this.geometry().displayId;
  }

  private ov(msg: OverlayMsg) {
    this.deps.overlay(msg, this.activeDisplayId);
  }

  private check() {
    if (this.signal?.aborted) throw new StopError();
  }

  // ---------------------------------------------------------------- aplicaciones

  /** Apps del menú Inicio. Se leen una vez y se refrescan en segundo plano cada diez minutos. */
  async apps(): Promise<AppEntry[]> {
    const c = this.appsCache;
    if (c) {
      if (Date.now() - c.at > 600_000) {
        c.at = Date.now();
        void this.loadApps().catch(() => undefined);
      }
      return c.list;
    }
    return this.loadApps();
  }

  private async loadApps(): Promise<AppEntry[]> {
    const list = (await this.deps.helper.apps())
      .filter((a) => a.name && !/uninstall|desinstalar|^readme|release notes/i.test(a.name))
      .sort((a, b) => a.name.localeCompare(b.name));
    this.appsCache = { at: Date.now(), list };
    return list;
  }

  /** Abre (o trae al frente) una app y espera a tener su ventana delante. */
  async openApp(app: AppEntry): Promise<string> {
    const key = plain(app.name).replace(/[^a-z0-9]/g, '');
    const belongs = (w: WindowInfo) => {
      const exe = plain(appName(w.exe)).replace(/[^a-z0-9]/g, '');
      return (exe.length > 2 && (key.includes(exe) || exe.includes(key))) || ` ${plain(w.title).replace(/[^a-z0-9]+/g, ' ')} `.includes(` ${plain(app.name)} `);
    };
    const before = await this.deps.helper.windows();
    const open = before.find(belongs);
    if (open) {
      await this.deps.helper.focus(open.h);
      return open.title;
    }
    await this.deps.helper.launch('app', app.id);
    return this.newWindow(before, belongs, 12_000, app.name);
  }

  async openUrl(url: string): Promise<string> {
    if (!APP_SCHEMES.test(url)) throw new StepError(`por seguridad no se puede abrir «${url.slice(0, 60)}»`);
    const before = await this.deps.helper.windows();
    await this.deps.helper.launch('url', url);
    const browser = (w: WindowInfo) => /chrome|edge|firefox|brave|opera|vivaldi|arc|chromium/i.test(w.exe);
    if (!/^https?:/i.test(url)) {
      // spotify:…, ms-settings:… → hay que esperar a la ventana de esa app, no a la que ya estaba delante.
      const scheme = url.slice(0, url.indexOf(':')).toLowerCase();
      const own = scheme === 'ms-settings' ? /systemsettings|applicationframehost/i : scheme === 'mailto' ? /./ : new RegExp(scheme.replace(/^(?:ms)?(tg)$/, 'telegram').replace(/^zoommtg$/, 'zoom').replace(/^msteams$/, 'teams'), 'i');
      return this.newWindow(before, (w) => own.test(w.exe) || own.test(w.title), 12_000, url);
    }
    try {
      return await this.newWindow(before, browser, 7000, url);
    } catch (e) {
      // Sin navegador predeterminado (o bloqueado): se abre directamente uno de los instalados.
      if (!(e instanceof StepError)) throw e;
      await this.deps.helper.launch('browser', url);
      return this.newWindow(before, browser, 8000, url);
    }
  }

  /** Espera a que aparezca una ventana nueva, o a que cambie la que ya había de esa app. */
  private async newWindow(before: WindowInfo[], belongs: (w: WindowInfo) => boolean, max: number, label: string): Promise<string> {
    const known = new Map(before.map((w) => [w.h, w.title]));
    const t0 = Date.now();
    while (Date.now() - t0 < max) {
      await sleep(60, this.signal);
      const now = await this.deps.helper.windows();
      const w = now.find((x) => !known.has(x.h) && belongs(x))
        ?? now.find((x) => known.has(x.h) && belongs(x) && (x.title !== known.get(x.h) || (x.fg && Date.now() - t0 > 700)))
        ?? (Date.now() - t0 > 900 ? now.find((x) => !known.has(x.h)) : undefined);
      if (w) {
        if (!w.fg) await this.deps.helper.focus(w.h);
        return w.title;
      }
    }
    throw new StepError(`«${label.slice(0, 60)}» no ha mostrado ninguna ventana en ${Math.round(max / 1000)} s`);
  }

  /** Ejecuta una orden de la vía rápida. */
  async runIntent(i: Intent): Promise<string> {
    switch (i.kind) {
      case 'app':
        await this.tracked(`Abriendo ${i.app.name}`, 'open', () => this.openApp(i.app));
        return `${i.app.name}, listo.`;
      case 'url':
        await this.tracked(`Abriendo ${i.label}`, 'open', () => this.openUrl(i.url));
        return `Abierto: ${i.label}.`;
      case 'keys':
        await this.tracked(i.done.replace(/\.$/, ''), 'type', () => this.deps.helper.combo(i.keys, i.repeat));
        return i.done;
    }
  }

  // ---------------------------------------------------------------- ver la pantalla

  private rect() {
    return screenRect(this.geometry());
  }

  private settle(begin: number, quiet: number, max: number) {
    const masks = this.deps.settings().hideFromCapture ? [] : this.deps.ownRects();
    return this.deps.helper.settle(this.rect(), { begin, quiet, max, masks });
  }

  private async dump(timeout = 1300): Promise<UiDump> {
    const d = await this.deps.helper.ui({ text: true, max: 170, timeout });
    this.lastDump = d;
    this.dirty = false;
    if (d.win) this.follow(d.win);
    return d;
  }

  /** Si la ventana activa está en otra pantalla, el agente se muda allí con ella. */
  private follow(w: WindowInfo) {
    if (!this.deps.settings().multiScreen) return;
    const i = displayIndexAt(w.x + w.w / 2, w.y + w.ht / 2);
    if (i === this.screenIndex) return;
    const from = this.activeDisplayId;
    this.screenIndex = i;
    this.dipCursor = null;
    if (this.activeDisplayId !== from) this.deps.onScreenChange(from, this.activeDisplayId);
  }

  /** Lo que ve el modelo después de actuar: los controles en texto y, si hacen falta, una captura. */
  async observe(see: See = 'auto', long = false): Promise<{ text: string; image?: Shot }> {
    this.check();
    if (see === 'none') return { text: '' };
    const [d, wins] = await Promise.all([this.dump(), this.deps.helper.windows()]);
    const { controls, texts } = tidy(d.els);
    this.refs = controls;
    const g = this.geometry();
    const text = formatObservation({
      win: d.win,
      others: wins.filter((w) => w.h !== d.win?.h),
      controls,
      texts,
      screen: g.index + 1,
      screens: this.screens().length,
      maxControls: long ? 170 : 95,
      maxTexts: long ? 400 : 28,
      toModel: (x, y) => physToModel(g, x, y),
    });
    const blind = controls.length < 4;
    const image = see === 'image' || (see === 'auto' && blind) ? await screenshot(this.deps.helper, g) : undefined;
    return { text: d.late ? `${text}\n(La app va lenta: puede faltar algún control.)` : text, image };
  }

  async screenshot(): Promise<Shot> {
    this.check();
    return screenshot(this.deps.helper, this.geometry());
  }

  /** Devuelve el teclado a la app de la persona si lo tenía el notch. */
  async giveFocusBack() {
    const w = await this.deps.helper.windows();
    if (w.length && !w.some((x) => x.fg)) {
      const top = w.find((x) => !x.min);
      if (top) await this.deps.helper.focus(top.h).catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------- pasos

  private async tracked<T>(label: string, icon: StepIcon, work: () => Promise<T>): Promise<T> {
    const id = ++this.stepId;
    const t0 = Date.now();
    this.deps.onStep({ id, label, icon, state: 'run' });
    try {
      const r = await work();
      this.deps.onStep({ id, label, icon, state: 'ok', ms: Date.now() - t0 });
      return r;
    } catch (e) {
      this.deps.onStep({ id, label, icon, state: 'fail', ms: Date.now() - t0 });
      throw e;
    }
  }

  private async fly(p: { x: number; y: number }) {
    const pace = PACE[this.deps.settings().speed];
    const dip = physToDip(this.geometry(), p.x, p.y);
    const dist = this.dipCursor ? Math.hypot(dip.x - this.dipCursor.x, dip.y - this.dipCursor.y) : 600;
    const k = Math.min(1, 0.45 + dist / 900);
    this.ov({ type: 'move', x: dip.x, y: dip.y, durationMs: Math.round(pace.fly * k) });
    this.dipCursor = dip;
    await sleep(pace.wait * k, this.signal);
  }

  private async press(p: { x: number; y: number }, button: MouseButton, count: number, mods: string[]) {
    await this.fly(p);
    this.check();
    this.ov({ type: 'click', button, count });
    const under = this.deps.ownRects().some((r) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h);
    if (under) this.deps.passThrough(true);
    try {
      await this.deps.helper.click({ ...p, button, count, mods, restore: this.deps.settings().returnCursor });
    } finally {
      if (under) this.deps.passThrough(false);
    }
    this.dirty = true;
  }

  /** Encuentra el destino. Por nombre, espera a que aparezca: el modelo no necesita calcular tiempos. */
  private async resolve(t: Target, prefer?: 'edit'): Promise<Resolved> {
    const of = (e: UiElement): Resolved => {
      const p = clickPoint(e, this.lastDump?.pops ?? []);
      if (!p) throw new StepError(`«${e.name || 'ese control'}» está tapado por un aviso o menú abierto: ciérralo antes`);
      return { ...p, name: e.name, role: e.role, password: e.flags.includes('p') };
    };
    if (t.by === 'xy') {
      const p = modelToPhys(this.geometry(), t.x, t.y);
      const under = this.deps.settings().confirmMode === 'smart' ? await this.deps.helper.at(p.x, p.y).catch(() => null) : null;
      return { ...p, name: under?.name ?? '', role: under?.role ?? '', password: under?.password ?? false };
    }
    if (t.by === 'ref') {
      const e = this.refs[t.n - 1];
      if (!e) throw new StepError(`no hay ningún #${t.n} en la última lista`);
      if (!this.dirty) return of(e);
      // La pantalla ha cambiado desde la lista: comprobar que sigue ahí antes de pulsar a ciegas.
      const d = await this.dump();
      const same = d.els.filter((x) => x.name === e.name && x.role === e.role);
      const near = same.sort((a, b) => Math.hypot(a.x - e.x, a.y - e.y) - Math.hypot(b.x - e.x, b.y - e.y))[0];
      if (near) return of(near);
      if (!e.name) return of(e);
      throw new StepError(`#${t.n} «${e.name.slice(0, 50)}» ya no está en pantalla`);
    }
    const t0 = Date.now();
    const limit = this.dirty ? 6000 : 1200;
    let d = this.dirty || !this.lastDump ? await this.dump() : this.lastDump;
    // Si la ventana ya ha cargado y lleva un rato sin cambiar, lo que falta no va a aparecer solo.
    const still = this.loading ? 3500 : 1300;
    const sign = (x: UiDump) => `${x.win?.title}|${x.els.length}|${x.els.map((e) => e.name).join()}`;
    let last = sign(d);
    let since = Date.now();
    for (;;) {
      this.check();
      const hits = findByName(d.els, t.text, prefer, t.nth);
      if (hits.length >= t.nth) {
        const hit = hits[t.nth - 1];
        // Piden escribir y lo que casa es la etiqueta: el sitio donde pulsar es su campo.
        return of((prefer === 'edit' && hit.role === 'text' && fieldFor(hit, d.els)) || hit);
      }
      const now = sign(d);
      if (now !== last) {
        last = now;
        since = Date.now();
      }
      if (Date.now() - t0 > limit || (d.els.length > 5 && Date.now() - since > still)) {
        if (hits.length) throw new StepError(`solo hay ${hits.length} «${t.text}»`);
        const like = similarNames(d.els, t.text);
        throw new StepError(`no encuentro «${t.text}» en "${d.win?.title.slice(0, 50) ?? 'la pantalla'}"${like.length ? `. Parecidos: ${like.map((n) => `"${n}"`).join(', ')}` : ''}`);
      }
      await sleep(Date.now() - t0 < 1500 ? 90 : 220, this.signal);
      d = await this.dump();
    }
  }

  /** Freno propio de la app: antes de pagar, borrar, enviar o publicar, pregunta. No depende del modelo. */
  private async guard(name: string, verb = 'Pulsar') {
    if (this.deps.settings().confirmMode !== 'smart' || !isSensitive(name)) return;
    if (!(await this.deps.confirm(`${verb} «${name.trim().slice(0, 60)}»`, ''))) throw new DeniedError();
    this.check();
    await this.giveFocusBack();
  }

  /** Enter en un chat envía el mensaje: mismo permiso que el botón «Enviar». */
  private async guardEnter(text: string, field?: string) {
    if (this.deps.settings().confirmMode !== 'smart') return;
    const win = this.lastDump?.win ?? (await this.dump()).win;
    if (!win) return;
    const name = field ?? (await this.deps.helper.focused().catch(() => null))?.name ?? '';
    if (!enterSends(win.title, win.exe, name)) return;
    if (!(await this.deps.confirm(`Enviar el mensaje en ${win.title.slice(0, 40)}`, text.trim()))) throw new DeniedError();
    this.check();
    await this.giveFocusBack();
  }

  private async write(text: string) {
    const s = this.deps.settings();
    await this.deps.beforeKeys();
    if (s.showKeyboard) this.ov({ type: 'keyboard', visible: true });
    this.ov({ type: 'type', text });
    await this.deps.helper.type(text, s.speed === 'cine' ? 14 : 0);
    this.dirty = true;
  }

  private async combo(keys: string[], repeat: number) {
    await this.deps.beforeKeys();
    if (this.deps.settings().showKeyboard) this.ov({ type: 'keyboard', visible: true });
    this.ov({ type: 'keys', keys });
    await this.deps.helper.combo(keys, repeat);
    this.dirty = true;
  }

  /** Escribir sin que el campo tenga el foco es peligroso: las teclas irían a parar a otra cosa. */
  private async awaitFocus(r: Resolved) {
    for (let i = 0; i < 10; i++) {
      await sleep(i ? 60 : 25, this.signal);
      const f = await this.deps.helper.focused().catch(() => null);
      if (f?.password) this.noPassword(f);
      // Hay apps que no dicen qué tiene el foco; ahí no se puede saber más.
      if (!f || !/^(?:document|button|link|tab|item|row|menu|check|radio|slider|text)$/.test(f.role)) return;
      if (f.role === r.role && f.name === r.name) return;
      if (i !== 2 && i !== 6) continue;
      // Puede haber salido un aviso justo encima mientras pulsábamos: se mira otra vez y se busca un hueco.
      const d = await this.dump();
      const e = d.els.filter((x) => x.name === r.name && x.role === r.role).sort((a, b) => Math.hypot(a.x - r.x, a.y - r.y) - Math.hypot(b.x - r.x, b.y - r.y))[0];
      const p = e && clickPoint(e, d.pops);
      if (e && !p && !e.pop) await this.deps.helper.combo(['escape'], 1); // tapado del todo: se cierra el aviso
      Object.assign(r, p ?? {});
      await this.press(r, 'left', 1, []);
    }
    throw new StepError(`he pulsado «${r.name || 'el campo'}» pero no coge el foco (puede taparlo otra ventana o un aviso); no he escrito nada`);
  }

  /** Comprueba que lo escrito ha entrado, para no dar por hecho algo que no ha pasado. */
  private async verify(r: Resolved) {
    await sleep(40, this.signal);
    const d = await this.dump();
    const now = d.els.find((e) => e.role === 'edit' && r.x >= e.x && r.x < e.x + e.w && r.y >= e.y && r.y < e.y + e.h);
    if (now && !now.value && this.knowsValues) this.warnings.push(`«${r.name || 'el campo'}» sigue vacío después de escribir`);
    if (now?.value) this.knowsValues = true;
  }

  private noPassword(r: { password: boolean } | null | undefined) {
    if (r?.password) throw new StepError('es un campo de contraseña: pide al usuario que la escriba él');
  }

  private async exec(s: Step): Promise<void> {
    try {
      await this.act(s);
    } finally {
      this.loading = s.op === 'open' || (this.loading && s.op === 'wait');
    }
  }

  private async act(s: Step): Promise<void> {
    const h = this.deps.helper;
    switch (s.op) {
      case 'open': {
        const url = asUrl(s.what) ?? (APP_SCHEMES.test(s.what) ? s.what : null);
        if (url) await this.openUrl(url);
        else {
          const apps = await this.apps();
          const app = matchApp(s.what, apps);
          if (!app) {
            const like = similarNames(apps.map((a) => ({ name: a.name, role: 'button', x: 0, y: 0, w: 0, h: 0, flags: '', value: '' })), s.what);
            throw new StepError(`no hay ninguna app llamada «${s.what}»${like.length ? `. Parecidas: ${like.join(', ')}` : '. Prueba su página web'}`);
          }
          await this.openApp(app);
        }
        this.dirty = true;
        await this.settle(60, 90, 2500);
        return;
      }
      case 'window': {
        const want = plain(s.title);
        const ws = await h.windows();
        const w = ws.find((x) => plain(x.title) === want) ?? ws.find((x) => plain(x.title).includes(want)) ?? ws.find((x) => plain(appName(x.exe)).includes(want) || want.includes(plain(appName(x.exe))));
        if (!w) throw new StepError(`no hay ninguna ventana «${s.title}» abierta`);
        await h.focus(w.h);
        this.dirty = true;
        await this.settle(50, 60, 500);
        return;
      }
      case 'click': {
        const r = await this.resolve(s.target);
        await this.guard(r.name);
        await this.press(r, s.button, s.count, s.mods);
        await this.settle(70, 60, 700);
        return;
      }
      case 'hover': {
        const r = await this.resolve(s.target);
        await this.fly(r);
        await h.move(r.x, r.y);
        this.dirty = true;
        await this.settle(90, 60, 500);
        return;
      }
      case 'drag': {
        const a = await this.resolve(s.from);
        const b = await this.resolve(s.to);
        await this.dragPath([a, b], []);
        return;
      }
      case 'fill': {
        const r = await this.resolve(s.target, 'edit');
        this.noPassword(r);
        if (s.text.endsWith('\n')) await this.guardEnter(s.text, r.name);
        await this.press(r, 'left', 1, []);
        await this.awaitFocus(r);
        await h.combo(['ctrl', 'a'], 1);
        if (!s.text.trim()) await h.combo(['delete'], 1);
        else await this.write(s.text);
        if (s.text.endsWith('\n')) await this.settle(80, 70, 900);
        else if (s.text.trim() && r.role === 'edit') await this.verify(r);
        return;
      }
      case 'type':
        this.noPassword(await h.focused().catch(() => null));
        if (s.text.includes('\n')) await this.guardEnter(s.text);
        await this.write(s.text);
        if (s.text.endsWith('\n')) await this.settle(80, 70, 900);
        return;
      case 'key': {
        if (s.keys.length === 1 && /^(enter|return|intro|space|espacio)$/i.test(s.keys[0]) && this.deps.settings().confirmMode === 'smart') {
          const f = await h.focused().catch(() => null);
          if (f && f.role !== 'edit') await this.guard(f.name);
          else if (/^(enter|return|intro)$/i.test(s.keys[0])) await this.guardEnter('', f?.name);
        }
        await this.combo(s.keys, s.repeat);
        await this.settle(60, 60, 700);
        return;
      }
      case 'scroll': {
        const horizontal = s.dir === 'left' || s.dir === 'right';
        const sign = s.dir === 'up' || s.dir === 'right' ? 1 : -1;
        let p: { x: number; y: number };
        if (s.target) p = await this.resolve(s.target);
        else {
          const w = this.lastDump?.win ?? (await this.dump()).win;
          p = w ? { x: Math.round(w.x + w.w / 2), y: Math.round(w.y + w.ht * 0.55) } : { x: this.rect().x + this.rect().w / 2, y: this.rect().y + this.rect().h / 2 };
        }
        await this.wheelAt(p, sign * s.amount, horizontal, s.dir, []);
        await this.settle(60, 60, 600);
        return;
      }
      case 'wait':
        if (s.name) await this.resolve({ by: 'name', text: s.name, nth: 1 });
        else await this.pause(s.seconds ?? 1);
        this.dirty = true;
        return;
      case 'screen': {
        const total = this.screens().length;
        if (s.n > total) throw new StepError(total > 1 ? `solo hay ${total} pantallas` : 'solo hay una pantalla disponible');
        const from = this.activeDisplayId;
        this.screenIndex = s.n - 1;
        this.dipCursor = null;
        if (this.activeDisplayId !== from) this.deps.onScreenChange(from, this.activeDisplayId);
        return;
      }
      case 'look':
      case 'read':
        return; // se resuelven en la observación final
    }
  }

  /**
   * "Espera 2 segundos" casi siempre quiere decir "hasta que cargue": se sigue en cuanto la pantalla deja de
   * moverse. Las esperas largas sí se respetan enteras.
   */
  private async pause(seconds: number) {
    if (seconds > 4) await sleep(Math.min(300, seconds) * 1000, this.signal);
    else await this.settle(Math.min(450, seconds * 1000), 220, seconds * 1000);
  }

  private async wheelAt(p: { x: number; y: number }, clicks: number, horizontal: boolean, dir: 'up' | 'down' | 'left' | 'right', mods: string[]) {
    const h = this.deps.helper;
    const old = this.deps.settings().returnCursor ? await h.cursorPos() : null;
    await this.fly(p);
    await h.move(p.x, p.y);
    this.ov({ type: 'scroll', direction: dir });
    await h.keysDown(mods);
    try {
      await h.wheel(clicks, horizontal);
    } finally {
      await h.keysUp(mods);
    }
    if (old) await h.move(old.x, old.y);
    this.dirty = true;
  }

  private async dragPath(pts: { x: number; y: number }[], mods: string[]) {
    const h = this.deps.helper;
    if (pts.length < 2) throw new StepError('el arrastre necesita dos puntos');
    await this.fly(pts[0]);
    await h.move(pts[0].x, pts[0].y);
    await h.keysDown(mods);
    await h.down('left');
    this.ov({ type: 'drag', active: true });
    try {
      const g = this.geometry();
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const steps = Math.max(5, Math.min(24, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / 45)));
        for (let k = 1; k <= steps; k++) {
          const x = a.x + ((b.x - a.x) * k) / steps;
          const y = a.y + ((b.y - a.y) * k) / steps;
          const dip = physToDip(g, x, y);
          this.ov({ type: 'move', x: dip.x, y: dip.y, durationMs: 12 });
          this.dipCursor = dip;
          await h.move(x, y);
          await sleep(10, this.signal);
        }
      }
    } finally {
      await h.up('left');
      await h.keysUp(mods);
      this.ov({ type: 'drag', active: false });
    }
    this.dirty = true;
    await this.settle(60, 60, 700);
  }

  /** Permiso para el plan entero (modos "antes de escribir" y "antes de cada acción"). */
  private async approve(lines: string[]) {
    const mode = this.deps.settings().confirmMode;
    if (mode !== 'keyboard' && mode !== 'always') return;
    const steps = lines.map((l) => {
      try {
        return parseStep(l);
      } catch {
        return null;
      }
    });
    const needs = steps.filter((s): s is Step => !!s && (mode === 'always' ? !isPassive(s) : s.op === 'type' || s.op === 'fill' || s.op === 'key'));
    if (!needs.length) return;
    const list = steps.filter((s): s is Step => !!s).map((s) => `• ${describeStep(s).label}`).join('\n');
    if (!(await this.deps.confirm(needs.length === 1 ? 'Hacer esto' : `Hacer estos ${lines.length} pasos`, list))) throw new DeniedError();
    await this.giveFocusBack();
  }

  /** Se puede ir ejecutando el plan antes de tenerlo completo (si no hay que enseñártelo primero). */
  get eager() {
    const m = this.deps.settings().confirmMode;
    return m === 'smart' || m === 'never';
  }

  /** Los planes esperan a que acabe algo que ya está en marcha (p. ej. la app que se abre por adelantado). */
  after(work: Promise<unknown>) {
    this.busy = Promise.all([this.busy, work.catch(() => undefined)]);
  }

  /** Ejecuta un plan y devuelve qué ha pasado y cómo ha quedado la pantalla. */
  run(plan: Plan, see: () => See): Promise<PlanResult> {
    const work = this.busy.then(() => this.runNow(plan, see));
    this.busy = work.catch(() => undefined);
    return work;
  }

  private async runNow(plan: Plan, see: () => See): Promise<PlanResult> {
    const t0 = Date.now();
    let failure = '';
    let i = 0;
    let look = false;
    let long = false;
    this.warnings = [];
    this.knowsValues = false;
    for (; ; i++) {
      const line = await plan.at(i);
      if (line === null) break;
      this.check();
      let step: Step;
      try {
        if (!this.eager && i === 0) {
          while ((await plan.at(plan.lines.length)) !== null); // plan completo antes de pedir permiso
          await this.approve(plan.lines);
        }
        step = parseStep(line);
        if (step.op === 'open' && i > 0 && line.trim() === plan.lines[i - 1].trim()) continue; // repetido sin querer
        if (step.op === 'look') look = true;
        if (step.op === 'read') long = true;
        const d = describeStep(step, step.op === 'click' && step.target.by === 'ref' ? this.refs[step.target.n - 1]?.name : undefined);
        const s = step;
        await this.tracked(d.label, d.icon as StepIcon, () => this.exec(s));
        this.done.push(line);
      } catch (e) {
        if (e instanceof StopError) throw e;
        failure = e instanceof DeniedError ? 'el usuario ha dicho que NO a este paso; no lo repitas, pregúntale qué prefiere' : (e as Error).message;
        break;
      }
    }
    const total = plan.lines.length;
    // Tras el último paso se deja que la pantalla termine de cambiar: lo justo, no un tiempo fijo.
    if (i > 0) await this.settle(this.dirty ? 90 : 10, 110, 1500);
    this.check();
    const want = see();
    const o = await this.observe(failure && want !== 'none' ? (this.refs.length < 4 ? 'image' : want === 'auto' ? 'auto' : want) : look ? 'image' : want, long);
    const head = failure
      ? `✗ Falló el paso ${i + 1} de ${total} (${plan.lines[i].slice(0, 80)}): ${failure}.${i ? ` Los ${i} anteriores sí se hicieron.` : ''}`
      : total ? `✓ ${total} ${total === 1 ? 'paso' : 'pasos'} en ${secs(Date.now() - t0)}` : '';
    const warn = this.warnings.length ? `⚠ Ojo: ${this.warnings.join('; ')}.` : '';
    return { text: [head, warn, o.text].filter(Boolean).join('\n'), image: o.image, isError: !!failure };
  }

  // ---------------------------------------------------------------- "computer use" nativo de las API

  async perform(a: Action): Promise<ActionResult> {
    this.check();
    const h = this.deps.helper;
    const g = this.geometry();
    const at = (x: number, y: number) => modelToPhys(g, x, y);
    const mode = this.deps.settings().confirmMode;
    const passive = a.kind === 'screenshot' || a.kind === 'zoom' || a.kind === 'wait' || a.kind === 'cursor_position';
    const d = describeAction(a);
    if ((mode === 'always' && !passive) || (mode === 'keyboard' && (a.kind === 'type' || a.kind === 'key' || a.kind === 'hold_key'))) {
      if (!(await this.deps.confirm(d.label, a.kind === 'type' ? a.text : ''))) throw new DeniedError();
      await this.giveFocusBack();
      this.check();
    }
    return this.tracked(d.label, d.icon, async () => {
      switch (a.kind) {
        case 'screenshot':
          await this.settle(20, 70, 900);
          return { image: await screenshot(h, g) };
        case 'zoom':
          return { image: await zoom(h, g, a.region) };
        case 'cursor_position': {
          const p = await h.cursorPos();
          const m = physToModel(g, p.x, p.y);
          return { text: `X=${m.x}, Y=${m.y}` };
        }
        case 'wait':
          await this.pause(Math.max(0, a.seconds));
          break;
        case 'move': {
          const p = at(a.x, a.y);
          await this.fly(p);
          await h.move(p.x, p.y);
          break;
        }
        case 'click': {
          const p = a.x !== undefined && a.y !== undefined ? at(a.x, a.y) : await h.cursorPos();
          if (mode === 'smart') await this.guard((await h.at(p.x, p.y).catch(() => null))?.name ?? '');
          await this.press(p, a.button, a.count, a.modifiers);
          await this.settle(60, 60, 600);
          break;
        }
        case 'drag':
          await this.dragPath(a.path.map((p) => at(p.x, p.y)), a.modifiers);
          break;
        case 'mouse_down':
          await h.down('left');
          break;
        case 'mouse_up':
          await h.up('left');
          this.dirty = true;
          break;
        case 'scroll': {
          const horizontal = a.direction === 'left' || a.direction === 'right';
          const sign = a.direction === 'up' || a.direction === 'right' ? 1 : -1;
          const p = a.x !== undefined && a.y !== undefined ? at(a.x, a.y) : await h.cursorPos();
          await this.wheelAt(p, sign * Math.max(1, Math.min(50, Math.round(a.amount))), horizontal, a.direction, a.modifiers);
          await this.settle(60, 60, 500);
          break;
        }
        case 'type':
          this.noPassword(await h.focused().catch(() => null));
          await this.write(a.text);
          break;
        case 'key':
          await this.combo(a.keys, a.repeat);
          await this.settle(50, 60, 500);
          break;
        case 'hold_key':
          await h.keysDown(a.keys);
          try {
            await sleep(Math.min(300, Math.max(0, a.seconds)) * 1000, this.signal);
          } finally {
            await h.keysUp(a.keys);
          }
          break;
      }
      return { text: 'OK' };
    });
  }

  /** Suelta teclas y botones por si una parada pilló algo pulsado. */
  async releaseAll() {
    await this.deps.helper.releaseAll();
  }
}

function describeAction(a: Action): { label: string; icon: StepIcon } {
  switch (a.kind) {
    case 'screenshot': return { label: 'Mirando la pantalla', icon: 'look' };
    case 'zoom': return { label: 'Acercándose para ver mejor', icon: 'look' };
    case 'cursor_position': return { label: 'Comprobando el ratón', icon: 'look' };
    case 'click': return { label: a.count === 2 ? 'Doble clic' : a.button === 'right' ? 'Clic derecho' : 'Pulsando', icon: 'click' };
    case 'move': return { label: 'Moviendo el cursor', icon: 'click' };
    case 'drag': return { label: 'Arrastrando', icon: 'click' };
    case 'mouse_down':
    case 'mouse_up': return { label: 'Usando el ratón', icon: 'click' };
    case 'scroll': return { label: 'Desplazando la página', icon: 'scroll' };
    case 'type': return { label: `Escribiendo «${a.text.length > 42 ? `${a.text.slice(0, 41)}…` : a.text}»`, icon: 'type' };
    case 'key':
    case 'hold_key': return { label: `Tecla ${a.keys.join(' + ')}`, icon: 'type' };
    case 'wait': return { label: `Esperando ${a.seconds} s`, icon: 'wait' };
  }
}

/** "ctrl+shift" -> ["ctrl","shift"]; acepta cadena vacía/undefined. */
export function parseModifiers(text: unknown): string[] {
  if (typeof text !== 'string' || !text.trim()) return [];
  return splitCombo(text);
}
