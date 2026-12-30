import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import crossSpawn from 'cross-spawn';
import { app } from 'electron';
import type { AgentEvent, ClaudeModel, UsageInfo } from '../../shared/types';
import { Plan, StopError, type Desktop, type PlanResult } from '../desktop';
import { PartialSteps } from '../engine/partial';
import { PC_TOOL, parsePcArgs } from './tool';
import { killTree } from './process';

// Sesión de Claude Code que se queda abierta entre tareas. Frente a lanzar "claude -p" cada vez:
//  - no hay arranque: la primera orden sale en cuanto pulsas Enter;
//  - las instrucciones son las de esta app (≈2 mil tokens) y no las de programar (≈27 mil);
//  - la herramienta vive dentro de este proceso, sin servidores intermedios;
//  - los pasos se ejecutan mientras el modelo todavía los está escribiendo.

/** Falta iniciar sesión en Claude Code: la vista ofrece hacerlo con un botón. */
export class ClaudeLoginError extends Error {
  constructor() {
    super('Tu sesión de Claude ha caducado o no está iniciada.');
  }
}

/** Claude Code no está instalado (o no se encuentra). */
export class ClaudeMissingError extends Error {
  constructor(cmd: string) {
    super(`No encuentro Claude Code («${cmd}»).`);
  }
}

export interface SessionConfig {
  command: string;
  model: string;
  effort: string;
  system: string;
}

interface Turn {
  resolve: (text: string) => void;
  reject: (e: Error) => void;
  emit: (e: AgentEvent) => void;
  onCall: () => void;
  text: string;
  spoke: boolean;
  /** Cuántos "result" de turnos anteriores quedan por llegar: no son de este. */
  stale: number;
}

interface LivePlan {
  id: string;
  plan: Plan;
  partial: PartialSteps;
  see: PlanSee;
  pushed: number;
  result: Promise<PlanResult> | null;
}
type PlanSee = { value: ReturnType<typeof parsePcArgs>['see'] };

type Json = Record<string, unknown>;

/** Dónde suele estar Claude Code en Windows cuando no está en el PATH de las apps de escritorio. */
export function findClaude(configured: string): string {
  const c = configured.trim() || 'claude';
  if (c !== 'claude' || process.platform !== 'win32') return c;
  const home = app.getPath('home');
  const dirs = (process.env.PATH ?? '').split(path.delimiter);
  const inPath = dirs.some((d) => d && ['claude.exe', 'claude.cmd'].some((f) => fs.existsSync(path.join(d, f))));
  if (inPath) return c;
  const guesses = [
    path.join(home, '.local', 'bin', 'claude.exe'),
    path.join(process.env.APPDATA ?? '', 'npm', 'claude.cmd'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Links', 'claude.exe'),
  ];
  return guesses.find((g) => fs.existsSync(g)) ?? c;
}

/** Entorno del CLI: sin claves de API, para que use la suscripción y no una cuenta de pago por uso. */
export function claudeEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return env;
}

const isLogin = (s: string) => /oauth|not logged in|\/login|authenticat|invalid api key|401/i.test(s);

export class ClaudeSession {
  private child: ChildProcess;
  private buf = '';
  private stderr = '';
  private turn: Turn | null = null;
  private live: LivePlan[] = [];
  private closed = false;
  private initDone!: { resolve: () => void; reject: (e: Error) => void };
  private pendingResults = 0;
  private controls = new Map<string, (r: Json) => void>();
  private systemFile: string;
  /** Tokens de contexto del último turno: cuando crece mucho conviene empezar de cero. */
  contextTokens = 0;
  lastUsed = Date.now();
  models: ClaudeModel[] = [];
  plan = '';
  readonly ready: Promise<void>;

  /** Opciones que versiones antiguas del CLI no conocen; se quitan solas si las rechaza. */
  private static unsupported = new Set<string>();

  constructor(readonly config: SessionConfig, private desktop: Desktop | null, private onUsage: (u: UsageInfo) => void = () => undefined) {
    const dir = path.join(app.getPath('userData'), 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    this.systemFile = path.join(dir, `${crypto.randomUUID()}.md`);
    fs.writeFileSync(this.systemFile, config.system, 'utf8');
    const mcp = path.join(dir, 'mcp.json');
    fs.writeFileSync(mcp, JSON.stringify({ mcpServers: desktop ? { pc: { type: 'sdk', name: 'pc' } } : {} }), 'utf8');
    const optional: [string, string[]][] = [
      ['--include-partial-messages', ['--include-partial-messages']],
      ['--tools', ['--tools=']],
      ['--setting-sources', ['--setting-sources=']],
      ['--disable-slash-commands', ['--disable-slash-commands']],
      ['--no-session-persistence', ['--no-session-persistence']],
      ['--no-chrome', ['--no-chrome']],
      ['--effort', config.effort ? [`--effort=${config.effort}`] : []],
    ];
    const args = [
      '-p', '--input-format=stream-json', '--output-format=stream-json', '--verbose',
      '--strict-mcp-config', `--mcp-config=${mcp}`, '--allowedTools=mcp__pc',
      `--system-prompt-file=${this.systemFile}`,
      ...optional.filter(([k]) => !ClaudeSession.unsupported.has(k)).flatMap(([, a]) => a),
      ...(config.model ? [`--model=${config.model}`] : []),
    ];
    this.child = crossSpawn(config.command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: claudeEnv(), cwd: dir });
    this.ready = new Promise<void>((resolve, reject) => (this.initDone = { resolve, reject }));
    this.ready.catch(() => undefined);
    this.child.stdout!.setEncoding('utf8');
    this.child.stdout!.on('data', (c: string) => this.onData(c));
    this.child.stderr!.setEncoding('utf8');
    this.child.stderr!.on('data', (d: string) => (this.stderr = (this.stderr + d).slice(-3000)));
    this.child.stdin!.on('error', () => undefined);
    this.child.on('error', (e: NodeJS.ErrnoException) => this.down(e.code === 'ENOENT' ? new ClaudeMissingError(config.command) : e));
    this.child.on('close', (code) => this.down(this.exitError(code)));
    void this.control({ subtype: 'initialize', hooks: {}, sdkMcpServers: desktop ? ['pc'] : [] }).then((r) => {
      this.models = parseModels(r.models);
      const acc = r.account as { subscriptionType?: string } | undefined;
      this.plan = acc?.subscriptionType ?? '';
      this.initDone.resolve();
    });
  }

  get alive() {
    return !this.closed;
  }

  get idle() {
    return !this.turn;
  }

  /** Ya ha contestado, pero el CLI sigue con tareas suyas (resúmenes…) y retrasaría la siguiente orden. */
  get cooling() {
    return !this.turn && this.pendingResults > 0;
  }

  private exitError(code: number | null): Error {
    const err = this.stderr.trim();
    const opt = /unknown option '?(--[a-z-]+)/i.exec(err);
    if (opt) {
      ClaudeSession.unsupported.add(opt[1]);
      return new RetryError();
    }
    // En Windows, un .cmd inexistente no da ENOENT sino este mensaje de cmd.exe.
    if (/not recognized|no se reconoce|cannot find the path/i.test(err)) return new ClaudeMissingError(this.config.command);
    if (isLogin(err)) return new ClaudeLoginError();
    return new Error(`Claude Code se ha cerrado (código ${code}). ${err.slice(-500)}`);
  }

  private down(e: Error) {
    if (this.closed) return;
    this.closed = true;
    fs.rmSync(this.systemFile, { force: true });
    this.initDone.reject(e);
    this.endPlans();
    const t = this.turn;
    this.turn = null;
    t?.reject(e);
  }

  private send(o: Json) {
    if (!this.closed) this.child.stdin!.write(`${JSON.stringify(o)}\n`);
  }

  private control(request: Json): Promise<Json> {
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      this.controls.set(id, resolve);
      this.send({ type: 'control_request', request_id: id, request });
    });
  }

  private onData(chunk: string) {
    this.buf += chunk;
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line.startsWith('{')) continue;
      let o: Json;
      try {
        o = JSON.parse(line) as Json;
      } catch {
        continue;
      }
      this.onMessage(o);
    }
  }

  private onMessage(o: Json) {
    switch (o.type) {
      case 'control_response': {
        const r = o.response as { request_id: string; response?: Json };
        this.controls.get(r.request_id)?.(r.response ?? {});
        this.controls.delete(r.request_id);
        return;
      }
      case 'control_request':
        void this.onControlRequest(o as { request_id: string; request: Json });
        return;
      case 'stream_event':
        if (!o.parent_tool_use_id) this.onStream(o.event as Json);
        return;
      case 'assistant':
        this.onAssistant(o);
        return;
      case 'rate_limit_event':
        this.onUsage(parseUsage(o.rate_limit_info as Json));
        return;
      case 'result':
        this.onResult(o);
        return;
    }
  }

  // ---------- el modelo escribe ----------

  private onStream(e: Json) {
    const t = this.turn;
    if (!t || t.stale > 0) return;
    if (e.type === 'message_start') {
      const u = (e.message as { usage?: Record<string, number> }).usage ?? {};
      this.contextTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      t.onCall();
      t.text = '';
    } else if (e.type === 'content_block_start') {
      const b = e.content_block as { type: string; id: string; name?: string };
      if (b.type === 'tool_use' && b.name === 'mcp__pc__pc') this.live.push({ id: b.id, plan: new Plan(), partial: new PartialSteps(), see: { value: 'auto' }, pushed: 0, result: null });
      if (b.type === 'thinking') t.emit({ type: 'thinking', text: '' });
    } else if (e.type === 'content_block_delta') {
      const d = e.delta as { type: string; text?: string; thinking?: string; partial_json?: string };
      if (d.type === 'text_delta' && d.text) {
        t.text += d.text;
        t.spoke = true;
        t.emit({ type: 'text', text: d.text });
      } else if (d.type === 'thinking_delta' && d.thinking) {
        t.emit({ type: 'thinking', text: d.thinking });
      } else if (d.type === 'input_json_delta' && d.partial_json) {
        this.feed(this.live[this.live.length - 1], d.partial_json);
      }
    } else if (e.type === 'message_delta') {
      const stop = (e.delta as { stop_reason?: string }).stop_reason;
      // No se espera al "result": según la versión, el CLI tarda un par de segundos más en mandarlo.
      if (stop && stop !== 'tool_use' && stop !== 'pause_turn') {
        if (stop === 'refusal') this.finish(new Error('Claude ha preferido no continuar con esta petición.'));
        else this.finish(null, t.text);
      }
    }
  }

  /** Empieza a ejecutar los pasos completos aunque el plan siga escribiéndose. */
  private feed(lp: LivePlan | undefined, chunk: string) {
    if (!lp || !this.desktop) return;
    const steps = lp.partial.push(chunk);
    if (!this.desktop.eager || !steps.length) return;
    for (const s of steps) lp.plan.push(s);
    lp.pushed += steps.length;
    lp.result ??= this.desktop.run(lp.plan, () => lp.see.value);
    lp.result.catch(() => undefined);
  }

  /** Mensaje completo: sirve de respaldo si el CLI no manda los trozos. */
  private onAssistant(o: Json) {
    const t = this.turn;
    if (!t || t.stale > 0 || o.parent_tool_use_id) return;
    if (o.error === 'authentication_failed') return this.finish(new ClaudeLoginError());
    if (!ClaudeSession.unsupported.has('--include-partial-messages')) return;
    for (const b of ((o.message as { content?: Json[] })?.content ?? [])) {
      if (b.type === 'text' && typeof b.text === 'string') {
        t.text = b.text;
        t.spoke = true;
        t.emit({ type: 'text', text: b.text });
      }
      if (b.type === 'tool_use') t.onCall();
    }
  }

  private onResult(o: Json) {
    this.pendingResults = Math.max(0, this.pendingResults - 1);
    const t = this.turn;
    if (!t) return;
    if (t.stale > 0) {
      t.stale--;
      return;
    }
    const text = typeof o.result === 'string' ? o.result : '';
    if (o.is_error) this.finish(isLogin(text) ? new ClaudeLoginError() : new Error(friendly(text || String(o.subtype ?? 'error'))));
    else this.finish(null, text || t.text);
  }

  private finish(error: Error | null, text = '') {
    const t = this.turn;
    if (!t) return;
    this.turn = null;
    this.lastUsed = Date.now();
    this.endPlans();
    if (error) t.reject(error);
    else t.resolve(text.trim());
  }

  private endPlans() {
    for (const lp of this.live) lp.plan.close();
    this.live = [];
  }

  // ---------- el modelo usa la herramienta ----------

  private async onControlRequest(o: { request_id: string; request: Json }) {
    const reply = (response: Json) => this.send({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response } });
    const r = o.request;
    if (r.subtype === 'mcp_message') {
      const m = r.message as { id?: number | string; method: string; params?: Json };
      const result = await this.onMcp(m);
      reply({ mcp_response: m.id === undefined ? { jsonrpc: '2.0', id: 0, result: {} } : { jsonrpc: '2.0', id: m.id, result } });
    } else if (r.subtype === 'can_use_tool') {
      reply({ behavior: 'deny', message: 'Usa solo la herramienta pc.' });
    } else {
      this.send({ type: 'control_response', response: { subtype: 'error', request_id: o.request_id, error: 'No disponible' } });
    }
  }

  private async onMcp(m: { method: string; params?: Json }): Promise<Json> {
    switch (m.method) {
      case 'initialize':
        return { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'pc', version: '1.0.0' } };
      case 'tools/list':
        return { tools: [{ name: PC_TOOL.name, description: PC_TOOL.description, inputSchema: PC_TOOL.schema }] };
      case 'tools/call':
        return this.onToolCall((m.params?.arguments ?? {}) as Json);
      default:
        return {};
    }
  }

  private async onToolCall(input: Json): Promise<Json> {
    const say = (text: string, isError = true) => ({ content: [{ type: 'text', text }], isError });
    if (!this.desktop || !this.turn) return say('La tarea ya ha terminado: para.');
    const args = parsePcArgs(input);
    const lp = this.live.shift() ?? { id: '', plan: new Plan(), partial: new PartialSteps(), see: { value: args.see }, pushed: 0, result: null };
    lp.see.value = args.see;
    // Lo que ya se adelantó son los primeros pasos de esta misma lista; se añade el resto.
    for (const s of args.steps.slice(lp.pushed)) lp.plan.push(s);
    lp.plan.close();
    try {
      const res = await (lp.result ?? this.desktop.run(lp.plan, () => lp.see.value));
      const content: Json[] = [{ type: 'text', text: res.text || 'Hecho.' }];
      if (res.image) content.push({ type: 'image', data: res.image.base64, mimeType: res.image.mediaType });
      return { content, isError: res.isError };
    } catch (e) {
      return say(e instanceof StopError ? 'El usuario ha detenido la tarea. Para ya.' : `Error: ${(e as Error).message}`);
    }
  }

  // ---------- tareas ----------

  async run(prompt: string, image: { base64: string; mediaType: string } | undefined, o: { signal: AbortSignal; emit: (e: AgentEvent) => void; onCall: () => void }): Promise<string> {
    await this.ready;
    if (o.signal.aborted) throw new StopError();
    if (this.turn) throw new Error('Esta sesión ya está ocupada.');
    const content: Json[] = [{ type: 'text', text: prompt }];
    if (image) content.push({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.base64 } });
    return new Promise<string>((resolve, reject) => {
      const onAbort = () => {
        void this.control({ subtype: 'interrupt' });
        this.finish(new StopError());
      };
      const end = <T,>(fn: (v: T) => void) => (v: T) => {
        o.signal.removeEventListener('abort', onAbort);
        fn(v);
      };
      this.turn = { resolve: end(resolve), reject: end(reject), emit: o.emit, onCall: o.onCall, text: '', spoke: false, stale: this.pendingResults };
      o.signal.addEventListener('abort', onAbort, { once: true });
      this.pendingResults++;
      this.lastUsed = Date.now();
      this.send({ type: 'user', message: { role: 'user', content } });
    });
  }

  async setModel(model: string) {
    await this.control({ subtype: 'set_model', model: model || 'default' });
    this.config.model = model;
  }

  close() {
    if (this.closed) return;
    this.down(new StopError());
    this.child.stdin!.end();
    setTimeout(() => killTree(this.child), 400).unref?.();
  }
}

/** Señal interna: el CLI no conocía una opción; hay que volver a intentarlo sin ella. */
export class RetryError extends Error {}

function friendly(s: string): string {
  if (/usage limit|limit reached|rate.?limit|hit your limit/i.test(s)) return `Has llegado al límite de tu suscripción de Claude. ${s.slice(0, 200)}`;
  if (/overloaded|529/i.test(s)) return 'Los servidores de Claude están saturados ahora mismo. Prueba otra vez en un momento.';
  return s.slice(0, 500);
}

function parseModels(v: unknown): ClaudeModel[] {
  if (!Array.isArray(v)) return [];
  return (v as Json[])
    .filter((m) => typeof m.value === 'string' && typeof m.displayName === 'string')
    .map((m) => ({
      value: m.value as string,
      id: typeof m.resolvedModel === 'string' ? m.resolvedModel : (m.value as string),
      name: m.displayName as string,
      description: typeof m.description === 'string' ? m.description : '',
      older: m.overflow === true,
      efforts: Array.isArray(m.supportedEffortLevels) ? (m.supportedEffortLevels as string[]) : [],
    }));
}

function parseUsage(i: Json): UsageInfo {
  const w = (i.unifiedWindows ?? {}) as Record<string, { utilization?: number; resetsAt?: number } | undefined>;
  const win = (k: string) => (w[k] ? { used: w[k]!.utilization ?? 0, resetsAt: (w[k]!.resetsAt ?? 0) * 1000 } : null);
  return {
    status: String(i.status ?? 'allowed'),
    fiveHour: win('five_hour') ?? (i.rateLimitType === 'five_hour' ? { used: Number(i.utilization ?? 0), resetsAt: Number(i.resetsAt ?? 0) * 1000 } : null),
    week: win('seven_day'),
    credits: i.isUsingOverage === true,
  };
}

// ---------------------------------------------------------------- sesiones calientes

const KEEP_MS = 15 * 60_000;
const MAX_CONTEXT = 140_000;

/** Mantiene una sesión lista por agente, para que la primera respuesta no pague ningún arranque. */
export class ClaudePool {
  private map = new Map<string, ClaudeSession>();
  /** Repuesto ya arrancado, solo para los CLI que se quedan ocupados después de contestar. */
  private spare = new Map<string, ClaudeSession>();
  private timer: NodeJS.Timeout;

  constructor(private desktop: Desktop, private onUsage: (u: UsageInfo) => void, private onModels: (m: ClaudeModel[], plan: string) => void) {
    this.timer = setInterval(() => this.prune(), 60_000);
    this.timer.unref?.();
  }

  private prune() {
    for (const [k, s] of this.map) if (!s.alive || (s.idle && Date.now() - s.lastUsed > KEEP_MS)) this.drop(k);
  }

  /** Olvida la conversación de un agente (o la de todos). */
  drop(agentId?: string) {
    for (const map of [this.map, this.spare]) {
      for (const k of agentId ? [agentId] : [...map.keys()]) {
        map.get(k)?.close();
        map.delete(k);
      }
    }
  }

  private async open(cfg: SessionConfig): Promise<ClaudeSession> {
    for (let tries = 0; ; tries++) {
      const s = new ClaudeSession({ ...cfg }, this.desktop, this.onUsage);
      try {
        await s.ready;
        if (s.models.length) this.onModels(s.models, s.plan);
        return s;
      } catch (e) {
        if (!(e instanceof RetryError) || tries > 8) throw e;
      }
    }
  }

  /** Sesión viva con esta configuración, reutilizando la que haya si solo cambia el modelo. */
  async get(agentId: string, cfg: SessionConfig): Promise<{ session: ClaudeSession; fresh: boolean }> {
    const fits = (s: ClaudeSession | undefined): s is ClaudeSession =>
      !!s?.alive && s.idle && !s.cooling && s.config.command === cfg.command && s.config.effort === cfg.effort && s.config.system === cfg.system && s.contextTokens < MAX_CONTEXT;
    let use = this.map.get(agentId);
    if (!fits(use)) {
      const extra = this.spare.get(agentId);
      this.spare.delete(agentId);
      this.drop(agentId);
      const ok = fits(extra);
      if (extra && !ok) (extra as ClaudeSession).close();
      use = ok ? extra! : await this.open(cfg);
      this.map.set(agentId, use);
    }
    if (use.config.model !== cfg.model) await use.setModel(cfg.model);
    return { session: use, fresh: use.contextTokens === 0 };
  }

  /** Al acabar una tarea: si el CLI no queda libre enseguida, se prepara un repuesto para la siguiente. */
  after(agentId: string) {
    const s = this.map.get(agentId);
    if (!s) return;
    setTimeout(() => {
      if (!s.alive || !s.cooling || this.map.get(agentId) !== s || this.spare.has(agentId)) return;
      this.open(s.config).then((extra) => {
        if (this.map.get(agentId) === s && !this.spare.has(agentId)) this.spare.set(agentId, extra);
        else extra.close();
      }, () => undefined);
    }, 250).unref?.();
  }

  dispose() {
    clearInterval(this.timer);
    this.drop();
  }
}
