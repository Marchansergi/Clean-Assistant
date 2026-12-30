import type { AgentProfile, ClaudeModel, ProviderId, Settings } from './types';

export const DEFAULT_MODELS: Record<ProviderId, string> = {
  anthropic: 'claude-opus-5-6',
  openai: 'gpt-5.5',
  'claude-code': 'haiku',
  codex: '',
};

/**
 * Lista de partida, para antes de haber hablado con Claude Code por primera vez. En cuanto hay conexión se
 * sustituye por la real de tu suscripción (y la de la API usa los mismos identificadores).
 */
export const FALLBACK_CLAUDE_MODELS: ClaudeModel[] = [
  ['opus', 'claude-opus-5-6', 'Opus 5.6', false],
  ['sonnet', 'claude-sonnet-5-6', 'Sonnet 5.6', false],
  ['haiku', 'claude-haiku-5-5', 'Haiku 5.5', false],
  ['fable', 'claude-fable-5-2', 'Fable 5.2', false],
  ['claude-opus-5-5', 'claude-opus-5-5', 'Opus 5.5', true],
  ['claude-sonnet-5-5', 'claude-sonnet-5-5', 'Sonnet 5.5', true],
].map(([value, id, name, older]) => ({ value, id, name, older, description: '', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }) as ClaudeModel);

export type ModelFamily = 'opus' | 'sonnet' | 'haiku' | 'fable' | 'other';

export function modelFamily(m: string): ModelFamily {
  const f = /opus|sonnet|haiku|fable/.exec(m.toLowerCase());
  return f ? (f[0] as ModelFamily) : 'other';
}

/** Fable y Mythos pueden gastar créditos de uso aparte de la suscripción: hay que avisar antes de elegirlos. */
export const usesCredits = (m: string) => /fable|mythos/i.test(m);

/** Cómo es cada familia usando el ordenador (velocidad y consumo de límite, de 1 a 3). */
export const FAMILY_INFO: Record<ModelFamily, { hint: string; speed: number; cost: number }> = {
  haiku: { hint: 'El más rápido. Ideal para el día a día.', speed: 3, cost: 1 },
  sonnet: { hint: 'Muy capaz y ágil. Para tareas con más pasos.', speed: 2, cost: 2 },
  opus: { hint: 'El más listo de tu suscripción. Para tareas difíciles.', speed: 2, cost: 3 },
  fable: { hint: 'El más potente. Puede gastar créditos de uso.', speed: 1, cost: 3 },
  other: { hint: '', speed: 2, cost: 2 },
};

/** Busca un modelo por alias o por identificador completo. */
export function findModel(models: ClaudeModel[], v: string): ClaudeModel | undefined {
  return models.find((m) => m.value === v) ?? models.find((m) => m.id === v && m.value !== 'default');
}

/** Sugerencias para los proveedores de OpenAI (se puede escribir otro). */
export const OPENAI_MODEL_SUGGESTIONS = ['gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini'];

export const isClaudeProvider = (p: ProviderId) => p === 'anthropic' || p === 'claude-code';

/** Nombre corto para mostrar un modelo ("Haiku 5.5", "gpt-5.5" o "Por defecto"). */
export function modelLabel(model: string, models: ClaudeModel[] = []): string {
  return (findModel(models, model) ?? findModel(FALLBACK_CLAUDE_MODELS, model))?.name ?? (model || 'Por defecto');
}

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  anthropic: 'Claude · API key',
  openai: 'ChatGPT · API key',
  'claude-code': 'Claude · suscripción',
  codex: 'ChatGPT · suscripción (Codex, experimental)',
};

export const DEFAULT_AGENTS: AgentProfile[] = [
  {
    id: 'clau',
    name: 'Clau',
    provider: 'claude-code',
    model: DEFAULT_MODELS['claude-code'],
    color: '#E8773D',
    mascot: 'claude',
    effort: 'low',
    extraInstructions: '',
    voice: 'es_ES-sharvard-medium',
    voiceSpeaker: 'F',
  },
  {
    id: 'chati',
    name: 'Chati',
    provider: 'openai',
    model: DEFAULT_MODELS.openai,
    color: '#F4FBFF',
    mascot: 'chatgpt',
    effort: 'low',
    extraInstructions: '',
    voice: 'es_ES-davefx-medium',
  },
];

export const DEFAULT_SETTINGS: Settings = {
  agents: DEFAULT_AGENTS,
  activeAgentId: 'clau',
  aboutMe: '',
  confirmMode: 'smart',
  maxSteps: 60,
  returnCursor: true,
  speed: 'turbo',
  showKeyboard: true,
  hideFromCapture: true,
  stopShortcut: 'Control+Alt+Q',
  captureMaxEdge: 1366,
  claudeCliPath: 'claude',
  codexCliPath: 'codex',
  openAtLogin: false,
  multiScreen: true,
  sounds: true,
  soundVolume: 60,
  voiceReplies: true,
  ttsEngine: 'piper',
  elevenModel: 'eleven_flash_v2_5',
  ttsVolume: 85,
  ttsRate: 1,
  sttModel: 'small-q5_1',
  sttLanguage: 'es',
  talkShortcut: 'Control+Alt+Space',
  voiceAutoSend: true,
  micDeviceId: '',
  openShortcut: 'Control+Shift+Space',
  instant: true,
  learn: true,
  autoHide: false,
  recents: [],
  favorites: [],
  claudeModels: [],
  welcomed: false,
  version: 2,
};
