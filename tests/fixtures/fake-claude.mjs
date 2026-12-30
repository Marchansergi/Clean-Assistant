// Claude Code de mentira para las pruebas: habla su mismo protocolo, pero los planes vienen de FAKE_PLANS
// ({"trozo de la petición": [["pasos","del primer plan"], …]}).
import readline from 'node:readline';

if (process.argv.includes('--version')) {
  console.log('9.9.9 (Claude Code)');
  process.exit(0);
}
if (process.argv.includes('auth')) {
  console.log(JSON.stringify({ loggedIn: true, subscriptionType: 'prueba' }));
  process.exit(0);
}
const plans = JSON.parse(process.env.FAKE_PLANS ?? '{}');
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const ev = (event) => out({ type: 'stream_event', event });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waiting = new Map();
let n = 0;
let turn = 0;

function mcp(message) {
  const id = `req_${++n}`;
  out({ type: 'control_request', request_id: id, request: { subtype: 'mcp_message', server_name: 'pc', message: { jsonrpc: '2.0', id: n, ...message } } });
  return new Promise((r) => waiting.set(id, r));
}

async function onUser(text) {
  const mine = ++turn;
  const task = text.split('\n\n').pop(); // la petición va al final, después de la situación y el historial
  const key = Object.keys(plans).find((k) => task.includes(k));
  let last = '';
  for (const steps of key ? plans[key] : []) {
    ev({ type: 'message_start', message: { usage: { input_tokens: 100 } } });
    ev({ type: 'content_block_start', content_block: { type: 'tool_use', id: `tu_${n}`, name: 'mcp__pc__pc' } });
    const json = JSON.stringify({ steps });
    for (let i = 0; i < json.length; i += 9) {
      ev({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: json.slice(i, i + 9) } });
      await sleep(4);
    }
    ev({ type: 'message_delta', delta: { stop_reason: 'tool_use' } });
    const r = await mcp({ method: 'tools/call', params: { name: 'pc', arguments: { steps } } });
    if (mine !== turn) return;
    last = r.mcp_response.result.content.map((c) => c.text ?? `[imagen de ${c.data.length} bytes]`).join('\n');
  }
  ev({ type: 'message_start', message: { usage: { input_tokens: 100 } } });
  ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: last || 'Hola.' } });
  ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' } });
  out({ type: 'result', subtype: 'success', result: last });
}

readline.createInterface({ input: process.stdin }).on('line', (l) => {
  const o = JSON.parse(l);
  if (o.type === 'control_request') {
    if (o.request.subtype === 'interrupt') turn++;
    out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: o.request.subtype === 'initialize' ? { models: [{ value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5', description: '' }] } : {} } });
  } else if (o.type === 'control_response') {
    waiting.get(o.response.request_id)?.(o.response.response);
  } else if (o.type === 'user') void onUser(o.message.content.map((c) => c.text ?? '').join('\n'));
}).on('close', () => process.exit(0));
