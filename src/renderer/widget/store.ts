// Estado compartido de la vista. Los módulos lo leen y avisan con emit(); cada uno repinta lo suyo.
import { DEFAULT_MODELS, FALLBACK_CLAUDE_MODELS, isClaudeProvider } from '../../shared/defaults';
import type { AgentProfile, ClaudeModel, ClaudeStatus, ConfirmRequest, PublicSettings, RunStateMsg, Settings, StepIcon, StepState, UsageInfo } from '../../shared/types';
import type { VoiceStatus } from '../../shared/voice';
import { api } from './dom';

export interface StepView { id: number; label: string; icon: StepIcon; state: StepState; ms?: number }

/** Una petición y todo lo que pasó con ella. */
export interface TaskCard {
  id: string;
  request: string;
  startedAt: number;
  steps: StepView[];
  /** Frases del agente; la última es la respuesta. */
  says: { text: string; closed: boolean; spoken: boolean }[];
  thinking: boolean;
  state: 'run' | 'done' | 'stopped' | 'error';
  error?: { text: string; action?: 'login' | 'install' | 'settings' };
  ms?: number;
  instant?: boolean;
  open?: boolean;
}

export type View = 'home' | 'agents' | 'settings';

export const state = {
  settings: null as unknown as PublicSettings,
  run: { status: 'idle', agentId: null, step: 0 } as RunStateMsg,
  view: 'home' as View,
  open: false,
  confirm: null as ConfirmRequest | null,
  voice: null as VoiceStatus | null,
  voiceMode: 'idle' as 'idle' | 'listening' | 'transcribing',
  note: '',
  usage: null as UsageInfo | null,
  claude: null as ClaudeStatus | null,
  apiModels: null as ClaudeModel[] | null,
  cards: new Map<string, TaskCard[]>(),
};

export const activeAgent = () => state.settings.agents.find((a) => a.id === state.settings.activeAgentId) ?? state.settings.agents[0];
export const agentById = (id: string | null) => state.settings.agents.find((a) => a.id === id);
export const workingAgent = () => agentById(state.run.agentId) ?? activeAgent();
export const busy = () => state.run.status !== 'idle';

export function cardsOf(agentId: string): TaskCard[] {
  let c = state.cards.get(agentId);
  if (!c) state.cards.set(agentId, (c = []));
  return c;
}

/** Modelos de Claude que puede elegir un agente: los reales de su cuenta si ya se conocen. */
export function claudeModels(a: Pick<AgentProfile, 'provider'>): ClaudeModel[] {
  if (a.provider === 'anthropic') return state.apiModels?.length ? state.apiModels : FALLBACK_CLAUDE_MODELS.map((m) => ({ ...m, value: m.id }));
  const real = state.settings.claudeModels.filter((m) => m.value !== 'default');
  return real.length ? real : FALLBACK_CLAUDE_MODELS;
}

export const modelOf = (a: AgentProfile) => a.model || DEFAULT_MODELS[a.provider];
export const needsClaudeCode = (a: AgentProfile) => a.provider === 'claude-code' && isClaudeProvider(a.provider);

type Topic = 'all' | 'notch' | 'feed' | 'view';
const subs = new Set<(t: Topic) => void>();
export const subscribe = (fn: (t: Topic) => void) => void subs.add(fn);
export const emit = (t: Topic = 'all') => subs.forEach((f) => f(t));

export async function save(patch: Partial<Settings>) {
  state.settings = await api.saveSettings(patch);
  emit();
}

let saveTimer: number | undefined;
let waiting: Partial<Settings> = {};
/** Para deslizadores y textos: se aplica ya en la vista y se guarda cuando dejas de moverlos. */
export function saveSoon(patch: Partial<Settings>) {
  Object.assign(state.settings, patch);
  Object.assign(waiting, patch);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const p = waiting;
    waiting = {};
    void save(p);
  }, 300);
}

export const saveAgent = (a: AgentProfile) => save({ agents: state.settings.agents.map((x) => (x.id === a.id ? a : x)) });
