import Anthropic from '@anthropic-ai/sdk';
import { DEFAULT_MODELS } from '../../shared/defaults';
import type { ClaudeModel } from '../../shared/types';
import { DeniedError, Plan, StopError, parseModifiers, type Action, type ActionResult, type PlanResult } from '../desktop';
import { PartialSteps } from '../engine/partial';
import { getSecret } from '../settings';
import { taskPrompt, type RunContext } from './context';
import { PC_TOOL, parsePcArgs } from './tool';

type Input = Record<string, unknown>;

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const coord = (v: unknown): [number, number] | undefined =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number') ? [v[0], v[1]] : undefined;

/** Traduce un miembro del toolset `computer_toolset_20260801` a una acción normalizada. */
function toAction(name: string, input: Input): Action {
  const c = coord(input.coordinate);
  const mods = parseModifiers(input.text);
  const click = (button: 'left' | 'right' | 'middle', count: number): Action => ({
    kind: 'click', x: c?.[0], y: c?.[1], button, count, modifiers: mods,
  });
  switch (name) {
    case 'screenshot': return { kind: 'screenshot' };
    case 'zoom': {
      const r = input.region;
      if (!Array.isArray(r) || r.length !== 4) throw new Error('zoom necesita region [x0, y0, x1, y1]');
      return { kind: 'zoom', region: r as [number, number, number, number] };
    }
    case 'left_click': return click('left', 1);
    case 'right_click': return click('right', 1);
    case 'middle_click': return click('middle', 1);
    case 'double_click': return click('left', 2);
    case 'triple_click': return click('left', 3);
    case 'left_click_drag': {
      const start = coord(input.start_coordinate);
      if (!start || !c) throw new Error('left_click_drag necesita start_coordinate y coordinate');
      return { kind: 'drag', path: [{ x: start[0], y: start[1] }, { x: c[0], y: c[1] }], modifiers: mods };
    }
    case 'mouse_move':
      if (!c) throw new Error('mouse_move necesita coordinate');
      return { kind: 'move', x: c[0], y: c[1] };
    case 'left_mouse_down': return { kind: 'mouse_down' };
    case 'left_mouse_up': return { kind: 'mouse_up' };
    case 'cursor_position': return { kind: 'cursor_position' };
    case 'scroll': {
      const dir = input.scroll_direction;
      if (dir !== 'up' && dir !== 'down' && dir !== 'left' && dir !== 'right') throw new Error('scroll_direction no válido');
      return { kind: 'scroll', x: c?.[0], y: c?.[1], direction: dir, amount: num(input.scroll_amount) ?? 3, modifiers: mods };
    }
    case 'type':
      if (typeof input.text !== 'string') throw new Error('type necesita text');
      return { kind: 'type', text: input.text };
    case 'key':
      if (typeof input.text !== 'string') throw new Error('key necesita text');
      return { kind: 'key', keys: parseModifiers(input.text), repeat: num(input.repeat) ?? 1 };
    case 'hold_key':
      if (typeof input.text !== 'string') throw new Error('hold_key necesita text');
      return { kind: 'hold_key', keys: parseModifiers(input.text), seconds: num(input.duration) ?? 1 };
    case 'wait': return { kind: 'wait', seconds: num(input.duration) ?? 1 };
  }
  throw new Error(`Herramienta no soportada: ${name}`);
}

function toContent(r: ActionResult): Anthropic.ToolResultBlockParam['content'] {
  const content: Exclude<Anthropic.ToolResultBlockParam['content'], string | undefined> = [];
  if (r.text && (r.image || r.text !== 'OK')) content.push({ type: 'text', text: r.text });
  if (r.image) content.push({ type: 'image', source: { type: 'base64', media_type: r.image.mediaType, data: r.image.base64 } });
  return content.length ? content : [{ type: 'text', text: 'OK' }];
}

/** Plan que se va ejecutando mientras el modelo lo escribe. */
interface Live {
  plan: Plan;
  partial: PartialSteps;
  pushed: number;
  see: { value: ReturnType<typeof parsePcArgs>['see'] };
  result: Promise<PlanResult> | null;
}

export async function runAnthropic(ctx: RunContext, system: string): Promise<string> {
  const apiKey = getSecret('anthropic');
  if (!apiKey) throw new Error('Falta la API key de Anthropic. Añádela en Ajustes.');
  const client = new Anthropic({ apiKey });
  const model = ctx.agent.model || DEFAULT_MODELS.anthropic;

  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: taskPrompt(ctx, ctx.history) }];
  let lastText = '';
  // El plan de pasos es lo rápido; el "computer use" nativo queda para cuando haga falta apuntar a ojo.
  const tools: NonNullable<Anthropic.MessageCreateParams['tools']> = [
    { name: PC_TOOL.name, description: PC_TOOL.description, input_schema: PC_TOOL.schema, eager_input_streaming: true },
    { type: 'computer_toolset_20260801' },
  ];

  for (let step = 1; ; step++) {
    ctx.onStep(step);
    if (ctx.signal.aborted) throw new StopError();
    const live = new Map<string, Live>();
    const order: string[] = [];
    const stream = client.messages.stream(
      {
        model,
        max_tokens: 32000,
        system,
        messages,
        tools,
        thinking: { type: 'adaptive', display: 'summarized' },
        output_config: { effort: ctx.agent.effort },
        cache_control: { type: 'ephemeral' },
      },
      { signal: ctx.signal },
    );
    stream.on('thinking', (delta) => ctx.emit({ type: 'thinking', text: delta }));
    stream.on('text', (delta) => ctx.emit({ type: 'text', text: delta }));
    stream.on('streamEvent', (e) => {
      if (e.type === 'content_block_start' && e.content_block.type === 'tool_use') {
        order.push(e.content_block.id);
        if (e.content_block.name === PC_TOOL.name && !e.content_block.toolset_name) {
          live.set(e.content_block.id, { plan: new Plan(), partial: new PartialSteps(), pushed: 0, see: { value: 'auto' }, result: null });
        }
      } else if (e.type === 'content_block_delta' && e.delta.type === 'input_json_delta') {
        // Solo se adelanta la primera herramienta del turno: las demás dependen de cómo acabe.
        const lp = order.length === 1 ? live.get(order[0]) : undefined;
        if (!lp || !ctx.desktop.eager) return;
        for (const s of lp.partial.push(e.delta.partial_json)) {
          lp.plan.push(s);
          lp.pushed++;
          lp.result ??= ctx.desktop.run(lp.plan, () => lp.see.value);
        }
        lp.result?.catch(() => undefined);
      }
    });

    let msg: Anthropic.Message;
    try {
      msg = await stream.finalMessage();
    } catch (e) {
      for (const lp of live.values()) lp.plan.close();
      if (ctx.signal.aborted) throw new StopError();
      throw explain(e);
    }

    messages.push({ role: 'assistant', content: msg.content });
    const text = msg.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
    if (text) lastText = text;

    if (msg.stop_reason !== 'tool_use') {
      for (const lp of live.values()) lp.plan.close();
      if (msg.stop_reason === 'refusal') throw new Error(`Claude ha rechazado continuar con esta petición${msg.stop_details?.explanation ? `: ${msg.stop_details.explanation}` : '.'}`);
      if (msg.stop_reason === 'max_tokens') throw new Error('La respuesta del modelo se ha cortado por longitud. Prueba a dividir la tarea.');
      if (msg.stop_reason === 'pause_turn') continue;
      return lastText;
    }

    // Las acciones de un mismo turno se ejecutan en orden y se para en el primer fallo.
    const uses = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
    const results: Anthropic.ToolResultBlockParam[] = [];
    let failed = false;
    for (const use of uses) {
      const base = { type: 'tool_result' as const, tool_use_id: use.id, toolset_name: use.toolset_name ?? undefined };
      if (failed) {
        live.get(use.id)?.plan.close();
        results.push({ ...base, is_error: true, content: 'Not executed: an earlier computer action in this turn failed.' });
        continue;
      }
      try {
        if (use.toolset_name === 'computer') {
          results.push({ ...base, content: toContent(await ctx.desktop.perform(toAction(use.name, (use.input ?? {}) as Input))) });
        } else if (use.name === PC_TOOL.name) {
          const args = parsePcArgs(use.input);
          const lp = live.get(use.id) ?? { plan: new Plan(), partial: new PartialSteps(), pushed: 0, see: { value: args.see }, result: null };
          lp.see.value = args.see;
          for (const s of args.steps.slice(lp.pushed)) lp.plan.push(s);
          lp.plan.close();
          const r = await (lp.result ?? ctx.desktop.run(lp.plan, () => lp.see.value));
          results.push({ ...base, is_error: r.isError || undefined, content: toContent(r) });
          failed = r.isError;
        } else {
          throw new Error(`Herramienta desconocida: ${use.name}`);
        }
      } catch (e) {
        if (e instanceof StopError) throw e;
        failed = true;
        results.push({
          ...base,
          is_error: true,
          content: e instanceof DeniedError
            ? 'El usuario ha rechazado esta acción. No la repitas; pregunta qué prefiere hacer.'
            : `Error: ${(e as Error).message}`,
        });
      }
    }
    // Si el turno acabó con una acción suelta, se añade una captura para que vea el resultado.
    const lastUse = uses[uses.length - 1];
    if (!failed && lastUse.toolset_name === 'computer' && !['screenshot', 'zoom'].includes(lastUse.name)) {
      const shot = await ctx.desktop.screenshot();
      const last = results[results.length - 1];
      const content = Array.isArray(last.content) ? last.content : [];
      last.content = [...content, { type: 'image', source: { type: 'base64', media_type: shot.mediaType, data: shot.base64 } }];
    }
    messages.push({ role: 'user', content: results });
  }
}

/** Modelos que ofrece tu cuenta de la API, del más nuevo al más antiguo. */
export async function listApiModels(): Promise<ClaudeModel[]> {
  const apiKey = getSecret('anthropic');
  if (!apiKey) return [];
  const out: ClaudeModel[] = [];
  const seen = new Set<string>();
  for await (const m of new Anthropic({ apiKey }).models.list()) {
    const family = /opus|sonnet|haiku|fable/.exec(m.id)?.[0] ?? m.id;
    out.push({ value: m.id, id: m.id, name: m.display_name.replace(/^Claude\s+/, ''), description: '', older: seen.has(family), efforts: ['low', 'medium', 'high', 'xhigh', 'max'] });
    seen.add(family);
  }
  return out;
}

function explain(e: unknown): Error {
  if (e instanceof Anthropic.AuthenticationError) return new Error('La API key de Anthropic no es válida.');
  if (e instanceof Anthropic.PermissionDeniedError) return new Error('Tu cuenta de Anthropic no tiene acceso a este modelo o función.');
  if (e instanceof Anthropic.NotFoundError) return new Error('Modelo no encontrado. Revisa el nombre del modelo en el agente.');
  if (e instanceof Anthropic.RateLimitError) return new Error('Límite de uso de la API alcanzado. Espera un poco y vuelve a intentarlo.');
  if (e instanceof Anthropic.BadRequestError) return new Error(`Petición rechazada por la API: ${e.message}`);
  if (e instanceof Anthropic.APIConnectionError) return new Error('No hay conexión con la API de Anthropic.');
  if (e instanceof Anthropic.APIError) return new Error(`Error de la API de Anthropic (${e.status ?? '?'}): ${e.message}`);
  return e instanceof Error ? e : new Error(String(e));
}
