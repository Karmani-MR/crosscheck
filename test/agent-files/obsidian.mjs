// Run with node test/agent-files/obsidian.mjs on Linux with xvfb.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { manifest, open } from '../obsidian/harness.mjs';

const o = await open({ entry: 'test/agent-files/adapter.ts' });
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'crosscheck-gate-')));
try {
  console.log('Obsidian', o.version);
  const original = '---\nowner: Ana\nprivate: true\ncssclasses: wide\npeople: [Ana, Bob]\n---\nBody';
  const result = await o.page.evaluate(async ([id, history, original]) => {
    await app.vault.createFolder('Pilot');
    const note = await app.vault.create('Pilot/One.md', original);
    const gate = app.plugins.plugins[id].gate(history);
    const grants = [gate.bind('Pilot', true, true)];
    const control = { signal: new AbortController().signal, authorized: () => true };
    const apply = async (field) => {
      const p = gate.preview(grants, [note.path]);
      const change = { kind: 'replace', file: p.files[0].id, folder: null, name: null,
        text: '---\n' + field + '\n---\nBody', removeProperties: [] };
      try {
        const receipt = await gate.apply(p, JSON.stringify({ operations: [change] }), control);
        return receipt.entries[0].state;
      } catch (e) { return e.message; }
    };
    const broken = await apply('owner: "Ana');
    const lost = await apply('people: [Ana]');
    const untouched = await app.vault.read(note);
    const updated = await apply('owner: Kim\ndue: 2026-12-30');
    const p = gate.preview(grants, []);
    const create = { kind: 'create', file: null, folder: p.folders[0].id, name: 'New.md',
      text: 'See [[One]].', removeProperties: [] };
    const made = await gate.apply(p, JSON.stringify({ operations: [create] }), control);
    const undone = await gate.undo(made, control, true);
    return { broken, lost, untouched, updated, undo: undone.entries[0].state };
  }, [manifest.id, join(dir, 'history'), original]);
  assert.match(result.broken, /Invalid properties/);
  assert.equal(result.lost, 'held');
  assert.equal(result.untouched, original);
  assert.equal(result.updated, 'applied');
  assert.equal(result.undo, 'undone');
  await o.page.waitForFunction(() => {
    const data = app.metadataCache.getCache('Pilot/One.md')?.frontmatter;
    return data?.owner === 'Kim' && data.private === true && data.cssclasses === 'wide' &&
      data.people.join(',') === 'Ana,Bob' && data.due === '2026-12-30';
  });
  assert.deepEqual(o.errors, []);
  console.log('Default templates, YAML preservation and immediate Undo passed.');
} finally {
  await o.close();
  rmSync(dir, { recursive: true, force: true });
}
