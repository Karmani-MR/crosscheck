// What the build lead's reviewer found in the joint connector.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { NotesConnector, type Rules } from '../../src/context/connector';
import type { Who } from '../../src/context/contract';
import { diskLook, diskReader } from '../../src/context/disk';
import type { Bounds } from '../../src/context/gate';
import { Finder } from '../../src/context/index';
import { diskStamp, withRaw } from '../../src/context/raw';

const CODEX: Who = { kind: 'chat', ai: 'codex' };
const baseBounds = (more: Partial<Bounds> = {}): Bounds => ({
  whole: true, folders: [], excluded: ['Private'], fixed: ['Crosscheck answers'], missing: [], chats: false, ...more,
});

describe('joint note connector 2daf82a findings', () => {
  it('F1: open() must not bind this.shown to a newer raw read when a note changes on disk mid-open', async () => {
    const box = mkdtempSync(path.join(tmpdir(), 'f1-open-turns-'));
    try {
      const vault = path.join(box, 'vault');
      mkdirSync(path.join(vault, 'Work'), { recursive: true });
      writeFileSync(path.join(vault, 'Work', 'Key.md'), 'Use [hidden] here.');

      const diskRead = diskReader(vault);
      let releaseFirst: (() => void) | undefined;
      let inOpen = false;
      let held = false;

      const below = withRaw({
        notes: () => ['Work/Key.md'],
        folders: () => ['Work'],
        links: () => ({}),
        version: () => 1,
        gone: diskLook(vault),
        stamp: diskStamp(vault),
        read: async (p, may) => {
          const snapshot = await diskRead(p, may);
          if (inOpen && p === 'Work/Key.md' && !held) {
            held = true;
            await new Promise<void>(resolve => { releaseFirst = resolve; });
          }
          return snapshot;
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

      inOpen = true;
      const openP = notes.open(CODEX, 'Work/Key.md');
      while (!releaseFirst) await new Promise(r => setTimeout(r, 1));

      // Real file on disk changes from placeholder "[hidden]" to a real API key (same masked text & print),
      // and another reader (e.g. Finder.fill or a second open) reads V2 before the first open() resolves.
      writeFileSync(path.join(vault, 'Work', 'Key.md'), 'Use sk-proj-NEWsecret9876543210zyxwvu here.');
      await below.read('Work/Key.md', () => true);

      releaseFirst();
      const opened = await openP;
      assert.ok(opened);

      // pack() must reject because the raw file changed after the read that open() returned.
      const packed = await notes.pack(CODEX, [{ path: 'Work/Key.md', print: opened.print, text: opened.text }]);
      assert.equal(packed.ok, false, 'pack() accepted a note whose raw file changed to a real key while open() was in flight');
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });

  it('F2: find() must not bind this.shown to a newer raw read when a note changes mid-find', async () => {
    const box = mkdtempSync(path.join(tmpdir(), 'f2-find-turns-'));
    try {
      const vault = path.join(box, 'vault');
      mkdirSync(path.join(vault, 'Work'), { recursive: true });
      writeFileSync(path.join(vault, 'Work', 'A.md'), 'Alpha note: Use sk-proj-OLD1234567890abcdefghijkl here.');
      writeFileSync(path.join(vault, 'Work', 'B.md'), 'Beta note: ordinary matching text for alpha query.');

      const diskRead = diskReader(vault);
      let inFind = false;
      let swapped = false;

      const below = withRaw({
        notes: () => ['Work/A.md', 'Work/B.md'],
        folders: () => ['Work'],
        links: () => ({}),
        version: () => 1,
        gone: diskLook(vault),
        stamp: diskStamp(vault),
        read: async (p, may) => {
          const snap = await diskRead(p, may);
          if (inFind && p === 'Work/B.md' && !swapped) {
            swapped = true;
            // After find() read Work/A.md (V1), Work/A.md changes on disk to V2 (different real key, same masked print)
            // and another reader (e.g. Finder.fill) reads V2 before find() binds this.shown.
            writeFileSync(path.join(vault, 'Work', 'A.md'), 'Alpha note: Use sk-proj-NEW9876543210zyxwvutsrqpo here.');
            await below.read('Work/A.md', () => true);
          }
          return snap;
        },
      });
      let always: { path: string; print: string }[] = [];
      const rules: Rules = {
        bounds: () => baseBounds({ excluded: [] }),
        about: () => ({}),
        allowed: () => true,
        always: () => always,
        version: () => 1,
      };
      const finder = new Finder(below, { pause: async () => {} });
      const notes = new NotesConnector(finder, below, rules);
      notes.refresh();
      await finder.ready();

      // Mark Work/A.md as always-relevant (the normal way a note with a hidden key is included by find()).
      const initial = await finder.open('Work/A.md');
      assert.ok(initial);
      always = [{ path: 'Work/A.md', print: initial.print }];

      inFind = true;
      const found = await notes.find(CODEX, { question: 'alpha', always, last: [], added: [{ path: 'Work/B.md' }], removed: [], written: {} });
      const noteA = found.notes.find(n => n.path === 'Work/A.md');
      assert.ok(noteA && noteA.state === 'included', `Expected Work/A.md included, got ${JSON.stringify(noteA)}`);

      const packed = await notes.pack(CODEX, [{ path: noteA.path, print: noteA.print, text: noteA.text }]);
      assert.equal(packed.ok, false, 'pack() accepted Work/A.md after its raw secret changed mid-find()');
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });

  it('F3: respelling an excluded entry to the same folder key must not clear an open exclusion question', async () => {
    const box = mkdtempSync(path.join(tmpdir(), 'f3-respelled-'));
    try {
      const vault = path.join(box, 'vault');
      mkdirSync(path.join(vault, 'Private'), { recursive: true });
      writeFileSync(path.join(vault, 'Private', 'Secret.md'), 'Top secret');
      let notesList = ['Private/Secret.md'];
      let foldersList = ['Private'];

      const below = withRaw({
        notes: () => notesList,
        folders: () => foldersList,
        links: () => ({}),
        read: diskReader(vault),
        gone: diskLook(vault),
        stamp: diskStamp(vault),
        version: () => 1,
      });
      const finder = new Finder(below, { pause: async () => {} });
      finder.use(baseBounds({ excluded: ['Private'] }));
      await finder.ready();

      // Private is renamed to Exposed, and a new empty Private folder appears -> question opens.
      renameSync(path.join(vault, 'Private'), path.join(vault, 'Exposed'));
      mkdirSync(path.join(vault, 'Private'), { recursive: true });
      notesList = ['Exposed/Secret.md'];
      foldersList = ['Exposed', 'Private'];
      finder.renamed('Private', 'Exposed');
      assert.equal(finder.doubts().length, 1, 'Expected open question after Private -> Exposed');

      // Respell 'Private' to 'Private/' (same normalized folder key) without answering the question.
      finder.use(baseBounds({ excluded: ['Private/'] }));
      assert.ok(
        finder.doubts().length > 0,
        'Open exclusion question disappeared after changing "Private" to "Private/", exposing Exposed/Secret.md',
      );
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });

  it('F4: external disappearance of an excluded folder after a partial move must not offer a correction that drops the folder', async () => {
    const box = mkdtempSync(path.join(tmpdir(), 'f4-partial-move-'));
    try {
      const vault = path.join(box, 'vault');
      mkdirSync(path.join(vault, 'Private'), { recursive: true });
      mkdirSync(path.join(vault, 'Public'), { recursive: true });
      writeFileSync(path.join(vault, 'Private', 'A.md'), 'Secret A');
      writeFileSync(path.join(vault, 'Private', 'B.md'), 'Secret B');
      let notesList = ['Private/A.md', 'Private/B.md'];
      let foldersList = ['Private', 'Public'];

      const below = withRaw({
        notes: () => notesList,
        folders: () => foldersList,
        links: () => ({}),
        read: diskReader(vault),
        gone: diskLook(vault),
        stamp: diskStamp(vault),
        version: () => 1,
      });
      const finder = new Finder(below, { pause: async () => {} });
      finder.use(baseBounds({ excluded: ['Private'] }));
      await finder.ready();

      // 1. User moves one note Private/A.md -> Public/A.md inside Obsidian.
      renameSync(path.join(vault, 'Private', 'A.md'), path.join(vault, 'Public', 'A.md'));
      notesList = ['Public/A.md', 'Private/B.md'];
      finder.renamed('Private/A.md', 'Public/A.md');

      // 2. Before user answers, another program renames Private -> Exposed (untracked delete + create).
      renameSync(path.join(vault, 'Private'), path.join(vault, 'Exposed'));
      notesList = ['Public/A.md', 'Exposed/B.md'];
      foldersList = ['Public', 'Exposed'];
      finder.changed('Private');

      const doubts = finder.doubts();
      assert.equal(doubts.length, 1);
      // Must NOT offer why='moved' with now=['Public/A.md'] (which drops 'Private' and pretends everything moved to Public/A.md).
      assert.notDeepEqual(
        { why: doubts[0]!.why, now: doubts[0]!.now },
        { why: 'moved', now: ['Public/A.md'] },
        'Offered correction drops Private and reports why="moved" with only Public/A.md even though Private disappeared untracked',
      );
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });

  it('F5: watch([{ folder }]) must refuse when the folder is deleted or replaced by a symlink on disk', async () => {
    const box = mkdtempSync(path.join(tmpdir(), 'f5-folder-symlink-'));
    try {
      const vault = path.join(box, 'vault');
      const outside = path.join(box, 'outside');
      mkdirSync(path.join(vault, 'Work'), { recursive: true });
      mkdirSync(outside, { recursive: true });
      writeFileSync(path.join(vault, 'Work', 'Note.md'), 'Normal note.');
      writeFileSync(path.join(outside, 'Leak.md'), 'Outside secret.');

      const below = withRaw({
        notes: () => ['Work/Note.md'],
        folders: () => ['Work'],
        links: () => ({}),
        read: diskReader(vault),
        gone: diskLook(vault),
        stamp: diskStamp(vault),
        version: () => 1,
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

      const still = notes.watch(CODEX);
      assert.equal(still([{ folder: 'Work' }]), undefined);

      // Replace Work with a symlink pointing outside the vault before Obsidian emits any vault event.
      rmSync(path.join(vault, 'Work'), { recursive: true, force: true });
      symlinkSync(outside, path.join(vault, 'Work'));

      const verdict = still([{ folder: 'Work' }]);
      assert.notEqual(verdict, undefined, 'watch([{ folder: "Work" }]) still allowed after Work was replaced by a symlink on disk');
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });
});
