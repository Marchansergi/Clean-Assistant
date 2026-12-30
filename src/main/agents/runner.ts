import crypto from 'node:crypto';
import { DEFAULT_MODELS } from '../../shared/defaults';
import type { AgentEvent, AgentProfile, RunStateMsg, Settings } from '../../shared/types';
import { DeniedError, StopError, type Desktop } from '../desktop';
import { leadingApp, parseIntent } from '../engine/intents';
import type { RecipeBook } from '../engine/recipes';
import { getSettings } from '../settings';
import { runAnthropic } from './anthropic';
import { ClaudeLoginError, ClaudeMissingError, findClaude, type ClaudePool, type SessionConfig } from './claude-session';
import { runCodex } from './codex';
import { systemPrompt, taskPrompt, type HistoryTurn, type RunContext } from './context';
import { runOpenAI } from './openai';

export interface RunnerDeps {
  desktop: Desktop;
  pool: ClaudePool;
  recipes: RecipeBook;
  emit: (agentId: string, taskId: string, e: AgentEvent) => void;
  state: (s: RunStateMsg) => void;
  confirm: (agentId: string, title: string, detail: string) => Promise<boolean>;
  /** Se llama al empezar y al terminar (p. ej. para mostrar/ocultar la capa y el atajo de parada). */
  onRunChange: (running: boolean, agentId: string | null) => void;
}

/**
 * Solo un agente trabaja a la vez: hay un único ratón y un único teclado reales,
 * y dos agentes a la vez se pelearían por ellos.
 */
export class Runner {
  private controller: AbortController | null = null;
  private current: { agentId: string; taskId: string } | null = null;
  private history = new Map<string, HistoryTurn[]>();
  private systems = new Map<string, { key: string; text: string }>();

  constructor(private deps: RunnerDeps) {}

  get busy() {
    return this.current !== null;
  }

  get activeAgent() {
    return this.current?.agentId ?? null;
  }

  clearHistory(agentId: string) {
    this.history.delete(agentId);
    this.deps.pool.drop(agentId);
  }

  stop() {
    if (!this.controller || this.controller.signal.aborted) return;
    const agentId = this.current?.agentId;
    this.controller.abort();
    if (agentId) this.deps.state({ status: 'stopping', agentId, step: 0 });
  }

  /** Instrucciones del agente. Se mantienen idénticas mientras no cambies nada, para reutilizar la sesión. */
  private async system(agent: AgentProfile, s: Settings): Promise<string> {
    const apps = await this.deps.desktop.apps().then((l) => l.map((a) => a.name), () => [] as string[]);
    const screens = this.deps.desktop.screens();
    const key = JSON.stringify([agent.name, agent.extraInstructions, s.aboutMe, screens, apps.length]);
    const have = this.systems.get(agent.id);
    if (have?.key === key) return have.text;
    const text = systemPrompt(agent, s, screens, apps);
    this.systems.set(agent.id, { key, text });
    return text;
  }

  private async sessionConfig(agent: AgentProfile, s: Settings): Promise<SessionConfig> {
    return { command: findClaude(s.claudeCliPath), model: agent.model || DEFAULT_MODELS['claude-code'], effort: agent.effort, system: await this.system(agent, s) };
  }

  /** Deja la sesión del agente lista mientras escribes o hablas. */
  async warm(agentId: string): Promise<void> {
    if (this.busy) return;
    const s = getSettings();
    const agent = s.agents.find((a) => a.id === agentId);
    if (agent?.provider === 'claude-code') await this.deps.pool.get(agent.id, await this.sessionConfig(agent, s));
    else await this.deps.desktop.apps().catch(() => undefined);
  }

  async run(agentId: string, task: string): Promise<void> {
    if (this.current) throw new Error('Ya hay un agente trabajando. Detenlo o espera a que termine.');
    const settings = getSettings();
    const agent = settings.agents.find((a) => a.id === agentId);
    if (!agent) throw new Error('Agente no encontrado.');

    const taskId = crypto.randomUUID();
    const controller = new AbortController();
    const { desktop, recipes } = this.deps;
    const t0 = Date.now();
    this.controller = controller;
    this.current = { agentId, taskId };
    const emit = (e: AgentEvent) => this.deps.emit(agentId, taskId, e);

    desktop.bind(controller.signal);
    this.deps.onRunChange(true, agentId);
    this.deps.state({ status: 'running', agentId, step: 0 });
    emit({ type: 'user', text: task });

    const history = this.history.get(agentId) ?? [];
    let result = '';
    let calls = 0;
    let limited = false;
    try {
      const apps = settings.instant ? await desktop.apps().catch(() => []) : [];
      const intent = settings.instant ? parseIntent(task, apps) : null;
      let missed = '';
      if (intent) {
        try {
          result = await desktop.runIntent(intent);
          emit({ type: 'done', text: result, ms: Date.now() - t0, calls: 0, instant: true });
          return;
        } catch (e) {
          if (e instanceof StopError || controller.signal.aborted) throw e;
          missed = `La app lo ha intentado sola y no ha podido: ${(e as Error).message}. Prueba de otra forma.`; // que lo resuelva el modelo
        }
      }
      // "Abre Spotify y pon…": la app se abre ya, mientras el modelo piensa el resto.
      const early = settings.instant && !missed ? leadingApp(task, apps) : null;
      const opening = early ? desktop.runIntent({ kind: 'app', app: early }).then(() => true, (e) => { if (e instanceof StopError) throw e; return false; }) : null;
      if (opening) desktop.after(opening);

      const ctx: RunContext = {
        agent,
        settings,
        task,
        history,
        desktop,
        signal: controller.signal,
        emit,
        confirm: (title, detail) => this.deps.confirm(agentId, title, detail),
        onStep: (step) => {
          calls = step;
          if (step > settings.maxSteps) {
            limited = true;
            controller.abort();
          }
          this.deps.state({ status: 'running', agentId, step });
        },
        screens: desktop.screens(),
        apps: (await desktop.apps().catch(() => [])).map((a) => a.name),
        situation: '',
        recipes: settings.learn ? recipes.find(task) : [],
      };
      if (early) {
        // No se espera a que termine de abrirse: los pasos con nombre ya aguardan a que aparezca cada cosa.
        ctx.situation = `La app ya ha abierto ${early.name} al leer la petición; no hace falta abrirla otra vez.`;
      } else {
        await desktop.giveFocusBack();
        ctx.situation = (await desktop.observe('text').catch((e) => { if (e instanceof StopError) throw e; return { text: '' }; })).text;
        if (missed) ctx.situation = `${missed}\n${ctx.situation}`;
      }

      switch (agent.provider) {
        case 'anthropic': result = await runAnthropic(ctx, await this.system(agent, settings)); break;
        case 'openai': result = await runOpenAI(ctx, await this.system(agent, settings)); break;
        case 'codex': result = await runCodex(ctx, await this.system(agent, settings)); break;
        case 'claude-code': {
          const { session, fresh } = await this.deps.pool.get(agent.id, await this.sessionConfig(agent, settings));
          result = await session.run(taskPrompt(ctx, fresh ? history : []), undefined, {
            signal: controller.signal,
            emit,
            onCall: () => ctx.onStep(calls + 1),
          });
          break;
        }
      }
      result = result || 'Hecho.';
      emit({ type: 'done', text: result, ms: Date.now() - t0, calls });
      if (settings.learn && desktop.done.length && !/\?\s*$/.test(result)) recipes.learn(task, desktop.done, early?.name ?? '');
    } catch (e) {
      if (limited) {
        result = '(Límite de pasos)';
        emit({ type: 'error', text: `He parado tras ${settings.maxSteps} intentos sin terminar. Puedes subir el límite en Ajustes.`, action: 'settings' });
      } else if (e instanceof StopError || controller.signal.aborted) {
        result = '(Detenido por el usuario)';
        emit({ type: 'info', text: 'Parado.' });
      } else if (e instanceof DeniedError) {
        result = '(El usuario rechazó una acción)';
        emit({ type: 'info', text: 'Vale, no lo hago. Dime cómo prefieres seguir.' });
      } else {
        result = `(Error: ${(e as Error).message})`;
        emit({ type: 'error', text: (e as Error).message, action: e instanceof ClaudeLoginError ? 'login' : e instanceof ClaudeMissingError ? 'install' : undefined });
      }
    } finally {
      await desktop.releaseAll().catch(() => undefined);
      history.push({ task, result: result.slice(0, 600) });
      this.history.set(agentId, history.slice(-10));
      this.deps.pool.after(agentId);
      this.controller = null;
      this.current = null;
      this.deps.onRunChange(false, null);
      this.deps.state({ status: 'idle', agentId: null, step: 0 });
    }
  }
}
