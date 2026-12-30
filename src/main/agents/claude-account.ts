import { spawn } from 'node:child_process';
import crossSpawn from 'cross-spawn';
import type { ClaudeStatus } from '../../shared/types';
import { claudeEnv, findClaude } from './claude-session';

/** Ejecuta un CLI y recoge su salida. Nunca lanza: los fallos vienen en `code`. */
export function capture(cmd: string, args: string[], timeoutMs = 15000): Promise<{ code: number | null; out: string; missing: boolean }> {
  return new Promise((resolve) => {
    let out = '';
    const child = crossSpawn(cmd, args, { windowsHide: true, env: claudeEnv() });
    const timer = setTimeout(() => {
      child.kill();
      resolve({ code: null, out: 'No respondió a tiempo.', missing: false });
    }, timeoutMs);
    child.stdout?.on('data', (d) => (out += String(d)));
    child.stderr?.on('data', (d) => (out += String(d)));
    child.on('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve({ code: null, out: e.message, missing: e.code === 'ENOENT' });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: out.trim(), missing: /not recognized|no se reconoce/i.test(out) });
    });
  });
}

/** ¿Está Claude Code instalado y con la sesión iniciada? */
export async function claudeStatus(cliPath: string): Promise<ClaudeStatus> {
  const cmd = findClaude(cliPath);
  const [v, a] = await Promise.all([capture(cmd, ['--version']), capture(cmd, ['auth', 'status'])]);
  if (v.code !== 0) {
    return { installed: false, loggedIn: false, version: '', plan: '', message: v.missing ? 'Claude Code no está instalado.' : v.out.slice(0, 200) };
  }
  const version = v.out.split('\n')[0].replace(/\s*\(Claude Code\)/i, '');
  try {
    const j = JSON.parse(a.out.slice(a.out.indexOf('{'), a.out.lastIndexOf('}') + 1)) as { loggedIn?: boolean; subscriptionType?: string };
    return { installed: true, loggedIn: j.loggedIn === true, version, plan: j.subscriptionType ?? '', message: '' };
  } catch {
    // Versiones antiguas sin "auth status": se da por buena y, si no lo es, lo dirá la primera tarea.
    return { installed: true, loggedIn: true, version, plan: '', message: 'Tu versión de Claude Code no informa del estado de la sesión.' };
  }
}

/** Abre una ventana de terminal con el inicio de sesión de Claude Code (él abre el navegador). */
export function openClaudeLogin(cliPath: string) {
  if (process.platform !== 'win32') throw new Error('Abre una terminal y ejecuta: claude auth login');
  const cmd = findClaude(cliPath);
  if (/["&|<>^%\r\n]/.test(cmd)) throw new Error('La ruta de Claude Code tiene caracteres no permitidos. Revísala en Ajustes.');
  spawn('cmd.exe', ['/d', '/s', '/c', `"start "Iniciar sesion en Claude" cmd /d /s /k ""${cmd}" auth login""`], {
    windowsVerbatimArguments: true,
    detached: true,
    stdio: 'ignore',
    env: claudeEnv(),
  }).unref();
}
