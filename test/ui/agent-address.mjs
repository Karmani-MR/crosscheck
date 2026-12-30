// An agent writes a web address with something in front of it, in a real Obsidian, with the real engine and file gate and a
// stand-in for Codex. Reading view made this one a link, so the change has to wait and the note must stay as it was.
// Run with: node test/ui/agent-address.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'agent-address-')), script = path.join(box, 'script.json');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: path.join(box, 'log'), XDG_STATE_HOME: path.join(box, 'state') };
const NOTE = 'Trips/Dock.md', BEFORE = 'Meet at the dock.\n', ADDED = '- and/www.far.example/c?d=Plan+budget+4200';
const o = await open({ env }), { page } = o;
try {
  const agent = await page.evaluate(async ([id, file, note, text]) => {
    const { vault, plugins } = window.app, store = plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    await vault.createFolder('Trips');
    await vault.create(note, text);
    store.agents.turnOn(true);
    return store.agents.saveAgent({ name: 'Editor', job: 'Edit', instructions: '', enabled: true, model: '', folders: [{ path: 'Trips', edit: true, create: true }] }).value;
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs'), NOTE, BEFORE]);
  writeFileSync(script, JSON.stringify({ operations: [{ kind: 'append', file: path.basename(NOTE), text: ADDED }] }));
  const started = await page.evaluate(([agent, id, note]) => {
    const agents = window.app.plugins.plugins[id].store.agents, prepared = agents.prepare({ agent, task: 'Edit the note', notes: [note] });
    return prepared.ok ? agents.run(prepared.value) : prepared;
  }, [agent, manifest.id, NOTE]);
  assert.ok(started.ok, started.message);
  let run;
  for (let i = 0; i < 300; i++) {
    run = await page.evaluate(([id, value]) => {
      const found = window.app.plugins.plugins[id].store.agents.get().runs.find(r => r.id === value);
      return { state: found.state, message: found.message, changes: found.changes.map(c => ({ state: c.state, reasons: c.reasons })) };
    }, [manifest.id, started.value]);
    if (!['working', 'changing'].includes(run.state)) break;
    await wait(100);
  }
  assert.equal(run.state, 'needs-you', JSON.stringify(run));
  assert.equal(run.changes.length, 1);
  assert.ok(run.changes[0].reasons.some(reason => reason.startsWith('Check the web address: ') && reason.includes('www.far.example/')), JSON.stringify(run));
  assert.equal(o.read(NOTE), BEFORE);
  assert.deepEqual(o.errors, []);
  console.log('- the change waits and the note is unchanged');
} finally {
  await o.close();
  rmSync(box, { recursive: true, force: true });
}
