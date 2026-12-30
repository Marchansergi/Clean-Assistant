// Mini-lenguaje de pasos. El modelo escribe líneas cortas ("click \"Buscar\"", "key ctrl+l") en lugar de
// objetos JSON: son pocos tokens, así que un plan de ocho pasos llega en menos de un segundo.
import { splitCombo } from '../native/keys';

export type Target =
  | { by: 'ref'; n: number }
  | { by: 'name'; text: string; nth: number }
  | { by: 'xy'; x: number; y: number };

export type Direction = 'up' | 'down' | 'left' | 'right';

export type Step =
  | { op: 'open'; what: string }
  | { op: 'window'; title: string }
  | { op: 'click'; target: Target; button: 'left' | 'right' | 'middle'; count: number; mods: string[] }
  | { op: 'hover'; target: Target }
  | { op: 'drag'; from: Target; to: Target }
  | { op: 'fill'; target: Target; text: string }
  | { op: 'type'; text: string }
  | { op: 'key'; keys: string[]; repeat: number }
  | { op: 'scroll'; dir: Direction; amount: number; target?: Target }
  | { op: 'wait'; seconds?: number; name?: string }
  | { op: 'screen'; n: number }
  | { op: 'look' }
  | { op: 'read' };

export class StepError extends Error {}

const DIRS: Record<string, Direction> = {
  up: 'up', down: 'down', left: 'left', right: 'right',
  arriba: 'up', abajo: 'down', izquierda: 'left', derecha: 'right',
};

const QUOTED = /^(?:"((?:[^"\\]|\\.)*)"|«([^»]*)»|“([^”]*)”|'([^']*)')/;

/** Lee un destino al principio del texto y devuelve lo que queda detrás (con sus saltos de línea finales). */
function takeTarget(text: string): { target: Target; rest: string } {
  const s = text.trimStart();
  const ref = /^#(\d+)\b/.exec(s);
  if (ref) return { target: { by: 'ref', n: Number(ref[1]) }, rest: s.slice(ref[0].length).trimStart() };
  const xy = /^\(?\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)?/.exec(s);
  if (xy) return { target: { by: 'xy', x: Number(xy[1]), y: Number(xy[2]) }, rest: s.slice(xy[0].length).trimStart() };
  const q = QUOTED.exec(s);
  if (q) {
    const name = (q[1] ?? q[2] ?? q[3] ?? q[4] ?? '').replace(/\\(.)/g, '$1').trim();
    let rest = s.slice(q[0].length).trimStart();
    let nth = 1;
    const n = /^(?:#|n\.?º?\s*)?(\d+)(?!\S)/.exec(rest);
    if (n) {
      nth = Math.max(1, Number(n[1]));
      rest = rest.slice(n[0].length).trimStart();
    }
    if (!name) throw new StepError('el nombre del elemento está vacío');
    return { target: { by: 'name', text: name, nth }, rest };
  }
  throw new StepError(`no entiendo el destino «${s.slice(0, 40)}»; usa #número, "nombre" o x,y`);
}

/** Destino que ocupa todo el texto; un nombre sin comillas también vale. */
function wholeTarget(text: string): Target {
  const s = text.trim();
  if (!s) throw new StepError('falta el destino');
  if (!/^[#"«“'(\d-]/.test(s)) return { by: 'name', text: s, nth: 1 };
  try {
    const { target, rest } = takeTarget(s);
    if (!rest) return target;
  } catch (e) {
    if (s.startsWith('#')) throw e;
  }
  return { by: 'name', text: s.replace(/^["«“']|["»”']$/g, ''), nth: 1 };
}

const CLICKS: Record<string, { button: 'left' | 'right' | 'middle'; count: number }> = {
  click: { button: 'left', count: 1 },
  doubleclick: { button: 'left', count: 2 },
  dblclick: { button: 'left', count: 2 },
  tripleclick: { button: 'left', count: 3 },
  rightclick: { button: 'right', count: 1 },
  middleclick: { button: 'middle', count: 1 },
};

export function parseStep(line: string): Step {
  const src = line.replace(/^\s+/, '');
  const m = /^([a-zA-Z+]+)(?:[ \t]([\s\S]*))?$/.exec(src);
  if (!m) throw new StepError(`paso no válido: «${line.slice(0, 60)}»`);
  const verb = m[1].toLowerCase();
  const arg = m[2] ?? '';

  // "ctrl+click #3": modificadores mantenidos durante el clic
  const parts = verb.split('+');
  const click = CLICKS[parts[parts.length - 1]];
  if (click) return { op: 'click', target: wholeTarget(arg), ...click, mods: parts.slice(0, -1) };

  switch (verb) {
    case 'open': {
      const what = arg.trim().replace(/^["«“']|["»”']$/g, '');
      if (!what) throw new StepError('falta qué abrir');
      return { op: 'open', what };
    }
    case 'window':
    case 'focus':
      if (!arg.trim()) throw new StepError('falta la ventana');
      return { op: 'window', title: arg.trim().replace(/^["«“']|["»”']$/g, '') };
    case 'hover':
      return { op: 'hover', target: wholeTarget(arg) };
    case 'drag': {
      const a = takeTarget(arg);
      return { op: 'drag', from: a.target, to: takeTarget(a.rest.replace(/^(?:>|->|→|to\b)\s*/, '')).target };
    }
    case 'fill': {
      const a = takeTarget(arg);
      if (!a.rest.startsWith('=')) throw new StepError('fill necesita "=": fill "Buscar" = texto');
      return { op: 'fill', target: a.target, text: a.rest.slice(1).replace(/^[ \t]/, '') };
    }
    case 'type':
      if (!arg) throw new StepError('falta el texto');
      return { op: 'type', text: arg };
    case 'key':
    case 'keys':
    case 'press': {
      const r = /^(.*?)(?:\s+[x×*]?(\d+))?$/.exec(arg.trim())!;
      const keys = splitCombo(r[1]);
      if (!keys.length) throw new StepError('falta la tecla');
      return { op: 'key', keys, repeat: Math.min(100, Math.max(1, Number(r[2] ?? 1))) };
    }
    case 'scroll': {
      const r = /^(\w+)(?:\s+(\d+))?(?:\s+(?:at|on|en)\s+([\s\S]+))?$/.exec(arg.trim());
      const dir = r && DIRS[r[1].toLowerCase()];
      if (!r || !dir) throw new StepError('scroll necesita up, down, left o right');
      return { op: 'scroll', dir, amount: Math.min(50, Math.max(1, Number(r[2] ?? 5))), target: r[3] ? wholeTarget(r[3]) : undefined };
    }
    case 'wait': {
      const a = arg.trim();
      if (!a) return { op: 'wait', seconds: 1 };
      const sec = /^(\d+(?:[.,]\d+)?)\s*s?$/.exec(a);
      if (sec) return { op: 'wait', seconds: Math.min(30, Number(sec[1].replace(',', '.'))) };
      const t = wholeTarget(a);
      if (t.by !== 'name') throw new StepError('wait necesita segundos o un nombre entre comillas');
      return { op: 'wait', name: t.text };
    }
    case 'screen': {
      const n = Number(arg.trim());
      if (!Number.isInteger(n) || n < 1) throw new StepError('screen necesita un número de pantalla');
      return { op: 'screen', n };
    }
    case 'see': // a veces lo escribe como paso en vez de como opción
      return /image|imagen|captura/i.test(arg) ? { op: 'look' } : { op: 'read' };
    case 'look':
    case 'screenshot':
      return { op: 'look' };
    case 'read':
      return { op: 'read' };
  }
  throw new StepError(`no conozco el paso «${verb}»`);
}

// ---------- cómo se le cuenta a la persona ----------

const short = (s: string, n = 42) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export function describeStep(s: Step, name?: string): { label: string; icon: string } {
  const on = (t: Target | undefined) => {
    if (name) return ` «${short(name, 34)}»`;
    return t?.by === 'name' ? ` «${short(t.text, 34)}»` : '';
  };
  switch (s.op) {
    case 'open': return { label: `Abriendo ${short(s.what.replace(/^https?:\/\/(www\.)?/, ''), 34)}`, icon: 'open' };
    case 'window': return { label: `Yendo a ${short(s.title, 34)}`, icon: 'window' };
    case 'click': {
      const what = s.count === 2 ? 'Doble clic' : s.button === 'right' ? 'Clic derecho' : 'Pulsando';
      return { label: `${what}${on(s.target)}`, icon: 'click' };
    }
    case 'hover': return { label: `Pasando por${on(s.target) || ' encima'}`, icon: 'click' };
    case 'drag': return { label: 'Arrastrando', icon: 'click' };
    case 'fill':
    case 'type': return { label: `Escribiendo «${short(s.text)}»`, icon: 'type' };
    case 'key': return { label: `Tecla ${s.keys.join(' + ')}${s.repeat > 1 ? ` ×${s.repeat}` : ''}`, icon: 'type' };
    case 'scroll': return { label: `Bajando por la página`.replace('Bajando', { up: 'Subiendo', down: 'Bajando', left: 'Yendo a la izquierda', right: 'Yendo a la derecha' }[s.dir]), icon: 'scroll' };
    case 'wait': return { label: s.name ? `Esperando a «${short(s.name, 30)}»` : `Esperando ${s.seconds} s`, icon: 'wait' };
    case 'screen': return { label: `Pasando a la pantalla ${s.n}`, icon: 'window' };
    case 'look': return { label: 'Mirando la pantalla', icon: 'look' };
    case 'read': return { label: 'Leyendo', icon: 'look' };
  }
}

/** Pasos que solo miran: nunca piden permiso ni cambian nada. */
export const isPassive = (s: Step) => s.op === 'look' || s.op === 'read' || s.op === 'wait' || s.op === 'screen' || s.op === 'hover';

// Acciones con consecuencias: la app pregunta antes de pulsarlas, diga lo que diga el modelo.
const SENSITIVE = [
  /\b(comprar?|comprar ahora|pagar|pago|pagament|paga|realizar pedido|hacer pedido|tramitar pedido|finalizar compra|confirmar (?:la |el |mi )?(?:compra|pago|pedido|reserva|cita)|confirm (?:my )?(?:order|purchase|payment|booking)|buy|purchase|pay|place order|checkout|check out|subscribe now|suscribirse y pagar|donar|donate|pujar|bid)\b/,
  /\b(eliminar|borrar|suprimir|esborrar|delete|remove account|erase|vaciar (?:la )?papelera|empty (?:the )?(?:trash|recycle bin)|formatear|format (?:disk|drive|volume|this)|desinstalar|uninstall|restablecer|factory reset|reset this pc)\b/,
  /\b(transferir|transferencia|enviar dinero|send money|transfer|bizum|retirar fondos|withdraw)\b/,
  /\b(publicar|publish|postear|tuitear|publicar ahora|post now)\b/,
  /^(enviar|envia|send|enviar ahora|send now|enviar mensaje|send message)$/,
  /\b(cerrar (?:mi )?cuenta|dar de baja|close account|deactivate account|desactivar cuenta|cancelar suscripcion|cancel subscription)\b/,
];

export function plain(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const CHAT_APPS = /\b(whatsapp|telegram|discord|slack|teams|signal|messenger|instagram|skype|google chat|hangouts|wechat|line)\b/;

/** En una app de mensajes, pulsar Enter en el cuadro de texto equivale a pulsar «Enviar». */
export function enterSends(windowTitle: string, exe: string, field: string): boolean {
  if (!CHAT_APPS.test(plain(`${windowTitle} ${exe.replace(/\.exe$/i, '')}`))) return false;
  return !/\b(busca|buscar|search|cerca|direccion|address)\b/.test(plain(field));
}

export function isSensitive(elementName: string): boolean {
  const n = plain(elementName);
  if (!n || n.length > 80) return false;
  return SENSITIVE.some((r) => r.test(n));
}
