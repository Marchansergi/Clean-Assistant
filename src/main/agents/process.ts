import { spawn, type ChildProcess } from 'node:child_process';

/** Cierra un proceso y todos sus hijos (en Windows los CLI de npm son un .cmd que lanza a otro). */
export function killTree(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill('SIGTERM');
}
