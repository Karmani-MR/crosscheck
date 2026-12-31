// From the build lead's reviewer on 0881057e, made permanent. Adapted only to the new API: contexts get stillMissing (built as memoryContext() builds it), and keepAfterSourceChanged gets the context.
/**
 * Adversarial review tests for Shared Memory on connector 17693afe (head 0881057eabf176c9fa695d2fb6bc4c513828275f).
 * Made-up notes only. Does not modify the reviewed repo.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO = process.env.MEMORY_REPO ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const load = (rel: string) => import(pathToFileURL(path.join(REPO, rel)).href);

const roots: string[] = [];
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

function memIO() {
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const reads: string[] = [];
  const vault = {
    read: async (p: string) => { reads.push(p); return files.get(p) ?? null; },
    write: async (p: string, t: string) => { files.set(p, t); },
    trash: async (p: string) => { files.delete(p); },
    list: async (f: string) => [...files.keys()].filter(k => k.startsWith(f + '/')),
  };
  const io = {
    read: async (n: string) => priv.get(n) ?? null,
    write: async (n: string, t: string) => { priv.set(n, t); },
  };
  return { files, priv, reads, vault, io };
}

function storage() {
  let saved: unknown;
  return {
    loadLocalStorage: () => saved,
    saveLocalStorage: (_k: string, v: unknown) => { saved = v; },
    name: () => `note-questions-${(saved as { id: string }).id}.json`,
  };
}

async function realConnectorPair(initialNotes: Record<string, string>) {
  const [
    { noteLists },
    { NotesConnector },
    { Finder, diskLook, diskReader },
    { diskStamp, withRaw },
  ] = await Promise.all([
    load('src/app/note-lists.ts'),
    load('src/context/connector.ts'),
    load('src/context/index.ts'),
    load('src/context/raw.ts'),
  ]);
  const root = fs.mkdtempSync(path.join(tmpdir(), 'mem-attack-'));
  roots.push(root);
  const dir = path.join(root, '.cfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, 'Private'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Away'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Private/New.md'), 'replacement');
  const noteSet = new Set<string>(['Private/New.md']);
  let ver = 0;
  for (const [rel, body] of Object.entries(initialNotes)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
    noteSet.add(rel);
  }
  const a = storage(), b = storage();
  const source = noteLists(a, dir);
  const none = { open: [], missing: [] };
  source.save(none);
  const lists = noteLists(b, dir);
  lists.save(none);
  const shelf = withRaw({
    notes: () => [...noteSet],
    folders: () => ['Private', 'Away'],
    links: () => ({}),
    gone: diskLook(root),
    read: diskReader(root),
    stamp: diskStamp(root),
    version: () => ver,
  });
  const finder = new Finder(shelf, { pause: async () => {}, save: (next: unknown) => lists.save(next) });
  const notes = new NotesConnector(finder, shelf, {
    bounds: () => ({ whole: true, folders: [], excluded: ['Private'], fixed: ['.cfg'], chats: false, ...lists.read(['Private']) }),
    version: () => 0,
    about: () => ({}),
    allowed: () => true,
    always: () => [],
    unread: lists.unread,
    current: () => lists.current(),
  });
  notes.refresh();
  await finder.ready();
  const arrive = () => source.save({ open: ['Private'], missing: [] });
  const deleteNote = (rel: string) => {
    fs.rmSync(path.join(root, rel), { force: true });
    noteSet.delete(rel);
    ver++;
    notes.changed(rel);
  };
  const writeNote = (rel: string, body: string) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
    noteSet.add(rel);
    ver++;
    notes.changed(rel);
  };
  const movePrivateOnDiskWithoutObsidian = () => {
    fs.renameSync(path.join(root, 'Private'), path.join(root, 'PrivateMoved'));
  };
  const moveNoteToPrivateWithoutObsidian = (rel: string) => {
    const base = path.basename(rel);
    fs.renameSync(path.join(root, rel), path.join(root, 'Private', base));
  };
  const ctx = (afterOpen?: () => void) => ({
    excluded: (p: string) => p.toLowerCase().startsWith('private/'),
    ownerNames: ['Sam'],
    standing: (p: string) => notes.standing(p),
    openForUser: async (p: string) => { const o = await notes.openForUser(p); afterOpen?.(); return o; },
    stillForUser: (p: string, print: string) => notes.stillForUser(p, print),
    stillMissing: (p: string) => notes.ensureQuestionsCurrent() && !notes.checking() && notes.standing(p) === 'missing',
  });
  return { root, notes, finder, arrive, deleteNote, writeNote, movePrivateOnDiskWithoutObsidian, moveNoteToPrivateWithoutObsidian, ctx };
}

test('A1a [PROBE]: real connector — deleted source + late sync question: keepAfterSourceRemoved() vs usable()/stillUsable()', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realConnectorPair({ 'Away/One.md': 'A kayak tour after rain.' });
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  assert.notEqual(typeof card, 'string');
  const r = await b.approve(card.draft.id, it.ctx());
  assert.equal(r.ok, true);
  const memId = r.memory.id;

  // ACTUALLY delete the source note (unlike late-questions-memory.test.ts:104)
  it.deleteNote('Away/One.md');
  assert.equal(it.notes.standing('Away/One.md'), 'missing');

  // Late blocked-folder question arrives from another computer by sync
  it.arrive();

  // Now try to keep the deleted-source memory while a late question is pending!
  const keepRes = await b.keepAfterSourceRemoved(memId, it.ctx());
  const usableAfter = await b.usable(it.ctx());
  const stillAfter = b.stillUsable(usableAfter.memories, it.ctx(), usableAfter.prints);

  console.log('[A1a]', { keepRes, needsRestart: it.notes.needsRestart(), standingNow: it.notes.standing('Away/One.md'), usableLen: usableAfter.memories.length, stillLen: stillAfter.memories.length });
  // Expect fail-closed: keepAfterSourceRemoved must refuse ('excluded'), usable and stillUsable must return 0
  assert.equal(keepRes, 'excluded', 'HOLE A1a: keepAfterSourceRemoved returned kept despite late sync question!');
  assert.equal(usableAfter.memories.length, 0, 'HOLE A1a: usable() returned memory despite late sync question!');
  assert.equal(stillAfter.memories.length, 0, 'HOLE A1a: stillUsable() returned memory despite late sync question!');
});

test('A1b [PROBE]: real connector — already keptWithoutSource, THEN late sync question arrives: usable() & stillUsable()', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realConnectorPair({ 'Away/One.md': 'A kayak tour after rain.' });
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  const r = await b.approve(card.draft.id, it.ctx());
  assert.equal(r.ok, true);
  it.deleteNote('Away/One.md');
  assert.equal(await b.keepAfterSourceRemoved(r.memory.id, it.ctx()), 'kept');
  const before = await b.usable(it.ctx());
  assert.equal(before.memories.length, 1);

  // Late blocked-folder question arrives right before send!
  it.arrive();
  const still = b.stillUsable(before.memories, it.ctx(), before.prints);
  const after = await b.usable(it.ctx());
  console.log('[A1b]', { stillLen: still.memories.length, afterLen: after.memories.length, needsRestart: it.notes.needsRestart() });
  assert.equal(still.memories.length, 0, 'HOLE A1b: stillUsable() leaked keptWithoutSource memory after late sync question!');
  assert.equal(after.memories.length, 0, 'HOLE A1b: usable() leaked keptWithoutSource memory after late sync question!');
});

test('A1c [PROBE]: real connector — deleted source + external program renames Private/ on disk without Obsidian knowing', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realConnectorPair({ 'Away/One.md': 'A kayak tour after rain.' });
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  const r = await b.approve(card.draft.id, it.ctx());
  assert.equal(r.ok, true);
  it.deleteNote('Away/One.md');

  // Another program renames Private/ on disk; Obsidian has not noticed yet
  it.movePrivateOnDiskWithoutObsidian();
  const keepRes = await b.keepAfterSourceRemoved(r.memory.id, it.ctx());
  console.log('[A1c]', { keepRes, safe: it.finder.safe() });
  assert.equal(keepRes, 'excluded', 'HOLE A1c: keepAfterSourceRemoved succeeded while excluded folder was moved on disk!');
});

test('A2a [PROBE]: real connector — correction approve() skips standing/openForUser/stillForUser on late sync question', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realConnectorPair({ 'Away/One.md': 'A kayak tour after rain.' });
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  const r = await b.approve(card.draft.id, it.ctx());
  assert.equal(r.ok, true);

  const corr = b.correct(r.memory.id, 'Corrected kayak wording.', it.ctx());
  assert.ok(corr);
  // Late sync question arrives before approving the correction
  it.arrive();
  const cr = await b.approve(corr.id, it.ctx());
  console.log('[A2a]', { cr, vaultText: m.files.get(r.memory.path)?.trim() });
  assert.equal(cr.ok, false, 'HOLE A2a: correction approve() wrote to vault & records despite late sync question!');
});

test('A2b [PROBE]: real connector — correction approve() skips openForUser/stillForUser when source opts out (crosscheck-context: false)', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realConnectorPair({ 'Away/One.md': 'A kayak tour after rain.' });
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  const r = await b.approve(card.draft.id, it.ctx());
  assert.equal(r.ok, true);

  // Source note opts out via frontmatter
  it.writeNote('Away/One.md', '---\ncrosscheck-context: false\n---\nA kayak tour after rain.');
  const corr = b.correct(r.memory.id, 'Corrected wording from opted-out source.', it.ctx());
  assert.ok(corr);
  const cr = await b.approve(corr.id, it.ctx());
  console.log('[A2b]', { cr });
  assert.equal(cr.ok, false, 'HOLE A2b: correction approve() succeeded despite source having crosscheck-context: false!');
});

test('A2c [PROBE]: real connector — correction approve() skips stillForUser when source moved into Private/ on disk without Obsidian knowing', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realConnectorPair({ 'Away/One.md': 'A kayak tour after rain.' });
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  const r = await b.approve(card.draft.id, it.ctx());
  assert.equal(r.ok, true);

  it.moveNoteToPrivateWithoutObsidian('Away/One.md');
  const corr = b.correct(r.memory.id, 'Corrected wording while source is now in Private/.', it.ctx());
  assert.ok(corr);
  const cr = await b.approve(corr.id, it.ctx());
  console.log('[A2c]', { cr });
  assert.equal(cr.ok, false, 'HOLE A2c: correction approve() succeeded while source was moved into Private/ on disk!');
});

test('A3a [PROBE]: real connector — passwordLines bypassed by duplicate substring on earlier non-flagged line (indexOf bug)', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  // Line 1 is innocent and mentions "sommerhaus"; Line 2 is flagged by warnings() as possible password line
  const noteText = 'We visited sommerhaus in July.\nThe password for the shop is only sommerhaus\nOwns a kayak.';
  const it = await realConnectorPair({ 'Away/Cabin.md': noteText });
  const opened = await it.notes.openForUser('Away/Cabin.md');
  assert.ok(opened, 'note should open');
  assert.ok(opened.passwordLines && opened.passwordLines.length > 0, `expected passwordLines to be flagged, got ${JSON.stringify(opened)}`);
  console.log('[A3a] opened.passwordLines =', opened.passwordLines, 'personal =', opened.personal);

  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'sommerhaus', path: 'Away/Cabin.md', origin: 'marc' });
  console.log('[A3a] rememberSelection result type:', typeof card);
  if (typeof card !== 'string') {
    const res = await card.approve();
    console.log('[A3a] card.approve():', res);
  }
  assert.equal(typeof card, 'string', 'HOLE A3a: mayRemember allowed selecting a password value that also appeared on an earlier line!');
});

test('A3b [PROBE]: real connector — source note later gains passwordPlace (frontmatter password key) or passwordLines on the anchored text', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realConnectorPair({ 'Away/Cabin.md': 'Our cabin is called sommerhaus.' });
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'sommerhaus', path: 'Away/Cabin.md', origin: 'marc' });
  assert.notEqual(typeof card, 'string');
  assert.equal((await card.approve()).problem, '');

  // Source note is later edited so the anchored word is now a password line AND frontmatter flags passwordPlace
  it.writeNote('Away/Cabin.md', '---\npasswords: home\n---\nThe password for the shop is only sommerhaus');
  const opened = await it.notes.openForUser('Away/Cabin.md');
  console.log('[A3b] opened after edit:', { passwordPlace: opened?.passwordPlace, passwordLines: opened?.passwordLines, personal: opened?.personal });
  const u = await b.usable(it.ctx());
  console.log('[A3b] usable after passwordPlace edit:', { memLen: u.memories.length, needs: u.needsApproval });
  assert.equal(u.memories.length, 0, 'HOLE A3b: usable() still serves memory after source became passwordPlace + passwordLines!');
});

test('A4a [PROBE]: steady.ts Writes — single timeout microtask race leaves timed-out failed approval on disk', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const resolvers: (() => void)[] = [];
  let privCalls = 0;
  const vault = {
    read: async (p: string) => files.get(p) ?? null,
    write: async (p: string, t: string) => { files.set(p, t); },
    trash: async (p: string) => { files.delete(p); },
    list: async (f: string) => [...files.keys()].filter(k => k.startsWith(f + '/')),
  };
  const io = {
    read: async (n: string) => priv.get(n) ?? null,
    write: (n: string, t: string) => {
      privCalls++;
      // Call 1 = key write (immediate), Call 2 = gen 1 (NEW_RECORDS, hangs past timeout), Call 3 = gen 2 (undo OLD_RECORDS, resolves immediately in same tick as gen 1 lands right after!)
      if (privCalls === 2) {
        return new Promise<void>(ok => resolvers.push(() => { priv.set(n, t); ok(); }));
      }
      if (privCalls === 3) {
        // Undo write writes OLD_RECORDS and resolves; in the SAME turn, stale gen 1 lands right after (before limit().then() sets l.done = true!)
        return new Promise<void>(ok => {
          priv.set(n, t);
          ok();
          // Stale gen 1 lands immediately after gen 2's OS write completed
          resolvers.shift()!();
        });
      }
      priv.set(n, t);
      return Promise.resolve();
    },
  };
  const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => undefined, stillForUser: () => undefined, stillMissing: () => false };
  const b = await MemoryBook.open({ vault, priv: io, vaultPath: '/v', chatFolder: 'Crosscheck', fileLimitMs: 25 });
  const d = b.draft('Failed approval fact.', { kind: 'typed', path: '', origin: 'marc' }, ctx);
  await assert.rejects(b.approve(d.id, ctx));
  await new Promise(r => setTimeout(r, 60));

  // Restart and check what is on disk!
  const b2 = await MemoryBook.open({ vault, priv: io, vaultPath: '/v', chatFolder: 'Crosscheck', fileLimitMs: 25 });
  const u2 = await b2.usable(ctx);
  console.log('[A4a] after restart:', { memCount: u2.memories.length, diskRecs: priv.get('memory-records.json') });
  assert.equal(u2.memories.length, 0, 'HOLE A4a: timed-out failed approval survived on disk after microtask race with undo write!');
});

test('A4b [PROBE]: steady.ts Writes — double timeout leaves timed-out failed approval on disk', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const resolvers: (() => void)[] = [];
  let privCalls = 0;
  const vault = {
    read: async (p: string) => files.get(p) ?? null,
    write: async (p: string, t: string) => { files.set(p, t); },
    trash: async (p: string) => { files.delete(p); },
    list: async (f: string) => [...files.keys()].filter(k => k.startsWith(f + '/')),
  };
  const io = {
    read: async (n: string) => priv.get(n) ?? null,
    write: (n: string, t: string) => {
      privCalls++;
      if (privCalls === 2 || privCalls === 3) {
        return new Promise<void>(ok => resolvers.push(() => { priv.set(n, t); ok(); }));
      }
      priv.set(n, t);
      return Promise.resolve();
    },
  };
  const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => undefined, stillForUser: () => undefined, stillMissing: () => false };
  const b = await MemoryBook.open({ vault, priv: io, vaultPath: '/v', chatFolder: 'Crosscheck', fileLimitMs: 25 });
  const d = b.draft('Failed approval double timeout.', { kind: 'typed', path: '', origin: 'marc' }, ctx);
  await assert.rejects(b.approve(d.id, ctx));
  // Both gen 1 (NEW) and gen 2 (OLD undo) timed out; now gen 2 lands first, then gen 1 lands second!
  // Changed by the in-flight and commit-marker rules: only the first write (marked pending) is sent; no undo write races it.
  assert.equal(resolvers.length, 1);
  resolvers[0]!(); // the pending write lands late
  await new Promise(r => setTimeout(r, 60));

  const b2 = await MemoryBook.open({ vault, priv: io, vaultPath: '/v', chatFolder: 'Crosscheck', fileLimitMs: 25 });
  const u2 = await b2.usable(ctx);
  console.log('[A4b] after restart:', { memCount: u2.memories.length });
  assert.equal(u2.memories.length, 0, 'HOLE A4b: timed-out failed approval survived on disk when undo write also timed out!');
});

test('A5 [PROBE]: anchorText breaks Reading-View multiline selection across heading/list bullets', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const m = memIO();
  const note = '## Coffee\n- Dark roast\n- Oat milk\n';
  m.files.set('Life/Coffee.md', note);
  const ctx = {
    excluded: () => false, ownerNames: ['Sam'],
    standing: (p: string) => m.files.has(p) ? 'yes' : 'missing',
    openForUser: (p: string) => m.files.has(p) ? { text: m.files.get(p)!, print: m.files.get(p)! } : undefined,
    stillForUser: (p: string, pr: string) => m.files.get(p) === pr ? undefined : 'changed',
    stillMissing: (p: string) => !m.files.has(p),
  };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  // Reading-view selection omits "## " and "- "
  const card = await rememberSelection(b, ctx, { selection: 'Coffee\nDark roast\nOat milk', path: 'Life/Coffee.md', origin: 'marc' });
  assert.notEqual(typeof card, 'string', 'rememberSelection should accept reading-view multiline selection');
  const ar = await card.approve();
  assert.equal(ar.problem, '', 'approve should succeed');

  // Immediately call usable() with ZERO edits to Life/Coffee.md!
  const u = await b.usable(ctx);
  console.log('[A5]', { memLen: u.memories.length, needs: u.needsApproval });
  assert.equal(u.memories.length, 1, 'HOLE A5: freshly approved reading-view multiline memory immediately broke as source-changed!');
});

test('A6 [PROBE]: book.draft(text, source, ctx) without 4th arg approves with anchor=undefined (no source-change detection)', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const m = memIO();
  m.files.set('Work/Plan.md', 'Marc prefers morning meetings.');
  const ctx = {
    excluded: () => false, ownerNames: ['Marc'],
    standing: (p: string) => m.files.has(p) ? 'yes' : 'missing',
    openForUser: (p: string) => m.files.has(p) ? { text: m.files.get(p)!, print: m.files.get(p)! } : undefined,
    stillForUser: (p: string, pr: string) => m.files.get(p) === pr ? undefined : 'changed',
    stillMissing: (p: string) => !m.files.has(p),
  };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d = b.draft('Marc prefers morning meetings.', { kind: 'note', path: 'Work/Plan.md', origin: 'marc' }, ctx);
  const a = await b.approve(d.id, ctx);
  assert.equal(a.ok, true);
  console.log('[A6] saved anchor:', a.memory.record.anchor);
  // Retract source note!
  m.files.set('Work/Plan.md', 'Actually Marc hates morning meetings.');
  const u = await b.usable(ctx);
  console.log('[A6] usable after source retraction:', { memLen: u.memories.length, needs: u.needsApproval });
  assert.equal(u.memories.length, 0, 'HOLE A6: memory approved via book.draft() without 4th arg had no anchor and stayed usable after retraction!');
});

test('A7 [PROBE]: stillUsable() returns forgotten or paused memories if forget()/sourceRemoved() happened after usable()', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const m = memIO();
  m.files.set('Work/Plan.md', 'Marc prefers morning meetings.');
  const ctx = {
    excluded: () => false, ownerNames: ['Marc'],
    standing: (p: string) => m.files.has(p) ? 'yes' : 'missing',
    openForUser: (p: string) => m.files.has(p) ? { text: m.files.get(p)!, print: m.files.get(p)! } : undefined,
    stillForUser: (p: string, pr: string) => m.files.get(p) === pr ? undefined : 'changed',
    stillMissing: (p: string) => !m.files.has(p),
  };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, ctx, { selection: 'Marc prefers morning meetings.', path: 'Work/Plan.md', origin: 'marc' });
  await card.approve();
  const ready = await b.usable(ctx);
  assert.equal(ready.memories.length, 1);

  // User forgets the memory before Send runs stillUsable!
  await b.forget(ready.memories[0]!.id, 'system');
  const still = b.stillUsable(ready.memories, ctx, ready.prints);
  console.log('[A7] stillUsable after forget():', { stillLen: still.memories.length });
  assert.equal(still.memories.length, 0, 'HOLE A7: stillUsable() handed out a memory that was already forgotten!');
});

test('A8 [PROBE]: keepAfterSourceChanged() strips anchor even during a late sync question or excluded source', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const it = await realConnectorPair({ 'Away/One.md': 'A kayak tour after rain.' });
  const m = memIO();
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, it.ctx(), { selection: 'kayak tour after rain', path: 'Away/One.md', origin: 'marc' });
  const r = await b.approve(card.draft.id, it.ctx());
  assert.equal(r.ok, true);
  it.writeNote('Away/One.md', 'Totally different note text now.');
  const u = await b.usable(it.ctx());
  assert.deepEqual(u.needsApproval.map((n: { why: string }) => n.why), ['source-changed']);

  // Late sync question arrives
  it.arrive();
  // Note: keepAfterSourceChanged doesn't even accept ctx!
  const kept = await b.keepAfterSourceChanged(r.memory.id, it.ctx());
  const rec = b.records.file.memories.find((x: { id: string }) => x.id === r.memory.id);
  console.log('[A8]', { kept, anchorAfter: rec?.anchor });
  assert.equal(rec?.anchor !== undefined, true, 'HOLE A8: keepAfterSourceChanged() stripped anchor with no ctx/standing/stillForUser check!');
});

test('A9 [PROBE]: reapprove() on a memory note stripped of crosscheck-context: false claims Approved yet stays broken', async () => {
  const { MemoryBook, writeMemory, reapprovalList } = await load('src/memory/index.ts');
  const m = memIO();
  const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => undefined, stillForUser: () => undefined, stillMissing: () => false };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const c = writeMemory(b, ctx); c.setText('Runs on weekends.'); await c.approve();
  const mem = (await b.usable(ctx)).memories[0]!;
  // External plugin strips crosscheck-context: false
  m.files.set(mem.path, m.files.get(mem.path)!.replace('crosscheck-context: false\n', ''));
  const rows = await reapprovalList(b, ctx);
  assert.equal(rows.length, 1);
  assert.ok(rows[0]!.approve, 'reapprovalList offers Approve button');
  const err = await rows[0]!.approve!();
  const after = await b.usable(ctx);
  console.log('[A9]', { approveErr: err, usableAfter: after.memories.length, needsAfter: after.needsApproval });
  assert.equal(after.memories.length, 1, 'HOLE A9: reapprove() returned ok:true (Approved) without restoring opt-out frontmatter, so usable() still rejects it!');
});

test('A10 [PROBE]: async Context.standing (allowed by Context interface) breaks keepAfterSourceRemoved & stillUsable', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const m = memIO();
  m.files.set('Work/N.md', 'Fact from N.');
  const asyncCtx = {
    excluded: () => false, ownerNames: ['Sam'],
    standing: async (p: string) => m.files.has(p) ? 'yes' : 'missing',
    openForUser: async (p: string) => m.files.has(p) ? { text: m.files.get(p)!, print: m.files.get(p)! } : undefined,
    stillForUser: (p: string, pr: string) => m.files.get(p) === pr ? undefined : 'changed',
    stillMissing: (p: string) => !m.files.has(p),
  };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const card = await rememberSelection(b, asyncCtx, { selection: 'Fact from N.', path: 'Work/N.md', origin: 'marc' });
  const ar = await b.approve(card.draft.id, asyncCtx);
  assert.equal(ar.ok, true);
  m.files.delete('Work/N.md');
  const k = await b.keepAfterSourceRemoved(ar.memory.id, asyncCtx);
  console.log('[A10] keepAfterSourceRemoved with async standing:', k);
  assert.equal(k, 'kept', 'HOLE A10: async ctx.standing (valid per Context type) broke keepAfterSourceRemoved!');
});

test('A11 [BENCHMARK]: usable() HMAC-per-character anchor scan cost on a 50 KB note with 5 memories', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const m = memIO();
  const filler = 'Ordinary project notes about weekly meetings and quarterly goals.\n'.repeat(750); // ~50 KB
  const tail = '\nFact alpha one.\nFact beta two.\nFact gamma three.\nFact delta four.\nFact epsilon five.\n';
  m.files.set('Work/Big.md', filler + tail);
  const ctx = {
    excluded: () => false, ownerNames: ['Sam'],
    standing: (p: string) => m.files.has(p) ? 'yes' : 'missing',
    openForUser: (p: string) => m.files.has(p) ? { text: m.files.get(p)!, print: m.files.get(p)! } : undefined,
    stillForUser: (p: string, pr: string) => m.files.get(p) === pr ? undefined : 'changed',
    stillMissing: (p: string) => !m.files.has(p),
  };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  for (const s of ['Fact alpha one.', 'Fact beta two.', 'Fact gamma three.', 'Fact delta four.', 'Fact epsilon five.']) {
    const c = await rememberSelection(b, ctx, { selection: s, path: 'Work/Big.md', origin: 'marc' });
    await c.approve();
  }
  const t0 = performance.now();
  const u = await b.usable(ctx);
  const dt = performance.now() - t0;
  console.log(`[A11] 50 KB note, 5 memories at end: usable() took ${dt.toFixed(1)} ms (memories=${u.memories.length})`);
  assert.equal(u.memories.length, 5);
});
