import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { noteLists } from '../../src/app/note-lists';
import { NotesConnector } from '../../src/context/connector';
import { Finder, diskLook, diskReader } from '../../src/context/index';
import { diskStamp, withRaw } from '../../src/context/raw';
import { NOT_SAVED, RESTART } from '../../src/context/sentences';

const chat = { kind: 'chat', ai: 'codex' } as const, agent = { kind: 'agent' as const, ai: 'codex', folders: ['Away'] };
const moved = 'Away/One.md', text = 'A kayak tour after rain.', none = { open: [], missing: [] };
const asking = { question: 'A kayak tour after rain?', always: [], last: [], added: [], removed: [], written: {} };
const roots: string[] = [];
after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });

function storage() {
  let saved: unknown;
  return { loadLocalStorage: () => saved, saveLocalStorage: (_key: string, value: unknown) => { saved = value; },
    name: () => `note-questions-${(saved as { id: string }).id}.json` };
}

test('off at startup: first grant checks only question metadata, even before the first load', () => {
  for (const change of ['none', 'new', 'changed', 'removed', 'load first']) {
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'questions-off-')), file = path.join(dir, 'note-questions-late.json');
    roots.push(dir);
    if (change === 'changed' || change === 'removed') fs.writeFileSync(file, JSON.stringify(none));
    const original = fs.readFileSync;
    let reads = 0, writes = 0;
    const shelf = withRaw({ notes: () => [], folders: () => [], links: () => ({}), gone: () => [],
      read: async () => { reads++; return null; }, stamp: () => undefined, version: () => 0 });
    fs.readFileSync = ((...args: Parameters<typeof original>) => { reads++; return original(...args); }) as typeof original;
    syncBuiltinESMExports();
    try {
      const lists = noteLists({ loadLocalStorage: () => null, saveLocalStorage: () => { writes++; } }, dir);
      const finder = new Finder(shelf, { save: next => lists.save(next) });
      const notes = new NotesConnector(finder, shelf, { bounds: () => undefined, current: lists.current,
        version: () => 0, about: () => ({}), allowed: () => false, always: () => [] });
      notes.refresh();
      assert.equal(fs.readdirSync(dir).length, change === 'changed' || change === 'removed' ? 1 : 0);
      if (change === 'removed') fs.renameSync(file, file + '.old');
      else if (change !== 'none') fs.writeFileSync(file, JSON.stringify({ open: ['Private'], missing: [] }));
      const before = fs.readdirSync(dir);
      if (change === 'load first') assert.throws(() => lists.read([]));
      assert.equal(notes.needsRestart(), false);
      assert.equal(notes.ensureQuestionsCurrent(), change === 'none', change);
      assert.equal(notes.needsRestart(), change !== 'none', change);
      assert.equal(lists.current(), change === 'none');
      if (change === 'none') assert.deepEqual(lists.read([]), none);
      else assert.throws(() => lists.read([]));
      finder.close();
      assert.deepEqual([reads, writes, fs.readdirSync(dir)], [0, 0, before]);
    } finally { fs.readFileSync = original; syncBuiltinESMExports(); }
  }
});

test('an unknown startup baseline cannot be replaced by a later load; only a clean restart recovers', () => {
  for (const when of ['grant first', 'load first', 'failed load then load', 'load first, empty']) {
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'questions-unknown-')), file = path.join(dir, 'note-questions-late.json');
    roots.push(dir);
    const original = fs.readdirSync, app = storage();
    let lists: ReturnType<typeof noteLists>;
    try {
      fs.readdirSync = () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); };
      syncBuiltinESMExports();
      lists = noteLists(app, dir);
      if (when === 'failed load then load') assert.throws(() => lists.read(['Private']));
    } finally { fs.readdirSync = original; syncBuiltinESMExports(); }
    const late = when !== 'load first, empty', bytes = JSON.stringify({ open: ['Other', 'Private'], missing: [] });
    if (late) fs.writeFileSync(file, bytes);
    const shelf = withRaw({ notes: () => [], folders: () => [], links: () => ({}), gone: () => [],
      read: async () => null, stamp: () => undefined, version: () => 0 });
    const finder = new Finder(shelf, { save: lists.save });
    const notes = new NotesConnector(finder, shelf, { bounds: () => undefined, current: lists.current,
      version: () => 0, about: () => ({}), allowed: () => false, always: () => [] });
    if (when !== 'grant first') assert.throws(() => lists.read(['Private']));
    assert.equal(notes.ensureQuestionsCurrent(), false, when);
    assert.equal(notes.needsRestart(), true);
    assert.throws(() => lists.read(['Private']));
    assert.throws(() => lists.save(none), { message: NOT_SAVED });
    finder.close();
    assert.equal(app.loadLocalStorage(), undefined);
    assert.deepEqual(fs.readdirSync(dir), late ? [path.basename(file)] : []);
    if (late) assert.equal(fs.readFileSync(file, 'utf8'), bytes);
    const fresh = noteLists(app, dir);
    assert.equal(fresh.current(), true);
    assert.deepEqual(fresh.read(['Private']).open.sort(), late ? ['Other', 'Private'] : []);
    assert.equal(fresh.current(), true);
  }
});

test('a missing plugin directory must become readable and still have no late questions', () => {
  for (const late of [false, true]) {
    const root = fs.mkdtempSync(path.join(tmpdir(), 'questions-missing-')), dir = path.join(root, 'plugin');
    roots.push(root);
    const lists = noteLists(storage(), dir);
    assert.equal(lists.current(), false);
    assert.equal(fs.existsSync(dir), false);
    fs.mkdirSync(dir);
    if (late) fs.writeFileSync(path.join(dir, 'note-questions-late.json'), JSON.stringify(none));
    assert.equal(lists.current(), !late);
    if (late) assert.throws(() => lists.read([]));
    else assert.deepEqual(lists.read([]), none);
    assert.deepEqual(fs.readdirSync(dir), late ? ['note-questions-late.json'] : []);
  }
});

/** The replacement is already there at startup. Only a late question tells B what happened. */
async function pair(pending = false, excluded = ['Private']) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'question-sync-')), dir = path.join(root, '.cfg'), a = storage(), b = storage();
  roots.push(root);
  for (const sub of ['Private', 'Away', '.cfg']) fs.mkdirSync(path.join(root, sub));
  fs.writeFileSync(path.join(root, moved), text);
  fs.writeFileSync(path.join(root, 'Private/New.md'), 'replacement');
  const source = noteLists(a, dir);
  source.save(none);
  const lists = noteLists(b, dir);
  lists.save(pending ? { open: [...excluded], missing: [] } : none);
  const own = path.join(dir, b.name()), foreign = path.join(dir, a.name());
  const shelf = withRaw({ notes: () => [moved, 'Private/New.md'], folders: () => ['Private', 'Away'], links: () => ({}),
    gone: diskLook(root), read: diskReader(root), stamp: diskStamp(root), version: () => 0 });
  const finder = new Finder(shelf, { pause: async () => {}, save: next => lists.save(next) });
  let scans = 0;
  const notes = new NotesConnector(finder, shelf, {
    bounds: () => ({ whole: true, folders: [], excluded, fixed: ['.cfg'], chats: false, ...lists.read(excluded) }),
    version: () => 0, about: () => ({}), allowed: () => true, always: () => [], unread: lists.unread, current: () => { scans++; return lists.current(); },
  });
  notes.refresh(); await finder.ready();
  const arrive = () => source.save({ open: ['Private'], missing: [] });
  const preview = async () => {
    const opened = await notes.open(chat, moved), user = await notes.openForUser(moved), watch = notes.watch(agent), v = notes.mayUse(moved, text, agent);
    assert.ok(opened && user && v.use === 'yes');
    return {
      pack: () => notes.pack(chat, [{ path: moved, print: opened.print, text: opened.text }]),
      send: () => watch([{ path: moved, print: v.print }]), folder: () => watch([{ folder: 'Away' }]),
      save: () => notes.stillForUser(moved, user.print),
    };
  };
  return { root, dir, own, foreign, lists, finder, notes, arrive, preview, scans: () => scans, restart: () => noteLists(b, dir).read(excluded) };
}

test('a late question stops preview, packing and each independent final check, then loads at restart', async () => {
  for (const when of ['preview', 'before pack', 'during pack', 'chat', 'agent', 'folder', 'memory']) {
    const it = await pair(), { notes, arrive } = it;
    if (when === 'preview') { arrive(); assert.equal(await notes.open(chat, moved), undefined); }
    else {
      const { pack, send, folder, save } = await it.preview();
      if (when === 'before pack') arrive();
      const work = pack();
      if (when === 'during pack') arrive();
      const packed = await work;
      if (when.endsWith('pack')) assert.deepEqual(packed, { ok: false, changed: [{ path: moved, why: 'restart' }] });
      else {
        assert.ok(packed.ok);
        for (const check of [packed.still, send, folder, save]) assert.equal(check(), undefined);
        arrive();
        const first = when === 'chat' ? packed.still : when === 'agent' ? send : when === 'folder' ? folder : save;
        assert.equal(first(), RESTART, when);
        for (const check of [packed.still, send, folder, save]) assert.equal(check(), RESTART);
      }
    }
    assert.equal(notes.needsRestart(), true);
    assert.equal(await notes.openForUser(moved), undefined);
    assert.deepEqual(notes.mayUse(moved, text, agent), { use: 'no', why: 'restart' });
    assert.deepEqual(notes.mayName('Away', agent), { use: 'no', why: 'restart' });
    const found = await notes.find(chat, asking);
    assert.deepEqual([found.state, found.refusal, found.notes], ['off', 'restart', []]);
    assert.ok((await notes.pack(chat, [])).ok);
    assert.equal(notes.watch(agent)('nothing'), undefined);
    assert.deepEqual(it.restart().open, ['Private']);
  }
});

test('a real opt-out after preview blocks all three final checks without a vault event', async () => {
  const it = await pair(), { pack, send, save } = await it.preview(), packed = await pack();
  assert.ok(packed.ok);
  fs.writeFileSync(path.join(it.root, moved), `---\ncrosscheck-context: false\n---\n${text}`);
  for (const check of [packed.still, send, save]) assert.ok(check());
  assert.equal((await pack()).ok, false);
  assert.equal(it.notes.needsRestart(), false);
});

test('new, missing, changed, conflict and unreadable files stop use; no checks as paths or settings are listed', async () => {
  for (const change of ['new', 'missing', 'same size', 'conflict', 'denied']) {
    const it = await pair(), { notes } = it;
    for (let i = 0; i < 500; i++) { notes.mayRead(moved, chat); notes.standing(moved); notes.needsRestart(); }
    assert.equal(it.scans(), 0);
    const { save } = await it.preview(), original = fs.readdirSync;
    try {
      if (change === 'new') fs.writeFileSync(path.join(it.dir, 'note-questions-new.json'), 'x');
      if (change === 'missing') fs.rmSync(it.foreign);
      if (change === 'same size') fs.writeFileSync(it.foreign, 'x'.repeat(fs.statSync(it.foreign).size));
      if (change === 'conflict') fs.copyFileSync(it.own, it.own.replace('.json', ' (conflict).json'));
      if (change === 'denied') { fs.readdirSync = () => { throw new Error('EACCES'); }; syncBuiltinESMExports(); }
      assert.equal(save(), RESTART, change);
    } finally { fs.readdirSync = original; syncBuiltinESMExports(); }
    const before = it.scans();
    assert.ok(notes.needsRestart());
    assert.equal(save(), RESTART);
    assert.equal(it.scans(), before);
  }
});

test('a stale question cannot be answered or overwritten, even if an external write wins just before our rename', async () => {
  for (const when of ['before', 'during']) {
    const it = await pair(), old = 'external pending change', original = fs.writeFileSync;
    try {
      if (when === 'before') original(it.own, old);
      else {
        fs.writeFileSync = (...args) => { original(...args); original(it.own, old); };
        syncBuiltinESMExports();
      }
      assert.throws(() => it.lists.save({ open: ['Private'], missing: [] }), { message: NOT_SAVED });
    } finally { fs.writeFileSync = original; syncBuiltinESMExports(); }
    assert.equal(it.lists.current(), false);
    assert.equal(fs.readFileSync(it.own, 'utf8'), old);
    assert.equal(await it.notes.openForUser(moved), undefined);
    for (const how of ['confirm', 'drop', 'corrected'] as const) await assert.rejects(it.notes[how]('Private', 'stale'), { message: RESTART });
    assert.equal(fs.readFileSync(it.own, 'utf8'), old);
  }
});

test('settings can check once before changing exclusions; a later arrival still blocks the answer', async () => {
  for (const how of ['drop', 'corrected'] as const) for (const when of ['before', 'during']) {
    const it = await pair(true), { notes, finder, arrive, scans } = it;
    const shown = finder.doubts()[0]!.print, before = fs.readFileSync(it.own);
    if (when === 'before') arrive();
    assert.equal(notes.needsRestart(), false);
    assert.equal(scans(), 0);
    assert.equal(notes.ensureQuestionsCurrent(), when === 'during');
    assert.equal(scans(), 1);
    assert.equal(notes.needsRestart(), when === 'before');
    if (when === 'during') arrive();
    await assert.rejects(notes[how]('Private', shown), { message: RESTART });
    assert.equal(notes.needsRestart(), true);
    assert.equal(notes.ensureQuestionsCurrent(), false);
    assert.equal(scans(), when === 'before' ? 1 : 2);
    assert.deepEqual(fs.readFileSync(it.own), before);
    assert.equal(finder.doubts()[0]!.print, shown);
  }
});

test('even the first answer rechecks after yielding to the queue', async () => {
  for (const change of ['none', 'foreign', 'already noticed']) {
    const it = await pair(true), q = it.finder.doubts()[0]!, before = fs.readFileSync(it.own);
    const answer = it.notes.confirm(q.entry, q.print);
    if (change === 'none') {
      assert.equal(await answer, true);
      assert.deepEqual(it.restart().open, []);
      continue;
    }
    it.arrive();
    if (change === 'already noticed') assert.equal(it.notes.ensureQuestionsCurrent(), false);
    await assert.rejects(answer, { message: RESTART });
    assert.equal(it.notes.needsRestart(), true);
    assert.deepEqual(fs.readFileSync(it.own), before);
    assert.deepEqual(it.finder.doubts(), [q]);
  }
});

test('two independent approvals wait in order; a foreign arrival after the first write stops only the second', async () => {
  for (const late of [false, true]) {
    const it = await pair(true, ['Private', 'Away']), [one, two] = it.finder.doubts();
    assert.ok(one && two && one.entry !== two.entry);
    const first = it.notes.confirm(one.entry, one.print), second = it.notes.confirm(two.entry, two.print);
    await Promise.resolve();
    const pending = fs.readFileSync(it.own, 'utf8');
    assert.deepEqual(JSON.parse(pending).open, [two.entry]);
    if (late) it.arrive();
    assert.equal(await first, true);
    if (late) {
      await assert.rejects(second, { message: RESTART });
      assert.equal(fs.readFileSync(it.own, 'utf8'), pending);
      assert.deepEqual(it.finder.doubts(), [two]);
      assert.deepEqual(it.restart().open.sort(), [...new Set([two.entry, 'Private'])].sort());
    } else {
      assert.equal(await second, true);
      assert.deepEqual(it.finder.doubts(), []);
      assert.deepEqual(it.restart().open, []);
    }
    assert.equal(it.notes.needsRestart(), late);
  }
});

test('a local move saves its question even if the answer it interrupts must not retry', async () => {
  for (const late of [false, true]) {
    const it = await pair(true, ['Private', 'Away']), q = it.finder.doubts().find(one => one.entry === 'Private')!;
    const answer = it.notes.confirm(q.entry, q.print);
    await Promise.resolve();
    assert.deepEqual(JSON.parse(fs.readFileSync(it.own, 'utf8')).open, ['Away']);
    if (late) it.arrive();
    it.notes.renamed('Away', 'Moved');
    const pending = JSON.parse(fs.readFileSync(it.own, 'utf8'));
    assert.deepEqual(pending.open.sort(), ['Away', 'Private']);
    if (late) {
      await assert.rejects(answer, { message: RESTART });
      // The move can renew Away's mark again while the finder catches up.
      const after = JSON.parse(fs.readFileSync(it.own, 'utf8'));
      assert.deepEqual(after.open.sort(), pending.open);
      assert.equal(new Map(after.asked).get('Private'), new Map(pending.asked).get('Private'));
    } else assert.equal(await answer, true);
    assert.deepEqual(it.restart().open.sort(), late ? ['Away', 'Private'] : ['Away']);
  }
});

test('local writes update only local stamps, never absorb a foreign arrival or require a restart by themselves', async () => {
  const it = await pair();
  it.lists.save({ open: ['Private'], missing: [] });
  it.lists.save(none);
  fs.writeFileSync(path.join(it.dir, 'data.json'), 'settings');
  assert.ok(it.lists.current());
  const { save } = await it.preview();
  assert.equal(save(), undefined);
  it.arrive();
  it.lists.save({ open: ['Letters'], missing: [] });
  assert.equal(save(), RESTART);
  const bytes = fs.readFileSync(it.own);
  for (const how of ['confirm', 'drop', 'corrected'] as const) await assert.rejects(it.notes[how]('Private', 'old'), { message: RESTART });
  assert.deepEqual(fs.readFileSync(it.own), bytes);
  assert.deepEqual(it.restart().open.sort(), ['Letters', 'Private']);
});
