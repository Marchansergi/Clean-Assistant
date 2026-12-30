// Cómo se le cuenta al modelo lo que hay en pantalla: texto corto con los controles numerados. Es mucho más
// rápido de leer (y más exacto) que una captura; la imagen solo se añade cuando la app no expone sus controles.
import type { UiElement } from './match';

export interface WindowInfo {
  h: number;
  title: string;
  exe: string;
  cls: string;
  x: number;
  y: number;
  w: number;
  ht: number;
  min: boolean;
  fg: boolean;
}

const ROLE_ES: Record<string, string> = {
  button: 'botón', link: 'enlace', edit: 'campo', combo: 'lista', check: 'casilla', radio: 'opción', menu: 'menú',
  tab: 'pestaña', item: 'elemento', row: 'fila', slider: 'deslizador', spinner: 'contador', document: 'documento',
};

/** Botones del marco de la ventana: ocupan sitio y no aportan nada (cerrar sí se queda). */
const FRAME = /^(?:minimi[zs]ar?|minimize|maximi[zs]ar?|maximize|restaurar|restore|restaurar tamaño|restore down)$/i;

export const appName = (exe: string) => exe.replace(/\.exe$/i, '');

/** Limpia la lista cruda: quita duplicados, contenedores sin nombre y textos que repiten el nombre de un control. */
export function tidy(els: UiElement[]): { controls: UiElement[]; texts: string[] } {
  const controls: UiElement[] = [];
  const texts: string[] = [];
  const at = new Set<string>();
  const names = new Set<string>();
  for (const e of els) {
    if (e.role === 'text') continue;
    if (!e.name && !(e.role === 'edit' || e.role === 'combo')) continue;
    if (e.role === 'document' || (e.role === 'button' && FRAME.test(e.name))) continue;
    const k = `${e.name}|${Math.round((e.x + e.w / 2) / 8)}|${Math.round((e.y + e.h / 2) / 8)}`;
    if (at.has(k)) continue;
    at.add(k);
    names.add(e.name);
    controls.push(e);
  }
  const seen = new Set<string>();
  for (const e of els) {
    if (e.role !== 'text') continue;
    const n = e.name.trim();
    if (n.length < 2 || names.has(n) || seen.has(n)) continue;
    seen.add(n);
    texts.push(n);
  }
  return { controls, texts };
}

export interface ObservationInput {
  win: WindowInfo | null;
  others: WindowInfo[];
  controls: UiElement[];
  texts: string[];
  screen: number;
  screens: number;
  maxControls: number;
  maxTexts: number;
  toModel: (x: number, y: number) => { x: number; y: number };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function formatObservation(o: ObservationInput): string {
  const lines: string[] = [];
  if (o.win) {
    lines.push(`Ventana: "${clip(o.win.title, 90)}" (${appName(o.win.exe)})${o.screens > 1 ? ` · pantalla ${o.screen}` : ''}`);
  } else {
    lines.push('Ventana: ninguna (se ve el escritorio)');
  }
  if (o.others.length) {
    lines.push(`Otras: ${o.others.slice(0, 7).map((w) => `"${clip(w.title, 40)}"`).join(', ')}`);
  }
  o.controls.slice(0, o.maxControls).forEach((e, i) => {
    const c = o.toModel(e.x + e.w / 2, e.y + e.h / 2);
    let l = `#${i + 1} ${ROLE_ES[e.role] ?? e.role}`;
    if (e.name) l += ` "${clip(e.name, 70)}"`;
    if (e.flags.includes('p')) l += ' [contraseña]';
    else if (e.value && e.value !== e.name) l += `="${clip(e.value, 60)}"`;
    if (e.flags.includes('c') || e.flags.includes('s')) l += ' ✓';
    if (e.flags.includes('f')) l += ' [foco]';
    if (e.flags.includes('d')) l += ' [desactivado]';
    lines.push(`${l} @${c.x},${c.y}`);
  });
  if (o.controls.length > o.maxControls) lines.push(`(y ${o.controls.length - o.maxControls} controles más: scroll o búscalos por su nombre)`);
  if (o.texts.length && o.maxTexts > 0) {
    lines.push(`Texto: ${o.texts.slice(0, o.maxTexts).map((t) => clip(t, 90)).join(' | ')}`);
  }
  return lines.join('\n');
}
