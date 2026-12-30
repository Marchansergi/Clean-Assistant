// Selector de modelo: los que ofrece tu suscripción de verdad, con aviso para los que gastan créditos aparte.
import { FAMILY_INFO, OPENAI_MODEL_SUGGESTIONS, findModel, isClaudeProvider, modelFamily, modelLabel, usesCredits } from '../../shared/defaults';
import type { AgentProfile, ClaudeModel, Effort } from '../../shared/types';
import { $, api, h, icon } from './dom';
import { activeAgent, busy, claudeModels, modelOf, saveAgent, state, subscribe } from './store';

const EFFORTS: { value: Effort; label: string; hint: string }[] = [
  { value: 'low', label: 'Rápido', hint: 'Decide al momento. Recomendado.' },
  { value: 'medium', label: 'Equilibrado', hint: 'Piensa un poco más en cada paso.' },
  { value: 'high', label: 'Preciso', hint: 'Para tareas delicadas. Más lento.' },
];

export interface ModelChoice {
  agent: Pick<AgentProfile, 'provider' | 'model' | 'effort' | 'name'>;
  onModel: (model: string) => void;
  onEffort: (e: Effort) => void;
}

const dots = (n: number) => h('span', { class: 'dots' }, ...[1, 2, 3].map((i) => h('i', { class: i <= n ? 'on' : '' })));

/** Pinta el selector dentro de `box`. Se usa en el notch y en el editor de agentes. */
export function renderModels(box: HTMLElement, c: ModelChoice) {
  let warn: ClaudeModel | null = null;
  let older = false;
  const draw = () => {
    const a = c.agent;
    if (!isClaudeProvider(a.provider)) {
      const input = h('input', { type: 'text', value: a.model, placeholder: 'Por defecto', spellcheck: 'false' });
      input.addEventListener('change', () => c.onModel(input.value.trim()));
      box.replaceChildren(
        h('div', { class: 'chips' }, ...['', ...OPENAI_MODEL_SUGGESTIONS].map((m) =>
          h('button', { class: `chip ${a.model === m ? 'on' : ''}`, onclick: () => { a.model = m; c.onModel(m); draw(); } }, m || 'Por defecto'))),
        h('div', { class: 'field' }, h('label', {}, 'O escribe otro'), input),
        effortRow());
      return;
    }
    const all = claudeModels(a);
    const now = findModel(all, a.model) ?? findModel(all, modelOf(a as AgentProfile));
    const choose = (m: ClaudeModel) => {
      if (usesCredits(m.id) && warn !== m && now !== m) {
        warn = m;
        draw();
        return;
      }
      warn = null;
      a.model = m.value;
      c.onModel(m.value);
      draw();
    };
    const order = ['haiku', 'sonnet', 'opus'];
    const main = order.map((f) => all.find((m) => !m.older && modelFamily(m.id) === f)).filter((m): m is ClaudeModel => !!m);
    const paid = all.filter((m) => !m.older && usesCredits(m.id));
    const rest = all.filter((m) => !main.includes(m) && !paid.includes(m));
    const row = (m: ClaudeModel) => h('button', { class: `model-row ${now === m ? 'on' : ''}`, onclick: () => choose(m) },
      h('span', {}, m.name), usesCredits(m.id) ? h('span', { class: 'tag warn' }, icon('warn'), 'Créditos aparte') : null, now === m ? icon('check') : null);

    box.replaceChildren(
      h('div', { class: 'model-cards' }, ...main.map((m) => {
        const info = FAMILY_INFO[modelFamily(m.id)];
        return h('button', { class: `model-card ${now === m ? 'on' : ''}`, onclick: () => choose(m) },
          h('b', {}, m.name), h('p', {}, info.hint),
          h('span', { class: 'meter' }, 'Velocidad', dots(info.speed)), h('span', { class: 'meter' }, 'Gasta límite', dots(info.cost)));
      })),
      ...paid.map(row),
      warn ? h('div', { class: 'credit-warn' },
        icon('warn'),
        h('div', { class: 'grow' }, h('b', {}, `${warn.name} puede costarte dinero aparte`),
          h('p', {}, 'Según tu plan, se cobra con créditos de uso en vez de salir de tu suscripción. Compruébalo en tu cuenta de Claude antes de usarlo a menudo.')),
        h('div', { class: 'col' },
          h('button', { class: 'btn primary small', onclick: () => choose(warn!) }, `Usar ${warn.name}`),
          h('button', { class: 'btn ghost small', onclick: () => { warn = null; draw(); } }, 'Cancelar'))) : '',
      rest.length ? h('button', { class: 'link', onclick: () => { older = !older; draw(); } }, 'Versiones anteriores', icon(older ? 'up' : 'down')) : '',
      older ? h('div', { class: 'older' }, ...rest.map(row)) : '',
      effortRow());
  };
  const effortRow = () => h('div', { class: 'field' }, h('label', {}, 'Cómo trabaja'),
    h('div', { class: 'seg' }, ...EFFORTS.map((e) => h('button', {
      class: c.agent.effort === e.value || (e.value === 'high' && (c.agent.effort === 'xhigh' || c.agent.effort === 'max')) ? 'on' : '',
      title: e.hint,
      onclick: () => { c.agent.effort = e.value; c.onEffort(e.value); draw(); },
    }, e.label))));
  draw();
}

// ---------- hoja desplegable del notch ----------

let shown = false;

function usageBar(label: string, w: { used: number; resetsAt: number } | null) {
  if (!w) return null;
  const pct = Math.round(w.used * 100);
  const left = w.resetsAt - Date.now();
  const when = left <= 0 ? '' : left < 86_400_000
    ? `se renueva a las ${new Date(w.resetsAt).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}`
    : `se renueva el ${new Date(w.resetsAt).toLocaleDateString('es', { weekday: 'long' })}`;
  const bar = h('i');
  bar.style.width = `${Math.min(100, pct)}%`;
  return h('div', { class: `usage ${pct >= 85 ? 'high' : ''}` }, h('div', { class: 'usage-text' }, h('span', {}, label), h('span', { class: 'muted' }, `${pct} %${when ? ` · ${when}` : ''}`)), h('div', { class: 'bar-track' }, bar));
}

export function toggleModels(v = !shown) {
  shown = v;
  if (v && activeAgent().provider === 'anthropic' && !state.apiModels && state.settings.hasAnthropicKey) {
    void api.apiModels().then((m) => { state.apiModels = m; if (shown) renderSheet(); }, () => undefined);
  }
  renderSheet();
}

function renderSheet() {
  const box = $('models');
  box.classList.toggle('hidden', !shown);
  $('modelBtn').classList.toggle('on', shown);
  if (!shown) return;
  const a = { ...activeAgent() };
  const body = h('div', { class: 'sheet-body' });
  renderModels(body, {
    agent: a,
    onModel: (model) => void saveAgent({ ...activeAgent(), model }),
    onEffort: (effort) => void saveAgent({ ...activeAgent(), effort }),
  });
  const u = a.provider === 'claude-code' ? state.usage : null;
  box.replaceChildren(body, u && (u.fiveHour || u.week)
    ? h('div', { class: 'usages' }, h('label', {}, 'Límite de tu suscripción'), usageBar('Esta sesión (5 h)', u.fiveHour), usageBar('Esta semana', u.week),
      u.credits ? h('div', { class: 'error' }, icon('warn'), h('div', {}, 'Ahora mismo estás gastando créditos de uso, no la suscripción.')) : null)
    : '');
}

export function renderModelPill() {
  const a = activeAgent();
  const e = EFFORTS.find((x) => x.value === a.effort)?.label ?? 'Preciso';
  const used = a.provider === 'claude-code' ? state.usage?.fiveHour?.used : undefined;
  const btn = $('modelBtn') as HTMLButtonElement;
  btn.disabled = busy();
  btn.replaceChildren(
    ...(used !== undefined ? [ring(used)] : []),
    ...(usesCredits(modelOf(a)) ? [icon('warn', 'warn')] : []),
    h('b', {}, modelLabel(modelOf(a), claudeModels(a))), h('span', { class: 'muted' }, e), icon('down'));
  btn.title = used !== undefined ? `Llevas usado el ${Math.round(used * 100)} % del límite de 5 horas` : 'Cambiar de modelo';
}

function ring(v: number) {
  const len = 2 * Math.PI * 6;
  return h('span', { class: `ring ${v >= 0.85 ? 'high' : ''}`, html: `<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="6" stroke-dasharray="${(Math.min(1, v) * len).toFixed(1)} ${len.toFixed(1)}"/></svg>` });
}

export function initModels() {
  $('modelBtn').addEventListener('click', () => toggleModels());
  let agent = '';
  subscribe(() => {
    renderModelPill();
    if (shown && (activeAgent().id !== agent || busy())) toggleModels(false);
    agent = activeAgent().id;
  });
}
