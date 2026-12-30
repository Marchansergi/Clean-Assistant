// Sustituto mínimo de Electron para medir el motor fuera de la app (solo desarrollo).
import path from 'node:path';

const root = process.env.BENCH_DATA ?? '/tmp/clean-assistant-bench';
const [W, H] = (process.env.BENCH_SCREEN ?? '1600x900').split('x').map(Number);
const display = { id: 1, bounds: { x: 0, y: 0, width: W, height: H }, workArea: { x: 0, y: 0, width: W, height: H }, scaleFactor: 1, size: { width: W, height: H } };

export const app = { isPackaged: false, getPath: (n: string) => path.join(root, n), getAppPath: () => process.cwd() };
export const screen = {
  getAllDisplays: () => [display],
  getPrimaryDisplay: () => display,
  dipToScreenRect: (_w: unknown, r: unknown) => r,
  screenToDipPoint: (p: unknown) => p,
};
export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() };
