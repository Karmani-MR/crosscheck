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
  await o.page.exposeFunction('recordGatePreview', () => o.shot('agent-files-retry'));
  const original = '---\n# Keep this\nowner: Ana\nprivate: true\ncssclasses: wide\npeople: [Ana, Bob]\nproject:\n  course: history\ncost: 20\nnote[1]: sample\n---\nBody';
  const result = await o.page.evaluate(async ([id, history, original]) => {
    await app.vault.createFolder('Pilot');
    const note = await app.vault.create('Pilot/One.md', original);
    const gate = app.plugins.plugins[id].gate(history);
    const grants = [gate.bind('Pilot', true, true)];
    const control = { signal: new AbortController().signal, authorized: () => true };
    const recovery = { recovery: true, signal: new AbortController().signal, authorized: () => true };
    const apply = async (field) => {
      const p = gate.preview(grants, [note.path]);
      const change = { kind: 'replace', file: p.files[0].id, folder: null, name: null,
        text: '---\n' + field + '\n---\nBody', removeProperties: [] };
      try {
        const receipt = await gate.apply(p, JSON.stringify({ reply: '', operations: [change] }), control);
        return receipt.entries[0].state;
      } catch (e) { return e.message; }
    };
    const broken = await apply('owner: "Ana');
    const lost = await apply('people: [Ana]');
    const nested = await apply('project: other');
    const type = await apply('cost: "20"');
    const published = await apply('status: published');
    const untouched = await app.vault.read(note);
    const updated = await apply('owner: Kim\ndue: 2026-12-30');
    const p = gate.preview(grants, []);
    const create = { kind: 'create', file: null, folder: p.folders[0].id, name: 'New.md',
      text: 'See [[One]].', removeProperties: [] };
    const made = await gate.apply(p, JSON.stringify({ reply: '', operations: [create] }), control);
    const undone = await gate.undo(made, recovery, true);
    const embed = async (name) => {
      const p = gate.preview(grants, []);
      const change = { ...create, folder: p.folders[0].id, name: 'Reference.md', text: '![[' + name + ']]' };
      const run = await gate.apply(p, JSON.stringify({ reply: '', operations: [change] }), control);
      await gate.undo(run, recovery, true);
      return run.entries[0].state;
    };
    const unknown = await embed('Missing'), local = await embed('One');
    const keys = '---\n"odd name": value\n1.0: one\n0x10: sixteen\nnull: text\ntags: shop\nowner:\n---\nPay Ana 50\n';
    const second = await app.vault.create('Pilot/Second.md', keys);
    const q = gate.preview(grants, [second.path]);
    const patch = { kind: 'replace', file: q.files[0].id, folder: null, name: null, removeProperties: [],
      text: '---\ntags: [shop, new]\nowner: Ana\n---\nNew intro.\nPay Ana 60' };
    const run = await gate.apply(q, JSON.stringify({ reply: '', operations: [patch] }), control);
    const changed = await app.vault.read(second);
    const leaf = app.workspace.getLeaf('tab');
    await leaf.openFile(second);
    const busy = await gate.undoEntry(run, recovery, 0);
    await window.recordGatePreview();
    leaf.detach();
    for (let i = 0; i < 100; i++) {
      let open = false;
      app.workspace.iterateAllLeaves(item => {
        if (item.view.file === second || item.getViewState().state?.file === second.path) open = true;
      });
      if (!open) break;
      await new Promise(done => requestAnimationFrame(done));
    }
    const retry = await gate.undoEntry(busy, recovery, 0);
    const review = gate.preview(grants, [note.path, second.path]);
    const held = await gate.apply(review, JSON.stringify({ reply: '', operations: [
      { ...patch, file: review.files[0].id, kind: 'delete', text: null },
      { ...patch, file: review.files[1].id, text: 'Changed.' },
    ] }), control);
    const approved = await gate.approve(held, control, [1]);
    await gate.leaveOut(approved, control, [0]);
    const saved = gate.history().find(r => r.id === held.id);
    await gate.undoEntry(saved, recovery, 1);
    return { approved: approved.entries.map(e => e.state), saved: saved.entries.map(e => e.state),
      kept: await app.vault.read(note), broken, lost, nested, type, published, untouched, updated, undo: undone.entries[0].state, unknown, local,
      changed, applied: run.entries[0].state, busy: busy.entries[0].state, retry: retry.entries[0].state,
      message: retry.entries[0].message, originalMatches: (await app.vault.read(second)) === keys };
  }, [manifest.id, join(dir, 'history'), original]);
  assert.match(result.broken, /Invalid properties/);
  assert.equal(result.lost, 'held');
  assert.equal(result.nested, 'held');
  assert.equal(result.type, 'held');
  assert.equal(result.published, 'held');
  assert.equal(result.unknown, 'held');
  assert.equal(result.local, 'applied');
  assert.equal(result.applied, 'applied');
  assert.match(result.changed, /"odd name": value\n1.0: one\n0x10: sixteen\nnull: text\ntags: \[shop, new\]\nowner: Ana\n---\nNew intro.\nPay Ana 60\n$/);
  assert.equal(result.busy, 'conflict');
  assert.equal(result.retry, 'undone', result.message);
  assert.equal(result.originalMatches, true);
  assert.deepEqual(result.approved, ['held', 'applied']);
  assert.deepEqual(result.saved, ['left-out', 'applied']);
  assert.match(result.kept, /owner: Kim/);
  assert.equal(result.untouched, original);
  assert.equal(result.updated, 'applied');
  assert.equal(result.undo, 'undone');
  await o.page.waitForFunction(() => {
    const data = app.metadataCache.getCache('Pilot/One.md')?.frontmatter;
    return data?.owner === 'Kim' && data.private === true && data.cssclasses === 'wide' &&
      data.people.join(',') === 'Ana,Bob' && data.due === '2026-12-30';
  });
  assert.deepEqual(o.errors, []);
  console.log('Templates, typed YAML, note resolution, immediate Undo and retry after closing the note passed.');
} finally {
  await o.close();
  rmSync(dir, { recursive: true, force: true });
}
