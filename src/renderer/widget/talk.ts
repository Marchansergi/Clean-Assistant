// Hablar con los agentes y que contesten: micrófono, transcripción y lectura en voz alta.
import type { VoiceComponent, VoiceProgress } from '../../shared/voice';
import { api, errText, h } from './dom';
import { plainText } from './markdown';
import { playSound } from './sounds';
import { activeAgent, busy, emit, state } from './store';
import { Listener, Speaker, encodeWav, isStopCommand } from './voice';

const listener = new Listener();
export const speaker = new Speaker({
  onLevel: (lvl) => {
    document.body.style.setProperty('--lvl', String(lvl));
    // La boca se abre con el volumen de la voz.
    for (const m of document.querySelectorAll<SVGElement>('.bar-avatar .mouth, .agents .on .mouth')) m.style.transform = `scaleY(${1 + lvl * 1.7})`;
  },
  onTalking: (on) => document.body.classList.toggle('talking', on),
});

export interface TalkHooks {
  /** Lo que se ha entendido, listo para enviarse o revisarse. */
  heard: (text: string, sendNow: boolean) => void;
  needsInstall: () => void;
  error: (text: string) => void;
}
let hooks: TalkHooks;
let noteTimer: number | undefined;

export function note(text: string, ms = 4500) {
  state.note = text;
  window.clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => {
    state.note = '';
    emit('notch');
  }, ms);
  emit('notch');
}

function setMode(m: typeof state.voiceMode) {
  state.voiceMode = m;
  emit('notch');
}

export function speak(agentId: string, text: string) {
  const t = plainText(text);
  if (!state.settings.voiceReplies || !t) return;
  speaker.say(t, () => api.speak(agentId, t), state.settings.ttsVolume, state.settings.ttsRate);
}

/** Pulsar el micro o el atajo: empieza a escuchar, o termina si ya estaba escuchando. */
export async function talk() {
  if (state.voiceMode === 'listening') return listener.stop();
  if (state.voiceMode === 'transcribing') return;
  speaker.stop();
  api.warm();
  if (!state.voice?.whisper || !state.voice.sttModels[state.settings.sttModel]) return hooks.needsInstall();
  setMode('listening');
  if (state.settings.sounds) playSound('open', state.settings.soundVolume * 0.6);
  try {
    const samples = await listener.listen({
      deviceId: state.settings.micDeviceId || undefined,
      onLevel: (lvl) => document.body.style.setProperty('--lvl', String(lvl)),
    });
    if (!samples) {
      setMode('idle');
      return note('No te he oído');
    }
    setMode('transcribing');
    const text = await api.transcribe(encodeWav(samples));
    setMode('idle');
    if (!text) return note('No te he entendido');
    if (busy() && isStopCommand(text)) {
      note('Vale, paro');
      return void api.stopTask();
    }
    // Si hablas mientras trabaja, la orden nueva sustituye a la que estaba haciendo.
    hooks.heard(text, state.settings.voiceAutoSend || busy());
  } catch (e) {
    setMode('idle');
    hooks.error(errText(e));
  }
}

export async function refreshVoice() {
  state.voice = await api.voiceStatus();
}

export function isInstalled(c: VoiceComponent): boolean {
  const v = state.voice;
  if (!v) return false;
  if (c === 'piper') return v.piper;
  if (c === 'whisper') return v.whisper;
  if (c.startsWith('voice:')) return !!v.voices[c.slice(6)]?.installed;
  if (c.startsWith('stt:')) return !!v.sttModels[c.slice(4)];
  return false;
}

const mb = (n: number) => `${Math.round(n / 1048576)} MB`;

function progressText(p: VoiceProgress): string {
  switch (p.phase) {
    case 'download': return p.total ? `Descargando ${mb(p.received ?? 0)} de ${mb(p.total)} (${Math.round(((p.received ?? 0) / p.total) * 100)} %)` : `Descargando ${mb(p.received ?? 0)}…`;
    case 'verify': return 'Comprobando el archivo…';
    case 'extract': return 'Descomprimiendo…';
    case 'done': return 'Instalado';
    case 'error': return `No se ha podido: ${p.message ?? 'error desconocido'}`;
  }
}

/** Botón «Descargar» con barra de progreso, o «Instalado». */
export function installControl(components: VoiceComponent[], label: string, sizeMb: number): HTMLElement {
  const done = components.every(isInstalled);
  const status = h('span', { class: 'hint grow' }, done ? 'Instalado' : `${label} (~${sizeMb} MB)`);
  return h('div', { class: 'field', 'data-components': components.join(' ') },
    h('div', { class: 'inline' }, status,
      done ? null : h('button', { class: 'btn primary small', onclick: async (e: Event) => {
        const b = e.target as HTMLButtonElement;
        b.disabled = true;
        try {
          for (const c of components) if (!isInstalled(c)) await api.installVoice(c);
        } catch (err) {
          status.textContent = `No se ha podido: ${errText(err)}`;
          b.disabled = false;
        }
      } }, 'Descargar')),
    done ? null : h('div', { class: 'bar-track' }, h('i')));
}

export function initTalk(hk: TalkHooks, onInstalled: () => void) {
  hooks = hk;
  api.onTalk(() => void talk());
  api.onVoiceNote((t) => note(t, 6000));
  api.onVoiceProgress((p) => {
    for (const el of document.querySelectorAll<HTMLElement>('[data-components]')) {
      if (!el.dataset.components!.split(' ').includes(p.component)) continue;
      const status = el.querySelector('.hint');
      if (status) status.textContent = progressText(p);
      const bar = el.querySelector<HTMLElement>('.bar-track > i');
      if (bar && p.phase === 'download' && p.total) bar.style.width = `${((p.received ?? 0) / p.total) * 100}%`;
      if (bar && p.phase !== 'download' && p.phase !== 'error') bar.style.width = '100%';
    }
    if (p.phase === 'done' || p.phase === 'error') void refreshVoice().then(onInstalled);
  });
}

/** Frase de muestra para probar una voz. */
export function sample(agentName: string, get: (line: string) => Promise<Uint8Array | null>) {
  speaker.stop();
  const line = `¡Hola! Soy ${agentName || activeAgent().name}. ¿Qué hacemos hoy?`;
  speaker.say(line, () => get(line), state.settings.ttsVolume, state.settings.ttsRate);
}
