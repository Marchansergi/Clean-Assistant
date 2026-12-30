// Ajustes por pestañas.
import type { ConfirmMode, ProviderId, SecretName, Settings, Speed } from '../../shared/types';
import { ELEVEN_MODELS, STT_MODELS } from '../../shared/voice';
import { forgetElevenVoices } from './agents';
import { api, errText, h } from './dom';
import { playSound } from './sounds';
import { save, saveSoon, state } from './store';
import { installControl, isInstalled } from './talk';

export type Tab = 'general' | 'voz' | 'permisos' | 'cuentas';
export const TABS: [Tab, string][] = [['general', 'General'], ['voz', 'Voz'], ['permisos', 'Permisos'], ['cuentas', 'Cuentas']];

type Key<T> = { [K in keyof Settings]: Settings[K] extends T ? K : never }[keyof Settings];

const group = (title: string, ...c: (HTMLElement | null)[]) => h('div', { class: 'group' }, h('h3', {}, title), ...c);
const field = (label: string, ...c: (HTMLElement | null)[]) => h('div', { class: 'field' }, h('label', {}, label), ...c);
const hint = (t: string) => h('div', { class: 'hint' }, t);

function toggle(label: string, text: string, key: Key<boolean>) {
  const input = h('input', { type: 'checkbox', checked: state.settings[key] });
  input.addEventListener('change', () => void save({ [key]: input.checked }));
  return h('label', { class: 'toggle' }, h('span', { class: 'grow' }, h('b', {}, label), h('span', { class: 'hint' }, text)), h('span', { class: 'switch' }, input, h('i')));
}

function choice<K extends keyof Settings>(key: K, options: [Settings[K] & (string | number), string][], after?: () => void) {
  const s = h('select', {}, ...options.map(([v, l]) => h('option', { value: String(v), selected: v === state.settings[key] }, l)));
  s.addEventListener('change', () => {
    const v = options.find(([x]) => String(x) === s.value)![0];
    void save({ [key]: v } as Partial<Settings>).then(after);
  });
  return s;
}

function range(label: string, key: Key<number>, min: number, max: number, step: number, show: (v: number) => string, done?: (v: number) => void) {
  const val = h('span', { class: 'hint' }, show(state.settings[key]));
  const input = h('input', { type: 'range', min, max, step, value: state.settings[key] });
  input.addEventListener('input', () => {
    val.textContent = show(Number(input.value));
    saveSoon({ [key]: Number(input.value) });
  });
  input.addEventListener('change', () => done?.(Number(input.value)));
  return h('div', { class: 'field' }, h('div', { class: 'inline' }, h('label', { class: 'grow' }, label), val), input);
}

/** Campo de atajo: se pulsa la combinación en vez de escribirla. */
function shortcut(label: string, key: 'openShortcut' | 'talkShortcut' | 'stopShortcut', text: string) {
  const input = h('input', { type: 'text', value: pretty(state.settings[key]), readonly: true, class: 'shortcut', placeholder: 'Sin atajo' });
  input.addEventListener('focus', () => (input.value = 'Pulsa la combinación…'));
  input.addEventListener('blur', () => (input.value = pretty(state.settings[key])));
  input.addEventListener('keydown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') return input.blur();
    if (e.key === 'Backspace' && key !== 'stopShortcut') {
      void save({ [key]: '' });
      return input.blur();
    }
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    const k = e.code === 'Space' ? 'Space' : /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit\d$/.test(e.code) ? e.code.slice(5) : /^F\d+$/.test(e.key) ? e.key : '';
    const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
    if (!k || (!mods.length && !/^F\d+$/.test(k))) return;
    void save({ [key]: [...mods, k].join('+') });
    input.blur();
  });
  return field(label, input, hint(text));
}
const pretty = (a: string) => a.replace('Control', 'Ctrl').replace('Shift', 'Mayús').replace('Space', 'Espacio').replace('Super', 'Win').replace(/\+/g, ' + ');

function general(redraw: () => void): HTMLElement[] {
  const about = h('textarea', { placeholder: 'Me gusta el indie español y el lo-fi. Uso Firefox. Vivo en Valencia.' });
  about.value = state.settings.aboutMe;
  about.addEventListener('input', () => saveSoon({ aboutMe: about.value }));
  const screens = hint('Buscando pantallas…');
  void api.listScreens().then((l) => screens.replaceChildren(...l.map((x) => h('div', {}, x))));
  const learned = hint('');
  void api.recipeCount().then((n) => (learned.textContent = n ? `Ha aprendido ${n} ${n === 1 ? 'tarea' : 'tareas'}.` : 'Todavía no ha aprendido ninguna.'));
  return [
    group('Sobre ti', field('Qué deben saber de ti', about, hint('Lo usan para acertar contigo, por ejemplo con la música. No pongas contraseñas.'))),
    group('Velocidad',
      field('Movimiento del cursor', choice<'speed'>('speed', [['turbo', 'Turbo: lo más rápido'], ['normal', 'Normal: se sigue mejor con la vista'], ['cine', 'Cine: lento, para enseñarlo']] as [Speed, string][])),
      toggle('Órdenes al instante', '«Abre Spotify» o «sube el volumen» se hacen sin preguntar a la IA.', 'instant'),
      toggle('Aprender de lo que sale bien', 'Guarda en este PC cada petición y sus pasos para repetirla antes. No guarda los textos que escribe.', 'learn'),
      h('div', { class: 'inline' }, h('span', { class: 'grow' }, learned), h('button', { class: 'btn ghost small', onclick: () => void api.clearRecipes().then(redraw) }, 'Olvidar'))),
    group('Notch',
      shortcut('Atajo para abrirlo', 'openShortcut', 'Funciona desde cualquier programa.'),
      toggle('Esconder cuando no se usa', 'Vuelve al llevar el ratón al borde de arriba.', 'autoHide'),
      toggle('Sonidos', 'Al abrir, cerrar y terminar una tarea.', 'sounds'),
      state.settings.sounds ? range('Volumen', 'soundVolume', 0, 100, 5, (v) => `${v} %`, (v) => playSound('done', v)) : null,
      state.settings.recents.length ? h('div', { class: 'inline' }, h('span', { class: 'hint grow' }, 'Las peticiones recientes se guardan solo en este PC.'), h('button', { class: 'btn ghost small', onclick: () => void save({ recents: [] }).then(redraw) }, 'Borrar recientes')) : null),
    group('Pantallas', toggle('Usar todas las pantallas', 'Trabaja en el monitor donde esté cada ventana.', 'multiScreen'), screens),
    group('Mientras trabaja',
      toggle('Devolverte el ratón', 'Tras cada clic, tu puntero vuelve a donde estaba.', 'returnCursor'),
      toggle('Teclado en pantalla', 'Ves lo que va escribiendo.', 'showKeyboard'),
      toggle('Ocultarse en las capturas', 'El agente ve lo que hay debajo del notch y de su cursor. Tampoco saldrán en tus grabaciones de pantalla.', 'hideFromCapture'),
      field('Detalle de las capturas', choice('captureMaxEdge', [[1024, 'Ligero'], [1366, 'Normal'], [1568, 'Alto'], [2000, 'Máximo']]))),
    group('Windows', toggle('Abrir al encender el PC', 'El notch aparece al iniciar sesión.', 'openAtLogin'),
      h('button', { class: 'btn danger wide', onclick: () => void api.quit() }, 'Cerrar Clean Assistant')),
  ];
}

function voz(redraw: () => void): HTMLElement[] {
  const s = state.settings;
  const model = STT_MODELS.find((m) => m.id === s.sttModel) ?? STT_MODELS[0];
  const mic = h('select', {}, h('option', { value: '' }, 'El predeterminado de Windows'));
  void navigator.mediaDevices.enumerateDevices().then((devs) => {
    for (const d of devs.filter((x) => x.kind === 'audioinput' && x.deviceId !== 'default' && x.deviceId !== 'communications')) mic.append(h('option', { value: d.deviceId, selected: d.deviceId === s.micDeviceId }, d.label || 'Micrófono'));
  });
  mic.addEventListener('change', () => void save({ micDeviceId: mic.value }));
  return [
    group('Hablarles',
      hint('Pulsa el micro o el atajo y habla; al callarte se ponen a ello. Se procesa en tu PC: tu voz no sale de él.'),
      installControl(['whisper', `stt:${model.id}`], 'El reconocimiento de voz no está instalado', 8 + model.sizeMb),
      shortcut('Atajo para hablar', 'talkShortcut', 'Mientras trabajan, di «para» para detenerlos, o dales otra orden.'),
      field('Precisión', choice('sttModel', STT_MODELS.map((m) => [m.id, `${m.label} · ~${m.sizeMb} MB${isInstalled(`stt:${m.id}`) ? '' : ' · sin descargar'}`]), redraw)),
      field('Idioma', choice('sttLanguage', [['es', 'Español'], ['auto', 'Detectarlo solo']])),
      field('Micrófono', mic),
      toggle('Enviar al terminar de hablar', 'Si lo quitas, el texto se queda escrito para que lo revises.', 'voiceAutoSend')),
    group('Que te contesten',
      toggle('Leer las respuestas', 'En voz alta.', 'voiceReplies'),
      field('Voz', choice('ttsEngine', [['piper', 'Piper: natural, en tu PC'], ['elevenlabs', 'ElevenLabs: la mejor, de pago'], ['system', 'La de Windows: sin descargas']], redraw)),
      s.ttsEngine === 'elevenlabs' ? field('Modelo de ElevenLabs', choice('elevenModel', ELEVEN_MODELS.map((m) => [m.id, m.label])),
        hint(s.hasElevenLabsKey ? 'Lo que dicen se envía a ElevenLabs y gasta tus créditos. Si falla, hablan con la voz local.' : 'Guarda antes tu clave en la pestaña Cuentas.')) : null,
      s.ttsEngine !== 'system' && !isInstalled('piper') ? installControl(['piper'], 'Piper no está instalado', 22) : null,
      s.ttsEngine !== 'system' ? hint('La voz de cada agente se elige en «Mis agentes».') : null,
      range('Volumen', 'ttsVolume', 0, 100, 5, (v) => `${v} %`),
      range('Velocidad', 'ttsRate', 0.6, 1.6, 0.05, (v) => `${v.toFixed(2).replace('.', ',')}×`)),
  ];
}

const MODES: [ConfirmMode, string, string][] = [
  ['smart', 'Solo en lo delicado', 'Pregunta antes de pagar, borrar, enviar o publicar. El resto lo hace solo.'],
  ['keyboard', 'Antes de escribir', 'Te enseña el plan cuando va a teclear algo. Más lento.'],
  ['always', 'Antes de todo', 'Te enseña cada plan antes de empezar. Lo más lento.'],
  ['never', 'Nunca', 'No pregunta nada, ni siquiera al pagar o borrar. Bajo tu responsabilidad.'],
];

function permisos(redraw: () => void): HTMLElement[] {
  const max = h('input', { type: 'number', min: 1, max: 500, value: state.settings.maxSteps });
  max.addEventListener('change', () => void save({ maxSteps: Number(max.value) }));
  return [
    group('Cuándo te pide permiso', ...MODES.map(([v, l, t]) => h('button', { class: `option ${state.settings.confirmMode === v ? 'on' : ''} ${v === 'never' ? 'risky' : ''}`, onclick: () => void save({ confirmMode: v }).then(redraw) }, h('i', { class: 'radio' }), h('span', { class: 'grow' }, h('b', {}, l), h('span', { class: 'hint' }, t))))),
    group('Siempre activo', hint('Nunca escribe en campos de contraseña, y no puede usar ventanas que se ejecutan como administrador.')),
    group('Parar',
      shortcut('Atajo para detener', 'stopShortcut', 'También vale pulsar Esc dos veces seguidas, desde cualquier sitio.'),
      field('Máximo de consultas a la IA por tarea', max, hint('Si llega ahí sin terminar, para y te avisa.'))),
  ];
}

function keyField(label: string, name: SecretName, has: boolean, link: string, redraw: () => void) {
  const input = h('input', { type: 'password', placeholder: has ? 'Guardada' : 'Pega aquí tu clave', autocomplete: 'off' });
  const set = async (v: string) => {
    try {
      state.settings = await api.setSecret(name, v);
      if (name === 'elevenlabs') forgetElevenVoices();
      if (name === 'anthropic') state.apiModels = null;
      redraw();
    } catch (e) {
      alert(errText(e));
    }
  };
  return field(label, h('div', { class: 'inline' }, input, h('button', { class: 'btn primary small', onclick: () => input.value.trim() && void set(input.value) }, 'Guardar'),
    has ? h('button', { class: 'btn ghost small', onclick: () => void set('') }, 'Borrar') : null),
  h('div', { class: 'hint' }, 'Consíguela en ', h('a', { href: link, target: '_blank' }, new URL(link).host)));
}

function cli(label: string, key: 'claudeCliPath' | 'codexCliPath', provider: ProviderId) {
  const input = h('input', { type: 'text', value: state.settings[key], spellcheck: 'false' });
  input.addEventListener('change', () => void save({ [key]: input.value.trim() }));
  const st = h('span', { class: 'hint' }, 'Comprobando…');
  const login = h('button', { class: 'btn primary small hidden', onclick: () => void api.claudeLogin().catch((e) => alert(errText(e))) }, 'Iniciar sesión');
  const check = async () => {
    st.textContent = 'Comprobando…';
    const r = await api.checkCli(provider);
    st.textContent = r.ok ? `Listo · ${r.message}` : r.message;
    st.className = `hint ${r.ok ? 'good' : 'bad'}`;
    login.classList.toggle('hidden', r.ok || provider !== 'claude-code');
  };
  void check();
  return field(label, h('div', { class: 'inline' }, h('span', { class: 'grow' }, st), login, h('button', { class: 'btn ghost small', onclick: () => void check() }, 'Comprobar')),
    h('details', {}, h('summary', {}, 'Ruta del programa'), input));
}

function cuentas(redraw: () => void): HTMLElement[] {
  const s = state.settings;
  return [
    group('Con tu suscripción', cli('Claude (Pro o Max)', 'claudeCliPath', 'claude-code'), cli('ChatGPT, con Codex (experimental)', 'codexCliPath', 'codex')),
    group('Con clave de API (pago por uso)',
      s.encryptionAvailable ? null : h('div', { class: 'error' }, 'Windows no permite cifrar ahora mismo, así que no se pueden guardar claves.'),
      keyField('Anthropic', 'anthropic', s.hasAnthropicKey, 'https://platform.claude.com/settings/keys', redraw),
      keyField('OpenAI', 'openai', s.hasOpenAIKey, 'https://platform.openai.com/api-keys', redraw),
      keyField('ElevenLabs (voces)', 'elevenlabs', s.hasElevenLabsKey, 'https://elevenlabs.io/app/settings/api-keys', redraw),
      hint('Se guardan cifradas en este PC.')),
  ];
}

const RENDER: Record<Tab, (r: () => void) => HTMLElement[]> = { general, voz, permisos, cuentas };

export function renderSettings(body: HTMLElement, tab: Tab) {
  const redraw = () => {
    const top = body.scrollTop;
    body.replaceChildren(...RENDER[tab](redraw));
    body.scrollTop = top;
  };
  redraw();
}
