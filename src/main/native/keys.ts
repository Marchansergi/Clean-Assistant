// Nombres de tecla ("ctrl", "Return", "a", "F5", "ARROWDOWN") → código virtual de Windows.

const VK: Record<string, number> = {
  backspace: 0x08, back: 0x08, tab: 0x09, enter: 0x0d, return: 0x0d, intro: 0x0d, kp_enter: 0x0d,
  shift: 0x10, lshift: 0xa0, rshift: 0xa1, shift_l: 0xa0, shift_r: 0xa1,
  ctrl: 0x11, control: 0x11, lctrl: 0xa2, rctrl: 0xa3, control_l: 0xa2, control_r: 0xa3,
  alt: 0x12, option: 0x12, lalt: 0xa4, ralt: 0xa5, alt_l: 0xa4, alt_r: 0xa5, altgr: 0xa5,
  pause: 0x13, capslock: 0x14, caps_lock: 0x14, escape: 0x1b, esc: 0x1b, space: 0x20, espacio: 0x20,
  pageup: 0x21, page_up: 0x21, prior: 0x21, pagedown: 0x22, page_down: 0x22, next: 0x22,
  end: 0x23, fin: 0x23, home: 0x24, inicio: 0x24, left: 0x25, up: 0x26, right: 0x27, down: 0x28,
  arrowleft: 0x25, arrowup: 0x26, arrowright: 0x27, arrowdown: 0x28,
  printscreen: 0x2c, print: 0x2c, insert: 0x2d, delete: 0x2e, del: 0x2e, supr: 0x2e,
  super: 0x5b, win: 0x5b, windows: 0x5b, meta: 0x5b, cmd: 0x5b, command: 0x5b, super_l: 0x5b, super_r: 0x5c,
  menu: 0x5d, apps: 0x5d, contextmenu: 0x5d,
  numlock: 0x90, scrolllock: 0x91,
  volumemute: 0xad, audiovolumemute: 0xad, xf86audiomute: 0xad,
  volumedown: 0xae, audiovolumedown: 0xae, xf86audiolowervolume: 0xae,
  volumeup: 0xaf, audiovolumeup: 0xaf, xf86audioraisevolume: 0xaf,
  medianext: 0xb0, mediatracknext: 0xb0, xf86audionext: 0xb0,
  mediaprev: 0xb1, mediaprevious: 0xb1, mediatrackprevious: 0xb1, xf86audioprev: 0xb1,
  mediastop: 0xb2, xf86audiostop: 0xb2,
  mediaplaypause: 0xb3, playpause: 0xb3, xf86audioplay: 0xb3,
  plus: 0xbb, minus: 0xbd, comma: 0xbc, period: 0xbe,
};

/** Token que entiende el ayudante nativo: el código en decimal o "c:<carácter>" para resolverlo según el teclado. */
export function keyToken(name: string): string {
  const raw = name.trim();
  const k = raw.toLowerCase().replace(/[\s-]/g, '');
  if (Object.prototype.hasOwnProperty.call(VK, k)) return String(VK[k]);
  const f = /^f([1-9]|1[0-9]|2[0-4])$/.exec(k);
  if (f) return String(0x6f + Number(f[1]));
  if (/^[a-z]$/.test(k)) return String(k.toUpperCase().charCodeAt(0));
  if (/^[0-9]$/.test(k)) return String(k.charCodeAt(0));
  if ([...raw].length === 1) return `c:${raw}`;
  throw new Error(`Tecla desconocida: "${name}"`);
}

/** Separa "ctrl+shift+t" en teclas; "+" sola (o al final, "ctrl++") es la tecla más. */
export function splitCombo(combo: string): string[] {
  const c = combo.trim();
  if (c === '+') return ['+'];
  const plus = c.endsWith('++');
  const keys = (plus ? c.slice(0, -2) : c).split('+').map((s) => s.trim()).filter(Boolean);
  return plus ? [...keys, '+'] : keys;
}
