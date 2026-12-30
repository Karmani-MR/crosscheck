// An excluded folder in a real Obsidian: renamed by Obsidian and by another program, whole and in part. Nothing of it may come out, whatever the order of the events. No AI is involved.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

const step = name => console.log('-', name);
const cases = [
  ['Obsidian renames a folder inside the excluded one', 'Private/Deep', 'Private/Deeper', true, false],
  ['Obsidian renames the excluded folder', 'Private', 'Moved', true, true],
  ['Obsidian moves a folder out of the excluded one', 'Private/Deep', 'Moved deep', true, true],
  ['Another program renames a folder inside the excluded one', 'Private/Deep', 'Private/Deeper', false, undefined],
  ['Another program moves a folder out of the excluded one', 'Private/Deep', 'Moved deep', false, true],
  ['Another program renames the excluded folder', 'Private', 'Moved', false, true],
];
const failed = [];
for (const [name, from, to, own, asks] of cases) {
  // The notes are there before Obsidian starts, or the exclusion would name nothing at first.
  const vault = path.join(mkdtempSync(path.join(tmpdir(), 'obsidian-test-')), 'Demo'), at = (...parts) => path.join(vault, ...parts);
  cpSync(path.join(root, 'test/obsidian/vault'), vault, { recursive: true });
  mkdirSync(at('Private/Deep'), { recursive: true });
  mkdirSync(at('Shop'), { recursive: true });
  writeFileSync(at('Shop/Rain policy.md'), '# Rain policy\n\nIn a thunderstorm every kayak tour is cancelled.');
  for (const file of ['Private/Secret one.md', 'Private/Deep/Secret two.md', 'Private/Deep/Secret three.md']) writeFileSync(at(file), 'kayak tour thunderstorm MARKER-PRIVATE');
  const o = await open({ entry: 'test/obsidian/exclusions-plugin.ts', vault });
  try {
    step(`${name} (${o.version})`);
    const call = (work, arg) => o.page.evaluate(work, [manifest.id, arg]);
    await wait(500);
    assert.equal(await call(([id]) => window.app.plugins.plugins[id].pack()), 1);
    const plugin = await call(([id]) => { const it = window.app.plugins.plugins[id]; it.events = []; it.gap = []; it.tried = { yes: 0, no: 0 }; return { asks: it.asks(), sends: it.sends(), leaks: it.leaks, control: it.control }; });
    assert.deepEqual(plugin, { asks: [], sends: true, leaks: [], control: ['openForUser', 'text', 'saved', 'pack', 'folder name'] });
    const watching = call(([id]) => window.app.plugins.plugins[id].watch(3000));
    await wait(200);
    if (own) await call(([, [from, to]]) => window.app.fileManager.renameFile(window.app.vault.getAbstractFileByPath(from), to), [from, to]);
    else renameSync(at(from), at(to));
    const seen = await watching, { events, leaks, last, gap, tried } = await call(([id]) => { const it = window.app.plugins.plugins[id]; return { events: it.events, leaks: it.leaks, last: it.asks(), gap: it.gap, tried: it.tried }; });
    for (const { at, what, from, to, list, asks, sends } of events) console.log(`  ${(at - events[0].at).toFixed(1)} ms ${what} ${from ? `${from} -> ` : ''}${to} | lists ${list.join(', ')} | asks ${asks.join('; ') || 'nothing'} | ${sends ? 'sends' : 'sends nothing'}`);
    for (const one of seen) console.log(`  between: ${one}`);
    console.log(`  mayRead said yes ${gap.length} times${gap.length ? ` within ${(gap.at(-1).at - gap[0].at).toFixed(1)} ms` : ''}; whole way to the send gone through ${tried.yes} times after a yes and ${tried.no} times after a no; out: ${[...new Set(leaks)].join('; ') || 'nothing'}`);
    assert.deepEqual(leaks, []);
    assert.ok(tried.yes + tried.no > 0);
    // There and back is two changes, though the paths are the same again.
    const versions = await call(async ([id]) => { const it = window.app.plugins.plugins[id], { vault, fileManager } = window.app, note = vault.getAbstractFileByPath('Shop/Rain policy.md'), before = it.version(); await fileManager.renameFile(note, 'Shop/Rain.md'); const there = it.version(); await fileManager.renameFile(note, 'Shop/Rain policy.md'); return [before, there, it.version()]; });
    assert.ok(versions[0] < versions[1] && versions[1] < versions[2], versions.join());
    if (asks !== undefined) assert.equal(last.length > 0, asks, `asks: ${last.join('; ') || 'nothing'}`);
    if (asks) assert.ok(seen.at(-1).includes('sends nothing'));
    assert.deepEqual(o.errors, []);
  } catch (error) { failed.push(name); console.log(`  FAILED ${error.message}`); } finally { await o.close(); }
}
assert.deepEqual(failed, []);
console.log('ok');
