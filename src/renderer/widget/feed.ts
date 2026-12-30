// Pantalla principal: las tareas, la más reciente arriba, con sus pasos y su respuesta.
import type { AgentEvent } from '../../shared/types';
import { $, api, avatar, h, icon, secs } from './dom';
import { markdown } from './markdown';
import { dismissToast, layout, renderBar, showToast } from './notch';
import { playSound } from './sounds';
import { activeAgent, busy, cardsOf, needsClaudeCode, save, state, subscribe, type TaskCard } from './store';

export interface FeedHooks {
  send: (text: string) => void;
  speak: (agentId: string, text: string) => void;
  settings: () => void;
}
let hooks: FeedHooks;

const SUGGESTIONS = [
  'Abre Spotify y pon algo tranquilo para trabajar',
  'Busca en Google las noticias de hoy y dime los titulares',
  '¿Qué tiempo hará mañana?',
];

const els = new Map<string, HTMLElement>();
let queued = new Set<string>();

function queue(c: TaskCard) {
  if (!queued.size) {
    requestAnimationFrame(() => {
      const ids = queued;
      queued = new Set();
      for (const card of cardsOf(activeAgent().id)) if (ids.has(card.id)) els.get(card.id)?.replaceChildren(...cardBody(card));
      layout();
    });
  }
  queued.add(c.id);
}

function stepRow(s: TaskCard['steps'][number]) {
  return h('li', { class: `step ${s.state}` },
    s.state === 'fail' ? icon('cross') : icon(s.icon),
    h('span', { class: 'step-label' }, s.label),
    s.state === 'run' ? h('span', { class: 'spin' }) : h('span', { class: 'step-ms' }, s.ms !== undefined && s.ms >= 50 ? secs(s.ms) : ''));
}

function cardBody(c: TaskCard): HTMLElement[] {
  const fav = state.settings.favorites.includes(c.request);
  const out: HTMLElement[] = [
    h('div', { class: 'card-head' },
      h('div', { class: 'card-q' }, c.request),
      h('div', { class: 'card-tools' },
        h('button', { class: `mini ${fav ? 'on' : ''}`, title: fav ? 'Quitar de favoritas' : 'Guardar como favorita', onclick: () => void toggleFav(c.request) }, icon('star')),
        h('button', { class: 'mini', title: 'Repetir', disabled: busy(), onclick: () => hooks.send(c.request) }, icon('redo')))),
  ];
  const running = c.state === 'run';
  if (c.steps.length) {
    const failed = c.steps.filter((s) => s.state === 'fail').length;
    const sum = running
      ? `${c.steps.length} ${c.steps.length === 1 ? 'paso' : 'pasos'}`
      : `${c.steps.length} ${c.steps.length === 1 ? 'paso' : 'pasos'}${c.ms !== undefined ? ` · ${secs(c.ms)}` : ''}${failed ? ` · ${failed} corregido${failed > 1 ? 's' : ''}` : ''}`;
    const shown = c.open ? c.steps : running ? c.steps.slice(-4) : [];
    out.push(h('div', { class: 'steps-wrap' },
      h('button', { class: 'steps-sum', onclick: () => { c.open = !c.open; queue(c); } },
        c.instant ? h('span', { class: 'instant' }, icon('bolt'), 'Al instante') : sum, icon(c.open ? 'up' : 'down')),
      shown.length ? h('ol', { class: 'steps' }, ...shown.map(stepRow)) : null));
  }
  const says = c.says.filter((s) => s.text.trim());
  for (const s of says) out.push(h('div', { class: 'md reply' }, markdown(s.text)));
  if (running && c.thinking) out.push(h('div', { class: 'thinking' }, 'Pensando'));
  if (c.state === 'stopped') out.push(h('div', { class: 'muted' }, c.error?.text ?? 'Parado.'));
  if (c.state === 'error' && c.error) out.push(errorBox(c));
  if (c.state === 'done' && says.length) {
    const text = says[says.length - 1].text;
    out.push(h('div', { class: 'card-foot' },
      h('button', { class: 'mini', title: 'Copiar respuesta', onclick: () => void navigator.clipboard.writeText(text) }, icon('copy')),
      !c.steps.length && c.ms !== undefined ? h('span', { class: 'muted small' }, secs(c.ms)) : null));
  }
  return out;
}

function errorBox(c: TaskCard) {
  const e = c.error!;
  const act = e.action === 'login' ? h('button', { class: 'btn primary small', onclick: () => void login() }, 'Iniciar sesión')
    : e.action === 'install' ? h('button', { class: 'btn primary small', onclick: () => void api.claudeInstall() }, 'Cómo instalarlo')
    : e.action === 'settings' ? h('button', { class: 'btn ghost small', onclick: () => hooks.settings() }, 'Abrir Ajustes') : null;
  return h('div', { class: 'error' }, icon('warn'), h('div', { class: 'grow' }, e.text), act);
}

async function login() {
  try {
    await api.claudeLogin();
    state.note = 'Termina de iniciar sesión en la ventana que se ha abierto';
    window.setTimeout(() => { state.note = ''; renderBar(); layout(); }, 6000);
    renderBar();
  } catch (e) {
    alert((e as Error).message);
  }
}

async function toggleFav(text: string) {
  const f = state.settings.favorites;
  await save({ favorites: f.includes(text) ? f.filter((x) => x !== text) : [text, ...f] });
}

/** Primeros pasos: si Claude Code no está listo, se arregla desde aquí. */
function setupCard(): HTMLElement | null {
  const c = state.claude;
  if (!c || !needsClaudeCode(activeAgent()) || (c.installed && c.loggedIn)) return null;
  return h('div', { class: 'setup' },
    h('div', { class: 'grow' },
      h('b', {}, c.installed ? 'Conecta tu cuenta de Claude' : 'Falta Claude Code'),
      h('p', {}, c.installed
        ? 'Se usa tu suscripción, sin clave de API. Se abrirá una ventana para iniciar sesión.'
        : 'Es el programa gratuito de Anthropic que conecta tu suscripción con esta app. Instálalo y vuelve aquí.')),
    c.installed
      ? h('button', { class: 'btn primary', onclick: () => void login() }, 'Iniciar sesión')
      : h('div', { class: 'col' },
        h('button', { class: 'btn primary', onclick: () => void api.claudeInstall() }, 'Instalar'),
        h('button', { class: 'btn ghost small', onclick: () => void refreshClaude() }, 'Ya está')));
}

export async function refreshClaude() {
  state.claude = await api.claudeStatus();
  renderFeed();
}

function pick(text: string, i: 'star' | 'clock' | 'bolt') {
  return h('button', { class: 'pick', onclick: () => hooks.send(text) }, icon(i), h('span', {}, text), icon('right', 'go'));
}

function homeContent(): HTMLElement[] {
  const s = state.settings;
  const out: (HTMLElement | null)[] = [setupCard()];
  if (s.favorites.length) out.push(h('h3', {}, 'Favoritas'), h('div', { class: 'picks' }, ...s.favorites.slice(0, 5).map((t) => pick(t, 'star'))));
  const recents = s.recents.filter((r) => !s.favorites.includes(r)).slice(0, s.favorites.length ? 3 : 5);
  if (recents.length) out.push(h('h3', {}, 'Recientes'), h('div', { class: 'picks' }, ...recents.map((t) => pick(t, 'clock'))));
  if (!s.favorites.length && recents.length < 3) {
    const a = activeAgent();
    out.push(
      recents.length ? h('h3', {}, 'Prueba con')
        : h('div', { class: 'hello' }, avatar(a, 'hello-avatar'), h('div', {}, h('b', {}, `Hola, soy ${a.name}`), h('p', {}, 'Pídeme algo y lo hago en tu ordenador mientras miras.'))),
      h('div', { class: 'picks' }, ...SUGGESTIONS.map((t) => pick(t, 'bolt'))));
  }
  return out.filter((x): x is HTMLElement => x !== null);
}

export function renderFeed() {
  const cards = cardsOf(activeAgent().id);
  els.clear();
  const box = $('feed');
  if (!cards.length) box.replaceChildren(...homeContent());
  else {
    const setup = setupCard();
    box.replaceChildren(...(setup ? [setup] : []), ...cards.map((c) => {
      const el = h('article', { class: `card ${c.state}` }, ...cardBody(c));
      els.set(c.id, el);
      return el;
    }));
  }
  layout();
}

export function onAgentEvent(agentId: string, taskId: string, ev: AgentEvent) {
  const cards = cardsOf(agentId);
  if (ev.type === 'user') {
    dismissToast();
    cards.unshift({ id: taskId, request: ev.text, startedAt: Date.now(), steps: [], says: [], thinking: true, state: 'run' });
    cards.length = Math.min(cards.length, 30);
    renderFeed();
    $('feed').scrollTop = 0;
    renderBar();
    return;
  }
  const c = cards.find((x) => x.id === taskId) ?? cards[0];
  if (!c) return;
  const last = c.says[c.says.length - 1];
  const closeSay = () => {
    if (!last || last.closed) return;
    last.closed = true;
    if (!last.spoken && last.text.trim()) {
      last.spoken = true;
      hooks.speak(agentId, last.text);
    }
  };
  switch (ev.type) {
    case 'thinking':
      c.thinking = true;
      break;
    case 'text':
      c.thinking = false;
      if (last && !last.closed) last.text += ev.text;
      else c.says.push({ text: ev.text, closed: false, spoken: false });
      break;
    case 'step': {
      closeSay();
      const s = c.steps.find((x) => x.id === ev.id);
      if (s) Object.assign(s, { state: ev.state, ms: ev.ms });
      else c.steps.push({ id: ev.id, label: ev.label, icon: ev.icon, state: ev.state, ms: ev.ms });
      // Entre un paso y el siguiente el modelo está pensando.
      c.thinking = ev.state !== 'run';
      break;
    }
    case 'info':
      c.state = 'stopped';
      c.error = { text: ev.text };
      break;
    case 'error':
      c.state = 'error';
      c.error = { text: ev.text, action: ev.action };
      break;
    case 'done':
      c.state = 'done';
      c.thinking = false;
      c.ms = ev.ms;
      c.instant = ev.instant;
      if (ev.text.trim() && last?.text.trim() !== ev.text.trim()) {
        if (last && !last.closed) last.text = ev.text;
        else c.says.push({ text: ev.text, closed: false, spoken: false });
      }
      {
        const fin = c.says[c.says.length - 1];
        if (fin && !fin.spoken) {
          fin.closed = fin.spoken = true;
          hooks.speak(agentId, fin.text);
        }
      }
      break;
  }
  if (c.state !== 'run') {
    c.thinking = false;
    for (const s of c.steps) if (s.state === 'run') s.state = 'fail';
    if (c.state !== 'stopped') {
      if (state.settings.sounds) playSound(c.state === 'done' ? 'done' : 'error', state.settings.soundVolume * 0.7);
      showToast(c);
    }
    els.get(c.id)?.setAttribute('class', `card ${c.state}`);
  }
  if (agentId === activeAgent().id) queue(c);
  renderBar();
}

export function initFeed(hk: FeedHooks) {
  hooks = hk;
  subscribe((t) => {
    if (t === 'all' || t === 'feed' || t === 'view') renderFeed();
  });
}
