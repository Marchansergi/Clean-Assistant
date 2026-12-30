import type { WidgetApi } from '../../preload/widget';
import type { AgentProfile, StepIcon } from '../../shared/types';
import { avatarHtml } from '../common/mascots';

declare global {
  interface Window { api: WidgetApi }
}
export const api = window.api;

type Attrs = Record<string, string | number | boolean | ((e: Event) => void) | undefined>;
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v);
    else if (k === 'class') el.className = String(v);
    else if (k === 'html') el.innerHTML = String(v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}
export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Quita el prefijo "Error invoking remote method 'x': Error: " que añade Electron. */
export function errText(e: unknown): string {
  return String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

export function avatar(agent: AgentProfile, cls: string): HTMLElement {
  return h('span', { class: `avatar ${cls}`, html: avatarHtml(agent) });
}

export const secs = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1).replace('.', ',')} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

/** "Control+Shift+Space" → "Ctrl Mayús Espacio", para enseñarlo como teclas. */
export function keycaps(accel: string): HTMLElement {
  const es: Record<string, string> = { control: 'Ctrl', commandorcontrol: 'Ctrl', shift: 'Mayús', space: 'Espacio', alt: 'Alt', super: 'Win' };
  return h('span', { class: 'keys' }, ...accel.split('+').filter(Boolean).map((k) => h('kbd', {}, es[k.toLowerCase()] ?? k)));
}

// ---------- iconos ----------

const PATHS = {
  open: '<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
  window: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M3.5 9.5h17"/>',
  click: '<path d="M9 9l10.5 3.8-4.6 2.1-2.1 4.6L9 9ZM5 5l1.6 1.6M9.5 3v2M3 9.5h2"/>',
  type: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M8 14h8"/>',
  scroll: '<rect x="7" y="3" width="10" height="18" rx="5"/><path d="M12 7v3.5"/>',
  wait: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.500V12l3 2"/>',
  look: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.500a6.5 6.5 0 0 0 13 0M12 18v3"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2.2" fill="currentColor" stroke="none"/>',
  gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  compose: '<path d="M12 4.5H7A2.5 2.5 0 0 0 4.500 7v10A2.500 2.500 0 0 0 7 19.500h10a2.500 2.500 0 0 0 2.500-2.500v-5"/><path d="M18.300 3.700a1.700 1.700 0 0 1 2.400 2.400L13 13.800l-3 .600.600-3 7.700-7.700Z"/>',
  up: '<path d="M6 15l6-6 6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  back: '<path d="M15 6l-6 6 6 6"/>',
  check: '<path d="M5 12.500l4.5 4.500L19 7.5"/>',
  cross: '<path d="M7 7l10 10M17 7L7 17"/>',
  bolt: '<path d="M13 3L5 13.500h6L10.5 21 19 10.500h-6L13 3Z"/>',
  star: '<path d="M12 4l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.800L12 4Z"/>',
  redo: '<path d="M19 12a7 7 0 1 1-2.1-5M19 4v4.500h-4.5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.500V12l-3 2"/>',
  warn: '<path d="M12 4.500L21 19.500H3L12 4.500ZM12 10v4.500M12 17h.01"/>',
  power: '<path d="M12 4v7M7 6.800a7.5 7.5 0 1 0 10 0"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M15 9V6.500A2.5 2.5 0 0 0 12.5 4h-6A2.5 2.5 0 0 0 4 6.500v6A2.5 2.5 0 0 0 6.5 15H9"/>',
} as const;
export type IconName = keyof typeof PATHS;

export function icon(name: IconName | StepIcon, cls = ''): HTMLElement {
  return h('span', { class: `ico ${cls}`, 'aria-hidden': 'true', html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${PATHS[name as IconName]}</svg>` });
}
