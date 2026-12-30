import path from 'node:path';
import crypto from 'node:crypto';
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, screen, session, shell, Tray, type Display } from 'electron';
import type { AgentEvent, AgentEventMsg, ClaudeModel, ConfirmRequest, OverlayMsg, ProviderId, RunStateMsg, SecretName, Settings, UsageInfo } from '../shared/types';
import type { VoiceComponent } from '../shared/voice';
import { listApiModels } from './agents/anthropic';
import { capture, claudeStatus, openClaudeLogin } from './agents/claude-account';
import { ClaudePool } from './agents/claude-session';
import { Runner } from './agents/runner';
import { Desktop } from './desktop';
import { RecipeBook } from './engine/recipes';
import { NativeHelper, type Rect } from './native/helper';
import { Notch } from './notch';
import { describeDisplays } from './screen-capture';
import { getPublicSettings, getSecret, getSettings, saveSettings, setSecret } from './settings';
import { listElevenVoices, synthesizeEleven } from './voice/elevenlabs';
import { installComponent, synthesize, transcribe, voiceStatus } from './voice/manager';

const asset = (...p: string[]) => path.join(__dirname, '..', '..', 'assets', ...p);
const renderer = (...p: string[]) => path.join(__dirname, '..', 'renderer', ...p);

/** Una capa del cursor por pantalla (id de pantalla → ventana). */
const overlays = new Map<number, BrowserWindow>();
let tray: Tray | null = null;
let activeAgentId: string | null = null;
let currentTaskId = '';
let usage: UsageInfo | null = null;
const shortcuts = new Map<string, string>();
const pendingConfirms = new Map<string, (ok: boolean) => void>();

const helper = new NativeHelper();
const recipes = new RecipeBook(path.join(app.getPath('userData'), 'recipes.json'));
const notch = new Notch({
  preload: path.join(__dirname, '..', 'preload', 'widget.js'),
  html: renderer('widget', 'index.html'),
  icon: asset('icon.png'),
  // Como la Dynamic Island: si haces clic fuera, la vista decide si se recoge.
  onBlur: () => {
    if (!runner.busy) notch.send('widget:blur', null);
  },
});

// ---------- capa del cursor ----------

/** Envía un mensaje a la capa de una pantalla, o a todas si no se indica. */
function sendOverlay(msg: OverlayMsg, displayId?: number) {
  for (const [id, w] of overlays) {
    if ((displayId === undefined || id === displayId) && !w.isDestroyed()) w.webContents.send('overlay:msg', msg);
  }
}

function eachOverlay(fn: (w: BrowserWindow) => void) {
  for (const w of overlays.values()) if (!w.isDestroyed()) fn(w);
}

function agentOverlayInfo(agentId: string | null): OverlayMsg | null {
  const agent = getSettings().agents.find((a) => a.id === agentId);
  return agent ? { type: 'agent', agent: { name: agent.name, color: agent.color, mascot: agent.mascot, avatarDataUrl: agent.avatarDataUrl } } : null;
}

function applyCaptureProtection(s: Settings) {
  // En Windows 10 2004+ esto excluye la ventana de las capturas (WDA_EXCLUDEFROMCAPTURE): el agente no ve su
  // propio cursor, ni el teclado digital, ni el notch, sino lo que hay debajo.
  eachOverlay((w) => w.setContentProtection(s.hideFromCapture));
  notch.win?.setContentProtection(s.hideFromCapture);
}

function createOverlay(d: Display): BrowserWindow {
  const b = d.bounds;
  const overlay = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'overlay.js'),
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  overlay.setIgnoreMouseEvents(true);
  overlay.setAlwaysOnTop(true, 'screen-saver');
  void overlay.loadFile(renderer('overlay', 'index.html'));
  return overlay;
}

/** Crea (o vuelve a crear) una capa por cada pantalla conectada. */
function createOverlays() {
  eachOverlay((w) => w.destroy());
  overlays.clear();
  for (const d of screen.getAllDisplays()) overlays.set(d.id, createOverlay(d));
  applyCaptureProtection(getSettings());
  if (runner.busy) {
    eachOverlay((w) => w.showInactive());
    const info = agentOverlayInfo(activeAgentId);
    const target = desktop.activeDisplayId;
    if (info) overlays.get(target)?.webContents.once('did-finish-load', () => sendOverlay(info, target));
  }
}

let displaysTimer: NodeJS.Timeout | undefined;
/** Al conectar, quitar o reescalar un monitor: recolocar el notch y rehacer las capas. */
function onDisplaysChanged() {
  clearTimeout(displaysTimer);
  displaysTimer = setTimeout(() => {
    notch.relocate();
    createOverlays();
  }, 400);
}

// ---------- bandeja y atajos ----------

function createTray() {
  const img = nativeImage.createFromPath(asset('icon.png'));
  tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img.resize({ width: 16, height: 16 }));
  tray.setToolTip('Clean Assistant');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Abrir', click: () => notch.setExpanded(true) },
      { label: 'Detener agente', click: () => runner.stop() },
      { type: 'separator' },
      { label: 'Salir', click: () => app.quit() },
    ]),
  );
  tray.on('click', () => notch.setExpanded(!notch.expanded));
}

/** Registra (o cambia) un atajo global. Devuelve si Windows lo ha aceptado. */
function setShortcut(name: string, accel: string, fn: () => void): boolean {
  const old = shortcuts.get(name);
  if (old) globalShortcut.unregister(old);
  shortcuts.delete(name);
  if (!accel.trim()) return true;
  try {
    if (!globalShortcut.register(accel.trim(), fn)) return false;
    shortcuts.set(name, accel.trim());
    return true;
  } catch {
    return false; // combinación no válida
  }
}

/** Atajos siempre activos. Devuelve los que otra app ya tiene cogidos. */
function registerShortcuts(): string[] {
  const s = getSettings();
  const failed: string[] = [];
  if (!setShortcut('open', s.openShortcut, () => notch.setExpanded(!notch.expanded))) failed.push(s.openShortcut);
  if (!setShortcut('talk', s.talkShortcut, () => { warm(); notch.send('voice:talk', null); })) failed.push(s.talkShortcut);
  return failed;
}

// ---------- agentes ----------

let lastElevenNote = 0;
/** Aviso breve (como mucho cada 30 s) cuando ElevenLabs falla y se usa la voz local. */
function noteElevenError(message: string) {
  if (Date.now() - lastElevenNote < 30_000) return;
  lastElevenNote = Date.now();
  notch.send('voice:note', `ElevenLabs: ${message} Uso la voz local.`);
}

function confirm(agentId: string, title: string, detail: string): Promise<boolean> {
  const id = crypto.randomUUID();
  const req: ConfirmRequest = { id, agentId, title, detail };
  notch.send('confirm:request', req);
  return new Promise((resolve) => pendingConfirms.set(id, resolve));
}

function rejectPendingConfirms() {
  for (const [id, resolve] of pendingConfirms) {
    resolve(false);
    notch.send('confirm:cancel', id);
  }
  pendingConfirms.clear();
}

const desktop = new Desktop({
  helper,
  settings: getSettings,
  overlay: sendOverlay,
  onScreenChange: (from, to) => {
    // El brillo del borde y el cursor se mudan a la pantalla donde trabaja ahora el agente.
    sendOverlay({ type: 'hide' }, from);
    const info = agentOverlayInfo(activeAgentId);
    if (info) sendOverlay(info, to);
  },
  confirm: (title, detail) => confirm(activeAgentId ?? '', title, detail),
  onStep: (s) => {
    if (!activeAgentId) return;
    notch.send('agent:event', { agentId: activeAgentId, taskId: currentTaskId, event: { type: 'step', ...s } } satisfies AgentEventMsg);
    if (s.state === 'run') sendOverlay({ type: 'status', text: s.label }, desktop.activeDisplayId);
  },
  ownRects: () => notch.rects(),
  passThrough: (on) => notch.force(on),
  beforeKeys: async () => {
    // Si estabas mirando el notch, el teclado vuelve a la app en la que escribe el agente.
    if (!notch.focused) return;
    notch.releaseFocus();
    await desktop.giveFocusBack();
  },
});

const pool = new ClaudePool(
  desktop,
  (u) => {
    usage = u;
    notch.send('usage', u);
  },
  (models) => rememberModels(models),
);

function rememberModels(models: ClaudeModel[]) {
  if (JSON.stringify(models) === JSON.stringify(getSettings().claudeModels)) return;
  saveSettings({ claudeModels: models });
  notch.send('settings:changed', getPublicSettings());
}

const runner = new Runner({
  desktop,
  pool,
  recipes,
  emit: (agentId: string, taskId: string, event: AgentEvent) => {
    currentTaskId = taskId;
    notch.send('agent:event', { agentId, taskId, event } satisfies AgentEventMsg);
  },
  state: (s: RunStateMsg) => {
    if (s.status === 'stopping') rejectPendingConfirms();
    notch.send('run:state', s);
  },
  confirm,
  onRunChange: (running, agentId) => {
    activeAgentId = agentId;
    if (running) {
      const info = agentOverlayInfo(agentId);
      if (info) sendOverlay(info, desktop.activeDisplayId);
      eachOverlay((w) => {
        w.showInactive();
        w.setAlwaysOnTop(true, 'screen-saver');
      });
      setShortcut('stop', getSettings().stopShortcut, () => runner.stop());
      void helper.watchEscape(true);
      // El notch no debe quedarse con el foco del teclado mientras el agente escribe en otras apps.
      notch.releaseFocus();
    } else {
      rejectPendingConfirms();
      setShortcut('stop', '', () => undefined);
      void helper.watchEscape(false);
      sendOverlay({ type: 'hide' });
      setTimeout(() => {
        if (!runner.busy) eachOverlay((w) => w.hide());
      }, 700);
    }
  },
});
helper.onEscape = () => runner.stop();

/** Adelanta trabajo (sesión de Claude, lista de apps) mientras la persona aún está escribiendo o hablando. */
function warm() {
  runner.warm(getSettings().activeAgentId).catch(() => undefined); // si falla, lo contará la tarea
}

async function runTask(agentId: string, text: string) {
  const task = text.trim();
  if (!task) return;
  if (runner.busy) {
    // Cambio de planes a mitad de tarea: se para lo que estaba haciendo y se empieza lo nuevo.
    runner.stop();
    for (let i = 0; i < 100 && runner.busy; i++) await new Promise((r) => setTimeout(r, 50));
    if (runner.busy) throw new Error('Todavía estoy parando lo anterior. Prueba en un momento.');
  }
  const same = (x: string) => x.toLowerCase() !== task.toLowerCase();
  if (task.length <= 160) saveSettings({ recents: [task, ...getSettings().recents.filter(same)] });
  notch.send('settings:changed', getPublicSettings());
  void runner.run(agentId, task);
}

let loginPoll: NodeJS.Timeout | undefined;
/** Abre el inicio de sesión y avisa a la vista en cuanto se completa. */
function login() {
  openClaudeLogin(getSettings().claudeCliPath);
  clearInterval(loginPoll);
  const until = Date.now() + 5 * 60_000;
  loginPoll = setInterval(() => {
    void claudeStatus(getSettings().claudeCliPath).then((st) => {
      if (st.loggedIn) {
        clearInterval(loginPoll);
        pool.drop();
        warm();
        notch.send('claude:status', st);
      } else if (Date.now() > until) clearInterval(loginPoll);
    });
  }, 3000);
}

async function checkCli(provider: ProviderId): Promise<{ ok: boolean; message: string }> {
  const s = getSettings();
  if (provider !== 'codex') {
    const st = await claudeStatus(s.claudeCliPath);
    return { ok: st.installed && st.loggedIn, message: !st.installed ? st.message : st.loggedIn ? st.version : 'Sesión no iniciada' };
  }
  const r = await capture(s.codexCliPath || 'codex', ['--version']);
  return r.code === 0 ? { ok: true, message: r.out.split('\n')[0] || 'Instalado' } : { ok: false, message: r.missing ? 'No encuentro Codex.' : r.out.slice(0, 200) };
}

function applyLoginItem(s: Settings) {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: s.openAtLogin });
}

function registerIpc() {
  ipcMain.handle('settings:get', () => getPublicSettings());
  ipcMain.handle('settings:save', (_e, patch: Partial<Settings>) => {
    const s = saveSettings(patch);
    applyCaptureProtection(s);
    applyLoginItem(s);
    if ('talkShortcut' in patch || 'openShortcut' in patch) {
      const failed = registerShortcuts();
      if (failed.length) notch.send('voice:note', `Otra app ya usa el atajo ${failed.join(' y ')}`);
    }
    return getPublicSettings();
  });
  ipcMain.handle('secret:set', (_e, name: SecretName, value: string) => {
    if (name !== 'anthropic' && name !== 'openai' && name !== 'elevenlabs') throw new Error('Clave desconocida');
    setSecret(name, String(value ?? ''));
    return getPublicSettings();
  });
  ipcMain.handle('task:run', (_e, agentId: string, text: string) => runTask(String(agentId), String(text ?? '')));
  ipcMain.handle('task:stop', () => runner.stop());
  ipcMain.handle('history:clear', (_e, agentId: string) => runner.clearHistory(agentId));
  ipcMain.handle('widget:expand', (_e, v: boolean) => notch.setExpanded(!!v));
  ipcMain.on('widget:rect', (_e, r: Rect) => notch.setHotZone({ x: Number(r.x) || 0, y: Number(r.y) || 0, w: Number(r.w) || 0, h: Number(r.h) || 0 }));
  ipcMain.on('agent:warm', () => warm());
  ipcMain.handle('usage:get', () => usage);
  ipcMain.handle('claude:status', () => claudeStatus(getSettings().claudeCliPath));
  ipcMain.handle('claude:login', () => login());
  ipcMain.handle('claude:install', () => shell.openExternal('https://code.claude.com/docs/en/setup'));
  ipcMain.handle('models:api', () => listApiModels());
  ipcMain.handle('recipes:count', () => recipes.count());
  ipcMain.handle('recipes:clear', () => recipes.clear());
  ipcMain.handle('confirm:respond', (_e, id: string, ok: boolean) => {
    const resolve = pendingConfirms.get(id);
    pendingConfirms.delete(id);
    resolve?.(!!ok);
  });
  ipcMain.handle('cli:check', (_e, provider: ProviderId) => checkCli(provider));
  ipcMain.handle('app:quit', () => app.quit());
  ipcMain.handle('screens:list', () => describeDisplays());
  ipcMain.handle('voice:status', () => voiceStatus());
  ipcMain.handle('voice:install', async (_e, component: VoiceComponent) => {
    await installComponent(component, (p) => notch.send('voice:progress', p));
    return voiceStatus();
  });
  ipcMain.handle('tts:speak', async (_e, agentId: string, text: string, override?: { voice?: string; speaker?: string; elevenVoiceId?: string }) => {
    const s = getSettings();
    if (s.ttsEngine === 'system') return null;
    const agent = s.agents.find((a) => a.id === agentId);
    const t = String(text ?? '');
    if (s.ttsEngine === 'elevenlabs') {
      const key = getSecret('elevenlabs');
      const voiceId = override?.elevenVoiceId ?? agent?.elevenVoiceId;
      if (key && voiceId) {
        try {
          const mp3 = await synthesizeEleven(t, voiceId, s.elevenModel, s.ttsRate, key);
          if (mp3) return new Uint8Array(mp3);
        } catch (e) {
          // Sin créditos, sin internet…: sigue hablando con la voz local y avisa en el notch.
          noteElevenError((e as Error).message);
        }
      } else {
        noteElevenError(key ? `${agent?.name ?? 'Este agente'} no tiene voz de ElevenLabs elegida.` : 'Falta la API key de ElevenLabs.');
      }
    }
    const voiceId = override && 'voice' in override ? override.voice : agent?.voice;
    const speakerName = override && 'speaker' in override ? override.speaker : agent?.voiceSpeaker;
    const wav = await synthesize(t, voiceId, speakerName, s.ttsRate);
    return wav ? new Uint8Array(wav) : null;
  });
  ipcMain.handle('eleven:voices', async () => {
    const key = getSecret('elevenlabs');
    if (!key) throw new Error('Primero guarda tu API key de ElevenLabs.');
    return listElevenVoices(key);
  });
  ipcMain.handle('stt:transcribe', async (_e, wav: Uint8Array) => {
    const s = getSettings();
    if (!(wav instanceof Uint8Array) || wav.byteLength > 20_000_000) throw new Error('Audio no válido.');
    return transcribe(Buffer.from(wav), s.sttModel, s.sttLanguage, s.agents.map((a) => a.name));
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => notch.setExpanded(true));

  void app.whenReady().then(() => {
    app.setAppUserModelId('com.cleanassistant.app');
    registerIpc();
    notch.create();
    // Micrófono solo para la vista del notch; ningún otro permiso.
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'media' && wc === notch.win?.webContents));
    session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media' && wc === notch.win?.webContents);
    createOverlays();
    createTray();
    registerShortcuts();
    applyLoginItem(getSettings());
    if (NativeHelper.supported) void helper.start().then(warm, (e: Error) => notch.send('voice:note', e.message));
    screen.on('display-added', onDisplaysChanged);
    screen.on('display-removed', onDisplaysChanged);
    screen.on('display-metrics-changed', onDisplaysChanged);
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    runner.stop();
    globalShortcut.unregisterAll();
    pool.dispose();
    helper.dispose();
  });
}
