// Tipos compartidos entre el proceso principal, los preloads y las vistas.

export type ProviderId = 'anthropic' | 'openai' | 'claude-code' | 'codex';
export type MascotId = 'claude' | 'chatgpt';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
/** smart = solo antes de pagar, borrar, enviar o publicar. */
export type ConfirmMode = 'never' | 'smart' | 'keyboard' | 'always';
/** Ritmo visual del cursor y del teclado del agente. */
export type Speed = 'turbo' | 'normal' | 'cine';
export type StepIcon = 'open' | 'window' | 'click' | 'type' | 'scroll' | 'wait' | 'look';
export type StepState = 'run' | 'ok' | 'fail';

export interface AgentProfile {
  id: string;
  name: string;
  provider: ProviderId;
  /** Vacío = modelo por defecto del proveedor. */
  model: string;
  /** Color del cursor y del acento visual. */
  color: string;
  mascot: MascotId;
  /** Imagen propia opcional (data URL) que sustituye a la mascota. */
  avatarDataUrl?: string;
  /** low = lo más rápido. */
  effort: Effort;
  extraInstructions: string;
  /** Voz de Piper (id del catálogo). Vacío = la primera instalada. */
  voice?: string;
  /** Hablante dentro de la voz, si tiene varios (p. ej. "F" o "M"). */
  voiceSpeaker?: string;
  /** Voz de ElevenLabs (voice_id) y su nombre, para mostrarlo sin consultar la API. */
  elevenVoiceId?: string;
  elevenVoiceName?: string;
}

export interface Settings {
  agents: AgentProfile[];
  activeAgentId: string;
  /** Lo que el agente sabe de ti: gustos, idioma, apps que usas... */
  aboutMe: string;
  confirmMode: ConfirmMode;
  maxSteps: number;
  /** Devuelve tu ratón a donde estaba después de cada acción del agente. */
  returnCursor: boolean;
  speed: Speed;
  showKeyboard: boolean;
  /** Oculta la capa del cursor y del teclado digital de las capturas que ve el agente. */
  hideFromCapture: boolean;
  stopShortcut: string;
  /** Lado mayor máximo de las capturas enviadas al modelo (px). */
  captureMaxEdge: number;
  claudeCliPath: string;
  codexCliPath: string;
  /** Abrir la app al iniciar sesión en Windows. */
  openAtLogin: boolean;
  /** Permitir que el agente use todas las pantallas (si no, solo la principal). */
  multiScreen: boolean;
  /** Sonido al abrir y cerrar el notch. */
  sounds: boolean;
  /** Volumen de los sonidos (0-100). */
  soundVolume: number;
  /** Los agentes leen en voz alta lo que dicen. */
  voiceReplies: boolean;
  /** Motor de voz: Piper (local), ElevenLabs (API, de pago) o la voz de Windows (sin descargas). */
  ttsEngine: 'piper' | 'elevenlabs' | 'system';
  /** Modelo de ElevenLabs (id de ELEVEN_MODELS). */
  elevenModel: string;
  ttsVolume: number;
  /** Velocidad de habla (1 = normal). */
  ttsRate: number;
  /** Modelo de reconocimiento de voz (id de STT_MODELS). */
  sttModel: string;
  /** Idioma en el que hablas ('es' o 'auto'). */
  sttLanguage: string;
  /** Atajo global para hablar con el agente. */
  talkShortcut: string;
  /** Lanzar la tarea en cuanto terminas de hablar (si no, se queda escrita para revisarla). */
  voiceAutoSend: boolean;
  /** Micrófono elegido (vacío = el predeterminado de Windows). */
  micDeviceId: string;
  /** Atajo global para abrir el notch y escribir. */
  openShortcut: string;
  /** Órdenes sencillas ("abre Spotify", "siguiente canción") sin pasar por la IA. */
  instant: boolean;
  /** Recordar los pasos que funcionaron para repetirlos más rápido. */
  learn: boolean;
  /** Esconder el notch cuando no se usa (vuelve al acercar el ratón arriba). */
  autoHide: boolean;
  /** Últimas peticiones y las que has fijado, para repetirlas con un clic. */
  recents: string[];
  favorites: string[];
  /** Modelos que ofrece tu suscripción, tal como los da Claude Code (se refresca solo). */
  claudeModels: ClaudeModel[];
  /** La persona ya ha pasado por la bienvenida. */
  welcomed: boolean;
  version: number;
}

/** Un modelo disponible en la suscripción de Claude. */
export interface ClaudeModel {
  /** Lo que se le pasa a Claude Code ("opus", "claude-opus-5-5"…). */
  value: string;
  /** Identificador exacto al que corresponde ahora mismo. */
  id: string;
  name: string;
  description: string;
  /** Generación anterior, todavía disponible. */
  older: boolean;
  efforts: string[];
}

/** Uso de la suscripción: 0..1 de cada ventana de límite. */
export interface UsageInfo {
  status: string;
  fiveHour: { used: number; resetsAt: number } | null;
  week: { used: number; resetsAt: number } | null;
  /** Se están gastando créditos de uso aparte de la suscripción. */
  credits: boolean;
}

/** Estado de Claude Code en este PC. */
export interface ClaudeStatus {
  installed: boolean;
  loggedIn: boolean;
  version: string;
  plan: string;
  message: string;
}

/** Lo que ve la vista: los ajustes más si hay claves guardadas (nunca las claves). */
export interface PublicSettings extends Settings {
  hasAnthropicKey: boolean;
  hasOpenAIKey: boolean;
  hasElevenLabsKey: boolean;
  encryptionAvailable: boolean;
}

export type SecretName = 'anthropic' | 'openai' | 'elevenlabs';

export type RunStatus = 'idle' | 'running' | 'stopping';

export type AgentEvent =
  | { type: 'user'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'text'; text: string }
  | { type: 'step'; id: number; label: string; icon: StepIcon; state: StepState; ms?: number }
  | { type: 'info'; text: string }
  | { type: 'error'; text: string; action?: 'login' | 'install' | 'settings' }
  | { type: 'done'; text: string; ms: number; calls: number; instant?: boolean };

export interface RunStateMsg {
  status: RunStatus;
  agentId: string | null;
  step: number;
}

export interface AgentEventMsg {
  agentId: string;
  taskId: string;
  event: AgentEvent;
}

export interface ConfirmRequest {
  id: string;
  agentId: string;
  title: string;
  detail: string;
}

// ---- Capa (overlay) ----

export interface OverlayAgentInfo {
  name: string;
  color: string;
  mascot: MascotId;
  avatarDataUrl?: string;
}

export type OverlayMsg =
  | { type: 'agent'; agent: OverlayAgentInfo | null }
  | { type: 'move'; x: number; y: number; durationMs: number }
  | { type: 'click'; button: 'left' | 'right' | 'middle'; count: number }
  | { type: 'drag'; active: boolean }
  | { type: 'scroll'; direction: 'up' | 'down' | 'left' | 'right' }
  | { type: 'type'; text: string }
  | { type: 'keys'; keys: string[] }
  | { type: 'status'; text: string }
  | { type: 'keyboard'; visible: boolean }
  | { type: 'hide' };
