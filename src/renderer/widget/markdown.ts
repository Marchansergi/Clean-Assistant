// Markdown mínimo y seguro: construye nodos (nunca HTML a partir del texto del modelo).
import { h } from './dom';

const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https:\/\/[^\s)]+\)|https:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]|\*[^*\s][^*\n]*\*)/g;

function inline(text: string): Node[] {
  const out: Node[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push(document.createTextNode(text.slice(at, m.index)));
    const t = m[0];
    if (t.startsWith('**')) out.push(h('b', {}, t.slice(2, -2)));
    else if (t.startsWith('`')) out.push(h('code', {}, t.slice(1, -1)));
    else if (t.startsWith('*')) out.push(h('i', {}, t.slice(1, -1)));
    else {
      const l = /^\[([^\]]+)\]\((https:\/\/[^\s)]+)\)$/.exec(t);
      const url = l ? l[2] : t;
      out.push(h('a', { href: url, target: '_blank', title: url }, l ? l[1] : t.replace(/^https:\/\/(www\.)?/, '').slice(0, 48)));
    }
    at = m.index + t.length;
  }
  if (at < text.length) out.push(document.createTextNode(text.slice(at)));
  return out;
}

export function markdown(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  let list: HTMLElement | null = null;
  let para: HTMLElement | null = null;
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    const item = /^\s*(?:([-*•])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      const tag = item[2] ? 'ol' : 'ul';
      if (!list || list.tagName.toLowerCase() !== tag) frag.append((list = h(tag)));
      list.append(h('li', {}, ...inline(item[3])));
      para = null;
      continue;
    }
    if (!line.trim()) {
      para = null;
      continue;
    }
    list = null;
    const head = /^#{1,4}\s+(.*)$/.exec(line);
    if (head) {
      frag.append(h('h4', {}, ...inline(head[1])));
      para = null;
    } else if (para) para.append(h('br'), ...inline(line));
    else frag.append((para = h('p', {}, ...inline(line))));
  }
  return frag;
}

/** Sin marcas, para el notch recogido y para leer en voz alta. */
export const plainText = (s: string) => s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*`#]+/g, '').replace(/\s*\n+\s*/g, ' ').trim();
