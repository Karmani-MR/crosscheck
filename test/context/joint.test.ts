// The connector and the finder together: exclusions that change, his answers, and the last look right before a send. Made-up notes only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { NotesConnector, type Rules } from '../../src/context/connector';
import type { Kept, Who } from '../../src/context/contract';
import { Finder, type Bounds, type Found, type Saved } from '../../src/context/index';
import { NOT_SAVED } from '../../src/context/sentences';
import { withRaw } from '../../src/context/raw';
import { shelfOf } from './vault';

const CODEX: Who = { kind: 'chat', ai: 'codex' }, AGENT: Who = { kind: 'agent', ai: 'codex', folders: ['Shop'] };
const RAIN = 'Shop/Rain policy.md', MARKER = 'MARKER-PRIVATE';
const others = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Kitchen/Recipe ${i}.md`, `# Recipe ${i}\n\nStir the rice and add ${i} onions.`]));
const base = (): Record<string, string> => ({ ...others, [RAIN]: '# Rain policy\n\nIn a thunderstorm every kayak tour is cancelled.', 'Private/Diary.md': `kayak tour thunderstorm ${MARKER}`, 'Private/Deep/More.md': `kayak tour thunderstorm ${MARKER}` });
const asking = { question: 'What happens to a kayak tour in a thunderstorm?', always: [], last: [], added: [], removed: [], written: {} };
const kept = (notes: Found[]): Kept[] => notes.filter(note => note.state === 'included').map(({ path, print, text }) => ({ path, print, text }));

/** `disk` answers instead of the vault's list, if a test sets it. */
function start(files = base(), saved: Saved = { open: [], missing: [] }) {
  const shelf = shelfOf(files), said: string[] = [], stored = structuredClone(saved), now = { excluded: ['Private'], whole: true, version: 0, save: async (_: Saved) => {}, disk: undefined as ((paths: string[]) => string[]) | undefined };
  let last = '', version = 0;
  const below = withRaw({
    notes: () => { said.push('list'); return shelf.notes(); }, folders: () => shelf.folders(), links: path => shelf.links(path), read: (path, may) => { said.push('read'); return shelf.read(path, may); },
    gone: paths => { said.push('disk'); return now.disk ? now.disk(paths) : shelf.gone(paths); },
    stamp: path => files[path],
    version: () => { const list = Object.keys(files).join('\n'); if (list !== last) { last = list; version++; } return version; },
  });
  const finder = new Finder(below, { pause: async () => {}, save: async lists => { await now.save(lists); Object.assign(stored, structuredClone(lists)); } });
  const bounds = (): Bounds => ({ whole: now.whole, folders: [], excluded: now.excluded, fixed: [], ...structuredClone(stored), chats: false });
  const rules: Rules = { bounds, about: () => ({}), allowed: () => { said.push('allowed'); return true; }, always: () => [], version: () => now.version };
  const notes = new NotesConnector(finder, below, rules);
  notes.refresh();
  /** As Obsidian tells it: the folder first, and its notes a moment later. */
  const move = async (from: string, to: string, tell = true) => {
    const moved = Object.keys(files).filter(path => path.startsWith(`${from}/`)).map(path => [path, to + path.slice(from.length)] as const);
    for (const [old, path] of moved) { files[path] = files[old]!; delete files[old]; }
    if (tell) { notes.renamed(from, to); await new Promise(done => setTimeout(done, 2)); }
    for (const [old, path] of moved) { if (tell) notes.renamed(old, path); notes.changed(old); notes.changed(path); }
  };
  const list = async (who = CODEX) => { await finder.ready(); return kept((await notes.find(who, asking)).notes); };
  return { files, shelf, said, stored, now, finder, notes, move, list };
}
type It = ReturnType<typeof start>;
/** Whether any way of the connector gives out what was excluded. */
async function leaks({ finder, notes, files }: It) {
  await finder.ready();
  const out: unknown[] = [await notes.find(CODEX, asking)];
  for (const [path, text] of Object.entries(files)) if (text.includes(MARKER)) out.push(await notes.open(CODEX, path), await notes.openForUser(path), notes.mayUse(path, text, CODEX), notes.mayName(path.split('/').slice(0, -1).join('/'), CODEX).use === 'yes' ? MARKER : '');
  return JSON.stringify(out).includes(MARKER);
}
const first = ({ finder }: It) => finder.doubts()[0]!;

test('confirmed, back, renamed again and confirmed again: each time he is asked, and then notes work', async () => {
  const it = start();
  assert.equal((await it.list()).length, 1);
  await it.move('Private', 'Old');
  assert.ok(!await leaks(it));
  assert.equal(await it.notes.confirm('Private', first(it).print), true);
  assert.deepEqual(it.stored, { open: [], missing: ['Private'] });
  assert.ok((await it.list()).length >= 1);
  await it.move('Old', 'Private');
  assert.ok(!await leaks(it), 'it is excluded again');
  assert.deepEqual(it.stored, { open: [], missing: [] });
  await it.move('Private', 'Older');
  assert.ok(!await leaks(it));
  assert.equal(first(it).entry, 'Private');
  assert.equal(await it.notes.confirm('Private', first(it).print), true);
  assert.ok((await it.list()).length >= 1);
});

test('nothing from before a question counts after his answer', async () => {
  const it = start(), list = await it.list(), packed = await it.notes.pack(CODEX, list), run = it.notes.watch(AGENT), yes = it.notes.mayUse(RAIN, it.files[RAIN]!, AGENT);
  assert.ok(packed.ok && yes.use === 'yes');
  assert.deepEqual([packed.still(), run([{ path: RAIN, print: yes.print }, { folder: 'Shop' }])], [undefined, undefined]);
  await it.move('Private', 'Old');
  assert.ok(packed.still());
  assert.ok(await it.notes.confirm('Private', first(it).print));
  await it.finder.ready();
  assert.ok(packed.still());
  assert.ok(run([{ path: RAIN, print: yes.print }]));
  assert.ok(!(await it.notes.pack(CODEX, list)).ok, 'the list has to be shown again');
  assert.ok((await it.notes.pack(CODEX, await it.list())).ok);
});

test('an answer counts only for the question he saw', async () => {
  const it = start();
  await it.move('Private', 'Old');
  const { print } = first(it);
  await it.move('Old', 'Older');
  assert.equal(await it.notes.confirm('Private', print), false);
  assert.ok(!await leaks(it));
  assert.equal(await it.notes.confirm('Private', ''), false);
  const again = first(it).print, both = await Promise.all([it.notes.confirm('Private', again), it.notes.confirm('Private', again)]);
  assert.ok(both.includes(true));
  assert.deepEqual(it.finder.doubts(), [], 'pressed twice, so no question is left whatever the second one said');
});

test('an answer that cannot be saved leaves the question open, also after a restart, and says nothing about the reason', async () => {
  const it = start();
  await it.move('Private', 'Old');
  await it.finder.ready();
  it.now.save = async () => { throw new Error(`EACCES /Users/someone/${MARKER}`); };
  await assert.rejects(it.notes.confirm('Private', first(it).print), (error: Error) => error.message === NOT_SAVED && error.cause === undefined);
  assert.ok(!await leaks(it));
  assert.deepEqual(it.stored, { open: ['Private'], missing: [] });
  // Something else has the old name by then.
  const files = { ...it.files, 'Private/Other.md': 'Nothing.' }, next = start(files, it.stored);
  assert.ok(!await leaks(next));
  assert.equal(first(next).entry, 'Private');
  // The first save after a start can fail too.
  const third = start({ ...files }, { open: [], missing: [] });
  third.now.save = async () => { throw new Error('EACCES'); };
  await third.move('Private', 'Newer');
  assert.ok(!await leaks(third));
});

test('after "Correct" nothing that was excluded can be found', async () => {
  const files = { ...base(), 'Private.md': `kayak tour thunderstorm ${MARKER}` };
  for (const step of ['folder', 'deep', 'note'] as const) {
    const it = start({ ...files });
    await it.list();
    if (step === 'folder') await it.move('Private', 'Old');
    else if (step === 'deep') await it.move('Private/Deep', 'Shop/Deep');
    else { it.files['Private old.md'] = it.files['Private.md']!; delete it.files['Private.md']; it.notes.renamed('Private.md', 'Private old.md'); it.finder.changed('Private.md'); it.finder.changed('Private old.md'); }
    const asked = first(it);
    it.now.excluded = it.now.excluded.flatMap(entry => entry === asked.entry ? asked.now : [entry]);
    it.now.version++;
    it.notes.refresh();
    // The settings alone are no answer.
    assert.ok(!await leaks(it), step);
    assert.equal(await it.finder.corrected(asked.entry, first(it).print), true, step);
    assert.deepEqual(it.finder.doubts(), [], step);
    assert.ok(!await leaks(it), step);
    assert.equal((await it.list()).length, 1, step);
  }
});

test('another program renamed the folder: he adds the new name while he is asked, the question stays, and after his answer the notes stay excluded', async () => {
  const it = start();
  await it.list();
  await it.move('Private', 'Old', false);
  assert.ok(!await leaks(it));
  assert.deepEqual(it.finder.doubts().map(one => one.entry), ['Private']);
  it.now.excluded = ['Private', 'Old'];
  it.notes.refresh();
  await it.finder.ready();
  assert.deepEqual(it.finder.doubts().map(one => one.entry), ['Private'], 'the new entry closed the question');
  assert.equal((await it.notes.find(CODEX, asking)).refusal, 'confirm');
  assert.ok(!await leaks(it));
  assert.equal(await it.notes.confirm('Private', first(it).print), true);
  assert.equal((await it.list()).length, 1);
  assert.ok(!await leaks(it), 'the new name protects nothing');
});

test('a rename while notes are switched off is asked about once they are on', async () => {
  const it = start();
  it.now.whole = false; it.now.version++;
  it.notes.refresh();
  await it.move('Private', 'Old');
  assert.equal(it.notes.standing(RAIN), 'not-chosen');
  assert.deepEqual(it.stored.open, ['Private']);
  it.now.whole = true; it.now.version++;
  assert.equal(it.notes.standing(RAIN), 'confirm');
  assert.ok(!await leaks(it));
});

test('right after the folder has its new name nothing is given out, before its notes are told and before anything is refreshed', async () => {
  const it = start(), list = await it.list(), packed = await it.notes.pack(CODEX, list), run = it.notes.watch(CODEX);
  assert.ok(packed.ok);
  for (const path of Object.keys(it.files)) if (path.startsWith('Private/')) { it.files[`Old${path.slice(7)}`] = it.files[path]!; delete it.files[path]; }
  it.notes.renamed('Private', 'Old');
  assert.ok(packed.still());
  assert.ok(run([{ folder: 'Shop' }]));
  assert.deepEqual([it.notes.mayRead('Old/Diary.md', CODEX), it.notes.mayName('Old', CODEX), it.notes.standing(RAIN)], [{ use: 'no', why: 'confirm' }, { use: 'no', why: 'confirm' }, 'confirm']);
});

test('the disk has the last word, right before a chat or an agent run sends', async () => {
  for (const [name, disk] of [['gone', (paths: string[]) => paths.filter(path => path === 'Private')], ['unreadable', () => { throw new Error(`EIO /Users/someone/${MARKER}`); }]] as const) {
    for (const what of ['chat', 'note', 'folder'] as const) {
      const it = start(), list = await it.list(), packed = await it.notes.pack(CODEX, list), run = it.notes.watch(AGENT), yes = it.notes.mayUse(RAIN, it.files[RAIN]!, AGENT);
      assert.ok(packed.ok && yes.use === 'yes');
      const ask = () => what === 'chat' ? packed.still() : run([what === 'note' ? { path: RAIN, print: yes.print } : { folder: 'Shop' }]);
      it.said.length = 0;
      assert.equal(ask(), undefined, `${what}, ${name}`);
      assert.equal(it.said.at(-1), 'disk', 'nothing is asked after it');
      assert.ok(!it.said.includes('read'));
      it.now.disk = disk;
      const said = ask();
      assert.equal(typeof said, 'string', `${what}, ${name}`);
      assert.doesNotMatch(said!, /MARKER|Private|Users/);
      assert.ok(!(await it.notes.pack(CODEX, list)).ok);
    }
  }
});

test('right after a note inside an exclusion has a new name on the disk, the answer is "still checking" and no error, and then he can go on', async () => {
  const it = start(), list = await it.list(), sent = await it.notes.pack(CODEX, list), stop = it.notes.watch(AGENT);
  assert.ok(sent.ok && sent.still() === undefined);
  const yes = it.notes.mayUse(RAIN, it.files[RAIN]!, AGENT);
  assert.ok(yes.use === 'yes');
  assert.equal(it.notes.checking(), false);
  it.now.disk = paths => paths.filter(path => path === 'Private/Diary.md');
  assert.equal(await it.notes.open(CODEX, RAIN), undefined);
  assert.equal(it.notes.checking(), true);
  assert.deepEqual(await it.notes.pack(CODEX, list), { ok: false, changed: [{ path: RAIN, why: 'checking' }] });
  for (const said of [sent.still(), stop([{ path: RAIN, print: yes.print }])]) assert.equal(said, 'Your vault just changed, so nothing was sent. Please try again.');
  assert.deepEqual(it.finder.doubts(), []);
  // Obsidian has caught up.
  it.now.disk = undefined;
  assert.equal(it.notes.checking(), false);
  assert.ok(await it.notes.open(CODEX, RAIN));
  // A disk that cannot be read, and an open question, are no moment to wait for.
  it.now.disk = () => { throw new Error('EACCES /Users/someone'); };
  assert.equal(it.notes.checking(), false);
  assert.deepEqual(await it.notes.pack(CODEX, list), { ok: false, changed: [{ path: RAIN, why: 'unreadable' }] });
  it.now.disk = undefined;
  await it.move('Private', 'Old');
  assert.equal(it.notes.checking(), false);
  assert.deepEqual(await it.notes.pack(CODEX, list), { ok: false, changed: [{ path: RAIN, why: 'confirm' }] });
});

test('nothing is stored from a note once an exclusion or the choice changed, a question is open or the disk is ahead', async () => {
  const seen = async () => { const it = start(); await it.finder.ready(); const { print } = (await it.notes.openForUser(RAIN))!; assert.equal(it.notes.stillForUser(RAIN, print), undefined); return { ...it, ask: () => it.notes.stillForUser(RAIN, print) }; };
  const CHOICE = 'What you allowed for notes changed, so nothing was saved.';
  for (const excluded of [['Private', 'Shop'], ['Private', 'Kitchen']]) {
    const it = await seen();
    it.now.excluded = excluded;
    assert.equal(it.ask(), CHOICE);
    it.now.excluded = ['Private'];
    assert.ok(it.ask(), 'also after it was taken back');
  }
  let it = await seen();
  it.now.whole = false;
  assert.equal(it.ask(), CHOICE);
  it = await seen();
  await it.move('Private', 'Old');
  assert.equal(it.ask(), CHOICE);
  it = await seen();
  it.said.length = 0;
  it.now.disk = paths => paths.filter(path => path === 'Private/Diary.md');
  assert.equal(it.ask(), 'Your vault just changed, so nothing was saved. Please try again.');
  assert.ok(it.said.includes('disk') && !it.said.includes('read') && !it.said.includes('allowed'), 'it looks at the disk, reads nothing and asks about no AI');
});

test('if it lasts, it becomes a question, and a search that waits for it ends', async () => {
  const it = start(), list = await it.list();
  it.now.disk = paths => paths.filter(path => path === 'Private/Diary.md');
  const found = await it.notes.find(CODEX, asking);
  assert.deepEqual([found.refusal, found.notes, it.notes.checking()], ['confirm', [], false]);
  assert.deepEqual(await it.notes.pack(CODEX, list), { ok: false, changed: [{ path: RAIN, why: 'confirm' }] });
});

test('a folder that is gone from the disk while pack reads its last note stops the text', async () => {
  const it = start(), list = await it.list();
  let asks = 0;
  it.now.disk = () => { asks++; return []; };
  assert.ok((await it.notes.pack(CODEX, list)).ok);
  for (let at = 1, all = asks; at <= all; at++) {
    const next = start(), seen = await next.list();
    let n = 0;
    next.now.disk = paths => ++n >= at ? paths.filter(path => path === 'Private') : [];
    const packed = await next.notes.pack(CODEX, seen);
    assert.ok(!packed.ok, `${at} of ${all}`);
    assert.doesNotMatch(JSON.stringify(packed), /Private/);
  }
});

test('an exclusion, its new place and why he is asked are in nothing but the list for the screen', async () => {
  const it = start(), list = await it.list();
  await it.move('Private', 'Newplace');
  const said = [await it.notes.pack(CODEX, list), await it.notes.pack(CODEX, []), it.notes.mayRead(RAIN, CODEX), it.notes.mayUse(RAIN, 'x', CODEX), it.notes.mayName('Shop', AGENT), it.notes.standing(RAIN), it.notes.watch(AGENT)([{ folder: 'Shop' }]) ?? ''];
  assert.doesNotMatch(JSON.stringify(said), /Private|Newplace|Diary/);
  const found = await it.notes.find(CODEX, asking);
  assert.deepEqual([found.refusal, found.questions?.[0]?.now, found.notes, found.refused], ['confirm', ['Newplace'], [], []]);
});
