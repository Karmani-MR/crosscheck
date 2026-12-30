// From the build lead's reviewer on 92b8dd25, made permanent: S1, S2, C1 and K4b as written; K1-K4a replaced (see below), since anchor.roll is gone.
/**
 * Adversarial verification of Shared Memory commit 92b8dd25f265e503706a1369038347ceaaa57792.
 * Made-up data only. Does not modify the reviewed repo.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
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

// --- Finite-field polynomial root finder over F_P (Cantor-Zassenhaus) ---

// K1-K4a attacked anchor.roll, which is removed. In their place: nothing derived from the words is stored except the keyed HMAC,
// and a roll written by a test build of 92b8dd25 is dropped when the records open.
test('no rolling hash: an anchor stores only the keyed HMAC, the length and a rough place; an old roll is dropped', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const { PLACE_STEP } = await load('src/memory/records.ts');
  const m = makeMemoryEnv();
  const note = 'x'.repeat(1000) + ' The shop PIN hint is kayak 4821 for the made-up test.';
  const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: (p: string) => p === 'Work/N.md' ? 'yes' : 'missing', openForUser: (p: string) => p === 'Work/N.md' ? { text: note, print: 'p1' } : undefined, stillForUser: () => undefined, stillMissing: () => false };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d = b.draft('kayak 4821', { kind: 'note', path: 'Work/N.md', origin: 'marc' }, ctx, 'kayak 4821');
  assert.equal((await b.approve(d.id, ctx)).ok, true);
  const rec = JSON.parse(m.priv.get('memory-records.json')!).memories[0];
  assert.deepEqual(Object.keys(rec.anchor).sort(), ['hash', 'length', 'place']);
  assert.equal(Number.isInteger(rec.anchor.place) && rec.anchor.place === Math.floor(note.toLowerCase().indexOf('kayak 4821') / PLACE_STEP), true, 'only the step, not the offset');
  assert.equal(JSON.stringify(rec).includes('4821'), false);
  // A record from a test build with roll: dropped on open and gone at the next save.
  const file = JSON.parse(m.priv.get('memory-records.json')!); file.memories[0].anchor.roll = 12345; m.priv.set('memory-records.json', JSON.stringify(file));
  const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  assert.equal('roll' in b2.records.file.memories[0].anchor, false);
  assert.equal((await b2.usable(ctx)).memories.length, 1, 'still found at its place');
  await b2.records.save();
  assert.equal(m.priv.get('memory-records.json')!.includes('roll'), false);
});

test('the anchor search on a 2 MB note always finishes and never blocks the window for long', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const m = makeMemoryEnv();
  let text = 'Fact alpha one.';
  const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => ({ text, print: text }), stillForUser: (_p: string, pr: string) => pr === text ? undefined : 'changed', stillMissing: () => false };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d = b.draft('Fact alpha one.', { kind: 'note', path: 'Work/Big.md', origin: 'marc' }, ctx, 'Fact alpha one.');
  assert.equal((await b.approve(d.id, ctx)).ok, true);
  // 2 MB of other text before the fact, far from its stored place.
  text = 'Ordinary project notes about weekly meetings. '.repeat(45_000) + 'Fact alpha one.';
  // The longest stretch without the window getting a turn, measured by a timer that should fire every 10 ms.
  let worst = 0, tick = performance.now();
  const timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - tick); tick = now; }, 10);
  const u = await b.usable(ctx);
  clearInterval(timer);
  console.log('[search] 2 MB, fact far from its place: longest block', worst.toFixed(1), 'ms', 'found', u.memories.length);
  assert.equal(u.memories.length, 1, 'found, however far it moved');
  assert.ok(worst < 250, `the window was blocked for ${worst} ms`);
});

test('K4b [POSITIVE]: old records without roll still match unchanged source, pause on edit, and pause on password line', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const m = makeMemoryEnv();
  const sourceNotes = new Map<string, string>([['Notes/Old.md', 'Sam drinks oolong tea.']]);
  let pwdLines: { from: number; to: number }[] | undefined;
  const ctx = {
    excluded: () => false,
    ownerNames: ['Sam'],
    standing: (p: string) => sourceNotes.has(p) ? 'yes' : 'missing',
    openForUser: (p: string) => sourceNotes.has(p) ? { text: sourceNotes.get(p)!, print: sourceNotes.get(p)!, ...(pwdLines ? { passwordLines: pwdLines } : {}) } : undefined,
    stillForUser: (p: string, pr: string) => sourceNotes.get(p) === pr ? undefined : 'changed',
    stillMissing: (p: string) => !sourceNotes.has(p),
  };
  const b1 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d = b1.draft('drinks oolong tea', { kind: 'note', path: 'Notes/Old.md', origin: 'marc' }, ctx, 'oolong tea');
  assert.equal((await b1.approve(d.id, ctx)).ok, true);

  // Strip roll to simulate pre-92b8dd25 record
  const raw = JSON.parse(m.priv.get('memory-records.json')!);
  delete raw.memories[0].anchor.roll;
  m.priv.set('memory-records.json', JSON.stringify(raw));

  const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  // 1. Unchanged -> usable
  assert.equal((await b2.usable(ctx)).memories.length, 1);
  // 2. Same words appear on password line -> source-excluded
  const txt2 = 'Sam drinks oolong tea.\npassword: oolong tea';
  sourceNotes.set('Notes/Old.md', txt2);
  pwdLines = [{ from: txt2.indexOf('password:'), to: txt2.length }];
  const uPwd = await b2.usable(ctx);
  assert.equal(uPwd.memories.length, 0);
  // Changed by the build lead's rule 2 (3a1162c0 review): a note with any flagged password line pauses every memory from it, as 'source-password', with no Keep.
  assert.equal(uPwd.needsApproval[0]?.why, 'source-password');
  // 3. Edited away -> source-changed
  pwdLines = undefined;
  sourceNotes.set('Notes/Old.md', 'Sam drinks chamomile.');
  const uEdit = await b2.usable(ctx);
  assert.equal(uEdit.memories.length, 0);
  assert.equal(uEdit.needsApproval[0]?.why, 'source-changed');
});

// =========================================================================
// ATTACK S1 & S2: steady.ts remaining timing races!
// =========================================================================
test('S1 [ATTACK]: steady.ts failed() path — gen1 lands while gen2 (undo) is in flight, gen2 rejects -> approve() returns BEFORE gen3 runs, leaving failed approval on disk', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const files = new Map<string, string>();
  const disk = new Map<string, string>();
  let callNum = 0;
  let resolve1!: () => void;
  let reject2!: (e: Error) => void;
  let resolve3!: () => void;
  let gen3Started = false;

  const priv = {
    read: async (n: string) => disk.get(n) ?? null,
    write: (n: string, t: string) => {
      if (n !== 'memory-records.json') { disk.set(n, t); return Promise.resolve(); }
      callNum++;
      if (callNum === 1) return new Promise<void>(r => { resolve1 = () => { disk.set(n, t); r(); }; });
      if (callNum === 2) {
        return new Promise<void>((_, rej) => {
          reject2 = rej;
          // While gen 2 (undo) is in flight, late gen 1 lands on disk, then gen 2 fails transiently!
          setTimeout(() => { resolve1(); setTimeout(() => reject2(new Error('transient io error')), 2); }, 5);
        });
      }
      gen3Started = true;
      return new Promise<void>(r => {
        resolve3 = () => { disk.set(n, t); r(); };
        setTimeout(() => resolve3(), 25);
      });
    },
  };
  const vault = {
    read: async (p: string) => files.get(p) ?? null,
    write: async (p: string, t: string) => { files.set(p, t); },
    trash: async (p: string) => { files.delete(p); },
    list: async (f: string) => [...files.keys()].filter(p => p.startsWith(f + '/')),
    exists: async (p: string) => files.has(p),
  };
  const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => undefined, stillForUser: () => undefined, stillMissing: () => false };
  const b = await MemoryBook.open({ vault, priv, vaultPath: '/v', chatFolder: 'Crosscheck', fileLimitMs: 30 });
  const d = b.draft('typed secret fact', { kind: 'typed', path: '', origin: 'marc' }, ctx);
  await assert.rejects(b.approve(d.id, ctx));

  // Immediately after approve() rejects (no artificial sleep):
  const bImm = await MemoryBook.open({ vault, priv: { read: async (n: string) => disk.get(n) ?? null, write: async () => {} }, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const immediateCount = (await bImm.usable(ctx)).memories.length;
  await new Promise(r => setTimeout(r, 40));
  const bAfter = await MemoryBook.open({ vault, priv: { read: async (n: string) => disk.get(n) ?? null, write: async () => {} }, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const afterCount = (await bAfter.usable(ctx)).memories.length;
  console.log('[S1]', { callNum, gen3Started, immediateCount, afterCount });
  assert.equal(immediateCount, 0, 'HOLE S1: approve() returned while gen1 (failed approval) was still on disk because failed() path does not await rewrite gen3!');
});

test('S2 [ATTACK]: steady.ts concurrent write during rewrite — gen4 awaits stale rewrite p3 and resolves BEFORE gen5 restores v4, leaving v2 on disk', async () => {
  const { steadyPrivate } = await load('src/memory/steady.ts');
  const disk = new Map<string, string>();
  let call = 0;
  let r1!: () => void, r3!: () => void, r5!: () => void;
  const io = {
    read: async (k: string) => disk.get(k) ?? null,
    write: (k: string, t: string) => {
      call++;
      if (call === 1) return new Promise<void>(r => { r1 = () => { disk.set(k, t); r(); }; }); // 'v1' hangs
      if (call === 2) { r1(); disk.set(k, t); return Promise.resolve(); } // 'v2', gen1 landed during gen2 -> triggers gen3 ('v2')
      if (call === 3) return new Promise<void>(r => { r3 = () => { disk.set(k, t); r(); }; }); // rewrite gen3 ('v2') slow
      if (call === 4) { disk.set(k, t); return Promise.resolve(); } // concurrent 'v4' resolves fast!
      if (call === 5) return new Promise<void>(r => { r5 = () => { disk.set(k, t); r(); }; }); // rewrite gen5 ('v4') slow
      disk.set(k, t); return Promise.resolve();
    },
  };
  const w = steadyPrivate(io, 100);
  await assert.rejects(w.write('r', 'v1')); // gen 1 times out
  const p2 = w.write('r', 'v2'); // starts gen 2, resolves gen 1 -> gen 2 starts gen 3 ('v2')
  p2.catch(() => {});
  await Promise.resolve(); await Promise.resolve(); // let gen 3 start (sets again = p3)
  const p4 = w.write('r', 'v4'); // gen 4 resolves fast, then awaits again (= p3!)
  // Now let gen 3 ('v2') land (overwriting 'v4' with 'v2' and starting slow gen 5 ('v4')), then let gen 5 land 15ms later
  r3();
  setTimeout(() => r5?.(), 15);
  await p4;
  const diskOnP4Resolve = disk.get('r');
  await p2.catch(() => {});
  console.log('[S2]', { call, diskOnP4Resolve, diskAfterGen5: disk.get('r') });
  assert.equal(diskOnP4Resolve, 'v4', 'HOLE S2: w.write(v4) resolved while stale v2 was on disk (before gen5 landed)!');
});

// =========================================================================
// ATTACK C1: memoryContext().stillMissing() when a NEW exclusion was added
//            in settings (not yet refreshed into finder) and moved on disk!
// =========================================================================
test('C1 [ATTACK]: memoryContext().stillMissing() when new exclusion Secret/ is added to settings (before refresh) AND Secret/ is renamed on disk', async () => {
  const [{ noteLists }, { NotesConnector }, { Finder, diskLook, diskReader }, { diskStamp, withRaw }, { memoryContext, MemoryBook }] = await Promise.all([
    load('src/app/note-lists.ts'),
    load('src/context/connector.ts'),
    load('src/context/index.ts'),
    load('src/context/raw.ts'),
    load('src/memory/index.ts'),
  ]);
  const root = mkdtempSync(path.join(tmpdir(), 'cc-mem-c1-'));
  roots.push(root);
  const dir = path.join(root, '.cfg');
  mkdirSync(dir, { recursive: true });
  mkdirSync(path.join(root, 'Private'), { recursive: true });
  mkdirSync(path.join(root, 'Secret'), { recursive: true });
  mkdirSync(path.join(root, 'Away'), { recursive: true });
  writeFileSync(path.join(root, 'Private/Diary.md'), 'private');
  writeFileSync(path.join(root, 'Secret/Plans.md'), 'secret plans');
  writeFileSync(path.join(root, 'Away/One.md'), 'kayak tour after rain');
  writeFileSync(path.join(root, 'Away/Two.md'), 'sunny trail');

  const noteSet = new Set<string>(['Private/Diary.md', 'Secret/Plans.md', 'Away/One.md', 'Away/Two.md']);
  const folderList = ['Private', 'Secret', 'Away'];
  let ver = 0;
  let excludedList = ['Private'];
  let saved: unknown;
  const stor = {
    read: () => saved,
    write: (v: unknown) => { saved = v; },
    name: () => `note-questions-${(saved as { id: string }).id}.json`,
  };
  const lists = noteLists(stor, dir);
  lists.save({ open: [], missing: [] });
  const shelf = withRaw({
    notes: () => [...noteSet],
    folders: () => folderList,
    links: () => ({}),
    gone: diskLook(root),
    read: diskReader(root),
    stamp: diskStamp(root),
    version: () => ver,
  });
  const finder = new Finder(shelf, { pause: async () => {}, save: (next: unknown) => lists.save(next) });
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

  const m = makeMemoryEnv();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: root, chatFolder: 'Crosscheck' });
  const d = b.draft('kayak tour after rain', { kind: 'note', path: 'Away/One.md', origin: 'marc' }, ctx(), 'kayak tour after rain');
  assert.equal((await b.approve(d.id, ctx())).ok, true);
  const u1 = await b.usable(ctx());
  assert.equal(u1.memories.length, 1);

  // Delete Away/One.md and Keep it
  noteSet.delete('Away/One.md'); ver++;
  assert.equal(await b.keepAfterSourceRemoved(u1.memories[0].id, ctx()), 'kept');
  const u2 = await b.usable(ctx());
  assert.equal(u2.memories.length, 1);
  const twoOpened = await ctx().openForUser('Away/Two.md');
  assert.ok(twoOpened);

  // Now: user adds 'Secret' to exclusions (notes.refresh() NOT called yet!), AND external program renames Secret/ on disk!
  excludedList = ['Private', 'Secret'];
  renameSync(path.join(root, 'Secret'), path.join(root, 'MovedSecret'));

  const stillForLiveNote = ctx().stillForUser('Away/Two.md', twoOpened.print);
  const stillMissing = ctx().stillMissing('Away/One.md');
  const still = b.stillUsable(u2.memories, ctx(), u2.prints);
  const usableAfter = await b.usable(ctx());
  console.log('[C1]', {
    finderSafe: finder.safe(),
    standing: notes.standing('Away/One.md'),
    stillForLiveNote,
    stillMissing,
    stillLen: still.memories.length,
    usableLen: usableAfter.memories.length,
  });
  assert.ok(stillForLiveNote !== undefined, 'stillForUser correctly blocks when exclusions changed and finder not refreshed');
  assert.equal(stillMissing, false, 'HOLE C1: stillMissing() returned true even though newly-excluded Secret/ was renamed on disk (finder not refreshed yet)!');
});
