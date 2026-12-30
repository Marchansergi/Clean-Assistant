// Arranque de la vista: conecta los módulos entre sí y con el proceso principal.
import { renderAgents } from './agents';
import { $, api, avatar, errText, h, icon } from './dom';
import { initFeed, onAgentEvent, refreshClaude, renderFeed } from './feed';
import { initModels, toggleModels } from './models';
import { initNotch, layout, onOpened } from './notch';
import { TABS, renderSettings, type Tab } from './settings';
import { activeAgent, agentById, busy, emit, save, state, subscribe, type View } from './store';
import { initTalk, note, refreshVoice, speak, speaker, talk } from './talk';

let tab: Tab = 'general';
let back = -1; // posición al recorrer peticiones anteriores con ↑
const prompt = $<HTMLTextAreaElement>('prompt');

const open = (v: boolean) => void api.setExpanded(v);

// ---------- cabecera ----------

function renderAgentsBar() {
  $('agents').replaceChildren(
    ...state.settings.agents.map((a, i) => h('button', {
      class: `agent-tab ${a.id === state.settings.activeAgentId ? 'on' : ''}`, role: 'tab', title: i < 9 ? `${a.name} (Ctrl+${i + 1})` : a.name, disabled: busy(), onclick: () => void selectAgent(a.id),
    }, avatar(a, 's'), h('span', {}, a.name))));
}

async function selectAgent(id: string) {
  if (id === state.settings.activeAgentId || busy()) return;
  await save({ activeAgentId: id });
  api.warm();
  prompt.focus();
}

// ---------- vistas ----------

function setView(v: View, t?: Tab) {
  if (t) tab = t;
  state.view = v;
  toggleModels(false);
  renderPage();
  emit('view');
  if (v === 'home') prompt.focus();
}

function renderPage() {
  const home = state.view === 'home';
  $('home').classList.toggle('hidden', !home);
  $('page').classList.toggle('hidden', home);
  if (home) return;
  $('pageTitle').textContent = state.view === 'agents' ? 'Mis agentes' : 'Ajustes';
  const go = (label: string, on: boolean, fn: () => void) => h('button', { class: on ? 'on' : '', onclick: fn }, label);
  $('tabs').replaceChildren(
    ...TABS.map(([id, label]) => go(label, state.view === 'settings' && tab === id, () => setView('settings', id))),
    go('Mis agentes', state.view === 'agents', () => setView('agents')));
  const body = $('pageBody');
  if (state.view === 'agents') renderAgents(body);
  else renderSettings(body, tab);
}

// ---------- escribir ----------

function autoGrow() {
  prompt.style.height = 'auto';
  prompt.style.height = `${Math.min(132, prompt.scrollHeight)}px`;
  $('composer').classList.toggle('has-text', !!prompt.value.trim());
  layout();
}

function renderComposer() {
  const b = busy();
  document.body.classList.toggle('busy', b);
  prompt.placeholder = b ? `${agentById(state.run.agentId)?.name ?? 'El agente'} está trabajando…` : `Pídele algo a ${activeAgent().name}…`;
  prompt.disabled = b;
  $('micBtn').title = `Hablar${state.settings.talkShortcut ? ` (${state.settings.talkShortcut.replace('Control', 'Ctrl').replace('Space', 'Espacio').replace(/\+/g, ' + ')})` : ''}`;
}

async function send(text = prompt.value) {
  const t = text.trim();
  if (!t) return;
  const a = activeAgent();
  if ((a.provider === 'anthropic' && !state.settings.hasAnthropicKey) || (a.provider === 'openai' && !state.settings.hasOpenAIKey)) {
    note('Falta la clave de API. Guárdala aquí.');
    if (!state.open) open(true);
    return setView('settings', 'cuentas');
  }
  prompt.value = '';
  back = -1;
  autoGrow();
  speaker.stop();
  try {
    // Se recoge solo: lo que importa ahora es ver tu pantalla.
    if (state.open) open(false);
    await api.runTask(a.id, t);
  } catch (e) {
    note(errText(e));
  }
}

function recall(dir: 1 | -1): boolean {
  const list = state.settings.recents;
  const i = back + dir;
  if (i < -1 || i >= list.length) return false;
  back = i;
  prompt.value = i < 0 ? '' : list[i];
  autoGrow();
  prompt.setSelectionRange(prompt.value.length, prompt.value.length);
  return true;
}

function stop() {
  speaker.stop();
  void api.stopTask();
}

// ---------- permisos ----------

async function answer(ok: boolean) {
  const c = state.confirm;
  if (!c) return;
  state.confirm = null;
  emit('notch');
  await api.respondConfirm(c.id, ok);
}

// ---------- arranque ----------

async function init() {
  [state.settings, state.usage] = await Promise.all([api.getSettings(), api.usage(), refreshVoice()]);

  $('micBtn').append(icon('mic'));
  $('sendBtn').append(icon('send'));
  $('stopBtn').append(icon('stop'));
  $('newBtn').append(icon('compose'));
  $('gearBtn').append(icon('gear'));
  $('closeBtn').append(icon('up'));
  $('backBtn').append(icon('back'));

  initNotch(open);
  initModels();
  initFeed({ send: (t) => void send(t), speak, settings: () => setView('settings', 'permisos') });
  initTalk({
    heard: (text, now) => {
      if (now) return void send(text);
      prompt.value = text;
      autoGrow();
      setView('home');
      open(true);
    },
    needsInstall: () => {
      note('Primero descarga el reconocimiento de voz');
      open(true);
      setView('settings', 'voz');
    },
    error: (t) => note(t, 7000),
  }, () => state.view !== 'home' && renderPage());

  subscribe((t) => {
    if (t === 'all') {
      renderAgentsBar();
      if (state.view === 'agents') renderPage();
    }
    if (t === 'all' || t === 'notch') renderComposer();
  });

  $('closeBtn').addEventListener('click', () => open(false));
  $('gearBtn').addEventListener('click', () => setView(state.view === 'home' ? 'settings' : 'home'));
  $('backBtn').addEventListener('click', () => setView('home'));
  $('newBtn').addEventListener('click', () => {
    if (busy()) return;
    state.cards.set(activeAgent().id, []);
    void api.clearHistory(activeAgent().id).then(() => api.warm());
    setView('home');
  });
  $('micBtn').addEventListener('click', () => void talk());
  $('sendBtn').addEventListener('click', () => void send());
  $('stopBtn').addEventListener('click', stop);
  $('barStop').addEventListener('click', (e) => { e.stopPropagation(); stop(); });
  $('askYes').addEventListener('click', () => void answer(true));
  $('askNo').addEventListener('click', () => void answer(false));

  prompt.addEventListener('input', () => { back = -1; autoGrow(); });
  prompt.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void send();
    } else if (e.key === 'ArrowUp' && (back >= 0 || !prompt.value) && recall(1)) e.preventDefault();
    else if (e.key === 'ArrowDown' && back >= 0 && recall(-1)) e.preventDefault();
  });
  document.addEventListener('keydown', (e) => {
    if (state.confirm) {
      // Aprobar exige un clic: un Enter que ibas a pulsar en otra cosa no debe autorizar un pago.
      if (e.key === 'Escape') void answer(false);
      if (e.key === 'Enter') e.preventDefault();
      return;
    }
    if (e.key === 'Escape') {
      if (!$('models').classList.contains('hidden')) toggleModels(false);
      else if (state.view !== 'home') setView('home');
      else open(false);
    }
    const n = Number(e.key);
    if (e.ctrlKey && n >= 1 && n <= state.settings.agents.length) void selectAgent(state.settings.agents[n - 1].id);
  });

  api.onRunState((s) => { state.run = s; emit(); });
  api.onAgentEvent((m) => onAgentEvent(m.agentId, m.taskId, m.event));
  api.onUsage((u) => { state.usage = u; emit('notch'); });
  api.onSettings((s) => { state.settings = s; emit(); });
  api.onClaudeStatus((s) => {
    state.claude = s;
    if (s.loggedIn) note('Conectado. Ya puedes pedirme cosas');
    renderFeed();
  });
  api.onConfirm((r) => { state.confirm = r; emit('notch'); });
  api.onConfirmCancel((id) => {
    if (state.confirm?.id !== id) return;
    state.confirm = null;
    emit('notch');
  });
  api.onExpanded((v) => {
    onOpened(v);
    if (v) {
      api.warm();
      if (state.claude && !(state.claude.installed && state.claude.loggedIn)) void refreshClaude();
    } else toggleModels(false);
    emit('notch');
    if (v && state.view === 'home') prompt.focus();
  });
  // Clic fuera: se recoge si no hay nada a medias.
  api.onBlur(() => {
    if (state.open && !busy() && !state.confirm && state.view === 'home' && !prompt.value.trim()) open(false);
  });

  autoGrow();
  emit();
  document.body.classList.add('ready');
  await refreshClaude();
  if (!state.settings.welcomed) {
    // La primera vez se presenta abierto, con lo que falte por conectar a la vista.
    await save({ welcomed: true });
    open(true);
  }
}

void init();
