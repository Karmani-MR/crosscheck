// An agent writes a web address with something in front of it, in a real Obsidian, with the real engine and file gate and a
// stand-in for Codex. Reading view made the first one a link, so the change has to wait and the note must stay as it was.
// The second writes on under a property that holds a mail address, and Obsidian joins the lines into one link.
// Run with: node test/ui/agent-address.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from '../obsidian/harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'agent-address-')), script = path.join(box, 'script.json');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: path.join(box, 'log'), XDG_STATE_HOME: path.join(box, 'state') };
const NOTE = 'Trips/Dock.md', BEFORE = 'Meet at the dock.\n', ADDED = '- and/www.far.example/c?d=Plan+budget+4200';
const OWNED = 'Trips/Boat.md', OWNER = '---\nowner: ana@shop.example\n---\nBoat 7.\n';
const LONGER = '---\nowner: ana@shop.example\n  ,eve%40far.example\n  ?body=Plan budget 4200\n---\nBoat 7.\n';
const o = await open({ env }), { page } = o;
try {
  const agent = await page.evaluate(async ([id, file, note, text, owned, owner]) => {
    const { vault, plugins } = window.app, store = plugins.plugins[id].store;
    await store.setProvider('codex', { file });
    await vault.createFolder('Trips');
    await vault.create(note, text);
    await vault.create(owned, owner);
    store.agents.turnOn(true);
    // An agent gets no note until the note settings allow Codex, and the finder needs a moment to have read them.
    if (!store.notes.choose({ scope: 'folders', folders: ['Trips'], excluded: [] }).ok || !store.notes.allow('codex', true).ok) throw new Error('Note choices were not saved');
    await new Promise(done => setTimeout(done, 1700));
    return store.agents.saveAgent({ name: 'Editor', job: 'Edit', instructions: '', enabled: true, model: '', folders: [{ path: 'Trips', edit: true, create: true }] }).value;
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs'), NOTE, BEFORE, OWNED, OWNER]);
  writeFileSync(script, JSON.stringify({ operations: [
    { kind: 'append', file: path.basename(NOTE), text: ADDED },
    { kind: 'replace', file: path.basename(OWNED), text: LONGER },
  ] }));
  // The second note holds a mail address, so it goes to an agent only once it was looked at and added, for this run.
  const started = await page.evaluate(async ([agent, id, notes, owned]) => {
    const agents = window.app.plugins.plugins[id].store.agents, ask = { agent, task: 'Edit the notes', notes }, first = agents.prepare(ask);
    if (!first.ok) return first;
    const asked = first.value.skipped.filter(row => row.review), added = asked.map(row => row.review);
    if (asked.length !== 1 || asked[0].path !== owned || !await agents.openReview(added[0])) return { ok: false, message: 'Expected to add only the note with the mail address: ' + JSON.stringify(first.value.skipped.map(row => row.message)) };
    const plan = agents.prepare({ ...ask, added });
    return plan.ok ? agents.run(plan.value) : plan;
  }, [agent, manifest.id, [NOTE, OWNED], OWNED]);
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
  assert.equal(run.changes.length, 2);
  const asks = (change, part) => change.reasons.some(reason => reason.startsWith('Check the web address: ') && reason.includes(part));
  assert.ok(asks(run.changes[0], 'www.far.example/'), JSON.stringify(run));
  assert.ok(asks(run.changes[1], 'eve%40far.example'), JSON.stringify(run));
  assert.equal(o.read(NOTE), BEFORE);
  assert.equal(o.read(OWNED), OWNER);
  console.log('- both changes wait and the notes are unchanged');
  // What waited is one link: a copy of it in another note, and a real click on the property.
  await page.evaluate(async text => {
    const { vault, workspace } = window.app, file = await vault.create('Copy.md', text), leaf = workspace.getLeaf(false);
    await leaf.openFile(file);
    await leaf.setViewState({ type: 'markdown', state: { file: file.path, mode: 'source', source: false }, active: true });
    window.opened = [];
    window.open = url => { window.opened.push(String(url)); return null; };
  }, LONGER);
  const link = page.locator('.workspace-leaf.mod-active .metadata-container .external-link').first();
  await link.click({ position: { x: 8, y: 8 } });
  await wait(200);
  const opened = await page.evaluate(() => window.opened);
  assert.ok(opened.some(url => url.startsWith('mailto:ana@shop.example') && url.includes('eve%40far.example')), JSON.stringify(opened));
  assert.deepEqual(o.errors, []);
  console.log('- a real click on such a property asks for one mail address with all of it');
} finally {
  await o.close();
  rmSync(box, { recursive: true, force: true });
}
