/**
 * Adversarial verification of Shared Memory commit 3a1162c06f0d1128be757f1fa8b4b15ce3947420.
 * Made-up data only. Does not modify the reviewed repo.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO = process.env.MEMORY_REPO ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const load = (rel: string) => import(pathToFileURL(path.join(REPO, rel)).href);

const roots: string[] = [];
function tmpRoot(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

function makeMemoryEnv() {
  const notes = new Map<string, string>();
  const priv = new Map<string, string>();
  const vault = {
    read: async (p: string) => notes.get(p) ?? null,
    write: async (p: string, t: string) => { notes.set(p, t); },
    trash: async (p: string) => { notes.delete(p); },
    list: async (f: string) => [...notes.keys()].filter(k => k.startsWith(f + '/')),
  };
  const io = {
    read: async (n: string) => priv.get(n) ?? null,
    write: async (n: string, t: string) => { priv.set(n, t); },
  };
  return { notes, priv, vault, io };
}

async function makeRealConnectorEnv(initialFiles: Record<string, string>, excluded: string[] = ['Private']) {
  const [{ noteLists }, { NotesConnector }, { Finder, diskLook, diskReader }, { diskStamp, withRaw }, { memoryContext }] = await Promise.all([
    load('src/app/note-lists.ts'),
    load('src/context/connector.ts'),
    load('src/context/index.ts'),
    load('src/context/raw.ts'),
    load('src/memory/index.ts'),
  ]);
  const root = tmpRoot('mem-3a11-vault-');
  const listsDir = path.join(root, '.cfg');
  fs.mkdirSync(listsDir, { recursive: true });
  fs.mkdirSync(path.join(root, 'Private'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Private/Diary.md'), 'private diary');

  const noteSet = new Set<string>(['Private/Diary.md']);
  const folderSet = new Set<string>(['Private']);
  let ver = 0;

  const writeDisk = (rel: string, text: string) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, 'utf8');
    noteSet.add(rel);
    const parts = rel.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) folderSet.add(parts.slice(0, i).join('/'));
    ver++;
  };
  const deleteDisk = (rel: string) => {
    const full = path.join(root, rel);
    if (fs.existsSync(full)) fs.rmSync(full, { recursive: true, force: true });
    noteSet.delete(rel);
    ver++;
  };
  const renameDisk = (oldRel: string, newRel: string) => {
    const from = path.join(root, oldRel);
    const to = path.join(root, newRel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    ver++;
  };
  for (const [rel, text] of Object.entries(initialFiles)) writeDisk(rel, text);

  let curExcluded = [...excluded];
  let saved: unknown;
  const stor = {
    read: () => saved,
    write: (v: unknown) => { saved = v; },
    name: () => `note-questions-${(saved as { id: string }).id}.json`,
  };
  const lists = noteLists(stor, listsDir);
  lists.save({ open: [], missing: [] });

  const shelf = withRaw({
    notes: () => [...noteSet],
    folders: () => [...folderSet],
    links: () => ({}),
    gone: diskLook(root),
    read: diskReader(root),
    stamp: diskStamp(root),
    version: () => ver,
  });

  const finder = new Finder(shelf, { pause: async () => {}, save: (next: unknown) => lists.save(next) });
  const notes = new NotesConnector(finder, shelf, {
    bounds: () => ({ whole: true, folders: [], excluded: curExcluded, fixed: ['.cfg'], chats: false, ...lists.read(curExcluded) }),
    version: () => 0,
    about: () => ({}),
    allowed: () => true,
    always: () => [],
    unread: lists.unread,
    current: () => lists.current(),
  });
  notes.refresh();
  await finder.ready();

  const ctx = memoryContext(notes, finder, {
    excluded: (p: string) => curExcluded.some(e => p.toLowerCase().startsWith(e.toLowerCase() + '/')),
    ownerNames: ['Marc'],
  });

  return {
    root, listsDir, shelf, lists, finder, notes, ctx,
    writeDisk, deleteDisk, renameDisk,
    changed: (p: string) => notes.changed(p),
    setExcluded: (next: string[]) => { curExcluded = [...next]; },
    stop: () => {},
  };
}

// ============================================================================
// SECTION 1: PASSWORD RULE ATTACKS
// ============================================================================

test('P1a [ATTACK]: anchorIn() bypassed when words lie PARTLY on a flagged password line and a wikilink [[words|...]] spans a flagged line', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const env = await makeRealConnectorEnv({
    'Notes/Link.md': 'alias password: draft note without trigger\n',
  });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    // First approve a clean note whose anchor is "alias project"
    env.writeDisk('Notes/Link.md', 'Our alias project starts Monday.\n');
    env.finder.changed('Notes/Link.md');
    const d = b.draft('Our alias project', { kind: 'note', path: 'Notes/Link.md', origin: 'marc' }, env.ctx, 'alias project');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    // Now edit the note so "alias project" appears ONLY spanning onto a flagged password line,
    // while a wikilink containing [[alias project|...]] spans that same flagged line!
    env.writeDisk('Notes/Link.md', [
      '[[alias project|alias',
      'project password: lavender-breeze-99',
      ']]',
    ].join('\n'));
    env.finder.changed('Notes/Link.md');

    const opened = await env.notes.openForUser('Notes/Link.md');
    console.log('[P1a] opened:', { text: opened?.text, passwordLines: opened?.passwordLines });
    assert.ok(opened?.passwordLines?.length, 'line 2 must be flagged by real connector');

    const u = await b.usable(env.ctx);
    console.log('[P1a] usable() with words partly on flagged line:', { memLen: u.memories.length, needs: u.needsApproval });
    // Changed by the build lead's rule 2: a note with any flagged password line pauses every memory from it as 'source-password', with no Keep.
    assert.equal(u.memories.length, 0, 'words partly on a flagged password line must NOT be usable');
    assert.equal(u.needsApproval[0]?.why, 'source-password');
  } finally { env.stop(); }
});

test('P1c [ATTACK]: anchorIn() bypassed when words lie PARTLY on a flagged password line and a wikilink [[alias project|...]] spans a flagged line', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const env = await makeRealConnectorEnv({
    'Notes/WikiLink.md': 'Our alias project starts Monday.\n',
  });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Our alias project', { kind: 'note', path: 'Notes/WikiLink.md', origin: 'marc' }, env.ctx, 'alias project');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    env.writeDisk('Notes/WikiLink.md', [
      '[[alias project',
      '|other]] password: unrelated-flag-42',
      'alias',
      'project password: secret-token-99',
    ].join('\n'));
    env.changed('Notes/WikiLink.md');

    const opened = await env.notes.openForUser('Notes/WikiLink.md');
    console.log('[P1c] opened.passwordLines:', opened?.passwordLines);
    assert.equal(opened?.passwordLines?.length, 2, 'both password lines flagged');

    const u = await b.usable(env.ctx);
    console.log('[P1c] usable() with wikilink split:', { memLen: u.memories.length, needs: u.needsApproval });
    assert.equal(u.memories.length, 0, 'words partly on a flagged password line must NOT be usable');
  } finally { env.stop(); }
});

test('P1b [ATTACK]: anchorIn() bypassed when words lie PARTLY on a flagged password line and a markdown link [x](url) spans a flagged line', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const env = await makeRealConnectorEnv({
    'Notes/MdLink.md': 'Our alias project starts Monday.\n',
  });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Our alias project', { kind: 'note', path: 'Notes/MdLink.md', origin: 'marc' }, env.ctx, 'alias project');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    env.writeDisk('Notes/MdLink.md', [
      '[other](https://example.com/alias project',
      'password: unrelated-flag-42',
      ')',
      'alias',
      'project password: secret-token-99',
    ].join('\n'));
    env.finder.changed('Notes/MdLink.md');

    const opened = await env.notes.openForUser('Notes/MdLink.md');
    console.log('[P1b] opened.passwordLines:', opened?.passwordLines);
    assert.equal(opened?.passwordLines?.length, 2, 'both password lines flagged');

    const u = await b.usable(env.ctx);
    console.log('[P1b] usable() with md-link split:', { memLen: u.memories.length, needs: u.needsApproval });
    assert.equal(u.memories.length, 0, 'words partly on a flagged password line must NOT be usable');
  } finally { env.stop(); }
});

test('P2a [ATTACK]: mayRemember() / approve() allows saving words that appear on a flagged password line with different case or Markdown formatting', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const env = await makeRealConnectorEnv({
    'Notes/Case.md': [
      'The code name is amber kettle.',
      'router password: Amber Kettle',
    ].join('\n'),
  });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });

    const opened = await env.notes.openForUser('Notes/Case.md');
    console.log('[P2a] opened.passwordLines:', opened?.passwordLines);
    assert.ok(opened?.passwordLines?.length, 'line 2 flagged');

    const card = await rememberSelection(b, env.ctx, { selection: 'amber kettle', path: 'Notes/Case.md', origin: 'marc' });
    console.log('[P2a] rememberSelection result type:', typeof card);
    if (typeof card !== 'string') {
      const app = await card.approve();
      console.log('[P2a] card.approve() result:', app, 'vault files:', [...m.notes.keys()]);
    }
    assert.equal(typeof card, 'string', 'rememberSelection must refuse words repeated on a password line with different case');
  } finally { env.stop(); }
});

test('P2b [ATTACK]: mayRemember() AND anchorIn() both bypassed by Unicode NFD vs NFC (and fullwidth) on flagged password line', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const nfc = 'caf\u00e9';       // café (NFC)
  const nfd = 'cafe\u0301';      // café (NFD)
  const env = await makeRealConnectorEnv({
    'Notes/Uni.md': [
      `Favorite spot is ${nfc}.`,
      `router password: ${nfd}`,
    ].join('\n'),
  });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });

    const opened = await env.notes.openForUser('Notes/Uni.md');
    console.log('[P2b] opened.passwordLines:', opened?.passwordLines);
    assert.ok(opened?.passwordLines?.length, 'NFD password line flagged');

    const card = await rememberSelection(b, env.ctx, { selection: nfc, path: 'Notes/Uni.md', origin: 'marc' });
    let approved = false;
    let usableLen = 0;
    if (typeof card !== 'string') {
      const res = await card.approve();
      approved = res.problem === '';
      const u = await b.usable(env.ctx);
      usableLen = u.memories.length;
    }
    console.log('[P2b] NFC vs NFD password line:', { cardType: typeof card, approved, usableLen });
    assert.equal(typeof card, 'string', 'NFC selection matching NFD password line must be refused');
    assert.equal(usableLen, 0, 'must never be usable');
  } finally { env.stop(); }
});

test('P2c [ATTACK]: anchorIn() bypassed by fullwidth characters on flagged password line', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const env = await makeRealConnectorEnv({
    'Notes/FW.md': 'Codename is amber.\n',
  });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Codename is amber', { kind: 'note', path: 'Notes/FW.md', origin: 'marc' }, env.ctx, 'amber');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    env.writeDisk('Notes/FW.md', 'Codename is amber.\nrouter password: \uff41\uff4d\uff42\uff45\uff52\n');
    env.finder.changed('Notes/FW.md');
    const opened = await env.notes.openForUser('Notes/FW.md');
    console.log('[P2c] opened.passwordLines:', opened?.passwordLines);
    const u = await b.usable(env.ctx);
    console.log('[P2c] fullwidth password line usable:', { memLen: u.memories.length, needs: u.needsApproval });
    assert.equal(u.memories.length, 0, 'fullwidth duplicate on password line must pause memory');
  } finally { env.stop(); }
});

test('P3 [POSITIVE/CHECK]: ordinary words partly on a flagged line (no link), repeats on flagged line, multi-line anchor, and Keep refusal', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const env = await makeRealConnectorEnv({
    'Notes/Ord.md': 'Line one alpha\nLine two beta\n',
  });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('alpha beta', { kind: 'note', path: 'Notes/Ord.md', origin: 'marc' }, env.ctx, 'alpha\nLine two beta');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    // Now make Line two a flagged password line (words partly on flagged line!)
    env.writeDisk('Notes/Ord.md', 'Line one alpha\nLine two beta password: xyz99\n');
    env.finder.changed('Notes/Ord.md');

    const u = await b.usable(env.ctx);
    assert.equal(u.memories.length, 0);
    // Changed by the build lead's rule 2: a note with any flagged password line pauses every memory from it as 'source-password', with no Keep.
    assert.equal(u.needsApproval[0]?.why, 'source-password');

    // Keep after source changed MUST refuse!
    const kept = await b.keepAfterSourceChanged(d.id, env.ctx);
    assert.equal(kept, false, 'keepAfterSourceChanged must refuse words partly on flagged line');
    console.log('[P3] ordinary partly-on-flagged + keep refused: PASS');
  } finally { env.stop(); }
});

test('P4 [ATTACK]: anchorOf() produces anchor=undefined for punctuation/markdown-only selection (e.g. **** or ![[x|]])', async () => {
  const { MemoryBook, rememberSelection } = await load('src/memory/index.ts');
  const env = await makeRealConnectorEnv({
    'Notes/EmptyAnchor.md': 'Header **** footer\n',
  });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    // Changed by the build lead's rule 3: a selection with no plain text is refused, so nothing is saved without an anchor.
    const card = await rememberSelection(b, env.ctx, { selection: '****', path: 'Notes/EmptyAnchor.md', origin: 'marc' });
    assert.equal(card, 'Select some words to remember first.');
    const d = b.draft('Fact edited by user', { kind: 'note', path: 'Notes/EmptyAnchor.md', origin: 'marc' }, env.ctx, '****');
    assert.deepEqual(await b.approve(d.id, env.ctx), { ok: false, why: 'empty-selection' });
    assert.equal(b.records.file.memories.length, 0);
  } finally { env.stop(); }
});

// ============================================================================
// SECTION 2: ASYNC SEARCH YIELDING — NOTE CHANGING MID-SEARCH & CONCURRENCY
// ============================================================================

test('Y1 [ATTACK]: note edited/deleted/excluded WHILE findAnchor yields in usable() — check BOTH return value AND stale unpause of paused memory', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const pad = 'Regular journal prose about weather and coffee. '.repeat(6_000); // ~288 KB
  const env = await makeRealConnectorEnv({
    'Notes/Yield.md': 'Target fact alpha.\n' + pad,
  });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Target fact alpha.', { kind: 'note', path: 'Notes/Yield.md', origin: 'marc' }, env.ctx, 'Target fact alpha.');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    // Move target fact to the VERY END so findAnchor must yield across many 8ms slices!
    env.writeDisk('Notes/Yield.md', pad + '\nTarget fact alpha.\n');
    env.finder.changed('Notes/Yield.md');

    // First verify normal non-paused case: note gains a password line WHILE findAnchor yields
    let modified = false;
    const origOpen = env.ctx.openForUser;
    const hookedCtx = {
      ...env.ctx,
      openForUser: async (p: string) => {
        const res = await origOpen(p);
        if (p === 'Notes/Yield.md' && !modified) {
          modified = true;
          // Schedule disk edit 15 ms into the async findAnchor scan!
          setTimeout(() => {
            env.writeDisk('Notes/Yield.md', pad + '\npassword: Target fact alpha.\n');
            env.finder.changed('Notes/Yield.md');
          }, 15);
        }
        return res;
      },
    };
    const u1 = await b.usable(hookedCtx);
    console.log('[Y1a] non-paused note edited to password mid-findAnchor:', { memLen: u1.memories.length, needs: u1.needsApproval });
    assert.equal(u1.memories.length, 0, 'edited note mid-findAnchor must NOT be returned');

    // NOW THE CRITICAL ATTACK (Y1b):
    // Memory was keptWithoutSource earlier, then source came back & was paused via sourceRemoved()
    // (or just paused=true). Source temporarily has valid text; usable() starts async findAnchor.
    // WHILE findAnchor yields, source is DELETED on disk!
    // Does usable() delete rec.paused and save it to disk BEFORE checking g.final()?
    env.writeDisk('Notes/Yield.md', pad + '\nTarget fact alpha.\n');
    env.finder.changed('Notes/Yield.md');
    // Reset in-memory seen hint by reopening from disk
    const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    // Simulate a memory that has keptWithoutSource=true AND paused=true (e.g. kept once, later sourceRemoved paused it)
    const rec = b2.records.file.memories[0]!;
    rec.keptWithoutSource = true;
    rec.paused = true;
    await b2.records.save();

    let deletedMidScan = false;
    const hookedCtx2 = {
      ...env.ctx,
      openForUser: async (p: string) => {
        const res = await origOpen(p);
        if (p === 'Notes/Yield.md' && !deletedMidScan) {
          deletedMidScan = true;
          setTimeout(() => {
            env.deleteDisk('Notes/Yield.md');
            env.finder.changed('Notes/Yield.md');
          }, 15);
        }
        return res;
      },
    };

    const u2 = await b2.usable(hookedCtx2);
    const savedRecs = JSON.parse(m.priv.get('memory-records.json')!);
    const pausedAfterU2 = savedRecs.memories[0]?.paused;
    const u3 = await b2.usable(env.ctx);
    console.log('[Y1b] paused+keptWithoutSource deleted mid-findAnchor:', {
      u2MemLen: u2.memories.length,
      pausedAfterU2,
      u3MemLen: u3.memories.length,
    });
    assert.equal(pausedAfterU2, true, 'stale async findAnchor whose final() failed must NOT clear & persist rec.paused=undefined');
    assert.equal(u3.memories.length, 0, 'next usable() must NOT serve the memory that was never validly unpaused');
  } finally { env.stop(); }
});

test('Y2 [ATTACK]: concurrent sourceRemoved() during async findAnchor in usable() is UNDONE by usable() and memory is returned as usable!', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const pad = 'Ordinary project notes about planning and milestones. '.repeat(6_000); // ~324 KB
  const env = await makeRealConnectorEnv({
    'Notes/PauseRace.md': 'Target fact beta.\n' + pad,
  });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Target fact beta.', { kind: 'note', path: 'Notes/PauseRace.md', origin: 'marc' }, env.ctx, 'Target fact beta.');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    env.writeDisk('Notes/PauseRace.md', pad + '\nTarget fact beta.\n');
    env.finder.changed('Notes/PauseRace.md');
    const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });

    const origOpen = env.ctx.openForUser;
    let pausedDuringScan = false;
    const hookedCtx = {
      ...env.ctx,
      openForUser: async (p: string) => {
        const res = await origOpen(p);
        if (p === 'Notes/PauseRace.md' && !pausedDuringScan) {
          pausedDuringScan = true;
        }
        return res;
      },
    };

    // Changed by the build lead's rule 1: every record operation runs in one queue, so an operation started during another runs after it, never inside it.
    // So usable() finishes first; the pause then lands, is not undone, and the sender's last step drops the memory.
    let removed: Promise<unknown> | undefined;
    const hooked2 = { ...hookedCtx, openForUser: async (p: string) => { const r = await hookedCtx.openForUser(p); if (!removed) removed = new Promise(ok => setTimeout(() => ok(b2.sourceRemoved('Notes/PauseRace.md')), 15)).then(x => x); return r; } };
    const ready = await b2.usable(hooked2);
    await removed; await new Promise(r => setTimeout(r, 30));
    const u = { memories: b2.stillUsable(ready.memories, env.ctx, ready.prints).memories };
    const savedRecs = JSON.parse(m.priv.get('memory-records.json')!);
    console.log('[Y2] concurrent sourceRemoved() during usable():', {
      memLen: u.memories.length,
      pausedOnDisk: savedRecs.memories[0]?.paused,
    });
    assert.equal(savedRecs.memories[0]?.paused, true, 'usable() must NOT undo a concurrent sourceRemoved() pause');
    assert.equal(u.memories.length, 0, 'paused memory must NOT be returned as usable');
  } finally { env.stop(); }
});

test('Y3 [ATTACK]: concurrent forget() during correction approve() RESURRECTS the forgotten memory to disk and usable()!', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const pad = 'Ordinary project notes about planning and milestones. '.repeat(6_000);
  const env = await makeRealConnectorEnv({
    'Notes/CorrRace.md': 'Original fact gamma.\n' + pad,
  });
  try {
    const m = makeMemoryEnv();
    // Make vault.read yield slightly so forget() can land cleanly between gate()/read and write,
    // OR have forget() run while findAnchor yields + slow trash.
    let readHook: (() => Promise<void>) | null = null;
    const vault = {
      ...m.vault,
      read: async (p: string) => {
        const v = await m.vault.read(p);
        if (readHook && p.includes('Memory ')) {
          const h = readHook; readHook = null;
          await h();
        }
        return v;
      },
    };
    const b = await MemoryBook.open({ vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Original fact gamma.', { kind: 'note', path: 'Notes/CorrRace.md', origin: 'marc' }, env.ctx, 'Original fact gamma.');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    const corr = b.correct(d.id, 'Corrected fact gamma.', env.ctx)!;
    assert.ok(corr);

    // While approve(corr.id) is awaiting vault.read (after findAnchor), user clicks Forget!
    let forgetRes: unknown = null;
    // Changed by the build lead's rule 1: every record operation runs in one queue, so an operation started during another runs after it, never inside it.
    // So a Forget pressed during the correction runs after it: the correction is saved, then forgotten, and nothing comes back.
    let forgetP: Promise<unknown> | undefined;
    readHook = async () => { forgetP = b.forget(d.id, 'local'); };

    const appRes = await b.approve(corr.id, env.ctx);
    forgetRes = await forgetP;
    const u = await b.usable(env.ctx);
    console.log('[Y3] concurrent forget() during correction approve():', {
      forgetCompleted: !!forgetRes,
      appRes,
      recordsCount: b.records.file.memories.length,
      vaultFiles: [...m.notes.keys()],
      usableAfterForget: u.memories.length,
    });
    assert.ok(forgetP, 'the Forget press happened during the correction');
    assert.equal(b.records.file.memories.length, 0, 'forgotten after the correction');
    assert.equal(u.memories.length, 0, 'forgotten memory must NEVER be resurrected and returned by usable()');
  } finally { env.stop(); }
});

test('Y4 [ATTACK]: concurrent forget() during keepAfterSourceChanged() / keepAfterSourceRemoved() yields returns success on forgotten memory', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const pad = 'Ordinary project notes about planning and milestones. '.repeat(6_000);
  const env = await makeRealConnectorEnv({
    'Notes/KeepRace.md': 'Original fact delta.\n' + pad,
  });
  try {
    const m = makeMemoryEnv();
    // Holds Keep's confirming save (the first one with nothing left pending), so Forget lands there every time.
    let armed = false, held = false, reached = () => {}, release = () => {};
    const atCommit = new Promise<void>(r => { reached = r; }), released = new Promise<void>(r => { release = r; });
    const io = { ...m.io, write: async (n: string, t: string) => {
      if (armed && n === 'memory-records.json' && !(JSON.parse(t).memories as { pending?: boolean }[]).some(x => x.pending)) {
        armed = false; held = true; reached(); await released;
      }
      await m.io.write(n, t);
    } };
    const b = await MemoryBook.open({ vault: m.vault, priv: io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Original fact delta.', { kind: 'note', path: 'Notes/KeepRace.md', origin: 'marc' }, env.ctx, 'Original fact delta.');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    // Edit source so the anchored words are gone
    env.writeDisk('Notes/KeepRace.md', pad + '\nChanged words.\n');
    env.finder.changed('Notes/KeepRace.md');

    armed = true;
    const keepPromise = b.keepAfterSourceChanged(d.id, env.ctx);
    await Promise.race([atCommit, keepPromise]);
    assert.ok(held, 'Keep is at its confirming save');
    const forgetting = b.forget(d.id, 'local');
    release();
    const forgot = await forgetting;
    const kept = await keepPromise;
    console.log('[Y4] concurrent forget() during keepAfterSourceChanged():', { forgot: !!forgot, kept, mems: b.records.file.memories.length });
    // Changed by the build lead's rule 1: every record operation runs in one queue, so an operation started during another runs after it, never inside it.
    // So Keep finishes first and Forget then removes it: it is gone and never used.
    assert.equal(kept, true);
    assert.ok(forgot);
    assert.equal(b.records.file.memories.length, 0);
    assert.equal((await b.usable(env.ctx)).memories.length, 0);
  } finally { env.stop(); }
});

test('Y5 [ATTACK]: concurrent saveOrUndo rollback on failed approve() CLOBBERS concurrent sourceRemoved() / forget() and resurrects/unpauses another memory!', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const env = await makeRealConnectorEnv({
    'Notes/One.md': 'Fact one.\n',
    'Notes/Two.md': 'Fact two.\n',
  });
  try {
    const m = makeMemoryEnv();
    let failNextSave = false;
    let releaseHung: (() => void) | null = null;
    const io = {
      read: m.io.read,
      write: async (n: string, t: string) => {
        if (n === 'memory-records.json' && failNextSave) {
          failNextSave = false;
          // Hang until timeout (60ms fileLimitMs)
          await new Promise<void>(r => { releaseHung = r; setTimeout(r, 150); });
          return;
        }
        return m.io.write(n, t);
      },
    };
    const b = await MemoryBook.open({ vault: m.vault, priv: io, vaultPath: env.root, chatFolder: 'Crosscheck', fileLimitMs: 60 });
    const d1 = b.draft('Fact one.', { kind: 'note', path: 'Notes/One.md', origin: 'marc' }, env.ctx, 'Fact one.');
    assert.equal((await b.approve(d1.id, env.ctx)).ok, true);

    const d2 = b.draft('Fact two.', { kind: 'note', path: 'Notes/Two.md', origin: 'marc' }, env.ctx, 'Fact two.');
    failNextSave = true;
    const app2 = b.approve(d2.id, env.ctx).catch((e: unknown) => ({ err: String(e) }));

    // While d2's save is hanging (before its 60ms timeout), user calls sourceRemoved('Notes/One.md') (or forget(d1.id))!
    await new Promise(r => setTimeout(r, 15));
    await b.sourceRemoved('Notes/One.md');
    const pausedRightAfter = b.records.file.memories.find((r: { id: string }) => r.id === d1.id)?.paused;

    // Now wait for d2's approve() timeout & saveOrUndo rollback!
    const r2 = await app2;
    await new Promise(r => setTimeout(r, 180));
    const pausedAfterRollback = b.records.file.memories.find((r: { id: string }) => r.id === d1.id)?.paused;
    // Changed by the in-flight rule: the pause can't be saved while d2's write is still in flight, so it stays paused here and is saved on the next check.
    // The source really is gone by then (otherwise the next check rightly unpauses it).
    env.deleteDisk('Notes/One.md');
    await b.usable(env.ctx);
    const diskRecs = JSON.parse(m.priv.get('memory-records.json')!);
    const diskPaused = diskRecs.memories.find((r: { id: string }) => r.id === d1.id)?.paused;
    console.log('[Y5] saveOrUndo rollback clobbers concurrent sourceRemoved:', {
      r2, pausedRightAfter, pausedAfterRollback, diskPaused,
    });
    assert.equal(pausedAfterRollback, true, 'failed approve(d2) rollback must NOT wipe out concurrent sourceRemoved(d1)');
    assert.equal(diskPaused, true, 'disk records must still have d1 paused');
  } finally { env.stop(); }
});

test('Y6 [ATTACK]: concurrent approve(M2) while usable() is yielding in M1 findAnchor makes usable() falsely report M2 as no-record!', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const pad = 'Ordinary project notes about planning and milestones. '.repeat(6_000);
  const env = await makeRealConnectorEnv({
    'Notes/Big.md': 'Fact big.\n' + pad,
    'Notes/New.md': 'Fact new.\n',
  });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d1 = b.draft('Fact big.', { kind: 'note', path: 'Notes/Big.md', origin: 'marc' }, env.ctx, 'Fact big.');
    assert.equal((await b.approve(d1.id, env.ctx)).ok, true);

    env.writeDisk('Notes/Big.md', pad + '\nFact big.\n');
    env.finder.changed('Notes/Big.md');
    const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });

    const usablePromise = b2.usable(env.ctx);
    await new Promise(r => setTimeout(r, 20));
    const d2 = b2.draft('Fact new.', { kind: 'note', path: 'Notes/New.md', origin: 'marc' }, env.ctx, 'Fact new.');
    assert.equal((await b2.approve(d2.id, env.ctx)).ok, true);

    const u = await usablePromise;
    const falseNoRecord = u.needsApproval.filter((n: { why: string; path: string }) => n.why === 'no-record' && n.path.includes(d2.id));
    console.log('[Y6] concurrent approve(d2) during usable():', { falseNoRecord });
    assert.equal(falseNoRecord.length, 0, 'legitimately approved d2 must NOT be reported as no-record');
  } finally { env.stop(); }
});

// ============================================================================
// SECTION 3: WINDOW BLOCK TIMES, LARGE NOTES, MANY MEMORIES, HOSTILE MARKDOWN
// ============================================================================

test('W1 [BENCHMARK/ATTACK]: plain()/anchorText() ReDoS on unclosed [[ or [a]( in a 40 KB note blocks window synchronously!', async () => {
  const { anchorText } = await load('src/memory/lifecycle.ts');
  for (const n of [5_000, 15_000, 30_000]) {
    const s1 = '[['.repeat(n);
    const t0 = performance.now();
    anchorText(s1);
    const ms1 = performance.now() - t0;

    const s2 = '[a]('.repeat(n);
    const t1 = performance.now();
    anchorText(s2);
    const ms2 = performance.now() - t1;

    console.log(`[W1] n=${n} (${(s1.length / 1024).toFixed(0)} KB): [[ took ${ms1.toFixed(1)} ms, [a]( took ${ms2.toFixed(1)} ms`);
  }
  const t0 = performance.now();
  anchorText('[['.repeat(20_000)); // 40 KB note
  const ms = performance.now() - t0;
  assert.ok(ms < 250, `anchorText() on 40 KB of [[ blocked synchronously for ${ms.toFixed(1)} ms!`);
});

test('W2 [BENCHMARK]: window block times and total usable() time on large notes (500 KB, 2 MB) and many memories (10-20 memories)', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const m = makeMemoryEnv();

  // Measure where longest block comes from on 2 MB note!
  const big2MB = 'Ordinary project notes about weekly meetings. '.repeat(45_000) + 'Fact alpha one.';
  const { anchorText } = await load('src/memory/lifecycle.ts');
  const tA0 = performance.now();
  anchorText(big2MB);
  const tAnchorText = performance.now() - tA0;
  console.log(`[W2] anchorText(2 MB) synchronous block: ${tAnchorText.toFixed(1)} ms`);

  // Case 1: 500 KB note, 10 memories, 10 KB prepended (all 10 shifted by 10 KB)
  let text = 'Ordinary notes about daily work and schedules. '.repeat(10_500); // ~493 KB
  const facts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const f = `Fact number ${i} about project zeta.`;
    facts.push(f);
    text += '\n' + f;
  }
  const ctx = {
    excluded: () => false, ownerNames: ['Marc'],
    standing: () => 'yes',
    openForUser: async () => ({ text, print: 'p1' }),
    stillForUser: () => undefined,
    stillMissing: () => false,
  };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  for (const f of facts) {
    const d = b.draft(f, { kind: 'note', path: 'Work/Log.md', origin: 'marc' }, ctx, f);
    assert.equal((await b.approve(d.id, ctx)).ok, true);
  }

  // Unchanged (warm)
  let t0 = performance.now();
  let u = await b.usable(ctx);
  console.log(`[W2] 500 KB, 10 memories (unchanged): ${(performance.now() - t0).toFixed(1)} ms, found=${u.memories.length}`);

  // 10 KB prepended at top (all 10 shifted by 10 KB)
  text = 'Prepended daily log entry for the new week. '.repeat(230) + text;
  let worst = 0, tick = performance.now();
  let timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - tick); tick = now; }, 10);
  t0 = performance.now();
  u = await b.usable(ctx);
  clearInterval(timer);
  console.log(`[W2] 500 KB, 10 memories (10 KB prepended): ${(performance.now() - t0).toFixed(1)} ms, longest block=${worst.toFixed(1)} ms, found=${u.memories.length}`);

  // 3 of the 10 memories edited/deleted in the 500 KB note -> 3 full 500 KB scans on EVERY usable()!
  for (let i = 0; i < 3; i++) text = text.replace(facts[i]!, `Rewritten item ${i}.`);
  worst = 0; tick = performance.now();
  timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - tick); tick = now; }, 10);
  t0 = performance.now();
  u = await b.usable(ctx);
  clearInterval(timer);
  console.log(`[W2] 500 KB, 10 memories (3 edited -> full scan): ${(performance.now() - t0).toFixed(1)} ms, longest block=${worst.toFixed(1)} ms, found=${u.memories.length}, needs=${u.needsApproval.length}`);
});

test('Y7 [ATTACK]: concurrent exclusion change while findAnchor yields in usable() unpauses paused memory on disk, and check reapprove() under exclusion change', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const pad = 'Ordinary project notes about planning and milestones. '.repeat(6_000); // ~324 KB
  const env = await makeRealConnectorEnv({
    'Work/ExclRace.md': 'Target fact epsilon.\n' + pad,
  });
  try {
    const m = makeMemoryEnv();
    const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d = b.draft('Target fact epsilon.', { kind: 'note', path: 'Work/ExclRace.md', origin: 'marc' }, env.ctx, 'Target fact epsilon.');
    assert.equal((await b.approve(d.id, env.ctx)).ok, true);

    env.writeDisk('Work/ExclRace.md', pad + '\nTarget fact epsilon.\n');
    env.changed('Work/ExclRace.md');
    const b2 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    b2.records.file.memories[0]!.paused = true;
    await b2.records.save();

    const origOpen = env.ctx.openForUser;
    let excludedMidScan = false;
    const hookedCtx = {
      ...env.ctx,
      openForUser: async (p: string) => {
        const res = await origOpen(p);
        if (p === 'Work/ExclRace.md' && !excludedMidScan) {
          excludedMidScan = true;
          setTimeout(() => { env.setExcluded(['Private', 'Work']); }, 15);
        }
        return res;
      },
    };
    const u = await b2.usable(hookedCtx);
    const saved = JSON.parse(m.priv.get('memory-records.json')!);
    console.log('[Y7a] paused memory excluded mid-findAnchor in usable():', {
      memLen: u.memories.length,
      needs: u.needsApproval,
      pausedOnDisk: saved.memories[0]?.paused,
    });

    // Also test reapprove() when folder is excluded mid-findAnchor
    env.setExcluded(['Private']);
    const b3 = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    let excludedReapp = false;
    const hookedReappCtx = {
      ...env.ctx,
      openForUser: async (p: string) => {
        const res = await origOpen(p);
        if (p === 'Work/ExclRace.md' && !excludedReapp) {
          excludedReapp = true;
          setTimeout(() => { env.setExcluded(['Private', 'Work']); }, 15);
        }
        return res;
      },
    };
    const reapp = await b3.reapprove(d.id, 'Target fact epsilon.', hookedReappCtx);
    console.log('[Y7b] reapprove() when source excluded mid-findAnchor:', reapp);
    assert.equal(reapp.ok, false, 'reapprove() must fail when excluded mid-findAnchor');
    assert.equal(saved.memories[0]?.paused, true, 'usable() must NOT clear rec.paused on disk when source was excluded mid-findAnchor');
  } finally { env.stop(); }
});

test('Y8 [ATTACK]: concurrent forget(M2) during usable() falsely reports M2 as missing; concurrent forget() during reapprove() repair resurrects trashed vault note', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const pad = 'Ordinary project notes about planning and milestones. '.repeat(6_000);
  const env = await makeRealConnectorEnv({
    'Notes/SlowOne.md': 'Fact slow one.\n' + pad,
    'Notes/Two.md': 'Fact two.\n',
  });
  try {
    const m = makeMemoryEnv();
    let repairReadHook: (() => Promise<void>) | null = null;
    const vault = {
      ...m.vault,
      read: async (p: string) => {
        const v = await m.vault.read(p);
        if (repairReadHook && p.includes('Memory ')) {
          const h = repairReadHook; repairReadHook = null;
          await h();
        }
        return v;
      },
    };
    const b = await MemoryBook.open({ vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const d1 = b.draft('Fact slow one.', { kind: 'note', path: 'Notes/SlowOne.md', origin: 'marc' }, env.ctx, 'Fact slow one.');
    assert.equal((await b.approve(d1.id, env.ctx)).ok, true);
    const d2 = b.draft('Fact two.', { kind: 'note', path: 'Notes/Two.md', origin: 'marc' }, env.ctx, 'Fact two.');
    assert.equal((await b.approve(d2.id, env.ctx)).ok, true);

    // Y8a: forget(d2) while usable() is yielding in d1's findAnchor
    env.writeDisk('Notes/SlowOne.md', pad + '\nFact slow one.\n');
    env.changed('Notes/SlowOne.md');
    const b2 = await MemoryBook.open({ vault, priv: m.io, vaultPath: env.root, chatFolder: 'Crosscheck' });
    const uPromise = b2.usable(env.ctx);
    await new Promise(r => setTimeout(r, 20));
    await b2.forget(d2.id, 'local');
    const u = await uPromise;
    const staleMissing = u.needsApproval.filter((x: { id: string | null; why: string }) => x.id === d2.id);
    console.log('[Y8a] concurrent forget(d2) during usable():', { staleMissing });

    // Y8b: strip frontmatter on d1 so reapprove() sets repair=true, then forget(d1) right as reapprove reads note
    const p1 = b2.records.file.memories[0]!.path;
    m.notes.set(p1, 'Fact slow one.\n');
    let readCount = 0;
    const origRead = vault.read;
    vault.read = async (p: string) => {
      const v = await origRead(p);
      if (p === p1) {
        readCount++;
        // 1st read is reapprovalCard(), 2nd read is inside reapprove() right before repair/write
        if (readCount === 2) await b2.forget(d1.id, 'local');
      }
      return v;
    };
    // Changed by the build lead's rule 1: every record operation runs in one queue, so an operation started during another runs after it, never inside it.
    // So a Forget pressed during reapprove runs after it: the repaired note is trashed then, and stays trashed.
    const reappP = b2.reapprove(d1.id, 'Fact slow one.', env.ctx);
    const forgetP = b2.forget(d1.id, 'local');
    const reappRes = await reappP; await forgetP;
    console.log('[Y8b] concurrent forget() during reapprove() repair:', {
      reappRes,
      vaultHasDeletedNote: m.notes.has(p1),
      recordsCount: b2.records.file.memories.length,
    });
    assert.equal(staleMissing.length, 0, 'usable() must not report a concurrently forgotten memory as missing');
    assert.equal(b2.records.file.memories.some((r: { id: string }) => r.id === d1.id), false);
    // Changed by the Privacy Reviewer's rule (review of ea180b10): Forget trashes only the exact copy Marc approved. Here Forget ran
    // while the file had lost its memory properties, so it is a changed copy: it is left in place, and reapprove still must not rewrite it.
    assert.equal(m.notes.get(p1), 'Fact slow one.\n', 'reapprove() must NOT bring the note back as a memory after forget(); the changed copy is left as it was');
  } finally { env.stop(); }
});

test('W3 [BENCHMARK]: 2 MB note with 5 memories — measure synchronous anchorText() repeats & total usable() time', async () => {
  const { MemoryBook } = await load('src/memory/index.ts');
  const m = makeMemoryEnv();
  let text = 'Ordinary project notes about weekly meetings and milestones. '.repeat(35_000); // ~2.1 MB
  const facts: string[] = [];
  for (let i = 0; i < 5; i++) {
    const f = `Milestone fact ${i} for alpha launch.`;
    facts.push(f);
    text += '\n' + f;
  }
  const ctx = {
    excluded: () => false, ownerNames: ['Marc'],
    standing: () => 'yes',
    openForUser: async () => ({ text, print: 'p2mb' }),
    stillForUser: () => undefined,
    stillMissing: () => false,
  };
  const b = await MemoryBook.open({ vault: m.vault, priv: m.io, vaultPath: '/v', chatFolder: 'Crosscheck' });
  for (const f of facts) {
    const d = b.draft(f, { kind: 'note', path: 'Work/Huge.md', origin: 'marc' }, ctx, f);
    assert.equal((await b.approve(d.id, ctx)).ok, true);
  }
  let worst = 0, tick = performance.now();
  let timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - tick); tick = now; }, 10);
  let t0 = performance.now();
  let u = await b.usable(ctx);
  clearInterval(timer);
  console.log(`[W3] 2.1 MB note, 5 memories (unchanged): ${(performance.now() - t0).toFixed(1)} ms, longest block=${worst.toFixed(1)} ms, found=${u.memories.length}`);

  // Edit 1 of the 5 facts -> 1 full 2.1 MB scan + 5x anchorText(2.1 MB)
  text = text.replace(facts[0]!, 'Rewritten milestone.');
  worst = 0; tick = performance.now();
  timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - tick); tick = now; }, 10);
  t0 = performance.now();
  u = await b.usable(ctx);
  clearInterval(timer);
  console.log(`[W3] 2.1 MB note, 5 memories (1 edited): ${(performance.now() - t0).toFixed(1)} ms, longest block=${worst.toFixed(1)} ms, found=${u.memories.length}, needs=${u.needsApproval.length}`);
});
