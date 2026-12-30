import path from 'node:path';
import { BrowserWindow, screen, shell } from 'electron';
import type { Rect } from './native/helper';

/** Lienzo del notch: la ventana mide siempre esto y la vista dibuja dentro la forma que toque. */
const CANVAS = { width: 660, height: 740 };

/**
 * Ventana del notch. Es transparente, de tamaño fijo, y deja pasar los clics por todo lo que no sea el propio
 * notch; así las animaciones van fluidas (no se redimensiona la ventana) y no estorba a lo que hay debajo.
 */
export class Notch {
  win: BrowserWindow | null = null;
  expanded = false;
  /** Zona ocupada por el notch, relativa a la ventana (DIP). La informa la vista en cada cambio. */
  private hot: Rect = { x: 0, y: 0, w: 0, h: 0 };
  private through = true;
  private forced = false;
  private openedAt = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(private o: { preload: string; html: string; icon: string; onBlur: () => void }) {}

  private bounds() {
    const wa = screen.getPrimaryDisplay().workArea;
    const width = Math.min(CANVAS.width, wa.width);
    return { x: Math.round(wa.x + (wa.width - width) / 2), y: wa.y, width, height: Math.min(CANVAS.height, wa.height) };
  }

  create() {
    const w = new BrowserWindow({
      ...this.bounds(),
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      title: 'Clean Assistant',
      icon: this.o.icon,
      webPreferences: {
        preload: path.resolve(this.o.preload),
        // Para que los sonidos del notch suenen aunque se abra desde un atajo o la bandeja.
        autoplayPolicy: 'no-user-gesture-required',
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.win = w;
    w.setAlwaysOnTop(true, 'pop-up-menu');
    w.setIgnoreMouseEvents(true);
    void w.loadFile(this.o.html);
    w.once('ready-to-show', () => w.showInactive());
    // Al activarse, Windows puede mandar una pérdida de foco falsa: solo cuenta si un momento después sigue sin él.
    w.on('blur', () => setTimeout(() => !w.isDestroyed() && !w.isFocused() && Date.now() - this.openedAt > 500 && this.o.onBlur(), 120));
    w.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://')) void shell.openExternal(url);
      return { action: 'deny' };
    });
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.on('closed', () => {
      if (this.timer) clearTimeout(this.timer);
      this.win = null;
    });
    this.watch();
  }

  send(channel: string, payload: unknown) {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }

  relocate() {
    this.win?.setBounds(this.bounds());
  }

  setHotZone(r: Rect) {
    this.hot = r;
    this.hitTest();
  }

  /** El agente va a pulsar justo debajo del notch: que el clic lo atraviese. */
  force(on: boolean) {
    this.forced = on;
    this.hitTest();
  }

  private hitTest() {
    const w = this.win;
    if (!w || w.isDestroyed()) return 200;
    const p = screen.getCursorScreenPoint();
    const b = w.getBounds();
    const x = p.x - b.x;
    const y = p.y - b.y;
    const r = this.hot;
    const inside = !this.forced && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
    if (inside === this.through) {
      this.through = !inside;
      w.setIgnoreMouseEvents(!inside);
      this.send('widget:hover', inside);
    }
    return y < 260 || !this.through ? 30 : 120; // lejos del notch basta con mirar de vez en cuando
  }

  private watch() {
    this.timer = setTimeout(() => {
      this.hitTest();
      this.watch();
    }, this.hitTest());
  }

  setExpanded(v: boolean) {
    this.expanded = v;
    if (v && this.win) {
      this.openedAt = Date.now();
      if (!this.win.isVisible()) this.win.showInactive();
      this.win.focus();
    }
    this.send('widget:expanded', v);
  }

  /** Suelta el teclado para que lo que escribe el agente vaya a su sitio. */
  releaseFocus() {
    if (this.win?.isFocused()) this.win.blur();
  }

  get focused() {
    return !!this.win?.isFocused();
  }

  /** Lo que tapa el notch, en píxeles físicos del escritorio. */
  rects(): Rect[] {
    const w = this.win;
    if (!w || !w.isVisible() || !this.hot.w) return [];
    const b = w.getBounds();
    const dip = { x: b.x + this.hot.x, y: b.y + this.hot.y, width: this.hot.w, height: this.hot.h };
    const f = screen.getPrimaryDisplay().scaleFactor;
    const r = process.platform === 'win32' ? screen.dipToScreenRect(w, dip) : { x: dip.x * f, y: dip.y * f, width: dip.width * f, height: dip.height * f };
    return [{ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }];
  }
}
