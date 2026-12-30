// Three faults that the build lead's reviewer found, on real files: a note that changes while it is opened, a question of another computer, and giving an exclusion up. All made up.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { noteLists } from '../../src/app/note-lists';
import { NotesConnector, type Rules } from '../../src/context/connector';
import type { Who } from '../../src/context/contract';
import { diskLook, diskReader } from '../../src/context/disk';
import type { Bounds } from '../../src/context/gate';
import { Finder } from '../../src/context/index';
import { diskStamp, withRaw } from '../../src/context/raw';

const CODEX: Who = { kind: 'chat', ai: 'codex' };
const CLAUDE: Who = { kind: 'chat', ai: 'claude' };
const AGENT: Who = { kind: 'agent', ai: 'codex', folders: ['Work'] };
const baseBounds = (more: Partial<Bounds> = {}): Bounds => ({
  whole: true, folders: [], excluded: ['Private'], fixed: ['Crosscheck answers'], missing: [], chats: false, ...more,
});

function makeStorage() {
  const m = new Map<string, unknown>();
  return {
    loadLocalStorage: (k: string) => m.get(k),
    saveLocalStorage: (k: string, v: unknown) => { m.set(k, v); },
  };
}

describe('found in a review', () => {
  it('E1: open() must not mark this.opened when a concurrent read observes a different raw version mid-open', async () => {
    const box = mkdtempSync(path.join(tmpdir(), 'e1-open-opened-'));
    try {
      const vault = path.join(box, 'vault');
      mkdirSync(path.join(vault, 'Work'), { recursive: true });
      writeFileSync(path.join(vault, 'Work', 'Key.md'), 'Alpha note: Use [hidden] here.');

      const diskRead = diskReader(vault);
      let releaseFirst: (() => void) | undefined;
      let inOpen = false, held = false;

      const below = withRaw({
        notes: () => ['Work/Key.md'],
        folders: () => ['Work'],
        links: () => ({}),
        version: () => 1,
        gone: diskLook(vault),
        stamp: diskStamp(vault),
        read: async (p, may) => {
          const snap = await diskRead(p, may);
          if (inOpen && p === 'Work/Key.md' && !held) {
            held = true;
            await new Promise<void>(r => { releaseFirst = r; });
          }
          return snap;
        },
      });
      const rules: Rules = {
        bounds: () => baseBounds({ excluded: [] }),
        about: () => ({}),
        allowed: () => true,
        always: () => [],
        version: () => 1,
      };
      const finder = new Finder(below, { pause: async () => {} });
      const notes = new NotesConnector(finder, below, rules);
      notes.refresh();
      await finder.ready();

      // Open V1 (placeholder "[hidden]", no secret), while V2 (real key) is written and read mid-open.
      inOpen = true;
      const openP = notes.open(AGENT, 'Work/Key.md');
      while (!releaseFirst) await new Promise(r => setTimeout(r, 1));

      const v2 = 'Alpha note: Use sk-proj-NEW9876543210zyxwvutsrqpo here.';
      writeFileSync(path.join(vault, 'Work', 'Key.md'), v2);
      await below.read('Work/Key.md', () => true);

      releaseFirst();
      const opened = await openP;
      assert.ok(opened);

      // 1. Agent watch() must NOT treat V2 as already opened by the torn open(AGENT) call.
      const still = notes.watch(AGENT);
      const verdict = notes.mayUse('Work/Key.md', v2, AGENT);
      assert.equal(verdict.use, 'left-out');
      assert.notEqual(
        still([{ path: 'Work/Key.md', print: verdict.print, added: true }]),
        undefined,
        'watch(AGENT) allowed V2 with added:true because open() added to this.opened despite tie() failing',
      );

      // 2. Chat find() + pack() must NOT treat V2 as already opened either.
      const found = await notes.find(CLAUDE, { question: 'alpha', always: [], last: [], added: [{ path: 'Work/Key.md', print: opened.print }], removed: [], written: {} });
      const n = found.notes.find(x => x.path === 'Work/Key.md');
      assert.equal(n?.state, 'left-out', 'find(CLAUDE) included V2 as already opened after torn open()');
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });

  it('E2: synced open question from computer A is ignored on computer B once computer B already has its own file', () => {
    const box = mkdtempSync(path.join(tmpdir(), 'e2-two-computers-'));
    try {
      const pluginDir = path.join(box, 'plugin');
      mkdirSync(pluginDir, { recursive: true });
      const storeA = makeStorage(), storeB = makeStorage();

      // Day 1: Both A and B initialize and save their own empty question files.
      const a1 = noteLists(storeA, pluginDir);
      a1.read(['Private']);
      a1.save({ open: [], missing: [] });

      const b1 = noteLists(storeB, pluginDir);
      b1.read(['Private']);
      b1.save({ open: [], missing: [] });

      // Day 2: B is closed. On A, Private is renamed to Exposed (and either replaced by empty Private,
      // or Private is removed from synced settings without answering drop). A saves open: ['Private'].
      a1.save({ open: ['Private'], missing: [] });

      // Day 3: A's file syncs to B, and B starts Obsidian.
      const b2 = noteLists(storeB, pluginDir);
      const savedB = b2.read([]);
      assert.ok(
        savedB.open.includes('Private'),
        `Computer B ignored Computer A's synced open question file (got open=${JSON.stringify(savedB.open)})`,
      );
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });

  it('E3: drop() must not write the dropped exclusion into missing before removing it', async () => {
    const box = mkdtempSync(path.join(tmpdir(), 'e3-drop-missing-'));
    try {
      const vault = path.join(box, 'vault');
      mkdirSync(path.join(vault, 'Private'), { recursive: true });
      writeFileSync(path.join(vault, 'Private', 'S.md'), 'Secret');
      let notesList = ['Private/S.md'], foldersList = ['Private'];
      const writes: { open: string[]; missing: string[] }[] = [];

      const below = withRaw({
        notes: () => notesList,
        folders: () => foldersList,
        links: () => ({}),
        read: diskReader(vault),
        gone: diskLook(vault),
        stamp: diskStamp(vault),
        version: () => 1,
      });
      const finder = new Finder(below, {
        pause: async () => {},
        save: next => { writes.push(structuredClone(next)); },
      });
      finder.use(baseBounds({ excluded: ['Private'] }));
      await finder.ready();

      renameSync(path.join(vault, 'Private'), path.join(vault, 'Exposed'));
      notesList = ['Exposed/S.md']; foldersList = ['Exposed'];
      finder.renamed('Private', 'Exposed');
      finder.use(baseBounds({ excluded: [] }));
      const q = finder.doubts()[0]!;
      writes.length = 0;

      const ok = await finder.drop(q.entry, q.print);
      assert.equal(ok, true);
      assert.equal(
        writes.some(w => w.missing.includes('Private')),
        false,
        `drop() wrote dropped exclusion into missing on disk: ${JSON.stringify(writes)}`,
      );
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });

  it('drop() is a no while the list has the exclusion in any spelling, and there is always a way out', async () => {
    for (const [entry, spelling] of [['Private', 'Private'], ['Private', 'private'], ['Private', './Private'], ['Private', 'PRIVATE'], ['Private/', 'private/'], ['Private/', './Private/*'], ['Private', 'Private/'], ['Private/', 'Private']] as const) {
      const root = mkdtempSync(path.join(tmpdir(), 'drop-spelling-'));
      try {
        mkdirSync(path.join(root, 'Exposed'), { recursive: true });
        writeFileSync(path.join(root, 'Exposed', 'S.md'), 'Secret');
        const writes: { open: string[]; missing: string[] }[] = [], list = [spelling];
        let stage = 0;
        const below = withRaw({ notes: () => [stage ? 'Exposed/S.md' : 'Private/S.md'], folders: () => [stage ? 'Exposed' : 'Private'], links: () => ({}), read: diskReader(root), gone: paths => stage ? diskLook(root)(paths) : [], stamp: diskStamp(root), version: () => stage });
        const finder = new Finder(below, { pause: async () => {}, save: next => { writes.push(structuredClone(next)); } });
        const notes = new NotesConnector(finder, below, { bounds: () => baseBounds({ excluded: list }), about: () => ({}), allowed: () => true, always: () => [], version: () => 1 });
        finder.use(baseBounds({ excluded: [entry] }));
        stage = 1;
        finder.renamed('Private', 'Exposed');
        notes.refresh();
        await finder.ready();
        const print = () => finder.doubts().find(one => one.entry === entry)!.print, press = (how: 'drop' | 'confirm') => notes[how](entry, print());
        assert.equal(writes.at(-1)!.open.includes(entry), true);
        // "Private/" means only the folder, so it is another exclusion than "Private". Then Confirm is no answer, and giving the old one up is.
        const same = /[/*]$/.test(spelling) === entry.endsWith('/'), out = spelling === 'PRIVATE', count = writes.length;
        assert.equal(await press(same ? 'drop' : 'confirm'), false, spelling);
        assert.equal(writes.length, count);
        assert.notEqual(notes.standing('Exposed/S.md'), 'yes', spelling);
        if (out) {
          // The other way out: out of the list, and then given up.
          list.pop(); notes.refresh();
          assert.notEqual(notes.standing('Exposed/S.md'), 'yes');
          assert.equal(await press('drop'), true);
          assert.equal(notes.standing('Exposed/S.md'), 'yes');
        } else assert.equal(await press(same ? 'confirm' : 'drop'), true, spelling);
        assert.equal(finder.doubts().some(one => one.entry === entry), false, spelling);
        // Giving it up never stands as a confirmation, not even for a moment.
        if (out || !same) assert.equal(writes.some(one => one.missing.includes(entry)), false, spelling);
        finder.close();
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
  });
});
