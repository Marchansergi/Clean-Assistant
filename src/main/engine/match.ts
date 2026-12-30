// Buscar un elemento por el nombre que le da el modelo, tolerando tildes, mayúsculas y nombres parciales.
import { plain } from './steps';

/** Un control de la pantalla tal como lo da el ayudante nativo. Coordenadas en píxeles físicos. */
export interface UiElement {
  name: string;
  role: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** d = desactivado, p = contraseña, f = con el foco, c = marcado, s = seleccionado */
  flags: string;
  value: string;
  /** 0 = la ventana; 1, 2… = un globo o menú que está por delante. */
  pop?: number;
}

/** Punto donde pulsar un control: su centro o, si algo lo tapa, la parte que quede a la vista. */
export function clickPoint(e: UiElement, pops: { x: number; y: number; w: number; h: number }[]): { x: number; y: number } | null {
  // Tapan los que están más arriba: para la ventana, todos; para un globo, los anteriores a él.
  const above = e.pop ? pops.slice(0, e.pop - 1) : pops;
  for (const [fx, fy] of [[0.5, 0.5], [0.12, 0.5], [0.88, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.15], [0.5, 0.85]]) {
    const p = { x: Math.round(e.x + e.w * fx), y: Math.round(e.y + e.h * fy) };
    if (!above.some((r) => p.x >= r.x - 2 && p.x <= r.x + r.w + 2 && p.y >= r.y - 2 && p.y <= r.y + r.h + 2)) return p;
  }
  return null;
}

const CLICKABLE = new Set(['button', 'link', 'menu', 'tab', 'item', 'row', 'check', 'radio', 'combo', 'edit', 'slider', 'spinner']);

const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

function score(want: string, wantWords: string[], e: UiElement, prefer?: 'edit'): number {
  const have = plain(e.name);
  const val = plain(e.value);
  let s = 0;
  if (have && have === want) s = 100;
  else if (have && have.startsWith(want)) s = 80 - Math.min(20, (have.length - want.length) / 6);
  else if (have && have.includes(want)) s = 64 - Math.min(20, (have.length - want.length) / 6);
  else if (e.role === 'edit' && val && (val === want || val.startsWith(want))) s = 58; // el texto de ayuda a veces viene como valor
  else if (have && want.includes(have) && have.length >= 4 && have.length >= want.length * 0.6) s = 50;
  else if (wantWords.length > 1) {
    const hw = new Set(words(have));
    const hit = wantWords.filter((w) => hw.has(w)).length / wantWords.length;
    if (hit >= 0.75) s = 30 + hit * 15;
  }
  if (!s) return 0;
  if (e.flags.includes('d')) s -= 25;
  if (CLICKABLE.has(e.role)) s += 6;
  if (prefer === 'edit') s += e.role === 'edit' || e.role === 'combo' ? 30 : -10;
  else if (e.role === 'document') s -= 30;
  return s;
}

/** Los mejores candidatos, del más al menos parecido y en orden de lectura si empatan. */
export function findByName(els: UiElement[], name: string, prefer?: 'edit', nth = 1): UiElement[] {
  const want = plain(name);
  const ww = words(want);
  if (!want) return [];
  const scored = els
    .map((e, i) => ({ e, i, s: score(want, ww, e, prefer) }))
    .filter((r) => r.s > 20)
    .sort((a, b) => b.s - a.s || a.i - b.i);
  if (!scored.length) return [];
  // Solo cuentan como "el mismo" los que se parecen casi tanto como el mejor.
  const best = scored[0].s;
  const top = unique(scored.filter((r) => r.s >= best - 4).map((r) => r.e));
  if (top.length >= nth) return top;
  // Piden "el segundo" y no hay tantos iguales: siguen los que solo se llaman parecido, en orden de lectura.
  const rest = scored.filter((r) => r.s < best - 4 && CLICKABLE.has(r.e.role)).sort((a, b) => a.i - b.i);
  return unique([...top, ...rest.map((r) => r.e)]);
}

/** El campo al que pertenece una etiqueta suelta: el que tiene justo debajo o a su derecha. */
export function fieldFor(label: UiElement, els: UiElement[]): UiElement | null {
  let best: UiElement | null = null;
  let score = Infinity;
  for (const e of els) {
    if (e.role !== 'edit' && e.role !== 'combo') continue;
    const inside = label.x >= e.x && label.x < e.x + e.w && label.y >= e.y - 4 && label.y < e.y + e.h; // texto de ayuda dentro del campo
    const below = e.y - (label.y + label.h);
    const right = e.x - (label.x + label.w);
    const overlapX = label.x < e.x + e.w && label.x + label.w > e.x - 12;
    const sameRow = Math.abs(e.y + e.h / 2 - (label.y + label.h / 2)) < Math.max(e.h, label.h) * 0.7;
    const d = inside ? 0 : overlapX && below > -6 && below < 48 ? 10 + Math.max(0, below) : sameRow && right > -6 && right < 320 ? 20 + Math.max(0, right) / 4 : Infinity;
    if (d < score) {
      score = d;
      best = e;
    }
  }
  return best;
}

/** Un botón y su texto interior suelen compartir sitio: se quedan en uno. */
function unique(els: UiElement[]): UiElement[] {
  const seen = new Set<string>();
  return els.filter((e) => {
    const k = `${Math.round((e.x + e.w / 2) / 12)}:${Math.round((e.y + e.h / 2) / 12)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Nombres parecidos, para que el modelo se corrija solo cuando algo no aparece. */
export function similarNames(els: UiElement[], name: string, max = 6): string[] {
  const ww = words(plain(name));
  const out: { n: string; s: number }[] = [];
  const seen = new Set<string>();
  for (const e of els) {
    const n = e.name.trim();
    if (!n || n.length > 60 || seen.has(n)) continue;
    seen.add(n);
    const hw = words(plain(n));
    const s = ww.filter((w) => hw.some((x) => x.startsWith(w.slice(0, 4)) || w.startsWith(x.slice(0, 4)))).length;
    if (s) out.push({ n, s });
  }
  return out.sort((a, b) => b.s - a.s).slice(0, max).map((o) => o.n);
}
