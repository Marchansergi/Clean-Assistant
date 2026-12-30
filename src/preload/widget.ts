import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AgentEventMsg, ClaudeModel, ClaudeStatus, ConfirmRequest, ProviderId, PublicSettings, RunStateMsg, SecretName, Settings, UsageInfo } from '../shared/types';
import type { ElevenVoice, VoiceComponent, VoiceProgress, VoiceStatus } from '../shared/voice';

function on<T>(channel: string, cb: (payload: T) => void) {
  const listener = (_e: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api = {
  getSettings: (): Promise<PublicSettings> => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch: Partial<Settings>): Promise<PublicSettings> => ipcRenderer.invoke('settings:save', patch),
  setSecret: (name: SecretName, value: string): Promise<PublicSettings> => ipcRenderer.invoke('secret:set', name, value),
  runTask: (agentId: string, text: string): Promise<void> => ipcRenderer.invoke('task:run', agentId, text),
  stopTask: (): Promise<void> => ipcRenderer.invoke('task:stop'),
  clearHistory: (agentId: string): Promise<void> => ipcRenderer.invoke('history:clear', agentId),
  setExpanded: (v: boolean): Promise<void> => ipcRenderer.invoke('widget:expand', v),
  /** Zona que ocupa el notch dentro de la ventana; fuera de ella los clics pasan a lo que haya debajo. */
  setRect: (r: { x: number; y: number; w: number; h: number }): void => ipcRenderer.send('widget:rect', r),
  warm: (): void => ipcRenderer.send('agent:warm'),
  usage: (): Promise<UsageInfo | null> => ipcRenderer.invoke('usage:get'),
  claudeStatus: (): Promise<ClaudeStatus> => ipcRenderer.invoke('claude:status'),
  claudeLogin: (): Promise<void> => ipcRenderer.invoke('claude:login'),
  claudeInstall: (): Promise<void> => ipcRenderer.invoke('claude:install'),
  apiModels: (): Promise<ClaudeModel[]> => ipcRenderer.invoke('models:api'),
  recipeCount: (): Promise<number> => ipcRenderer.invoke('recipes:count'),
  clearRecipes: (): Promise<void> => ipcRenderer.invoke('recipes:clear'),
  onUsage: (cb: (u: UsageInfo) => void) => on('usage', cb),
  onSettings: (cb: (s: PublicSettings) => void) => on('settings:changed', cb),
  onClaudeStatus: (cb: (s: ClaudeStatus) => void) => on('claude:status', cb),
  /** El ratón entra o sale de la zona del notch, aunque se quede quieto encima. */
  onHover: (cb: (inside: boolean) => void) => on('widget:hover', cb),
  respondConfirm: (id: string, ok: boolean): Promise<void> => ipcRenderer.invoke('confirm:respond', id, ok),
  checkCli: (p: ProviderId): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('cli:check', p),
  quit: (): Promise<void> => ipcRenderer.invoke('app:quit'),
  listScreens: (): Promise<string[]> => ipcRenderer.invoke('screens:list'),
  voiceStatus: (): Promise<VoiceStatus> => ipcRenderer.invoke('voice:status'),
  installVoice: (c: VoiceComponent): Promise<VoiceStatus> => ipcRenderer.invoke('voice:install', c),
  speak: (agentId: string, text: string, override?: { voice?: string; speaker?: string; elevenVoiceId?: string }): Promise<Uint8Array | null> =>
    ipcRenderer.invoke('tts:speak', agentId, text, override),
  transcribe: (wav: Uint8Array): Promise<string> => ipcRenderer.invoke('stt:transcribe', wav),
  onVoiceProgress: (cb: (p: VoiceProgress) => void) => on('voice:progress', cb),
  onTalk: (cb: () => void) => on('voice:talk', cb),
  onVoiceNote: (cb: (text: string) => void) => on('voice:note', cb),
  elevenVoices: (): Promise<ElevenVoice[]> => ipcRenderer.invoke('eleven:voices'),
  onRunState: (cb: (s: RunStateMsg) => void) => on('run:state', cb),
  onAgentEvent: (cb: (m: AgentEventMsg) => void) => on('agent:event', cb),
  onConfirm: (cb: (r: ConfirmRequest) => void) => on('confirm:request', cb),
  onConfirmCancel: (cb: (id: string) => void) => on('confirm:cancel', cb),
  onExpanded: (cb: (v: boolean) => void) => on('widget:expanded', cb),
  onBlur: (cb: () => void) => on('widget:blur', cb),
};

export type WidgetApi = typeof api;
contextBridge.exposeInMainWorld('api', api);
