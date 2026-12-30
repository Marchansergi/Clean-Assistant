import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('al actualizar desde la 0.5 se conserva lo tuyo y solo cambian los valores de fábrica', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ajustes-'));
  process.env.BENCH_DATA = dir;
  fs.mkdirSync(path.join(dir, 'userData'));
  fs.writeFileSync(path.join(dir, 'userData', 'settings.json'), JSON.stringify({
    agents: [
      { id: 'a1', name: 'Clau', provider: 'claude-code', model: 'claude-opus-5-5', color: '#123456', mascot: 'claude', effort: 'medium', extraInstructions: 'habla en catalán', voice: 'es_ES-davefx-medium' },
      { id: 'a2', name: 'Lento', provider: 'anthropic', model: 'claude-sonnet-5-5', color: '#ffffff', mascot: 'chatgpt', effort: 'max', extraInstructions: '' },
    ],
    activeAgentId: 'a2', aboutMe: 'me gusta el indie', confirmMode: 'never', cursorAnimMs: 380, settleMs: 450, captureMaxEdge: 1568, talkShortcut: 'F9', ttsEngine: 'elevenlabs',
  }));
  const { getSettings, saveSettings } = await import('../src/main/settings');
  const s = getSettings();
  assert.equal(s.activeAgentId, 'a2');
  assert.equal(s.aboutMe, 'me gusta el indie');
  assert.equal(s.talkShortcut, 'F9');
  assert.equal(s.ttsEngine, 'elevenlabs');
  assert.equal(s.agents[0].model, 'claude-opus-5-5');
  assert.equal(s.agents[0].extraInstructions, 'habla en catalán');
  assert.equal(s.agents[0].voice, 'es_ES-davefx-medium');
  assert.equal(s.agents[0].effort, 'low'); // el valor de fábrica anterior pasa al rápido
  assert.equal(s.agents[1].effort, 'max'); // lo que elegiste, no
  assert.equal(s.confirmMode, 'smart');
  assert.equal(s.captureMaxEdge, 1366);
  assert.equal(s.openShortcut, 'Control+Shift+Space');
  // Si después eliges «Nunca», se respeta.
  saveSettings({ confirmMode: 'never' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'userData', 'settings.json'), 'utf8')).confirmMode, 'never');
  assert.equal(getSettings().version, 2);
});
