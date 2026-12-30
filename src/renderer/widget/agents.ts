// Mis agentes: lista y editor.
import { DEFAULT_MODELS, PROVIDER_LABELS, modelLabel } from '../../shared/defaults';
import type { AgentProfile, ProviderId } from '../../shared/types';
import { PIPER_VOICES, type ElevenVoice } from '../../shared/voice';
import { avatarHtml } from '../common/mascots';
import { api, avatar, errText, h, icon } from './dom';
import { renderModels } from './models';
import { claudeModels, modelOf, save, state } from './store';
import { installControl, isInstalled, sample } from './talk';

const HINTS: Record<ProviderId, string> = {
  'claude-code': 'Tu suscripción Pro o Max, a través de Claude Code. Sin clave de API. Es el modo más rápido.',
  anthropic: 'Con tu clave de API de Anthropic. Se paga por uso, aparte de la suscripción.',
  openai: 'Con tu clave de API de OpenAI. Se paga por uso.',
  codex: 'Experimental: tu cuenta de ChatGPT a través de Codex CLI. Es bastante más lento que Claude.',
};

let editing: string | null = null;
let elevenCache: ElevenVoice[] | null = null;
export const forgetElevenVoices = () => (elevenCache = null);
export const editAgent = (id: string | null) => (editing = id);

export async function addAgent() {
  const a: AgentProfile = {
    id: Math.random().toString(36).slice(2, 10), name: 'Nuevo agente', provider: 'claude-code', model: DEFAULT_MODELS['claude-code'],
    color: '#7C6CF2', mascot: 'claude', effort: 'low', extraInstructions: '',
  };
  editing = a.id;
  await save({ agents: [...state.settings.agents, a] });
}

export function renderAgents(body: HTMLElement) {
  const a = state.settings.agents.find((x) => x.id === editing);
  if (a) return body.replaceChildren(editor(a, body));
  body.replaceChildren(
    ...state.settings.agents.map((x) => h('button', { class: 'agent-row', onclick: () => { editing = x.id; renderAgents(body); } },
      avatar(x, 'l'), h('span', { class: 'grow' }, h('b', {}, x.name), h('span', { class: 'hint' }, `${PROVIDER_LABELS[x.provider]} · ${modelLabel(modelOf(x), claudeModels(x))}`)), icon('right'))),
    h('button', { class: 'btn ghost wide', onclick: () => void addAgent() }, icon('plus'), 'Crear otro agente'));
}

function select<T extends string>(value: T, options: [T, string][], on: (v: T) => void) {
  const s = h('select', {}, ...options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
  s.addEventListener('change', () => on(s.value as T));
  return s;
}

function editor(a: AgentProfile, body: HTMLElement): HTMLElement {
  const d: AgentProfile = { ...a };
  const preview = h('div', { class: 'avatar xl', html: avatarHtml(d) });
  const refresh = () => (preview.innerHTML = avatarHtml(d));

  const name = h('input', { type: 'text', value: d.name, maxlength: 24 });
  name.addEventListener('input', () => (d.name = name.value));
  const color = h('input', { type: 'color', value: d.color });
  color.addEventListener('input', () => { d.color = color.value; refresh(); });
  const mascot = select(d.mascot, [['claude', 'Estrellita'], ['chatgpt', 'Nudito']], (v) => { d.mascot = v; refresh(); });
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', class: 'hidden' });
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    if (!f) return;
    if (f.size > 600_000) return alert('La imagen debe pesar menos de 600 KB.');
    const r = new FileReader();
    r.onload = () => { d.avatarDataUrl = String(r.result); refresh(); };
    r.readAsDataURL(f);
  });

  const modelBox = h('div');
  const hint = h('div', { class: 'hint' }, HINTS[d.provider]);
  const models = () => renderModels(modelBox, { agent: d, onModel: (m) => (d.model = m), onEffort: (e) => (d.effort = e) });
  const provider = select<ProviderId>(d.provider, (Object.keys(PROVIDER_LABELS) as ProviderId[]).map((p) => [p, PROVIDER_LABELS[p]]), (p) => {
    d.provider = p;
    d.model = DEFAULT_MODELS[p];
    hint.textContent = HINTS[p];
    if (p === 'anthropic' && !state.apiModels && state.settings.hasAnthropicKey) void api.apiModels().then((m) => { state.apiModels = m; models(); }, () => undefined);
    models();
  });
  models();

  const extra = h('textarea', { placeholder: 'Por ejemplo: usa siempre Firefox y contéstame en catalán.' });
  extra.value = d.extraInstructions;
  extra.addEventListener('input', () => (d.extraInstructions = extra.value));

  return h('div', { class: 'editor' },
    h('div', { class: 'who' }, preview, h('div', { class: 'grow' }, h('div', { class: 'field' }, h('label', {}, 'Nombre'), name),
      h('div', { class: 'inline' }, mascot, color,
        h('button', { class: 'btn ghost small', onclick: () => file.click() }, 'Tu imagen'),
        d.avatarDataUrl ? h('button', { class: 'btn ghost small', onclick: () => { delete d.avatarDataUrl; refresh(); } }, 'Quitar') : null, file))),
    h('div', { class: 'group' }, h('h3', {}, 'Cerebro'), h('div', { class: 'field' }, provider, hint), modelBox),
    h('div', { class: 'group' }, h('h3', {}, 'Personalidad'), h('div', { class: 'field' }, extra)),
    state.settings.ttsEngine === 'elevenlabs' ? h('div', { class: 'group' }, h('h3', {}, 'Voz de ElevenLabs'), elevenPicker(d)) : null,
    state.settings.ttsEngine !== 'system' ? h('div', { class: 'group' }, h('h3', {}, state.settings.ttsEngine === 'elevenlabs' ? 'Voz local (respaldo)' : 'Voz'), piperPicker(d)) : null,
    h('div', { class: 'foot' },
      state.settings.agents.length > 1 ? h('button', { class: 'btn danger', onclick: async () => {
        if (!confirm(`¿Borrar a ${a.name}?`)) return;
        editing = null;
        await save({ agents: state.settings.agents.filter((x) => x.id !== a.id) });
      } }, 'Borrar') : null,
      h('span', { class: 'grow' }),
      h('button', { class: 'btn ghost', onclick: () => { editing = null; renderAgents(body); } }, 'Cancelar'),
      h('button', { class: 'btn primary', onclick: async () => {
        if (!d.name.trim()) return name.focus();
        editing = null;
        await save({ agents: state.settings.agents.map((x) => (x.id === d.id ? { ...d, name: d.name.trim() } : x)) });
      } }, 'Guardar')));
}

function piperPicker(d: AgentProfile): HTMLElement {
  const box = h('div');
  const draw = () => {
    const v = PIPER_VOICES.find((x) => x.id === d.voice) ?? PIPER_VOICES[0];
    const speakers = state.voice?.voices[v.id]?.speakers ?? [];
    if (speakers.length > 1 && !speakers.includes(d.voiceSpeaker ?? '')) d.voiceSpeaker = speakers[0];
    box.replaceChildren(
      h('div', { class: 'inline' },
        select(v.id, PIPER_VOICES.map((x) => [x.id, `${x.label}${isInstalled(`voice:${x.id}`) ? '' : ' · sin descargar'}`]), (id) => { d.voice = id; d.voiceSpeaker = undefined; draw(); }),
        speakers.length > 1 ? select(d.voiceSpeaker!, speakers.map((s) => [s, s === 'F' ? 'Mujer' : s === 'M' ? 'Hombre' : s]), (s) => (d.voiceSpeaker = s)) : null,
        h('button', { class: 'btn ghost small', onclick: () => sample(d.name, (l) => api.speak(d.id, l, { voice: v.id, speaker: d.voiceSpeaker })) }, 'Probar')),
      ...(isInstalled(`voice:${v.id}`) ? [] : [installControl([`voice:${v.id}`], 'Esta voz no está descargada', v.sizeMb)]),
      ...(state.voice?.piper ? [] : [h('div', { class: 'hint' }, 'Hasta que instales Piper (Ajustes → Voz) se usa la voz de Windows.')]));
  };
  draw();
  return box;
}

function elevenPicker(d: AgentProfile): HTMLElement {
  const box = h('div');
  const draw = (error = '') => {
    if (!state.settings.hasElevenLabsKey) return box.replaceChildren(h('div', { class: 'hint' }, 'Guarda tu clave de ElevenLabs en Ajustes → Cuentas para elegir voz.'));
    if (error) return box.replaceChildren(h('div', { class: 'inline' }, h('span', { class: 'hint grow' }, error), h('button', { class: 'btn ghost small', onclick: () => void load() }, 'Reintentar')));
    if (!elevenCache) return box.replaceChildren(h('div', { class: 'hint' }, 'Cargando tus voces…'));
    const list = elevenCache;
    box.replaceChildren(h('div', { class: 'inline' },
      select(d.elevenVoiceId ?? '', [['', 'Elige una voz'], ...list.map((v): [string, string] => [v.id, v.description ? `${v.name} · ${v.description}` : v.name])], (id) => {
        d.elevenVoiceId = id || undefined;
        d.elevenVoiceName = list.find((v) => v.id === id)?.name;
      }),
      h('button', { class: 'btn ghost small', onclick: () => d.elevenVoiceId && sample(d.name, (l) => api.speak(d.id, l, { elevenVoiceId: d.elevenVoiceId })) }, 'Probar')));
  };
  const load = async () => {
    draw();
    if (elevenCache || !state.settings.hasElevenLabsKey) return;
    try {
      elevenCache = await api.elevenVoices();
      draw();
    } catch (e) {
      draw(errText(e));
    }
  };
  void load();
  return box;
}

