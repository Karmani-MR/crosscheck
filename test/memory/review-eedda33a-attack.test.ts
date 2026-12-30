// From the build lead's reviewer on eedda33a, made permanent unchanged except for REPO.
/**
 * Adversarial verification of Shared Memory commit eedda33a67227e51a442b00cb043a4eb2fc6dd9d.
 * Made-up data only. Does not modify the reviewed repo.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO = process.env.MEMORY_REPO ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const load = (rel: string) => import(pathToFileURL(path.join(REPO, rel)).href);

const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

function makeMemoryEnv() {
  const files = new Map<string, string>();
  const priv = new Map<string, string>();
  const vault = {
    read: async (p: string) => files.get(p) ?? null,
    write: async (p: string, t: string) => { files.set(p, t); },
    trash: async (p: string) => { files.delete(p); },
    list: async (f: string) => [...files.keys()].filter(p => p.startsWith(f + '/')),
    exists: async (p: string) => files.has(p),
  };
  const io = {
    read: async (n: string) => priv.get(n) ?? null,
    write: async (n: string, t: string) => { priv.set(n, t); },
  };
  return { files, priv, vault, io };
}

// =========================================================================
// ATTACK E1: Budget exhaustion misclassifies a password-line memory as
//            'source-changed' instead of 'source-excluded', and
//            keepAfterSourceChanged() then strips anchor & leaks it forever!
// =========================================================================
test('E1a [ATTACK]: budget exhaustion from Memory 1 makes usable() misclassify password-line Memory 2 as source-changed -> keepAfterSourceChanged() permanently unpauses & leaks password-line memory', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const m = makeMemoryEnv();
  const sourceNotes = new Map<string, { text: string; passwordLines?: { from: number; to: number }[] }>([
    ['Notes/Big.md', { text: 'Initial fact on big note.' }],
    ['Notes/Pass.md', { text: 'Sam uses amber-kettle daily.' }],
  ]);
  const ctx = {
    excluded: () => false,
    ownerNames: ['Sam'],
    standing: (p: string) => sourceNotes.has(p) ? 'yes' : 'missing',
    openForUser: (p: string) => {
      const n = sourceNotes.get(p);
      return n ? { text: n.text, print: n.text, ...(n.passwordLines ? { passwordLines: n.passwordLines } : {}) } : undefined;
    },
    stillForUser: (p: string, pr: string) => sourceNotes.get(p)?.text === pr ? undefined : 'changed',
    stillMissing: (p: string) => !sourceNotes.has(p),
  };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d1 = b.draft('Initial fact on big note.', { kind: 'note', path: 'Notes/Big.md', origin: 'marc' }, ctx, 'Initial fact on big note.');
  assert.equal((await b.approve(d1.id, ctx)).ok, true);
  const d2 = b.draft('Sam uses amber-kettle daily.', { kind: 'note', path: 'Notes/Pass.md', origin: 'marc' }, ctx, 'amber-kettle');
  assert.equal((await b.approve(d2.id, ctx)).ok, true);

  // 1. Notes/Big.md grows to 135 KB and its watched words are deleted -> burns entire SCAN_BUDGET_ALL (120,000)
  sourceNotes.set('Notes/Big.md', { text: 'Ordinary project log line without target. '.repeat(3500) });
  // 2. Notes/Pass.md now has the watched words ON A FLAGGED PASSWORD LINE!
  const pwdText = 'password: amber-kettle';
  sourceNotes.set('Notes/Pass.md', {
    text: pwdText,
    passwordLines: [{ from: 0, to: pwdText.length }],
  });

  const u = await b.usable(ctx);
  const passNeed = u.needsApproval.find((n: { id: string | null }) => n.id === d2.id);
  console.log('[E1a] usable after budget burn:', { memLen: u.memories.length, passNeed });

  // If misclassified as 'source-changed', Marc is shown "Keep it anyway" -> keepAfterSourceChanged(d2.id, ctx)
  const kept = await b.keepAfterSourceChanged(d2.id, ctx);
  const uAfterKeep = await b.usable(ctx);
  const leaked = uAfterKeep.memories.some((mem: { id: string }) => mem.id === d2.id);
  console.log('[E1a] after keepAfterSourceChanged:', { kept, leaked, uAfterKeepMemIds: uAfterKeep.memories.map((x: { id: string }) => x.id) });

  // Changed by the build lead's rule 2 (3a1162c0 review): a note with any flagged password line pauses every memory from it, as 'source-password', with no Keep.
  assert.equal(passNeed?.why, 'source-password', `HOLE E1a: password-line memory was misclassified as '${passNeed?.why}' instead of 'source-excluded'!`);
  assert.equal(leaked, false, 'HOLE E1a: keepAfterSourceChanged() permanently unpaused a password-line memory!');
});

// =========================================================================
// ATTACK E2: Cross-memory budget starvation in usable() — ONE edited 135 KB
//            note starves EVERY subsequent untouched 30-byte memory!
// =========================================================================
test('E2 [ATTACK]: one edited 135 KB note burns SCAN_BUDGET_ALL and pauses subsequent untouched 30-byte memories as source-changed', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const m = makeMemoryEnv();
  const sourceNotes = new Map<string, string>([
    ['Notes/Big.md', 'Fact on big note.'],
    ['Notes/Tiny.md', 'Sam drinks oolong tea.'],
  ]);
  const ctx = {
    excluded: () => false,
    ownerNames: ['Sam'],
    standing: (p: string) => sourceNotes.has(p) ? 'yes' : 'missing',
    openForUser: (p: string) => sourceNotes.has(p) ? { text: sourceNotes.get(p)!, print: sourceNotes.get(p)! } : undefined,
    stillForUser: (p: string, pr: string) => sourceNotes.get(p) === pr ? undefined : 'changed',
    stillMissing: (p: string) => !sourceNotes.has(p),
  };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d1 = b.draft('Fact on big note.', { kind: 'note', path: 'Notes/Big.md', origin: 'marc' }, ctx, 'Fact on big note.');
  assert.equal((await b.approve(d1.id, ctx)).ok, true);
  const d2 = b.draft('Sam drinks oolong tea.', { kind: 'note', path: 'Notes/Tiny.md', origin: 'marc' }, ctx, 'oolong tea');
  assert.equal((await b.approve(d2.id, ctx)).ok, true);

  // Edit only Notes/Big.md (Notes/Tiny.md is completely untouched!)
  sourceNotes.set('Notes/Big.md', 'Unrelated meeting log entry text here. '.repeat(3600));
  const u = await b.usable(ctx);
  console.log('[E2] untouched Tiny.md after Big.md edited:', { memIds: u.memories.map((x: { id: string }) => x.id), needsApproval: u.needsApproval });
  assert.equal(u.memories.some((x: { id: string }) => x.id === d2.id), true, 'HOLE E2: untouched 22-byte memory was starved and paused by Big.md burning SCAN_BUDGET_ALL!');
});

// =========================================================================
// ATTACK E3a: Legitimate 150 KB reverse-chronological note — prepending
//             5 KB of new entries at top permanently pauses unchanged memory!
// =========================================================================
test('E3a [ATTACK]: prepending 5 KB at top of a 150 KB note permanently pauses an unchanged memory (even reapprove() fails forever)', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const m = makeMemoryEnv();
  const filler = 'Daily journal entry about coffee and hiking. '.repeat(3200); // ~144 KB
  let text = filler + 'Sam prefers green jasmine tea.';
  const ctx = {
    excluded: () => false,
    ownerNames: ['Sam'],
    standing: () => 'yes',
    openForUser: () => ({ text, print: text }),
    stillForUser: (_p: string, pr: string) => pr === text ? undefined : 'changed',
    stillMissing: () => false,
  };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d = b.draft('Sam prefers green jasmine tea.', { kind: 'note', path: 'Journal.md', origin: 'marc' }, ctx, 'green jasmine tea');
  assert.equal((await b.approve(d.id, ctx)).ok, true);
  assert.equal((await b.usable(ctx)).memories.length, 1);

  // User adds 5 KB of new entries at the top of the journal (shifts anchor from ~144,000 to ~149,000, just 904 chars past NEAR=4096)
  text = 'New entry for today at the top of the journal note.\n'.repeat(100) + text;

  const u1 = await b.usable(ctx);
  const reapp = await b.reapprove(d.id, 'Sam prefers green jasmine tea.', ctx);
  // Simulate restart
  const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const u2 = await b2.usable(ctx);
  console.log('[E3a] 150 KB note + 5 KB prepend:', { u1Mem: u1.memories.length, u1Needs: u1.needsApproval, reapp, u2Mem: u2.memories.length });
  assert.equal(u1.memories.length, 1, 'HOLE E3a: unchanged memory permanently paused after 5 KB prepend in 150 KB note!');
});

// =========================================================================
// ATTACK E3b: Legitimate 50 KB / 140 KB note with ONE unrelated passwordLines
//             line — anchorIn() drops the hint on parts[] and permanently pauses!
// =========================================================================
test('E3b [ATTACK]: adding ONE unrelated password line at top of a 140 KB note (or 50 KB note on reapprove) permanently pauses an untouched memory because anchorIn() omits hint on parts[]', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const m = makeMemoryEnv();
  const filler50k = 'Project notes and architecture summary text. '.repeat(1100); // ~49.5 KB
  const filler140k = 'Project notes and architecture summary text. '.repeat(3100); // ~139.5 KB
  const notes = new Map<string, { text: string; passwordLines?: { from: number; to: number }[] }>([
    ['Notes/Mid.md', { text: filler50k + 'Sam uses standing desk.' }],
    ['Notes/Large.md', { text: filler140k + 'Sam drinks mint tea.' }],
  ]);
  const ctx = {
    excluded: () => false,
    ownerNames: ['Sam'],
    standing: (p: string) => notes.has(p) ? 'yes' : 'missing',
    openForUser: (p: string) => {
      const n = notes.get(p);
      return n ? { text: n.text, print: n.text, ...(n.passwordLines ? { passwordLines: n.passwordLines } : {}) } : undefined;
    },
    stillForUser: (p: string, pr: string) => notes.get(p)?.text === pr ? undefined : 'changed',
    stillMissing: (p: string) => !notes.has(p),
  };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const dMid = b.draft('Sam uses standing desk.', { kind: 'note', path: 'Notes/Mid.md', origin: 'marc' }, ctx, 'standing desk');
  assert.equal((await b.approve(dMid.id, ctx)).ok, true);
  const dLarge = b.draft('Sam drinks mint tea.', { kind: 'note', path: 'Notes/Large.md', origin: 'marc' }, ctx, 'mint tea');
  assert.equal((await b.approve(dLarge.id, ctx)).ok, true);

  // Add one tiny 25-char unrelated password line at top of each note (watched words shifted by only 25 chars!)
  const pLine = 'password: unrelated-123\n';
  notes.set('Notes/Mid.md', { text: pLine + notes.get('Notes/Mid.md')!.text, passwordLines: [{ from: 0, to: pLine.length - 1 }] });
  notes.set('Notes/Large.md', { text: pLine + notes.get('Notes/Large.md')!.text, passwordLines: [{ from: 0, to: pLine.length - 1 }] });

  const reappMid = await b.reapprove(dMid.id, 'Sam uses standing desk.', ctx);
  const uLargeOnly = await (async () => {
    const m2 = makeMemoryEnv();
    const b2 = await MemoryBook.open({ vault: m2.vault, priv: m2.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
    const n2 = new Map<string, { text: string; passwordLines?: { from: number; to: number }[] }>([
      ['Notes/Large.md', { text: filler140k + 'Sam drinks mint tea.' }],
    ]);
    const c2 = {
      excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes',
      openForUser: (p: string) => { const n = n2.get(p)!; return { text: n.text, print: n.text, ...(n.passwordLines ? { passwordLines: n.passwordLines } : {}) }; },
      stillForUser: (p: string, pr: string) => n2.get(p)?.text === pr ? undefined : 'changed', stillMissing: () => false,
    };
    const d = b2.draft('Sam drinks mint tea.', { kind: 'note', path: 'Notes/Large.md', origin: 'marc' }, c2, 'mint tea');
    assert.equal((await b2.approve(d.id, c2)).ok, true);
    n2.set('Notes/Large.md', { text: pLine + n2.get('Notes/Large.md')!.text, passwordLines: [{ from: 0, to: pLine.length - 1 }] });
    return b2.usable(c2);
  })();

  console.log('[E3b] unrelated password line at top:', {
    reappMid50KB: reappMid,
    uLarge140KBMem: uLargeOnly.memories.length,
    uLarge140KBNeeds: uLargeOnly.needsApproval,
  });
  // Changed by the build lead's rule 2 (3a1162c0 review): a note with any flagged password line pauses every memory from it, as 'source-password', with no Keep.
  // So an unrelated password line now pauses the memory on purpose: it must say why, and never be used.
  assert.deepEqual(reappMid, { ok: false, why: 'source-password' });
  assert.equal(uLargeOnly.memories.length, 0);
  assert.deepEqual(uLargeOnly.needsApproval.map((n: { why: string }) => n.why), ['source-password']);
});

// =========================================================================
// ATTACK E3c: Shared instance fields this.inUsable / this.budget race
//             under concurrent usable() + reapprove()!
// =========================================================================
test('E3c [ATTACK]: concurrent usable() burning budget causes unrelated reapprove() on a tiny note to fail with source-changed (shared this.inUsable / this.budget)', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const m = makeMemoryEnv();
  let releaseSecondRead!: () => void;
  const secondReadPaused = new Promise<void>(r => { releaseSecondRead = r; });
  let slowMode = false;
  const notes = new Map<string, string>([
    ['Notes/Big.md', 'Old big fact.'],
    ['Notes/Slow.md', 'Slow note fact.'],
    ['Notes/Tiny.md', 'Sam drinks green tea.'],
  ]);
  const ctx = {
    excluded: () => false,
    ownerNames: ['Sam'],
    standing: (p: string) => notes.has(p) ? 'yes' : 'missing',
    openForUser: async (p: string) => {
      if (slowMode && p === 'Notes/Slow.md') await secondReadPaused;
      return { text: notes.get(p)!, print: notes.get(p)! };
    },
    stillForUser: (p: string, pr: string) => notes.get(p) === pr ? undefined : 'changed',
    stillMissing: () => false,
  };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const dBig = b.draft('Old big fact.', { kind: 'note', path: 'Notes/Big.md', origin: 'marc' }, ctx, 'Old big fact.');
  assert.equal((await b.approve(dBig.id, ctx)).ok, true);
  const dSlow = b.draft('Slow note fact.', { kind: 'note', path: 'Notes/Slow.md', origin: 'marc' }, ctx, 'Slow note fact.');
  assert.equal((await b.approve(dSlow.id, ctx)).ok, true);
  const dTiny = b.draft('Sam drinks green tea.', { kind: 'note', path: 'Notes/Tiny.md', origin: 'marc' }, ctx, 'green tea');
  assert.equal((await b.approve(dTiny.id, ctx)).ok, true);

  // Edit Big.md so usable() burns entire budget, then yields while reading Slow.md
  notes.set('Notes/Big.md', 'Unrelated meeting notes text. '.repeat(4500));
  slowMode = true;
  const usablePromise = b.usable(ctx);
  // Wait for Big.md scan to finish and Slow.md openForUser to suspend
  await new Promise(r => setTimeout(r, 100));
  // Wait until budget is definitely burned (or yield a bit more)
  // Changed by the build lead's rule 1: every record operation runs in one queue, so reapprove waits behind usable(); start it, then let usable() go on.
  const reappTinyP = b.reapprove(dTiny.id, 'Sam drinks green tea.', ctx);
  releaseSecondRead();
  const reappTiny = await reappTinyP;
  await usablePromise;
  console.log('[E3c] concurrent reapprove on untouched Tiny.md while usable() mid-flight:', reappTiny);
  assert.equal(reappTiny.ok, true, 'HOLE E3c: concurrent usable() starved unrelated reapprove() on a 21-byte note via shared this.inUsable/this.budget!');
});

// =========================================================================
// CHECK E4: stillMissing() calling notes.refresh() — check side effects
//           (lists.save, shelf.read, exclusion removal after disk rename,
//            interaction with stillForUser)
// =========================================================================
test('E4 [PROBE]: notes.refresh() inside stillMissing() — inspect side effects (save, reads, removed exclusion after disk rename, stillForUser)', async () => {
  const [{ noteLists }, { NotesConnector }, { Finder, diskLook, diskReader }, { diskStamp, withRaw }, { memoryContext, MemoryBook }] = await Promise.all([
    load('src/app/note-lists.ts'),
    load('src/context/connector.ts'),
    load('src/context/index.ts'),
    load('src/context/raw.ts'),
    load('src/memory/index.ts'),
  ]);
  const root = mkdtempSync(path.join(tmpdir(), 'cc-mem-e4-'));
  roots.push(root);
  const dir = path.join(root, '.cfg');
  mkdirSync(dir, { recursive: true });
  mkdirSync(path.join(root, 'Private'), { recursive: true });
  mkdirSync(path.join(root, 'Secret'), { recursive: true });
  mkdirSync(path.join(root, 'Away'), { recursive: true });
  writeFileSync(path.join(root, 'Private/Diary.md'), 'private');
  writeFileSync(path.join(root, 'Secret/Plans.md'), 'secret plans');
  writeFileSync(path.join(root, 'Away/One.md'), 'kayak tour');
  writeFileSync(path.join(root, 'Away/Two.md'), 'sunny trail');

  const noteSet = new Set<string>(['Private/Diary.md', 'Secret/Plans.md', 'Away/One.md', 'Away/Two.md']);
  const folderList = ['Private', 'Secret', 'Away'];
  let ver = 0;
  let excludedList = ['Private'];
  let saved: unknown;
  let listSaves = 0;
  let shelfReads = 0;
  const stor = {
    read: () => saved,
    write: (v: unknown) => { saved = v; },
    name: () => `note-questions-${(saved as { id: string }).id}.json`,
  };
  const lists = noteLists(stor, dir);
  lists.save({ open: [], missing: [] });
  const origRead = diskReader(root);
  const shelf = withRaw({
    notes: () => [...noteSet],
    folders: () => folderList,
    links: () => ({}),
    gone: diskLook(root),
    read: async (p: string, may: (props: string | null | undefined) => boolean) => { shelfReads++; return origRead(p, may); },
    stamp: diskStamp(root),
    version: () => ver,
  });
  const finder = new Finder(shelf, { pause: async () => {}, save: (next: unknown) => { listSaves++; return lists.save(next); } });
  const notes = new NotesConnector(finder, shelf, {
    bounds: () => ({ whole: true, folders: [], excluded: excludedList, fixed: ['.cfg'], chats: false, ...lists.read(excludedList) }),
    version: () => 0, about: () => ({}), allowed: () => true, always: () => [], unread: lists.unread, current: () => lists.current(),
  });
  notes.refresh();
  await finder.ready();

  const ctx = () => memoryContext(notes, finder, {
    excluded: (p: string) => excludedList.some(e => p.toLowerCase().startsWith(e.toLowerCase() + '/')),
    ownerNames: ['Sam'],
  });
  const twoOpened = await ctx().openForUser('Away/Two.md');
  assert.ok(twoOpened);

  // Case 1: steady state (no settings change) -> stillMissing() should cause 0 saves and 0 shelf reads
  listSaves = 0; shelfReads = 0;
  noteSet.delete('Away/One.md'); ver++;
  const steadyMissing = ctx().stillMissing('Away/One.md');
  await new Promise(r => setTimeout(r, 20));
  const steadyStats = { steadyMissing, listSaves, shelfReads };

  // Case 2: settings change (add 'Secret' which STILL EXISTS on disk) -> check side effects AND stillForUser after stillMissing!
  listSaves = 0; shelfReads = 0;
  excludedList = ['Private', 'Secret'];
  const afterAddMissing = ctx().stillMissing('Away/One.md');
  const stillForTwoAfterRefresh = ctx().stillForUser('Away/Two.md', twoOpened.print);
  await new Promise(r => setTimeout(r, 30));
  const afterAddStats = { afterAddMissing, stillForTwoAfterRefresh, listSaves, shelfReads };

  // Case 3: external program renames Private/ on disk AND user removes 'Private' from exclusions -> does stillMissing catch it?
  listSaves = 0; shelfReads = 0;
  renameSync(path.join(root, 'Private'), path.join(root, 'MovedPrivate'));
  excludedList = ['Secret'];
  const afterRemoveRenamed = ctx().stillMissing('Away/One.md');
  await new Promise(r => setTimeout(r, 30));
  const afterRemoveStats = { afterRemoveRenamed, listSaves, shelfReads };

  console.log('[E4] refresh() side-effect probe:', { steadyStats, afterAddStats, afterRemoveStats });
  assert.equal(steadyStats.steadyMissing, true);
  assert.equal(steadyStats.listSaves, 0);
  assert.equal(steadyStats.shelfReads, 0);
  assert.ok(afterAddStats.stillForTwoAfterRefresh !== undefined, 'stillForUser still blocks after stillMissing called refresh()');
  assert.equal(afterRemoveStats.afterRemoveRenamed, false, 'stillMissing blocks when renamed exclusion is removed from settings');
});
