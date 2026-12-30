// Vía rápida: órdenes tan claras que no hace falta preguntar a ninguna IA ("abre Spotify", "siguiente canción").
// Solo entran si TODA la frase encaja; ante la menor duda se deja al modelo.
import { plain } from './steps';

export interface AppEntry {
  name: string;
  id: string;
}

export type Intent =
  | { kind: 'app'; app: AppEntry }
  | { kind: 'url'; url: string; label: string }
  | { kind: 'keys'; keys: string[]; repeat: number; done: string };

const SITES: Record<string, string> = {
  youtube: 'https://www.youtube.com', gmail: 'https://mail.google.com', google: 'https://www.google.com',
  'google maps': 'https://www.google.com/maps', maps: 'https://www.google.com/maps', 'google drive': 'https://drive.google.com',
  drive: 'https://drive.google.com', netflix: 'https://www.netflix.com', twitch: 'https://www.twitch.tv', twitter: 'https://x.com', x: 'https://x.com',
  instagram: 'https://www.instagram.com', tiktok: 'https://www.tiktok.com', reddit: 'https://www.reddit.com', wikipedia: 'https://es.wikipedia.org',
  github: 'https://github.com', chatgpt: 'https://chatgpt.com', claude: 'https://claude.ai', amazon: 'https://www.amazon.es',
  linkedin: 'https://www.linkedin.com', facebook: 'https://www.facebook.com', 'whatsapp web': 'https://web.whatsapp.com',
  outlook: 'https://outlook.live.com', calendar: 'https://calendar.google.com', 'google calendar': 'https://calendar.google.com',
};

// Cómo llama la gente a las apps de Windows → nombres con los que aparecen en el menú Inicio.
const APP_ALIASES: Record<string, string[]> = {
  calculadora: ['calculadora', 'calculator'], calculator: ['calculator', 'calculadora'],
  'bloc de notas': ['bloc de notas', 'notepad'], notepad: ['notepad', 'bloc de notas'], notas: ['notas rapidas', 'sticky notes', 'bloc de notas', 'notepad'],
  explorador: ['explorador de archivos', 'file explorer'], archivos: ['explorador de archivos', 'file explorer'], 'explorador de archivos': ['explorador de archivos', 'file explorer'],
  ajustes: ['configuracion', 'settings'], configuracion: ['configuracion', 'settings'], paint: ['paint'],
  chrome: ['google chrome'], edge: ['microsoft edge'], word: ['word', 'microsoft word'], excel: ['excel', 'microsoft excel'], powerpoint: ['powerpoint', 'microsoft powerpoint'],
  terminal: ['terminal', 'windows terminal', 'powershell'], camara: ['camara', 'camera'], fotos: ['fotos', 'photos'], tienda: ['microsoft store'], vscode: ['visual studio code'], 'vs code': ['visual studio code'],
};

const POLITE = /^(?:(?:oye|ey|hey|hola|eh|mira)[ ,]+)?(?:(?:clau|chati|claude|chatgpt)[ ,]+)?(?:(?:por favor|porfa|please|si us plau|puedes|podrias|me puedes|quiero que|necesito que|can you|could you)[ ,]+)*/;
const TAIL = /[ ,]*(?:por favor|porfa|please|si us plau|gracias|thanks)?[ .!?¡¿]*$/;
const OPEN = /^(?:abre(?:me)?|abrir|abras|abreme|inicia(?:r)?|lanza(?:r)?|ejecuta(?:r)?|arranca(?:r)?|pon(?:me)?|entra en|ve a|vete a|obre|obrir|open|launch|start|go to)\s+(?:(?:la|el|una|un|l'|the|my|mi)\s+)?(?:(?:app|aplicacion|programa|pagina|web)\s+(?:de\s+)?)?(.+)$/;

/** Quita saludos y cortesías para quedarse con la orden. */
export function core(text: string): string {
  return plain(text).replace(/^[¡¿ ]+/, '').replace(POLITE, '').replace(TAIL, '').trim();
}

/** App instalada que mejor encaja con cómo la llama la persona; null si no está claro. */
export function matchApp(name: string, apps: AppEntry[]): AppEntry | null {
  const want = plain(name).replace(/[.!?]+$/, '');
  if (want.length < 2) return null;
  const tries = [want, ...(APP_ALIASES[want] ?? [])];
  const list = apps.map((a) => ({ a, n: plain(a.name) }));
  for (const t of tries) {
    const exact = list.find((x) => x.n === t);
    if (exact) return exact.a;
  }
  for (const t of tries) {
    if (t.length < 3) continue;
    const starts = list.filter((x) => x.n.startsWith(`${t} `) && !/uninstall|desinstalar|ayuda|help|readme/.test(x.n));
    if (starts.length) return starts.sort((p, q) => p.n.length - q.n.length)[0].a;
  }
  for (const t of tries) {
    if (t.length < 4) continue;
    const inside = list.filter((x) => ` ${x.n} `.includes(` ${t} `) && !/uninstall|desinstalar|ayuda|help|readme/.test(x.n));
    if (inside.length === 1) return inside[0].a;
  }
  return null;
}

/** "github.com", "https://…" → URL completa; null si no parece una dirección web. */
export function asUrl(text: string): string | null {
  const t = text.trim();
  if (/\s/.test(t)) return null;
  if (/^https?:\/\/[^\s]+$/i.test(t)) return t;
  if (/^(?:[a-z0-9-]+\.)+(?:com|es|org|net|io|dev|app|ai|cat|eu|tv|me|co|info|gg|fm|edu|gov|uk|fr|de|it|pt|mx|ar)(?:\/[^\s]*)?$/i.test(t)) return `https://${t}`;
  return null;
}

const times = (s: string | undefined, def: number, max: number) => Math.min(max, Math.max(1, Number(s) || def));

export function parseIntent(text: string, apps: AppEntry[]): Intent | null {
  const t = core(text);
  if (!t || t.length > 90) return null;

  // Música y volumen (teclas multimedia: funcionan con cualquier reproductor)
  if (/^(?:pausa|pausar|pausala|para|parar|pon en pausa|pause|atura)\s*(?:la\s+)?(?:musica|cancion|reproduccion|spotify|video|music|song)$/.test(t) || /^(?:pausa|pausala|pause)$/.test(t)) {
    return { kind: 'keys', keys: ['playpause'], repeat: 1, done: 'Pausado.' };
  }
  if (/^(?:reanuda|reanudar|continua|sigue con|quita la pausa|dale al play|play|resume|reprodueix)(?:\s+(?:la\s+)?(?:musica|cancion|reproduccion|music))?$/.test(t)) {
    return { kind: 'keys', keys: ['playpause'], repeat: 1, done: 'Sonando.' };
  }
  if (/^(?:(?:pasa|pon|salta|cambia|ve)\s+(?:a\s+)?(?:la\s+|de\s+)?)?(?:siguiente|proxima|next|seguent)(?:\s+(?:cancion|tema|pista|song|track|canco))?$/.test(t) || /^(?:pasa|cambia|salta) (?:de |la )?(?:cancion|tema)$/.test(t)) {
    return { kind: 'keys', keys: ['medianext'], repeat: 1, done: 'Siguiente canción.' };
  }
  if (/^(?:(?:pon|vuelve|ve)\s+(?:a\s+)?(?:la\s+)?)?(?:cancion\s+)?(?:anterior|previous)(?:\s+(?:cancion|tema|pista|song|track))?$/.test(t)) {
    return { kind: 'keys', keys: ['mediaprev'], repeat: 2, done: 'Canción anterior.' };
  }
  const vol = /^(sube|subir|subele|aumenta|puja|baja|bajar|bajale|abaixa|turn up|turn down)\s+(?:un poco\s+)?(?:el\s+|al\s+|the\s+)?(?:volumen|volum|volume|sonido|musica)(?:\s+(un poco|mucho|bastante|a tope))?(?:\s+(\d{1,2}))?$/.exec(t);
  if (vol) {
    const up = /^(sube|subir|subele|aumenta|puja|turn up)/.test(vol[1]);
    const n = vol[2] === 'a tope' ? 50 : vol[2] === 'mucho' || vol[2] === 'bastante' ? 12 : /un poco/.test(t) ? 3 : times(vol[3], 5, 50);
    return { kind: 'keys', keys: [up ? 'volumeup' : 'volumedown'], repeat: n, done: up ? 'Volumen subido.' : 'Volumen bajado.' };
  }
  if (/^(?:silencia|silenciar|mute|mutea|quita el sonido|quita el volumen|activa el sonido|unmute)(?:\s+(?:el\s+)?(?:sonido|volumen|ordenador|pc))?$/.test(t)) {
    return { kind: 'keys', keys: ['volumemute'], repeat: 1, done: 'Hecho.' };
  }
  if (/^(?:minimiza(?:lo)? todo|minimiza todas las ventanas|(?:ensename|muestra(?:me)?|ve al|ver) (?:el )?escritorio|show desktop)$/.test(t)) {
    return { kind: 'keys', keys: ['win', 'd'], repeat: 1, done: 'Escritorio a la vista.' };
  }

  // Búsquedas directas. Si después pide algo más ("... y dime"), que lo haga el modelo.
  const s1 = /^(?:busca(?:me|r)?|cerca|search(?: for)?|googlea)\s+(?:en\s+(google|youtube|internet|la web)\s+)?(.+?)(?:\s+(?:en|on|a)\s+(google|youtube|internet|la web))?$/.exec(t);
  if (s1 && !/\b(?:y|i|and|luego|despues|entonces)\b/.test(s1[2]) && (s1[1] || s1[3])) {
    const where = s1[1] ?? s1[3];
    const q = originalTail(text, s1[2]);
    return where === 'youtube'
      ? { kind: 'url', url: `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`, label: `«${q}» en YouTube` }
      : { kind: 'url', url: `https://www.google.com/search?q=${encodeURIComponent(q)}`, label: `«${q}» en Google` };
  }

  const o = OPEN.exec(t);
  if (o) {
    const what = o[1].trim();
    if (/^pon/.test(t) && !matchApp(what, apps)) return null; // "pon lofi" no es abrir una app
    const app = matchApp(what, apps);
    if (app) return { kind: 'app', app };
    if (Object.prototype.hasOwnProperty.call(SITES, what)) return { kind: 'url', url: SITES[what], label: what[0].toUpperCase() + what.slice(1) };
    const url = asUrl(what);
    if (url) return { kind: 'url', url, label: what };
  }
  return null;
}

/** Recupera la búsqueda con sus tildes y mayúsculas a partir del texto original. */
function originalTail(original: string, plainPart: string): string {
  const compact = original.replace(/\s+/g, ' ').trim();
  const i = plain(compact).indexOf(plainPart);
  return i >= 0 && plain(compact).length === compact.length ? compact.slice(i, i + plainPart.length) : plainPart;
}

/**
 * "Abre Spotify y pon algo tranquilo": la app se puede ir abriendo ya, mientras el modelo piensa el resto.
 */
export function leadingApp(text: string, apps: AppEntry[]): AppEntry | null {
  const t = core(text);
  const m = /^(?:abre(?:me)?|abrir|inicia|lanza|obre|open|launch|entra en|ve a)\s+(?:(?:la|el|una|un|l'|the)\s+)?(?:(?:app|aplicacion|programa)\s+(?:de\s+)?)?(.+?)(?:\s*,|\s+(?:y|i|and|para|luego|despues)\b)/.exec(t);
  if (m) return matchApp(m[1], apps);
  const inApp = /\ben\s+(?:la\s+|el\s+)?([a-z0-9 ]{3,24})$/.exec(t); // "pon lofi en spotify"
  return inApp ? matchApp(inApp[1], apps) : null;
}
