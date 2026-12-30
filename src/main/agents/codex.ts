import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import crossSpawn from 'cross-spawn';
import { app } from 'electron';
import { Plan, StopError } from '../desktop';
import { taskPrompt, type RunContext } from './context';
import { killTree } from './process';
import { parsePcArgs } from './tool';

// Codex CLI (suscripción de ChatGPT) — experimental. A diferencia de Claude Code, Codex necesita un servidor
// MCP de verdad: un proceso pequeño (src/mcp-bridge) que reenvía cada llamada a esta app por HTTP local.

type McpContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

async function runBridgeCall(ctx: RunContext, args: unknown): Promise<{ content: McpContent[]; isError?: boolean }> {
  try {
    const a = parsePcArgs(args);
    const plan = new Plan();
    a.steps.forEach((s) => plan.push(s));
    plan.close();
    const r = await ctx.desktop.run(plan, () => a.see);
    const content: McpContent[] = [{ type: 'text', text: r.text || 'Hecho.' }];
    if (r.image) content.push({ type: 'image', data: r.image.base64, mimeType: r.image.mediaType });
    return { content, isError: r.isError };
  } catch (e) {
    return { content: [{ type: 'text', text: e instanceof StopError ? 'El usuario ha detenido la tarea. Para ya.' : `Error: ${(e as Error).message}` }], isError: true };
  }
}

function startBridgeServer(ctx: RunContext): Promise<{ port: number; token: string; close: () => void }> {
  const token = crypto.randomBytes(24).toString('hex');
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/tool' || req.headers['x-bridge-token'] !== token) {
      res.writeHead(403).end();
      return;
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => {
      body += c;
      if (body.length > 1_000_000) req.destroy();
    });
    req.on('end', async () => {
      try {
        const { args } = JSON.parse(body) as { args?: unknown };
        const out = await runBridgeCall(ctx, args);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
      } catch (e) {
        res.writeHead(400).end((e as Error).message);
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') return reject(new Error('No se pudo abrir el puerto del puente.'));
      resolve({ port: addr.port, token, close: () => server.close() });
    });
  });
}

function bridgeScriptPath(): string {
  // Dentro del instalador el script está desempaquetado fuera del .asar.
  return path.join(__dirname, '..', 'mcp-bridge', 'index.js').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

/** Recibe cada línea JSONL del CLI; si lanza un error, se corta el proceso y la tarea falla con ese error. */
type LineHandler = (obj: Record<string, unknown>) => void;

async function runCli(ctx: RunContext, command: string, args: string[], stdinText: string, onLine: LineHandler): Promise<void> {
  const child = crossSpawn(command, args, {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: process.env,
    cwd: app.getPath('home'),
  });
  const onAbort = () => killTree(child);
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  let buf = '';
  let stderr = '';
  let handlerError: Error | undefined;
  child.stdout!.setEncoding('utf8');
  child.stdout!.on('data', (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('{')) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue; // línea que no es JSON
      }
      try {
        onLine(obj);
      } catch (e) {
        handlerError ??= e as Error;
        killTree(child);
      }
    }
  });
  child.stderr!.setEncoding('utf8');
  child.stderr!.on('data', (d: string) => (stderr = (stderr + d).slice(-4000)));
  child.stdin!.end(stdinText, 'utf8');

  try {
    await new Promise<void>((resolve, reject) => {
      child.on('error', (e: NodeJS.ErrnoException) => {
        reject(e.code === 'ENOENT' ? new Error(`No encuentro "${command}". Instálalo o pon la ruta completa en Ajustes.`) : e);
      });
      child.on('close', (code) => {
        if (ctx.signal.aborted) return reject(new StopError());
        if (handlerError) return reject(handlerError);
        if (code === 0) resolve();
        else reject(new Error(`${path.basename(command)} terminó con código ${code}. ${stderr.trim().slice(-800)}`));
      });
    });
  } finally {
    ctx.signal.removeEventListener('abort', onAbort);
  }
}

const toml = (s: string) => JSON.stringify(s); // las cadenas básicas TOML usan los mismos escapes

export async function runCodex(ctx: RunContext, system: string): Promise<string> {
  const bridge = await startBridgeServer(ctx);
  const env = `{ ELECTRON_RUN_AS_NODE = "1", CA_BRIDGE_PORT = ${toml(String(bridge.port))}, CA_BRIDGE_TOKEN = ${toml(bridge.token)} }`;
  const args = [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--ephemeral',
    '--sandbox', 'read-only',
    '-c', `mcp_servers.escritorio.command=${toml(process.execPath)}`,
    '-c', `mcp_servers.escritorio.args=[${toml(bridgeScriptPath())}]`,
    '-c', `mcp_servers.escritorio.env=${env}`,
  ];
  if (ctx.agent.model) args.push('-m', ctx.agent.model);
  args.push('-');
  const prompt = `${system}\n\nUsa solo la herramienta pc del servidor "escritorio". No ejecutes comandos de terminal.\n\n---\n\n${taskPrompt(ctx, ctx.history)}`;

  let finalText = '';
  let step = 0;
  try {
    await runCli(ctx, ctx.settings.codexCliPath || 'codex', args, prompt, (obj) => {
      const item = obj.item as Record<string, unknown> | undefined;
      if (obj.type === 'item.completed' && item) {
        if (item.type === 'agent_message' && typeof item.text === 'string') {
          finalText = item.text;
          ctx.emit({ type: 'text', text: item.text + '\n' });
        } else if (item.type === 'reasoning' && typeof item.text === 'string') {
          ctx.emit({ type: 'thinking', text: item.text + '\n' });
        } else if (item.type === 'mcp_tool_call') {
          ctx.onStep(++step);
        }
      } else if (obj.type === 'error' || obj.type === 'turn.failed') {
        const err = (obj.error as { message?: string } | undefined)?.message ?? obj.message;
        throw new Error(`Codex: ${String(err ?? 'error')}`);
      }
    });
  } finally {
    bridge.close();
  }
  return finalText || 'Hecho.';
}
