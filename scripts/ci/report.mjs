// Resultados como anotaciones: se pueden leer desde la API de GitHub sin descargar los registros.
import fs from 'node:fs';
let failed = 0;
const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A');
const lines = [];
export function check(name, ok, detail = '') {
  if (!ok) failed++;
  const l = `${ok ? 'OK ' : 'MAL'} ${name}${detail ? ` — ${detail}` : ''}`;
  lines.push(l);
  console.log(l);
}
export const info = (s) => { lines.push(`    ${s}`); console.log(s); };
/** Una sola anotación con todo (GitHub admite pocas por paso). */
export function finish(title) {
  if (process.env.GITHUB_ACTIONS) console.log(`::${failed ? 'error' : 'notice'} title=${title}::${esc(lines.join('\n')).slice(0, 4000)}`);
  process.exitCode = failed ? 1 : 0;
}
export function image(title, file) {
  if (!process.env.GITHUB_ACTIONS || !fs.existsSync(file)) return;
  // Cada anotación admite unos 4 KB y cada paso, diez.
  const b = fs.readFileSync(file).toString('base64');
  for (let i = 0; i * 4000 < b.length && i < 9; i++) console.log(`::notice title=${title}#${i}::IMG:${b.slice(i * 4000, (i + 1) * 4000)}`);
}
