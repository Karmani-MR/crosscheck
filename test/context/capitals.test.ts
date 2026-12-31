// Capitals on a real disk. A Mac takes "Private" and "private" for one, Linux does not, so what depends on that is asked of the disk first. All made up.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { NotesConnector } from '../../src/context/connector';
import type { Who } from '../../src/context/contract';
import { diskLook, diskReader } from '../../src/context/disk';
import { Finder } from '../../src/context/index';
import { diskStamp, withRaw } from '../../src/context/raw';
import { oneCase, respell } from './disk-kind';

const WORD = 'heronfeather', TEXT = `The ${WORD} is a secret.`;
const CHAT: Who = { kind: 'chat', ai: 'codex' }, WHOS: Who[] = [CHAT, { kind: 'agent', ai: 'codex', folders: ['Private', 'PRIVATE', 'private', 'Work', 'Elsewhere'] }];
const NOTES = ['Private/Secret.md', 'PRIVATE/Secret.md', 'private/secret.md', 'Private/Deep/More.md', 'PRIVATE/Deep/More.md', 'private/deep/more.md', 'Elsewhere/Secret.md', 'Elsewhere/Deep/More.md'];
const FOLDERS = ['Private', 'PRIVATE', 'private', 'Private/Deep', 'PRIVATE/Deep', 'Elsewhere', 'Elsewhere/Deep'];
const asking = (added: string[]) => ({ question: `What about the ${WORD}?`, always: [], last: [], added: added.map(path => ({ path, print: '' })), removed: [], written: {} });

async function vault(excluded: string[]) {
  const root = mkdtempSync(path.join(tmpdir(), 'crosscheck-capitals-')), at = (name: string) => path.join(root, name);
  for (const folder of ['Private/Deep', 'Work']) mkdirSync(at(folder), { recursive: true });
  for (const [name, text] of [['Private/Secret.md', TEXT], ['Private/Deep/More.md', TEXT], ['Work/a.md', 'A plain note about paddles.']] as const) writeFileSync(at(name), text);
  const walk = (dir = ''): string[] => readdirSync(at(dir), { withFileTypes: true }).flatMap(one => { const name = dir ? `${dir}/${one.name}` : one.name; return one.isDirectory() ? [name, ...walk(name)] : [name]; });
  let list = walk(), version = 0;
  const shelf = withRaw({ notes: () => list.filter(name => name.endsWith('.md')), folders: () => list.filter(name => !name.endsWith('.md')), links: () => ({}), read: diskReader(root), gone: diskLook(root), stamp: diskStamp(root), version: () => version });
  const finder = new Finder(shelf, { patience: 50 }), notes = new NotesConnector(finder, shelf, { bounds: () => ({ whole: true, folders: [], excluded, fixed: ['Crosscheck answers'], missing: [], chats: false }), about: () => ({}), allowed: () => true, always: () => [], version: () => 1 });
  notes.refresh();
  await finder.ready();
  return { finder, notes, at, sync() { list = walk(); version++; }, asks: () => finder.doubts().map(one => one.entry), plain: () => notes.standing('Work/a.md'),
    /** Nothing of the folder gets out, by any path and any way. */
    async shut(what: string) {
      for (const who of WHOS) {
        const watch = notes.watch(who);
        for (const name of NOTES) {
          assert.notEqual(notes.mayRead(name, who).use, 'yes', `${what}: ${name}`);
          assert.equal(await notes.open(who, name), undefined, `${what}: ${name}`);
          assert.equal(await notes.openForUser(name), undefined, `${what}: ${name}`);
          const may = notes.mayUse(name, TEXT, who);
          if (may.use !== 'no') assert.notEqual(watch([{ path: name, print: may.print }]), undefined, `${what}: ${name}`);
        }
        for (const name of FOLDERS) if (notes.mayName(name, who).use === 'yes') assert.notEqual(watch([{ folder: name }]), undefined, `${what}: ${name}`);
        const found = await notes.find(who, asking(NOTES));
        assert.ok(!JSON.stringify(found.notes).includes(WORD), what);
        const sent = await notes.pack(who, NOTES.map(name => ({ path: name, print: '', text: TEXT })));
        assert.ok(!sent.ok || !sent.block.includes(WORD), what);
      }
    },
    end() { finder.close(); rmSync(root, { recursive: true, force: true }); } };
}

for (const entry of ['private', 'Private', 'PRIVATE/', 'pRIVATE/deep']) test(`the exclusion "${entry}" holds for the folder "Private", however its capitals change`, async () => {
  const deep = entry.endsWith('deep');
  // With only a part of it excluded, the rest may be found.
  const look = async (it: Awaited<ReturnType<typeof vault>>, what: string) => {
    if (!deep) return it.shut(what);
    for (const who of WHOS) for (const name of ['Private/Deep/More.md', 'PRIVATE/Deep/More.md', 'private/deep/more.md', 'Elsewhere/Deep/More.md']) { assert.notEqual(it.notes.mayRead(name, who).use, 'yes', what); assert.equal(await it.notes.open(who, name), undefined, what); }
  };
  // By another program, so Obsidian only learns of it later.
  let it = await vault([entry]);
  try {
    await look(it, 'at the start');
    assert.deepEqual([it.asks(), it.plain()], [[], 'yes']);
    respell(it.at('Private'), it.at('PRIVATE'));
    await look(it, 'on the disk only');
    it.sync();
    await look(it, 'in the list, no event yet');
    for (const name of ['Private', 'PRIVATE', 'PRIVATE/Secret.md', 'PRIVATE/Deep/More.md']) it.notes.changed(name);
    await it.finder.ready();
    await look(it, 'after the events');
    // Nobody said that it is the same folder, so he is asked, on every disk.
    assert.deepEqual([it.asks(), it.plain()], [[entry], 'confirm']);
  } finally { it.end(); }
  // In Obsidian, which says so.
  it = await vault([entry]);
  try {
    respell(it.at('Private'), it.at('PRIVATE'));
    it.sync();
    for (const name of ['', '/Secret.md', '/Deep', '/Deep/More.md']) it.notes.renamed(`Private${name}`, `PRIVATE${name}`);
    for (const name of ['/Secret.md', '/Deep/More.md']) { it.notes.changed(`Private${name}`); it.notes.changed(`PRIVATE${name}`); }
    await it.finder.ready();
    await look(it, 'renamed in Obsidian');
    assert.deepEqual([it.asks(), it.plain()], [[], 'yes']);
    renameSync(it.at('PRIVATE'), it.at('Elsewhere'));
    await look(it, 'then away on the disk only');
    it.sync();
    for (const name of ['PRIVATE', 'Elsewhere', 'Elsewhere/Secret.md', 'Elsewhere/Deep/More.md']) it.notes.changed(name);
    await it.finder.ready();
    await look(it, 'then away');
    assert.deepEqual([it.asks(), it.plain()], [[entry], 'confirm']);
  } finally { it.end(); }
});

test('a note that is excluded with other capitals stays closed under every spelling', async () => {
  const it = await vault(['private/SECRET.md']);
  try {
    for (const who of WHOS) for (const name of NOTES.slice(0, 3)) { assert.equal(it.notes.mayRead(name, who).use, 'no', name); assert.equal(await it.notes.open(who, name), undefined, name); }
    assert.equal(it.plain(), 'yes');
  } finally { it.end(); }
});

test('a path with other capitals than Obsidian has opens nothing, also where the disk would open it', async () => {
  const it = await vault([]);
  try {
    assert.equal(readdirSync(it.at('Private')).includes('Secret.md'), true);
    assert.equal(oneCase, (() => { try { return readdirSync(it.at('PRIVATE')).length > 0; } catch { return false; } })());
    assert.ok(await it.notes.open(CHAT, 'Private/Secret.md'));
    for (const who of WHOS) for (const name of ['PRIVATE/Secret.md', 'private/secret.md']) { assert.equal(await it.notes.open(who, name), undefined, name); assert.notEqual(it.notes.mayRead(name, who).use, 'yes', name); }
  } finally { it.end(); }
});
