// La forma del notch: decide en qué estado está y anima el tamaño hasta el que toque.
import { usesCredits } from '../../shared/defaults';
import { avatarHtml } from '../common/mascots';
import { $, api, h, icon, keycaps, secs } from './dom';
import { markdown, plainText } from './markdown';
import { playSound } from './sounds';
import { busy, cardsOf, claudeModels, modelOf, state, subscribe, workingAgent, type TaskCard } from './store';
import { modelLabel } from '../../shared/defaults';

type Mode = 'hidden' | 'idle' | 'peek' | 'live' | 'listen' | 'toast' | 'ask' | 'open';

const SIZE: Record<Mode, { w: number; h: number }> = {
  hidden: { w: 120, h: 5 },
  idle: { w: 176, h: 34 },
  peek: { w: 340, h: 44 },
  live: { w: 460, h: 50 },
  listen: { w: 380, h: 50 },
  toast: { w: 480, h: 0 },
  ask: { w: 440, h: 0 },
  open: { w: 620, h: 0 },
};

let hover = false;
let toast: TaskCard | null = null;
let toastTimer: number | undefined;
let clock: number | undefined;
let avatarKey = '';
let lastText = '';
let mode: Mode = 'idle';

function pickMode(): Mode {
  if (state.confirm) return 'ask';
  if (state.open) return 'open';
  if (state.voiceMode !== 'idle') return 'listen';
  if (busy()) return 'live';
  if (toast) return 'toast';
  if (state.note || hover) return 'peek';
  return state.settings.autoHide ? 'hidden' : 'idle';
}

/** Ajusta la forma al estado y al contenido, y avisa de qué zona recibe clics. */
export function layout() {
  if (!state.settings) return;
  const next = pickMode();
  const el = $('notch');
  if (next !== mode) {
    mode = next;
    el.dataset.mode = next;
  }
  const inner = next === 'open' ? $('panel') : next === 'ask' ? $('ask') : next === 'toast' ? $('toast') : null;
  const w = Math.min(SIZE[next].w, window.innerWidth - 24);
  const max = window.innerHeight - 30;
  document.documentElement.style.setProperty('--max-h', `${max}px`);
  const height = inner ? Math.min(max, inner.offsetHeight) : SIZE[next].h;
  el.style.width = `${w}px`;
  el.style.height = `${height}px`;
  // Escondido, basta con llevar el ratón al borde de arriba.
  api.setRect({ x: (window.innerWidth - w) / 2, y: 0, w, h: Math.max(height, next === 'hidden' ? 8 : 0) });
}

function liveText(): string {
  const card = cardsOf(workingAgent().id)[0];
  if (state.run.status === 'stopping') return 'Parando…';
  if (!card || card.state !== 'run') return 'Pensando…';
  const say = card.says[card.says.length - 1];
  if (say && !say.closed && say.text.trim()) return plainText(say.text).slice(0, 90);
  const step = card.steps[card.steps.length - 1];
  return step && (step.state === 'run' || !card.thinking) ? step.label : step ? 'Pensando el siguiente paso…' : 'Pensando…';
}

export function renderBar() {
  const a = workingAgent();
  const m = pickMode();
  const key = `${a.id}|${a.color}|${a.mascot}|${a.avatarDataUrl?.length ?? 0}`;
  if (key !== avatarKey) {
    avatarKey = key;
    $('barAvatar').innerHTML = avatarHtml(a);
    $('askAvatar').innerHTML = avatarHtml(a);
  }
  const text = state.note ? state.note
    : state.voiceMode === 'listening' ? 'Te escucho…'
    : state.voiceMode === 'transcribing' ? 'Entendiendo…'
    : m === 'live' ? liveText() : a.name;
  if (text !== lastText) {
    // Cada paso nuevo entra desde abajo; así se nota el ritmo sin tener que leer.
    const old = $('barText');
    const fresh = h('span', { class: 'bar-text', id: 'barText', title: text }, text);
    if (text.startsWith(lastText.slice(0, 12)) && lastText) fresh.style.animation = 'none';
    old.replaceWith(fresh);
    lastText = text;
  }
  const side = $('barSide');
  if (m === 'peek' && !state.note) side.replaceChildren(h('span', { class: 'muted' }, modelLabel(modelOf(a), claudeModels(a))), state.settings.openShortcut ? keycaps(state.settings.openShortcut) : '');
  else if (m !== 'live') side.replaceChildren();
  tick();
}

function tick() {
  const card = cardsOf(workingAgent().id)[0];
  if (busy() && card?.state === 'run') $('barSide').replaceChildren(h('span', { class: 'time' }, secs(Date.now() - card.startedAt)));
}

/** Enseña el resultado un rato en el notch recogido. */
export function showToast(card: TaskCard) {
  if (state.open) return;
  toast = card;
  const reply = card.says[card.says.length - 1]?.text ?? '';
  const ok = card.state === 'done';
  const count = card.steps.length;
  $('toast').replaceChildren(
    h('div', { class: `toast-mark ${ok ? 'ok' : 'bad'}` }, icon(ok ? 'check' : 'warn')),
    h('div', { class: 'toast-body' },
      h('div', { class: 'md' }, ok ? markdown(reply || 'Hecho.') : card.error?.text ?? 'No ha salido bien.'),
      h('div', { class: 'meta' },
        card.instant ? h('span', { class: 'instant' }, icon('bolt'), 'al instante') : card.ms !== undefined ? secs(card.ms) : '',
        !card.instant && count ? ` · ${count} ${count === 1 ? 'paso' : 'pasos'}` : '')),
  );
  armToast(Math.min(16_000, 4500 + reply.length * 45));
  layout();
}

function armToast(ms: number) {
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    if (hover) return armToast(1500);
    dismissToast();
  }, ms);
}

export function dismissToast() {
  toast = null;
  window.clearTimeout(toastTimer);
  layout();
}

export function renderAsk() {
  const c = state.confirm;
  if (!c) return;
  const who = state.settings.agents.find((a) => a.id === c.agentId)?.name ?? 'El agente';
  $('askTitle').textContent = c.title;
  $('askSub').textContent = `${who} necesita tu permiso`;
  $('askDetail').textContent = c.detail;
}

function theme() {
  const a = workingAgent();
  const lum = (hex: string) => {
    const n = parseInt(/^#?([0-9a-f]{6})$/i.exec(hex)?.[1] ?? '808080', 16);
    return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  };
  const accent = lum(a.color) > 0.85 ? '#f4fbff' : a.color;
  const root = document.documentElement.style;
  root.setProperty('--accent', accent);
  root.setProperty('--accent-fg', lum(accent) > 0.6 ? '#141216' : '#ffffff');
  document.body.classList.toggle('running', busy());
  document.body.classList.toggle('listening', state.voiceMode === 'listening');
  document.body.classList.toggle('transcribing', state.voiceMode === 'transcribing');
  document.body.classList.toggle('credits', usesCredits(modelOf(a)));
}

export function initNotch(open: (v: boolean) => void) {
  const el = $('notch');
  $('barStop').append(icon('stop'));
  const setHover = (v: boolean) => {
    if (hover === v) return;
    hover = v;
    if (v) api.warm(); // la sesión se prepara mientras acercas el ratón
    renderBar();
    layout();
  };
  el.addEventListener('mouseenter', () => setHover(true));
  el.addEventListener('mouseleave', () => setHover(false));
  api.onLeave(() => setHover(false));
  $('bar').addEventListener('click', () => open(true));
  $('toast').addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('a')) return;
    toast = null;
    open(true);
  });
  // El contenido manda en la altura: al crecer una respuesta, el notch crece con ella.
  const ro = new ResizeObserver(() => layout());
  for (const id of ['panel', 'toast', 'ask']) ro.observe($(id));
  window.addEventListener('resize', layout);
  clock = window.setInterval(() => busy() && tick(), 100);
  window.addEventListener('beforeunload', () => window.clearInterval(clock));
  subscribe(() => {
    theme();
    renderBar();
    renderAsk();
    layout();
  });
}

export function onOpened(v: boolean) {
  if (v !== state.open && state.settings.sounds) playSound(v ? 'open' : 'close', state.settings.soundVolume);
  state.open = v;
  if (v) {
    toast = null;
    window.clearTimeout(toastTimer);
  }
}
