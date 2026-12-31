import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Gate, opening } from '../../src/context/gate';
import { diskLook, Finder, type Bounds, type Question, type Saved } from '../../src/context/index';
import { asking, WHOLE } from './rate';
import { chance, corrected, drop, shelfOf, yes } from './vault';

/** Not `assert.ok`: to say what failed, that one reads the whole file as one line, and that takes minutes. */
const ok = (value: unknown, why?: string) => assert.equal(!!value, true, why);
type Event = [from: string, to: string];
const above = (path: string) => path.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'));
const inside = (path: string, folder: string) => path.startsWith(`${folder}/`);

/** A vault that keeps its empty folders, as a real one does, and gives the events of a change instead of sending them. */
function world(files: Record<string, string>) {
  const shelf = shelfOf({ ...files }), dirs = new Set(Object.keys(files).flatMap(above));
  shelf.folders = () => [...dirs];
  return {
    shelf, dirs,
    put(path: string, text: string) { shelf.files[path] = text; for (const dir of above(path)) dirs.add(dir); },
    /** The folder first, then what is in it. */
    move(from: string, to: string): Event[] {
      const events: Event[] = [], goal = (path: string) => to + path.slice(from.length);
      for (const dir of [...dirs].sort()) if (dir === from || inside(dir, from)) { dirs.delete(dir); dirs.add(goal(dir)); events.push([dir, goal(dir)]); }
      for (const path of Object.keys(shelf.files)) if (path === from || inside(path, from)) { const text = shelf.files[path]!; delete shelf.files[path]; shelf.files[goal(path)] = text; events.push([path, goal(path)]); }
      for (const dir of above(to)) dirs.add(dir);
      return events;
    },
    remove(from: string) { for (const dir of [...dirs]) if (dir === from || inside(dir, from)) dirs.delete(dir); for (const path of Object.keys(shelf.files)) if (path === from || inside(path, from)) delete shelf.files[path]; },
  };
}
const send = (finder: Finder, events: Event[]) => { for (const [from, to] of events) { finder.renamed(from, to); if (to.endsWith('.md')) { finder.changed(from); finder.changed(to); } } };
/** Every text that can be found or opened. */
async function open(finder: Finder, files: Record<string, string>) {
  const out = new Set<string>();
  for (const path of Object.keys(files)) { const read = await finder.open(path); if (read) out.add(read.text); }
  for (const note of (await finder.find(asking('heron'))).notes) out.add(files[note.path]!);
  return [...out].sort();
}
/** Without the print, which only `confirm` needs. */
const plain = (questions?: Question[]) => questions?.map(({ print: _, ...rest }) => rest);
const OFF = { whole: false, folders: [] };
/** A finder and what a connector does for it: it keeps what `save` was given last. */
async function start(files: Record<string, string> | ReturnType<typeof world>, excluded: string[], more: Partial<Bounds> = {}) {
  const vault = 'shelf' in files ? files as ReturnType<typeof world> : world(files as Record<string, string>), kept = { open: more.open ?? [], missing: more.missing ?? [], times: 0 };
  const save = (lists: Saved) => { Object.assign(kept, lists); kept.times++; }, finder = new Finder(vault.shelf, { save }), use = (next: Partial<Bounds> = {}) => { finder.use({ ...WHOLE, excluded, fixed: [], ...more, missing: kept.missing, open: kept.open, ...next }); return finder.ready(); };
  await use();
  /** Obsidian is closed, something may happen, and it starts again. */
  const again = (next: Partial<Bounds> = {}) => { finder.close(); return start(vault, excluded, { ...more, ...next, open: kept.open, missing: kept.missing }); };
  const state = async () => { await finder.ready(); const { state, missing, questions } = await finder.find(asking('heron')); return { state, missing, questions: plain(questions), open: await open(finder, vault.shelf.files) }; };
  const step = async (from: string, to: string) => { send(finder, vault.move(from, to)); return state(); };
  return { ...vault, finder, use, state, step, kept, again };
}
const SECRET = 'heron secret', PLAIN = 'heron plain';

test('a question stays open whatever has the old name now, and one answer closes it for good', async () => {
  const cases: [string, Record<string, string>, string, (v: Awaited<ReturnType<typeof start>>) => Event[], string[]][] = [
    ['note beside, folder renamed', { 'Health/x.md': SECRET, 'Health.md': PLAIN }, 'Health', v => v.move('Health', 'Health old'), ['Health old']],
    ['folder beside, note renamed', { 'Diary.md': SECRET, 'Diary/y.md': PLAIN }, 'Diary', v => v.move('Diary.md', 'Diary old.md'), ['Diary', 'Diary old.md']],
    ['renamed, and a new folder has the name', { 'Private/x.md': SECRET }, 'Private', v => { const events = v.move('Private', 'Old'); v.put('Private/x.md', PLAIN); return events; }, ['Old', 'Private']],
    ['renamed, and a new note has the name', { 'Private/x.md': SECRET }, 'Private', v => { const events = v.move('Private', 'Old'); v.put('Private.md', PLAIN); return events; }, ['Old']],
    ['swapped', { 'Private/x.md': SECRET, 'Trips/x.md': PLAIN }, 'Private', v => [...v.move('Private', 'tmp'), ...v.move('Trips', 'Private'), ...v.move('tmp', 'Trips')], ['Private', 'Trips']],
    ['folder above renamed', { 'Work/Private/x.md': SECRET, 'Open.md': 'x' }, 'Work/Private', v => v.move('Work', 'Job'), ['Job/Private']],
    ['folder above renamed, only its own event, and a new one has the name', { 'Work/Private/x.md': SECRET }, 'Work/Private', v => { const [event] = v.move('Work', 'Job'); v.put('Work/Private/x.md', PLAIN); return [event!]; }, ['Job/Private', 'Work/Private']],
    ['a chain', { 'Private/x.md': SECRET }, 'Private', v => [...v.move('Private', 'B'), ...v.move('B', 'C'), ...v.move('C', 'D/E')], ['D/E']],
    ['a folder taken out of it', { 'Private/Labs/x.md': SECRET, 'Private/y.md': PLAIN }, 'Private', v => v.move('Private/Labs', 'Labs'), ['Labs', 'Private']],
    ['one of two that look the same', { 'Private/x.md': SECRET, 'private/y.md': PLAIN }, 'Private', v => v.move('Private', 'Old'), ['Old', 'Private']],
    ['with a slash', { 'Private/x.md': SECRET, 'Private.md': PLAIN }, 'private/', v => { const events = v.move('Private', 'Old'); v.put('Private/z.md', PLAIN); return events; }, ['Old', 'private/']],
    ['with a star', { 'Private/x.md': SECRET }, 'Private/*', v => { const events = v.move('Private', 'Old'); v.put('Private/z.md', PLAIN); return events; }, ['Old', 'Private/*']],
  ];
  for (const [name, files, entry, change, now] of cases) for (const order of ['as they come', 'notes first']) for (const [stale, off] of [[[], false], [[entry], false], [[], true]] as const) {
    const vault = await start(files, [entry], { missing: [...stale], ...off ? OFF : {} }), events = change(vault);
    assert.deepEqual([vault.kept.open, vault.kept.missing], [[], []], name);
    // The notes first within each rename. The renames themselves stay in order.
    if (order === 'notes first') for (let i = 0; i < events.length; i++) for (let j = i; j > 0 && events[j]![0].endsWith('.md') && !events[j - 1]![0].endsWith('.md') && inside(events[j]![0], events[j - 1]![0]) && inside(events[j]![1], events[j - 1]![1]); j--) [events[j - 1], events[j]] = [events[j]!, events[j - 1]!];
    send(vault.finder, events);
    // At once, not only after the turn, and also while it is off. Nobody has to ask for it.
    assert.deepEqual([vault.kept.open, vault.kept.missing], [[entry], []], name);
    if (off) { const next = await vault.again({ whole: true }); assert.deepEqual([(await next.state()).state, (await next.state()).open], ['confirm', []], name); continue; }
    assert.deepEqual(await open(vault.finder, vault.shelf.files), [], name);
    // If only the note has its name now, he needs both.
    const note = entry in vault.shelf.files || vault.dirs.has(entry) || !(`${entry}.md` in vault.shelf.files) ? [] : [`${entry}.md`];
    const waits = { state: 'confirm', missing: [entry], questions: [{ entry, why: 'moved', now: [...now, ...note] }], open: [] };
    assert.deepEqual(await vault.state(), waits, `${name}, ${order}`);
    // Neither a new change of the settings, nor off and on, nor an old confirmation is an answer.
    await vault.use({ chats: true }); assert.deepEqual(await vault.state(), waits, name);
    vault.finder.use(); await vault.use(); assert.deepEqual(await vault.state(), waits, name);
    // Closed and started again. What has the name by now is no answer either.
    const next = await vault.again(), again = await next.state();
    assert.deepEqual([again.state, again.missing, again.open], ['confirm', [entry], []], name);
    // Neither is a list that was only half saved.
    const half = await start(vault, [entry], { open: [entry], missing: [entry] });
    assert.deepEqual([(await half.state()).state, half.kept.missing], ['confirm', []], name);
    // Corrected instead.
    await half.use({ excluded: [...now, ...note] });
    // It was asked before a restart, so that alone is no answer: nobody knows whether that is all of it.
    assert.equal(await corrected(half.finder, entry), false, name);
    assert.deepEqual([(await half.state()).state, (await half.state()).open], ['confirm', []], name);
    // If the settings do not have it any more, only giving it up ends the question. What he took over stays excluded.
    const has = [...now, ...note].includes(entry);
    assert.deepEqual([await yes(half.finder, entry), await drop(half.finder, entry)], [has, !has], name);
    const right = await half.state();
    assert.deepEqual([right.state, right.open.includes(SECRET), half.kept.open], ['ready', false, []], name);
    // Removed.
    await half.use({ excluded: [] });
    for (const { entry } of half.finder.doubts()) assert.equal(await drop(half.finder, entry), true, name);
    assert.equal((await half.state()).state, 'ready', name);
    // He says it is right as it is, and that stays so, also with the next settings.
    assert.equal(await yes(next.finder, entry), true, name);
    assert.deepEqual([next.kept.open, await yes(next.finder, entry)], [[], false], name);
    const secret = Object.keys(vault.shelf.files).find(path => vault.shelf.files[path] === SECRET)!;
    for (let i = 0; i < 2; i++) { next.finder.changed(secret); const { state, open } = await next.state(); assert.deepEqual([state, open.includes(SECRET)], ['ready', true], name); await next.use({ missing: [], open: [entry] }); }
  }
});

test('after an answer the next change asks again, and a confirmation from before does not count', async () => {
  const vault = await start({ 'Private/x.md': SECRET }, ['Private']);
  assert.equal((await vault.step('Private', 'Old')).state, 'confirm');
  assert.equal(await yes(vault.finder, 'Private'), true);
  assert.deepEqual([(await vault.state()).open, vault.kept.missing], [[SECRET], ['Private']]);
  assert.deepEqual([(await vault.step('Old', 'Private')).open, vault.kept.missing], [[], []]);
  assert.equal((await vault.step('Private', 'Old')).state, 'confirm');
  await vault.use({ missing: ['Private'], open: [] });
  assert.equal((await vault.state()).state, 'confirm');
});

test('each of two exclusions that change names shows its own new path', async () => {
  const vault = await start({ 'A/x.md': SECRET, 'B/y.md': SECRET }, ['A', 'B']);
  send(vault.finder, [...vault.move('A', 'tmp'), ...vault.move('B', 'A'), ...vault.move('tmp', 'B')]);
  assert.deepEqual((await vault.state()).questions, [{ entry: 'A', why: 'moved', now: ['A', 'B'] }, { entry: 'B', why: 'moved', now: ['A', 'B'] }]);
});

test('no question without a reason', async () => {
  const files = { 'Private/x.md': SECRET, 'Private/y.md': SECRET, 'Private/z.md': SECRET, 'Fixed/x.md': PLAIN, 'Work/a.md': PLAIN };
  const fresh = (more: Partial<Bounds> = {}) => start(files, ['Private'], { fixed: ['Fixed'], ...more });
  // Capitals only. There and back is a question: only he closes one.
  let vault = await fresh();
  assert.equal((await vault.step('Private', 'PRIVATE')).state, 'ready');
  assert.equal((await vault.step('PRIVATE', 'Old')).state, 'confirm');
  assert.deepEqual([(await vault.step('Old', 'Private')).questions, (await vault.state()).open], [[{ entry: 'Private', why: 'other', now: ['Private'] }], []]);
  assert.deepEqual([await yes(vault.finder, 'Private'), (await vault.state()).open], [true, [PLAIN]]);
  // Something that is always excluded, and something else.
  vault = await fresh();
  assert.equal((await vault.step('Fixed', 'Other')).state, 'ready');
  assert.equal((await vault.step('Work', 'Job')).state, 'ready');
  // Within the folder.
  assert.equal((await vault.step('Private/x.md', 'Private/Sub/x.md')).state, 'ready');
  assert.equal((await vault.step('Private/Sub', 'Private/Sub 2')).state, 'ready');
  // Into another folder that is excluded too.
  assert.equal((await vault.step('Private/y.md', 'Fixed/y.md')).state, 'ready');
  vault.put('Private/new.md', SECRET); vault.finder.changed('Private/new.md');
  assert.deepEqual([(await vault.state()).open, vault.kept.times], [[PLAIN], 0]);
  // One that he confirmed as gone does not ask when the folder above it changes.
  vault = await start(files, ['Work/Gone'], { missing: ['Work/Gone'] });
  assert.equal((await vault.step('Work', 'Job')).state, 'ready');
  // An unreadable list is an error, not a missing folder.
  vault = await fresh();
  const { notes } = vault.shelf;
  vault.shelf.notes = () => { throw new Error('x'); };
  vault.finder.changed('Work/a.md');
  await assert.rejects(vault.finder.find(asking('heron')), /could not be read/);
  vault.shelf.notes = notes;
  assert.equal((await vault.state()).state, 'ready');
  // Lists that cannot be read allow nothing, and what is no longer excluded waits for nothing.
  await vault.use({ open: 'Private' as never });
  assert.equal((await vault.finder.find(asking('heron'))).state, 'off');
  await vault.use({ open: ['Other'] });
  assert.equal((await vault.state()).state, 'ready');
});

test('a note that leaves an excluded folder asks, however it goes', async () => {
  const files = { 'Private/x.md': 'heron 1', 'Private/y.md': 'heron 2', 'Work/a.md': PLAIN };
  // Alone, and all of them while the folder stays.
  for (const names of [['x'], ['x', 'y']]) for (const events of [true, false]) {
    const vault = await start(files, ['Private']), moved = names.flatMap(name => vault.move(`Private/${name}.md`, `Work/${name}.md`)), now = names.map(name => `Work/${name}.md`);
    if (events) send(vault.finder, moved); else for (const path of moved.flat()) vault.finder.changed(path);
    assert.deepEqual(await vault.state(), { state: 'confirm', missing: ['Private'], questions: [{ entry: 'Private', why: events ? 'moved' : 'other', now: events ? ['Private', ...now] : ['Private'], ...!events && { unknown: true } }], open: [] });
    assert.deepEqual([vault.kept.open, await yes(vault.finder, 'Private'), (await vault.state()).open], [['Private'], true, [...names.map((_, i) => `heron ${i + 1}`), PLAIN]]);
  }
  // Deleted. Nobody can tell that from a note that another program took out.
  const vault = await start(files, ['Private']);
  vault.remove('Private/x.md'); vault.finder.changed('Private/x.md');
  assert.deepEqual((await vault.state()).questions, [{ entry: 'Private', why: 'other', now: ['Private'], unknown: true }]);
  // Another one goes while the answer is being saved.
  const early = yes(vault.finder, 'Private');
  vault.remove('Private/y.md');
  assert.deepEqual([await early, (await vault.state()).state, await yes(vault.finder, 'Private'), (await vault.state()).state], [false, 'confirm', true, 'ready']);
});

/** What the list says while the disk is already further. */
function lists(vault: ReturnType<typeof world>, notes: string[], folders: string[]) {
  const { shelf } = vault, real = [shelf.notes, shelf.folders] as const;
  shelf.gone = paths => { const there = [...real[0](), ...real[1]()]; return paths.filter(path => !there.includes(path)); };
  shelf.notes = () => notes; shelf.folders = () => folders;
  return () => { [shelf.notes, shelf.folders] = real; };
}

test('another program renames what is excluded, and nothing comes out before Obsidian has noticed', async () => {
  for (const [entry, from, to, file] of [['Private', 'Private', 'Old', 'Old/x.md'], ['Health.md', 'Health.md', 'Old.md', 'Old.md'], ['Private', 'Private', 'PRIVATE2/In', 'PRIVATE2/In/x.md']] as const) for (const both of [true, false]) for (const search of [true, false]) {
    const vault = await start({ 'Private/x.md': SECRET, 'Health.md': SECRET, 'Work/a.md': PLAIN }, [entry]), before = [vault.shelf.notes(), vault.shelf.folders()] as const;
    const under = search ? vault.finder.find(asking('heron')) : undefined;
    vault.move(from, to);
    // First the new one is there too, and the old one goes later. Or it has not noticed anything yet.
    const settle = lists(vault, both ? [...new Set([...before[0], ...vault.shelf.notes()])] : before[0], both ? [...new Set([...before[1], ...vault.shelf.folders()])] : before[1]);
    if (both) vault.finder.changed(file);
    ok(!(await under)?.notes.some(note => note.path === file));
    assert.equal(vault.finder.safe(), false);
    assert.deepEqual([(await vault.state()).state, (await vault.state()).open, vault.kept.open], ['confirm', [], [entry]]);
    settle(); vault.finder.changed(file);
    assert.deepEqual([(await vault.state()).state, (await vault.state()).open], ['confirm', []]);
    ok(!vault.shelf.asked.includes(file));
    // Something new with the old name, and with the same name for the note.
    vault.put(entry === 'Private' ? 'Private/x.md' : entry, PLAIN);
    assert.equal((await vault.state()).state, 'confirm');
    assert.deepEqual([await yes(vault.finder, entry), (await vault.state()).state, vault.finder.safe()], [true, 'ready', true]);
  }
  // Without an answer from the disk nothing is given out.
  const vault = await start({ 'Private/x.md': SECRET, 'Work/a.md': PLAIN }, ['Private']), { gone } = vault.shelf;
  vault.shelf.gone = () => { throw new Error('Private'); };
  await assert.rejects(vault.finder.find(asking('heron')), { message: 'The list of notes in the vault could not be read.' });
  assert.deepEqual([await vault.finder.open('Work/a.md'), vault.finder.safe()], [undefined, false]);
  vault.shelf.gone = gone;
  assert.deepEqual([(await vault.state()).open, vault.kept.times], [[PLAIN], 0]);
  // A few looks for each question, however many notes there are.
  const asked: string[][] = [];
  vault.shelf.gone = paths => { asked.push(paths); return gone(paths); };
  await vault.finder.find(asking('heron'));
  assert.deepEqual(asked, [['Private', 'Private/x.md'], ['Private', 'Private/x.md']]);
});

test('Obsidian tells of a renamed folder first and of its notes a moment later', async () => {
  const turn = () => new Promise(done => setTimeout(done, 5));
  const fresh = async () => {
    const vault = await start({ 'Private/x.md': SECRET, 'Work/a.md': PLAIN }, ['Private']), old = vault.shelf.notes(), [first, ...rest] = vault.move('Private', 'Old');
    // The list has the notes at their old paths until then.
    const settle = lists(vault, old, vault.shelf.folders());
    send(vault.finder, [first!]);
    await turn();
    vault.finder.changed('Work/a.md');
    return { vault, later: () => { settle(); send(vault.finder, rest); } };
  };
  let { vault, later } = await fresh();
  const waits = { state: 'confirm', missing: ['Private'], questions: [{ entry: 'Private', why: 'moved', now: ['Old'] }], open: [] };
  // Its notes still seem to be there and the disk does not have them, so for this moment the exclusion stays among them.
  assert.deepEqual(await vault.state(), { ...waits, questions: [{ entry: 'Private', why: 'moved', now: ['Old', 'Private'], unknown: true }] });
  later();
  assert.deepEqual(await vault.state(), waits);
  // Back again. That is no answer.
  const old = vault.shelf.notes(), [first, ...rest] = vault.move('Old', 'Private'), settle = lists(vault, old, vault.shelf.folders());
  send(vault.finder, [first!]);
  await turn();
  assert.deepEqual([(await vault.state()).state, (await vault.state()).open], ['confirm', []]);
  settle(); send(vault.finder, rest);
  assert.deepEqual([(await vault.state()).state, (await vault.state()).open, vault.kept.open], ['confirm', [], ['Private']]);
  assert.deepEqual([await yes(vault.finder, 'Private'), (await vault.state()).open], [true, [PLAIN]]);
  // An answer in between counts only for what had moved by then.
  ({ vault, later } = await fresh());
  assert.equal(await yes(vault.finder, 'Private'), true);
  later();
  assert.deepEqual([(await vault.state()).open, await yes(vault.finder, 'Private'), (await vault.state()).state], [[], true, 'ready']);
  // And one in the same turn. If more of it has moved, he is asked again, and can answer again.
  for (const wait of [false, true]) {
    const deep = await start({ 'Work/Private/x.md': SECRET, 'Work/a.md': PLAIN }, ['Work/Private']), [top, ...others] = deep.move('Work', 'Job');
    send(deep.finder, [top!]);
    if (wait) await turn();
    const answer = yes(deep.finder, 'Work/Private');
    if (wait) assert.equal(await answer, true);
    send(deep.finder, others);
    await answer;
    for (let i = 0; i < 2 && (await deep.state()).state === 'confirm'; i++) { assert.deepEqual((await deep.state()).open, []); await yes(deep.finder, 'Work/Private'); }
    assert.equal((await deep.state()).state, 'ready');
  }
});

test('a confirmation covers only what he saw, also after a restart', async () => {
  // Confirmed while something has the name, or as gone and it came back. Then renamed while Obsidian was closed.
  for (const back of [false, true]) {
    let vault = await start({ 'Private/x.md': SECRET, 'Work/a.md': PLAIN }, ['Private'], back ? OFF : {});
    send(vault.finder, vault.move('Private', 'Old'));
    if (!back) vault.put('Private/y.md', SECRET);
    assert.equal(await yes(vault.finder, 'Private'), true);
    assert.deepEqual([vault.kept.open, vault.kept.missing], [[], back ? ['Private'] : []]);
    if (back) {
      // Still gone after a restart, so there is no question.
      vault = await vault.again({ whole: true });
      assert.equal((await vault.state()).state, 'ready');
      vault = await vault.again(OFF);
      vault.put('Private/y.md', SECRET); vault.finder.changed('Private/y.md');
      await vault.finder.ready();
      assert.deepEqual(vault.kept.missing, []);
    }
    vault.finder.close();
    vault.move('Private', 'Other');
    vault = await vault.again({ whole: true });
    assert.deepEqual([(await vault.state()).state, (await vault.state()).open], ['confirm', []]);
  }
  // While it is off, and without events of a rename.
  for (const entry of ['Private', 'Health.md']) {
    let vault = await start({ 'Private/x.md': SECRET, 'Health.md': SECRET }, [entry], OFF);
    const from = entry === 'Private' ? 'Private/x.md' : entry;
    vault.move(entry, entry === 'Private' ? 'Old' : 'Old.md'); vault.finder.changed(from);
    await vault.finder.ready();
    vault.put(from, PLAIN); vault.finder.changed(from);
    vault = await vault.again({ whole: true });
    assert.deepEqual([(await vault.state()).state, (await vault.state()).open], ['confirm', []]);
  }
  // It names nothing, but something looks like it, or only the note is left. That can be corrected or removed.
  for (const entry of ['Private/', 'Private']) {
    const vault = await start({ 'Private/x.md': SECRET, 'Private.md': PLAIN }, [entry]);
    const { questions } = await vault.step('Private', 'Old');
    assert.deepEqual([questions![0]!.now, (await vault.finder.find(asking('heron'))).unreadable, await yes(vault.finder, entry), (await vault.state()).open], [entry === 'Private' ? ['Old', 'Private.md'] : ['Old'], [entry], false, []]);
    // Not every place is covered, so only giving it up ends it.
    await vault.use({ excluded: ['Old'] });
    if (entry === 'Private') assert.deepEqual([await corrected(vault.finder, entry), (await vault.state()).open], [false, []]);
    assert.equal(await (entry === 'Private' ? drop : corrected)(vault.finder, entry), true);
    assert.deepEqual((await vault.state()).open, [PLAIN]);
  }
});

test('an answer counts once it is saved, and a question that could not be saved is saved later', async () => {
  const vault = world({ 'Private/x.md': SECRET, 'Work/a.md': PLAIN }), calls: Saved[] = [];
  let act: () => unknown = () => undefined;
  const finder = new Finder(vault.shelf, { save: lists => { calls.push(lists); return act(); } }), bounds = { ...WHOLE, excluded: ['Private'], fixed: [] };
  const state = async () => { await finder.ready(); return (await finder.find(asking('heron'))).state; };
  finder.use(bounds);
  assert.deepEqual([await state(), calls, await yes(finder, 'Private'), await yes(finder, 'Work')], ['ready', [], false, false]);
  // It fails while the question opens, at once or later.
  for (const fail of [() => { throw new Error('Private'); }, () => Promise.reject(new Error('Private'))]) {
    act = fail; calls.length = 0;
    send(finder, vault.move('Private', 'Old'));
    await new Promise(done => setTimeout(done));
    act = () => undefined;
    assert.equal(await state(), 'confirm');
    assert.deepEqual(calls.at(-1), { open: ['Private'], missing: [] });
    // It fails while he answers. Then what was saved last still has the question.
    let times = 0;
    act = () => times++ ? undefined : fail();
    await assert.rejects(yes(finder, 'Private'), { message: 'This could not be saved.' });
    assert.deepEqual([times > 1, calls.at(-1)], [true, { open: ['Private'], missing: [] }]);
    assert.deepEqual([await state(), calls.at(-1)], ['confirm', { open: ['Private'], missing: [] }]);
    act = () => undefined;
    // The question itself could not be saved: it is tried again, without another change.
    send(finder, vault.move('Old', 'Private'));
    assert.deepEqual([await yes(finder, 'Private'), await state(), calls.at(-1)], [true, 'ready', { open: [], missing: [] }]);
  }
  // Something changes while the answer is being saved, so it is another question by then.
  send(finder, vault.move('Private', 'Old'));
  assert.equal(await state(), 'confirm');
  let times = 0;
  act = async () => { if (!times++) { await null; send(finder, vault.move('Old', 'Older')); } };
  assert.deepEqual([await yes(finder, 'Private'), await state(), calls.at(-1)], [false, 'confirm', { open: ['Private'], missing: [] }]);
  act = () => undefined;
  assert.deepEqual([await yes(finder, 'Private'), await state(), calls.at(-1)], [true, 'ready', { open: [], missing: ['Private'] }]);
  // The question could not be saved, and the next search saves it, although it opens nothing new.
  act = () => { throw new Error('x'); };
  vault.put('Private/x.md', SECRET); finder.changed('Private/x.md');
  await finder.ready();
  send(finder, vault.move('Private', 'Other')); await finder.ready();
  calls.length = 0; act = () => undefined;
  assert.deepEqual([await state(), calls], ['confirm', [{ open: ['Private'], missing: [] }]]);
  // Closing is no change. The lists are needed at the next start.
  const { length } = calls;
  finder.close();
  assert.equal(calls.length, length);
  // After that the lists count again.
  finder.use({ ...bounds, excluded: ['Gone'], missing: ['Gone'] });
  assert.equal(await state(), 'ready');
});

test('a note is opened only if the disk still has what is excluded, before and after it is read', async () => {
  const vault = await start({ 'Private/x.md': SECRET, 'Work/a.md': PLAIN }, ['Private']), { shelf, finder } = vault, { gone, read } = shelf, lost = () => ['Private'];
  shelf.asked.length = 0; shelf.gone = lost;
  assert.deepEqual([await finder.open('Work/a.md'), shelf.asked], [undefined, []]);
  shelf.gone = gone;
  assert.equal(await yes(finder, 'Private'), true);
  assert.equal((await finder.open('Work/a.md'))!.text, PLAIN);
  shelf.read = async (path, may) => { const text = await read(path, may); shelf.gone = lost; return text; };
  assert.equal(await finder.open('Work/a.md'), undefined);
});

test('what is taken out of a renamed folder while he is asked is shown too, in whatever order the events come', async () => {
  for (const order of [0, 1]) {
    const vault = await start({ 'Private/x.md': SECRET, 'Private/y.md': SECRET }, ['Private']), events = vault.move('Private', 'Old');
    send(vault.finder, order ? events.reverse() : events);
    assert.deepEqual((await vault.step('Old/x.md', 'Open/x.md')).questions![0]!.now, ['Old', 'Open/x.md']);
    assert.deepEqual((await vault.step('Old', 'Older')).questions![0]!.now, ['Older', 'Open/x.md']);
  }
});

test('a folder is named only if a note in it may be used now', async () => {
  const vault = await start({ 'Private/x.md': SECRET, 'Work/a.md': PLAIN, 'Work/Deep/b.md': PLAIN, 'Shut/c.md': '---\ncrosscheck-context: false\n---\nheron', 'Chat/d.md': '---\ncrosscheck: 1\n---\nheron' }, ['Private']), { finder, shelf } = vault;
  const held = (only?: string[]) => ['Private', 'Work', 'Work/Deep', 'Shut', 'Chat', 'Wor', 'Gone', ''].filter(folder => finder.holds(folder, only));
  assert.deepEqual([held(), held(['Work/Deep']), held([])], [['Work', 'Work/Deep'], ['Work', 'Work/Deep'], []]);
  // It changes, and what the index has of it is from before, while it waits and while it is read.
  const { read } = shelf;
  let go = () => {}, begun = () => {};
  const at = new Promise<void>(done => { begun = done; });
  shelf.read = async (path, may) => { begun(); await new Promise<void>(done => { go = done; }); return read(path, may); };
  shelf.files['Work/Deep/b.md'] = '---\ncrosscheck-context: false\n---\nheron'; finder.changed('Work/Deep/b.md');
  assert.deepEqual(held(), ['Work']);
  await at;
  assert.deepEqual(held(), ['Work']);
  shelf.read = read; go(); await finder.ready();
  assert.deepEqual(held(), ['Work']);
  // Gone, asked about, unreadable, off.
  vault.remove('Work/a.md'); finder.changed('Work/a.md');
  assert.deepEqual(held(), []);
  vault.put('Work/a.md', PLAIN); finder.changed('Work/a.md'); await finder.ready();
  assert.deepEqual(held(), ['Work']);
  send(finder, vault.move('Private', 'Old'));
  assert.deepEqual(held(), []);
  await yes(finder, 'Private'); await finder.ready();
  assert.deepEqual(held(), ['Work']);
  const { notes } = shelf;
  shelf.notes = () => { throw new Error('x'); }; finder.changed('Work/a.md');
  assert.deepEqual(held(), []);
  shelf.notes = notes; finder.use();
  assert.deepEqual(held(), []);
});

test('the open questions can be asked for at any time, without waiting', async () => {
  for (const more of [{}, OFF]) {
    const { finder, move, shelf, kept } = await start({ 'Private/x.md': SECRET, 'Work/a.md': PLAIN }, ['Private'], more), waits = [{ entry: 'Private', why: 'moved', now: ['Old'] }];
    assert.deepEqual([plain(finder.doubts()), finder.safe()], [[], !('whole' in more)]);
    send(finder, move('Private', 'Old'));
    assert.deepEqual([plain(finder.doubts()), finder.safe(), kept.open], [waits, false, ['Private']]);
    const answer = yes(finder, 'Private');
    assert.deepEqual([plain(finder.doubts()), finder.safe()], [waits, false]);
    await answer;
    assert.deepEqual([plain(finder.doubts()), finder.safe()], [[], !('whole' in more)]);
    finder.changed('Work/a.md'); shelf.notes = () => { throw new Error('Private'); };
    assert.throws(() => finder.doubts(), { message: 'The list of notes in the vault could not be read.' });
    finder.use();
    assert.deepEqual([plain(finder.doubts()), finder.safe()], [[], false]);
  }
});

test('the disk is asked for exactly this name', () => {
  const root = mkdtempSync(join(tmpdir(), 'crosscheck-look-'));
  try {
    mkdirSync(join(root, 'Priv\u00e1te', 'Labs'), { recursive: true }); writeFileSync(join(root, 'Priv\u00e1te', 'x.md'), 'x'); mkdirSync(join(root, 'WORK'));
    const look = diskLook(root), not = ['Private', 'priv\u00e1te', 'Work', 'Priv\u00e1te/X.md', 'Priv\u00e1te/x.md/y', 'Gone/x.md', '..', '.', ''];
    assert.deepEqual(look(['Priv\u00e1te', 'Priva\u0301te/Labs', 'Priv\u00e1te/x.md', 'WORK', ...not]), not);
    assert.throws(() => diskLook(join(root, 'Gone'))(['x']), { message: 'This folder cannot be read.' });
  } finally { rmSync(root, { recursive: true }); }
});

/** The changes over time that a reviewer went through, with what was once excluded in S. Only an answer may ever open it. */
test('a list of changes over time, with and without the events', async () => {
  const S = SECRET, Z = PLAIN;
  type Step = [string, string | null] | 'confirm';
  const list: [Record<string, string>, string[], Step[], string, string?][] = [
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old']], 'confirm'],
    [{ 'Health/x.md': S, 'Health.md': Z }, ['Health'], [['Health', 'Health old']], 'confirm'],
    [{ 'Diary.md': S, 'Diary/y.md': Z }, ['Diary'], [['Diary.md', 'Diary old.md']], 'confirm'],
    [{ 'Diary.md': S }, ['Diary'], ['confirm', ['Diary.md', 'Diary old.md']], 'ready confirm'],
    [{ 'Diary.md': S, 'Diary/y.md': Z }, ['Diary.md'], [['Diary.md', 'Diary old.md']], 'confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old'], ['Private/new.md', 'NEW']], 'confirm confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old'], ['Private.md', 'NEW']], 'confirm confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old'], ['private./n.md', 'NEW']], 'confirm confirm'],
    [{ 'Private/x.md': S, 'Pri-vate/n.md': Z }, ['Private'], [['Private', 'Old']], 'confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old'], 'confirm', ['Old', 'Private'], ['Private', 'Old']], 'confirm ready+S ready confirm'],
    // Without the event nobody knows that it is the same folder.
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'PRIVATE']], 'ready', 'confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Work/Private']], 'confirm'],
    [{ 'Work/Private/x.md': S }, ['Work/Private'], [['Work', 'Job']], 'confirm'],
    [{ 'Work/Private/x.md': S, 'Job/Private/n.md': Z }, ['Work/Private'], [['Work', 'Job']], 'confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', null], 'confirm', ['Private/n.md', 'NEW']], 'confirm ready ready'],
    [{ 'Private/x.md': S }, ['Private/*'], [['Private', 'Old']], 'confirm'],
    [{ 'Private/x.md': S, 'Private.md': Z }, ['Private/*'], [['Private', 'Old']], 'confirm'],
    [{ 'Private/x.md': S, 'Private.md': Z }, ['Private/'], [['Private', 'Old']], 'confirm'],
    [{ 'Private/x.md': S, 'Bank/n.md': Z }, ['Private', 'Bank'], [['Private', 'Old']], 'confirm'],
    [{ 'Private/x.md': S }, ['Private', 'private/'], [['Private', 'Old']], 'confirm'],
    [{ 'Private/x.md': S, 'private/n.md': Z }, ['Private'], [['Private', 'Old']], 'confirm'],
    [{ 'Private/x.md': S, 'Trips/n.md': Z }, ['Private'], [['Private', 'tmp'], ['Trips', 'Private'], ['tmp', 'Trips']], 'confirm confirm confirm'],
    [{ 'Diary.md': S }, ['Diary.md'], [['Diary.md', 'Diary/Diary.md']], 'confirm'],
    [{ 'Diary.md': S }, ['Diary'], ['confirm', ['Diary.md', 'Diary2/Diary.md']], 'ready confirm'],
    // The same names are no answer, only the event that brings the same thing back.
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old'], ['Private/x.md', 'NEW']], 'confirm confirm'],
    [{ 'Health.md': S }, ['Health.md'], [['Health.md', 'Old.md'], ['Health.md', 'NEW']], 'confirm confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', null], ['Private/x.md', 'NEW']], 'confirm confirm'],
    // Its folder stays, or it comes back.
    [{ 'Private/x.md': S }, ['Private'], [['Private/x.md', 'Other/x.md']], 'confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old'], ['Old', 'Private'], 'confirm'], 'confirm confirm ready'],
  ];
  for (const [files, excluded, steps, wanted, silent] of list) for (const events of [true, false]) for (const during of [false, true]) {
    const vault = await start({ 'Other/y.md': Z, ...files }, excluded), said: string[] = [];
    for (const step of steps) {
      if (step === 'confirm') for (const entry of excluded) await yes(vault.finder, entry);
      else {
        const under = during ? vault.finder.find(asking('heron')) : undefined, [from, to] = step;
        if (to === 'NEW') { vault.put(from, Z); if (events) vault.finder.changed(from); }
        else if (to === null) vault.remove(from);
        else { const moved = vault.move(from, to); if (events) send(vault.finder, moved); }
        if (under && !said.at(-1)?.includes('S')) ok(!(await under).notes.some(note => note.text.includes(S)));
      }
      const { state, open } = await vault.state();
      said.push(state + (open.includes(S) ? '+S' : ''));
    }
    assert.equal(said.join(' '), events ? wanted : silent ?? wanted, JSON.stringify([files, excluded, steps, events, during]));
  }
});

test('an answer counts only for the question he saw', async () => {
  const fresh = async () => { const vault = await start({ 'Private/x.md': SECRET, 'Private/y.md': SECRET, 'Work/a.md': PLAIN }, ['Private']); send(vault.finder, vault.move('Private', 'Old')); return { vault, seen: vault.finder.doubts()[0]! }; };
  // It moves on, or what it still names changes while the suggestion stays the same.
  let { vault, seen } = await fresh();
  send(vault.finder, vault.move('Old', 'Older'));
  assert.deepEqual([await vault.finder.confirm('Private', seen.print), (await vault.state()).open], [false, []]);
  vault = await start({ 'Private/x.md': SECRET, 'Private/y.md': SECRET }, ['Private']);
  await vault.step('Private/x.md', 'Open/x.md');
  for (const change of [() => vault.put('Private/new.md', SECRET), () => vault.remove('Private/y.md')]) {
    const [before] = vault.finder.doubts();
    change(); vault.finder.changed('Private/new.md');
    const [after] = vault.finder.doubts();
    assert.deepEqual([after!.now, await vault.finder.confirm('Private', before!.print)], [before!.now, false]);
  }
  assert.equal(await yes(vault.finder, 'Private'), true);
  // There and back reads the same, but is not the same.
  ({ vault, seen } = await fresh());
  send(vault.finder, [...vault.move('Old', 'Other'), ...vault.move('Other', 'Old')]);
  assert.deepEqual([vault.finder.doubts()[0]!.now, await vault.finder.confirm('Private', seen.print)], [seen.now, false]);
  const [now] = vault.finder.doubts();
  // Missing or no print at all, or of another exclusion. Without a second argument it does not even compile.
  for (const bad of [undefined, null, '', 0, true, {}, [now!.print], now!.print.slice(1)]) assert.equal(await vault.finder.confirm('Private', bad as never), false);
  // @ts-expect-error
  assert.equal(await vault.finder.confirm('Private'), false);
  assert.equal(await vault.finder.confirm('Work', now!.print), false);
  // Unchanged, also after new settings, or after changes elsewhere.
  vault.put('Work/b.md', PLAIN); vault.finder.changed('Work/b.md');
  await vault.use({ chats: true });
  assert.deepEqual([await vault.finder.confirm('Private', now!.print), (await vault.state()).state], [true, 'ready']);
  // One from before a restart counts no more.
  await vault.step('Work', 'Private');
  await vault.step('Private', 'Older');
  const [last] = vault.finder.doubts(), next = await vault.again();
  assert.deepEqual([(await next.state()).state, await next.finder.confirm('Private', last!.print)], ['confirm', false]);
});

test('two presses, and changes while the answer is being saved', async () => {
  const fresh = async () => {
    const vault = world({ 'Private/x.md': SECRET, 'Work/a.md': PLAIN }), saved: Saved[] = [], held: (() => void)[] = [];
    let slow = false;
    const finder = new Finder(vault.shelf, { save: lists => { saved.push(lists); return slow ? new Promise<void>(done => held.push(done)) : undefined; } });
    finder.use({ ...WHOLE, excluded: ['Private', 'Work'], fixed: [] }); await finder.ready();
    send(finder, vault.move('Private', 'Old'));
    saved.length = 0; slow = true;
    return { vault, finder, saved, print: finder.doubts()[0]!.print, go: async () => { slow = false; for (const done of held.splice(0)) done(); }, turn: () => new Promise(done => setImmediate(done)) };
  };
  // Only the one that was saved says so. One write is enough.
  let { vault, finder, saved, print, go, turn } = await fresh();
  const both = [finder.confirm('Private', print), finder.confirm('Private', print)];
  await turn(); await go();
  assert.deepEqual([await Promise.all(both), saved, finder.doubts()], [[true, false], [{ open: [], missing: ['Private'] }], []]);
  // There and back in the meantime.
  ({ vault, finder, saved, print, go, turn } = await fresh());
  let answer = finder.confirm('Private', print);
  await turn(); send(finder, [...vault.move('Old', 'Other'), ...vault.move('Other', 'Old')]); await go();
  assert.deepEqual([await answer, finder.doubts().length, saved.at(-1)], [false, 1, { open: ['Private'], missing: [] }]);
  // Something else opens in the meantime. That is written at once, and the answer after it.
  ({ vault, finder, saved, print, go, turn } = await fresh());
  answer = finder.confirm('Private', print);
  await turn(); send(finder, vault.move('Work', 'Job'));
  assert.deepEqual(saved.at(-1), { open: ['Private', 'Work'], missing: [] });
  await go();
  assert.deepEqual([await answer, saved.at(-1), finder.doubts().map(one => one.entry)], [true, { open: ['Work'], missing: ['Private'] }, ['Work']]);
  // Closed in the meantime.
  ({ finder, print, go, turn } = await fresh());
  answer = finder.confirm('Private', print);
  await turn(); finder.close(); await go();
  assert.equal(await answer, false);
});

/** What another program does: Obsidian lists the new paths first and drops the old ones later, and tells only of that. */
async function silently({ shelf, dirs, move, finder }: Awaited<ReturnType<typeof start>>, from: string, to: string) {
  const before = [shelf.notes(), shelf.folders()] as const, events = move(from, to), { notes, folders } = shelf;
  shelf.notes = () => [...new Set([...before[0], ...notes()])]; shelf.folders = () => [...new Set([...before[1], ...folders()])];
  for (const [, path] of events) finder.changed(path);
  await finder.ready();
  shelf.notes = notes; shelf.folders = folders;
  for (const [path] of events) finder.changed(path);
  await finder.ready();
}

test('if a part of what an exclusion covered is gone and nobody knows where, a correction only adds, and only his answer ends the question', async () => {
  const work = { 'Work/a.md': PLAIN }, cases: [string, Record<string, string>, [string, string, boolean?][], Partial<Question>][] = [
    // The last word of a move says whether Obsidian did it.
    ['A', { 'Health/h.md': SECRET, 'Health.md': SECRET }, [['Health', 'Old']], { why: 'note', now: ['Health', 'Health.md'] }],
    ['B', { 'Health/h.md': SECRET, 'Health/y.md': SECRET }, [['Health/y.md', 'Work/y.md', true], ['Health', 'Old']], { why: 'moved', now: ['Health', 'Work/y.md'] }],
    ['the other way round', { 'Health/h.md': SECRET, 'Health/Deep/y.md': SECRET }, [['Health/Deep', 'Old'], ['Health', 'Older', true]], { why: 'moved', now: ['Health', 'Older'] }],
    ['two moves in a row', { 'Health/h.md': SECRET }, [['Health', 'Old', true], ['Old', 'Older']], { why: 'moved', now: ['Health', 'Old'] }],
    ['a part of what was moved', { 'Health/h.md': SECRET, 'Health/Deep/y.md': SECRET }, [['Health', 'Old', true], ['Old/Deep', 'Deep']], { why: 'moved', now: ['Health', 'Old'] }],
    ['two names that are one', { 'Health/Deep/y.md': SECRET, 'Health/deep/y.md': SECRET }, [['Health/deep', 'Deep']], { why: 'other', now: ['Health'] }],
  ];
  for (const [name, files, moves, expected] of cases) {
    const it = await start({ ...files, ...work }, ['Health']), only = async (why: string) => assert.deepEqual((await it.state()).open, [], `${name}: ${why}`);
    assert.deepEqual(it.finder.doubts(), [], name);
    for (const [from, to, own] of moves) { if (own) await it.step(from, to); else await silently(it, from, to); await only(`${from} is ${to}`); }
    const [question] = it.finder.doubts();
    assert.deepEqual(plain([question!]), [{ entry: 'Health', unknown: true, ...expected }], name);
    await it.use({ excluded: question!.now });
    await only('corrected');
    const again = it.finder.doubts().find(one => one.entry === 'Health')!;
    assert.equal(again.unknown, true, name);
    // After a restart nothing is known of before, so the same holds for it.
    const next = await it.again({ excluded: question!.now } as Partial<Bounds>);
    assert.ok(next.finder.doubts().every(one => one.unknown && one.now.includes(one.entry)), name);
    assert.deepEqual((await next.state()).open, [], `${name}: after a restart`);
    for (const one of next.finder.doubts()) assert.equal(await next.finder.confirm(one.entry, one.print), true, `${name}: ${one.entry} (${one.why})`);
    assert.equal((await next.state()).state, 'ready', name);
    // He is not asked again, and the exclusion still covers what has its name.
    const last = await next.again({ excluded: question!.now });
    assert.deepEqual([last.finder.doubts(), (await last.state()).state], [[], 'ready'], name);
    last.put('Health/new.md', 'heron new secret');
    last.finder.changed('Health/new.md');
    assert.ok(!(await last.state()).open.includes('heron new secret'), name);
    if (name === 'A') assert.equal(await last.finder.open('Health.md'), undefined);
  }
});

test('what he is told to exclude instead never frees what is still covered', async () => {
  const P = { 'P/x.md': SECRET, 'P/y.md': SECRET }, cases: [string, Record<string, string>, Event[], string[]][] = [
    ['P', P, [['P', 'O'], ['O/x.md', 'P/x.md']], ['O', 'P']],
    ['P', P, [['P', 'O'], ['O', 'P']], ['P']],
    ['P', P, [['P/x.md', 'x.md'], ['x.md', 'P/x.md']], ['P']],
    ['P.md', { 'P.md': SECRET }, [['P.md', 'O.md'], ['O.md', 'P.md']], ['P.md']],
    ['P', { 'P.md': SECRET }, [['P.md', 'O.md'], ['O.md', 'P.md']], ['P.md']],
    ['A.md', { 'A.md': SECRET, 'a.md': SECRET }, [['A.md', 'B.md']], ['A.md', 'B.md']],
    ['Diary', { 'Diary.md': SECRET, 'Diary/y.md': SECRET }, [['Diary.md', 'Diary old.md']], ['Diary', 'Diary old.md']],
    ['Private', { 'Private/x.md': SECRET, 'private/y.md': SECRET }, [['Private', 'Old']], ['Old', 'Private']],
  ];
  for (const [entry, files, moves, now] of cases) for (const restart of [false, true]) {
    let vault = await start({ ...files, 'Work/a.md': PLAIN }, [entry]);
    if (vault.finder.doubts().length) assert.equal(await yes(vault.finder, entry), true);
    for (const [from, to] of moves) send(vault.finder, vault.move(from, to));
    if (restart) vault = await vault.again();
    const [seen] = vault.finder.doubts();
    // After a restart the new places are not known, only what is still there, so the exclusion always stays.
    assert.deepEqual([seen!.now, seen!.unknown], restart ? [[entry, ...now.filter(path => path === `${entry}.md` && path in vault.shelf.files)], true] : [now, undefined], `${entry} ${JSON.stringify(moves)}`);
    if (restart) continue;
    await vault.use({ excluded: seen!.now });
    // The one press is enough, because it is still the question he saw.
    assert.equal(await vault.finder.corrected(entry, seen!.print), true);
    assert.deepEqual([(await vault.state()).state, (await vault.state()).open], ['ready', [PLAIN]]);
  }
  // If it looks different by then, the old press does not count.
  const vault = await start({ ...P, 'Work/a.md': PLAIN }, ['P']);
  await vault.step('P/x.md', 'x.md');
  const [seen] = vault.finder.doubts();
  await vault.use({ excluded: seen!.now });
  await vault.step('P/y.md', 'y.md');
  assert.deepEqual([await vault.finder.confirm('P', seen!.print), (await vault.state()).state], [false, 'confirm']);
  // Many notes in one folder are that folder. At the top of the vault there is none.
  for (const [count, to, now] of [[10, 'Open/', 11], [11, 'Open/', 2], [11, '', 12]] as const) {
    const many = await start(Object.fromEntries(Array.from({ length: count }, (_, i) => [`P/n${i}.md`, SECRET])), ['P']);
    for (let i = 0; i < count; i++) {
      send(many.finder, many.move(`P/n${i}.md`, `${to}n${i}.md`));
      if (!i) assert.deepEqual([many.kept.open, many.kept.times], [['P'], 1], 'first write is immediate');
    }
    const { questions } = await many.state();
    assert.deepEqual([questions![0]!.now.length, questions![0]!.now.includes('Open'), many.kept.times], [now, now === 2, 2]);
  }
});

test('three thousand descendants moved together do not cause three thousand saves', async () => {
  const many = await start(Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`P/n${i}.md`, SECRET])), ['P']);
  send(many.finder, many.move('P', 'Open'));
  assert.deepEqual([many.kept.open, many.kept.times], [['P'], 1]);
  await many.finder.ready();
  assert.ok(many.kept.times <= 2);
});

/** A vault on the disk, listed as Obsidian does: these two spaces as an ordinary one, accents in one piece. The list is from the last `sync`. */
function onDisk(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'crosscheck-vault-')), listed = (path: string) => path.replace(/[\u00a0\u202f]/g, ' ').normalize('NFC');
  let real = new Map<string, string>();
  const walk = (dir = '', out = new Map<string, string>()) => { for (const one of readdirSync(join(root, dir), { withFileTypes: true })) { const path = dir ? `${dir}/${one.name}` : one.name; out.set(listed(path), path); if (one.isDirectory()) walk(path, out); } return out; };
  const shelf = shelfOf({}), put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  const isNote = (path: string) => path.endsWith('.md');
  shelf.notes = () => [...real.keys()].filter(isNote); shelf.folders = () => [...real.keys()].filter(path => !isNote(path));
  shelf.gone = diskLook(root); shelf.links = () => ({});
  // By the path it has on the disk now, if the list is behind.
  shelf.read = async (path, may) => { const text = readFileSync(join(root, real.get(path)!), 'utf8'); return may(opening(text)) ? text : null; };
  const texts = () => Object.fromEntries([...walk()].filter(([path]) => isNote(path)).map(([path, at]) => [path, readFileSync(join(root, at), 'utf8')]));
  const vault = { root, shelf, put, listed, walk, texts, list: () => [...real.keys()], sync() { real = walk(); }, end() { rmSync(root, { recursive: true, force: true }); },
    rename(from: string, to: string) { mkdirSync(dirname(join(root, to)), { recursive: true }); renameSync(join(root, from), join(root, to)); } };
  for (const [path, text] of Object.entries(files)) put(path, text);
  vault.sync();
  return vault;
}

test('an exclusion that the disk spells another way than Obsidian is confirmed once', async () => {
  for (const [space, name] of [['\u00a0', 'My Diary'], ['\u202f', 'My Diary'], ['\u0301', 'Cafe\u0301']] as const) for (const kind of ['folder', 'note', 'inside'] as const) {
    const real = name.replace(' ', space), entry = kind === 'inside' ? 'Private' : `${name.normalize('NFC')}${kind === 'note' ? '.md' : ''}`, file = kind === 'note' ? `${real}.md` : kind === 'folder' ? `${real}/x.md` : `Private/${real}/${real}.md`;
    const vault = onDisk({ [file]: SECRET, 'Private/z.md': SECRET, 'Work/a.md': PLAIN });
    try {
      const finder = new Finder(vault.shelf, { patience: 30 }), state = async () => { await finder.ready(); const { state, notes } = await finder.find(asking('heron')); return [state, notes.some(note => note.path === vault.listed(file)), finder.safe()]; };
      finder.use({ ...WHOLE, excluded: [entry], fixed: [], open: [entry] });
      assert.deepEqual(await state(), ['confirm', false, false]);
      assert.equal(await yes(finder, entry), true);
      // It stays so, however often he asks.
      for (let i = 0; i < 3; i++) { assert.deepEqual(await state(), ['ready', false, true], `${JSON.stringify(real)} ${kind}`); finder.changed('Work/a.md'); }
      // It is really gone.
      rmSync(join(vault.root, kind === 'inside' ? 'Private' : file.split('/')[0]!), { recursive: true });
      assert.equal(finder.safe(), false);
      assert.deepEqual(await state(), ['confirm', false, false]);
      finder.close();
    } finally { vault.end(); }
  }
  // Two names that are one for Obsidian: nobody can tell which one is there. It asks after every answer, until one is renamed.
  const vault = onDisk({ 'My Diary/x.md': SECRET, 'My\u00a0Diary/y.md': SECRET, 'Work/a.md': PLAIN });
  try {
    assert.deepEqual(diskLook(vault.root)(['My Diary']), ['My Diary']);
    const finder = new Finder(vault.shelf, { patience: 30 });
    finder.use({ ...WHOLE, excluded: ['My Diary'], fixed: [] });
    for (let i = 0; i < 3; i++) { await finder.ready(); assert.deepEqual([finder.safe(), (await finder.find(asking('heron'))).state], [false, 'confirm']); assert.equal(await yes(finder, 'My Diary'), true); }
    vault.rename('My\u00a0Diary', 'Old'); vault.sync(); finder.changed('Old/y.md');
    if (finder.doubts().length) assert.equal(await yes(finder, 'My Diary'), true);
    await finder.ready();
    assert.deepEqual([finder.safe(), (await finder.find(asking('heron'))).state], [true, 'ready']);
    finder.close();
  } finally { vault.end(); }
});

test('what is missing inside an exclusion: nothing is given out, and he is asked only if the list does not follow', async () => {
  const fresh = async (patience?: number) => {
    const vault = onDisk({ 'Private/x.md': SECRET, 'Private/Sub/y.md': SECRET, 'Work/a.md': PLAIN }), finder = new Finder(vault.shelf, { patience });
    finder.use({ ...WHOLE, excluded: ['Private'], fixed: [] }); await finder.ready();
    return { vault, finder };
  };
  // He renames or deletes it himself, and the disk is a moment ahead.
  for (const [from, to, asks] of [['Private/x.md', 'Private/z.md', false], ['Private/Sub', 'Private/Sub 2', false], ['Private/x.md', undefined, true]] as const) {
    const { vault, finder } = await fresh();
    try {
      if (to) vault.rename(from, to); else rmSync(join(vault.root, from));
      assert.deepEqual([finder.safe(), await finder.open('Work/a.md'), finder.doubts()], [false, undefined, []]);
      const under = finder.find(asking('heron'));
      await new Promise(done => setTimeout(done, 60));
      const before = vault.list(); vault.sync();
      if (to) for (const path of before) if (path === from || inside(path, from)) { finder.renamed(path, to + path.slice(from.length)); if (path.endsWith('.md')) { finder.changed(path); finder.changed(to + path.slice(from.length)); } }
      if (!to) finder.changed(from);
      const { state, notes } = await under;
      assert.deepEqual([state, notes.map(note => note.text), finder.safe()], [asks ? 'confirm' : 'ready', asks ? [] : [PLAIN], !asks]);
      finder.close();
    } finally { vault.end(); }
  }
  // Another program takes it out. The new place is listed first.
  for (const [from, to, file] of [['Private/x.md', 'Work/x.md', 'Work/x.md'], ['Private/Sub', 'Sub', 'Sub/y.md']] as const) {
    const { vault, finder } = await fresh(80);
    try {
      vault.rename(from, to);
      const old = vault.list(), { folders, notes } = vault.shelf; vault.sync();
      vault.shelf.notes = () => [...new Set([...notes(), ...old.filter(path => path.endsWith('.md'))])]; vault.shelf.folders = () => [...new Set([...folders(), ...old.filter(path => !path.endsWith('.md'))])];
      finder.changed(file);
      const since = performance.now();
      const { state, questions } = await finder.find(asking('heron'));
      assert.deepEqual([state, plain(questions), await finder.open(file), finder.safe()], ['confirm', [{ entry: 'Private', why: 'other', now: ['Private'], unknown: true }], undefined, false]);
      ok(performance.now() - since < 1500);
      // The list still does not follow. His answer counts all the same.
      assert.equal(await yes(finder, 'Private'), true);
      for (let i = 0; i < 3; i++) { await finder.ready(); assert.equal((await finder.find(asking('heron'))).state, 'ready'); await new Promise(done => setTimeout(done, 50)); }
      // It was back, so it asks again when it is gone again.
      vault.rename(to, from); assert.equal(finder.safe(), true);
      vault.rename(from, to); assert.equal(finder.safe(), false);
      finder.close();
    } finally { vault.end(); }
  }
});

/**
 * Real folders, changed by Obsidian, with its events in any order, or by another program, with the list behind. Nobody answers, so what was once excluded never comes out.
 * The same without exclusions finds it.
 */
test('real folders change again and again, and nobody answers', async () => {
  const next = chance(Number(process.env.SEED ?? 5)), pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const NAMES = ['Health', 'health', 'Health old', 'My\u00a0Diary', 'My\u202fPlan', 'Cafe\u0301', 'Work', 'Open'], place = () => [...Array.from({ length: Math.floor(next() * 3) }, () => pick(NAMES)), pick(NAMES)].join('/');
  const count = { steps: 0, other: 0, late: 0, news: 0, restarts: 0, stopped: 0, free: 0, confirmed: 0 };
  for (let round = 0; round < 60; round++) {
    const vault = onDisk({}), log: string[] = [];
    try {
      const add = (text: string) => { const path = `${place()}.md`, dir = vault.listed(path), there = [...vault.walk().keys()]; if (there.some(one => one === dir || inside(one, dir) || (inside(dir, one) && one.endsWith('.md')))) return; for (const part of above(path)) if (there.includes(vault.listed(part)) && vault.walk().get(vault.listed(part)) !== part) return; vault.put(path, text); log.push(`new ${path}`); return dir; };
      for (let i = 0; i < 7; i++) add(`heron number${i}`);
      vault.sync();
      const entry = pick(vault.list()), gate = new Gate({ ...WHOLE, excluded: [entry], fixed: [], missing: [] }), secret = new Set<string>();
      const covered = () => { for (const [path, text] of Object.entries(vault.texts())) if (gate.closes(path)) secret.add(text); };
      let kept: Saved = { open: [], missing: [] };
      const begin = async () => { const finder = new Finder(vault.shelf, { patience: 5, save: lists => { kept = lists; } }); finder.use({ ...WHOLE, excluded: [entry], fixed: [], ...kept }); await finder.ready(); return finder; };
      let finder = await begin();
      const free = new Finder(vault.shelf, {}); free.use({ ...WHOLE, excluded: [], fixed: [] });
      covered(); log.push(`excluded ${JSON.stringify(entry)}`);
      const say = (...paths: string[]) => { for (const each of [finder, free]) for (const path of paths) each.changed(path); };
      const look = async () => {
        for (const path of vault.list().filter(path => path.endsWith('.md'))) { const read = await finder.open(path); ok(!read || !secret.has(read.text), `open ${path}\n${log.join('\n')}`); if (await free.open(path)) count.free++; }
        const { state, notes } = await finder.find(asking('heron'));
        for (const note of notes) ok(!secret.has(note.text), `find ${note.path}\n${log.join('\n')}`);
        if (state === 'confirm') count.stopped++;
        return state;
      };
      const follow = () => { const old = vault.list(); vault.sync(); const now = vault.list(); say(...[...old.filter(path => !now.includes(path)), ...now.filter(path => !old.includes(path))].filter(path => path.endsWith('.md'))); };
      let state = await look();
      for (let step = 0; step < 5; step++) {
        const walked = vault.walk(), all = [...walked.keys()], named = all.filter(path => path === entry || inside(path, entry) || inside(entry, path)), what = next();
        if (what < 0.7) {
          const from = pick(next() < 0.6 && named.length ? named : all), to = `${place()}${from.endsWith('.md') ? '.md' : ''}`, goal = vault.listed(to);
          // A disk that takes two spellings for one can already have it.
          if (existsSync(join(vault.root, to)) || goal === from || inside(goal, from) || all.some(path => path === goal || inside(path, goal)) || (process.platform === 'win32' && to.toLowerCase().startsWith(`${from.toLowerCase()}/`)) || above(to).some(part => { const at = walked.get(vault.listed(part)); return at !== undefined && at !== part; })) continue;
          log.push(`${from} > ${to}`);
          if (what < 0.35) {
            follow(); vault.rename(walked.get(from)!, to); vault.sync();
            const events = all.filter(path => path === from || inside(path, from)).map(path => [path, goal + path.slice(from.length)] as Event);
            if (next() < 0.5) events.reverse();
            for (const each of [finder, free]) send(each, events);
          } else {
            vault.rename(walked.get(from)!, to); log.push('by another program'); count.other++;
            if (next() < 0.5) { state = await look(); count.late++; }
            // Something new takes the old name before Obsidian has seen anything.
            if (next() < 0.3) { state = await look(); const at = walked.get(from)!; vault.put(at.endsWith('.md') ? at : `${at}/new.md`, `heron new${count.steps}`); log.push(`and ${from} is new`); }
            state = await look();
            follow();
          }
        } else if (what < 0.9) { const path = add(`heron new${count.steps}`); if (path) { follow(); count.news++; } }
        else { finder.close(); vault.sync(); finder = await begin(); count.restarts++; log.push('restart'); }
        count.steps++;
        state = await look(); covered();
        for (const text of Object.values(vault.texts())) if (secret.has(text)) ok(!(await finder.find(asking('heron'))).notes.some(note => note.text === text), log.join('\n'));
      }
      // Then he does, and as long as nothing changes that is all.
      follow(); await finder.ready();
      if (await look() === 'confirm' && !(await finder.find(asking('heron'))).unreadable.length) {
        for (const { entry } of finder.doubts()) assert.equal(await yes(finder, entry), true, log.join('\n'));
        for (let i = 0; i < 2; i++) { await finder.ready(); assert.equal((await finder.find(asking('heron'))).state, 'ready', log.join('\n')); }
        count.confirmed++;
      }
      finder.close(); free.close();
    } finally { vault.end(); }
  }
  if (process.env.SEED) console.log(JSON.stringify(count));
  ok(Object.values(count).every(many => many > 9), JSON.stringify(count));
});

/**
 * He excludes something and then changes the vault again and again. Whatever was once protected stays refused, or everything stops.
 * The one way out is his answer. Any other fails the test. An answer opens only what it says.
 */
test('no change to the vault opens a note that was protected, in whatever order the events come', async () => {
  const next = chance(Number(process.env.SEED ?? 23)), pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const mixed = <T>(list: T[]) => { const out = [...list]; for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; } return out; };
  const NAMES = ['Health', 'health', 'Health ', 'Health.', 'He alth', 'He\u0301alth', 'H\u00e9alth', 'Health old', 'Work', 'work', 'Plan', 'Open'];
  const place = () => [...Array.from({ length: Math.floor(next() * 3) }, () => pick(NAMES)), pick(NAMES)].join('/');
  const count = { steps: 0, stopped: 0, refused: 0, swaps: 0, taken: 0, confirmed: 0, corrected: 0, removed: 0, silent: 0, restarts: 0 };
  for (let round = 0; round < 250; round++) {
    const files: Record<string, string> = {};
    for (let i = 0; i < 8; i++) files[`${place()}.md`] = `heron number${i}`;
    // Two finders over two vaults that change alike. One hears of each change at once, the other of all of them at the end.
    const both = [world(files), world(files)], [one, two] = both as [ReturnType<typeof world>, ReturnType<typeof world>], things = () => [...one.dirs, ...Object.keys(one.shelf.files)];
    const real = pick(things()), first = one.dirs.has(real) && next() < 0.3 ? `${real}${pick(['/', '/*'])}` : real, kept: Saved[] = [{ open: [], missing: [] }, { open: [], missing: [] }], finders: Finder[] = [];
    let excluded = next() < 0.3 ? [...new Set([first, pick(things())])] : [first];
    const bounds = (i: number) => ({ ...WHOLE, excluded, fixed: [], ...kept[i]! }), covered = (list: string[]) => { const gate = new Gate({ ...WHOLE, excluded: list, fixed: [], missing: [] }); return Object.keys(one.shelf.files).filter(path => gate.closes(path)).map(path => one.shelf.files[path]!); };
    /** What went where the finder cannot know: another program did it, or it was before a restart. */
    let unknown = new Set<string>();
    const forgotten = () => { const still = covered(excluded); for (const text of guarded) if (!still.includes(text)) unknown.add(text); };
    /** Always from what was saved last. */
    const begin = async (off = false) => { for (const [i, vault] of both.entries()) { finders[i]?.close(); const finder = finders[i] = new Finder(vault.shelf, { save: lists => { kept[i] = lists; } }); finder.use({ ...bounds(i), ...off ? OFF : {} }); await finder.ready(); } };
    /** He answers until no question is left, in one of the three ways each time. */
    const answer = async () => {
      for (let times = 0; ; times++) {
        ok(times < 12, `it never ends\n${log.join('\n')}`);
        const [q, other] = finders.map(finder => finder.doubts()[0]);
        if (!q || !other) return;
        assert.equal(other.entry, q.entry);
        const { entry } = q, shut = (await finders[0]!.find(asking('heron'))).unreadable?.includes(entry), ways = [...shut ? [] : ['confirm'], ...q.now.length && other.now.length ? ['correct'] : [], ...shut || next() < 0.2 ? ['remove'] : []], how = pick(ways);
        log.push(`${how} ${JSON.stringify(q)}`);
        const allow = () => { for (const text of covered([...q.now, ...other.now, entry])) guarded.delete(text); };
        if (how === 'confirm') { allow(); for (const [i, finder] of finders.entries()) assert.equal(await finder.confirm(entry, [q, other][i]!.print), true, log.join('\n')); count.confirmed++; continue; }
        if (how !== 'correct') allow();
        const before = covered(excluded), rest = excluded.filter(raw => raw !== entry);
        if (how === 'remove') { excluded = rest; count.removed++; }
        else {
          // Whatever it still covers stays shut, and whatever went where the finder knows.
          for (const [i, { now }] of [q, other].entries()) {
            // The other questions are still open, and tell where the rest went.
            const after = covered([...rest, ...now, ...finders[i]!.doubts().flatMap(one => one.entry === entry ? [] : one.now)]);
            for (const text of new Set([...before, ...Object.values(one.shelf.files).filter(text => guarded.has(text) && !unknown.has(text))])) ok(after.includes(text), `freed ${text} ${JSON.stringify(now)}\n${log.join('\n')}`);
          }
          excluded = [...new Set([...rest, ...q.now, ...other.now])]; count.corrected++;
        }
        for (const [i, finder] of finders.entries()) finder.use(bounds(i));
        // If the exclusion stays, its question is the one he saw, so that he can confirm it with the same press.
        if (excluded.includes(entry) && !shut) for (const [i, finder] of finders.entries()) assert.equal(await finder.confirm(entry, [q, other][i]!.print), true, log.join('\n'));
        // Without the exclusion in the settings that alone is no answer.
        else if (!excluded.includes(entry)) for (const finder of finders) { const open = finder.doubts().some(one => one.entry === entry); ok(open, `closed without an answer\n${log.join('\n')}`); assert.equal(await (how === 'remove' ? drop : corrected)(finder, entry), true, log.join('\n')); }
        for (const finder of finders) await finder.ready();
      }
    };
    /** Only what no exclusion covers may be found now. */
    const settled = async () => {
      const { state } = await finders[0]!.find(asking('heron')), free = await open(finders[0]!, one.shelf.files), shut = covered(excluded);
      assert.deepEqual([state, free.filter(text => shut.includes(text))], ['ready', []], log.join('\n'));
      guarded = new Set(Object.values(one.shelf.files).filter(text => !free.includes(text))); unknown = new Set();
    };
    const log = [`excluded ${JSON.stringify(excluded)}`, ...Object.keys(files)], groups: Event[][] = [];
    let guarded = new Set<string>();
    await begin();
    await answer(); await settled();
    if (!excluded.length) continue;
    const tell = (finder: Finder, events: Event[]) => { for (const [from, to] of mixed(events)) { const note = to.endsWith('.md'); for (const call of mixed([() => finder.renamed(from, to), ...note ? [() => finder.changed(from), () => finder.changed(to)] : []])) call(); } };
    const move = (from: string, to: string) => { log.push(`${from} > ${to}`); const events = one.move(from, to); two.move(from, to); if (events.length) groups.push(events); tell(finders[0]!, events); };
    const can = (from: string, to: string) => !things().includes(to) && !inside(to, from) && from !== to && !things().some(path => inside(path, to));
    let off = false;
    for (let step = 0; step < 6; step++) {
      groups.length = 0;
      // Off for this change, or closed right after it, before anyone searches.
      const turnsOff = !off && next() < 0.1, closes = off || turnsOff || next() < 0.15;
      if (turnsOff) { off = true; await begin(true); log.push('off'); }
      const what = next(), named = things().filter(path => path === real || inside(real, path) || inside(path, real)), from = pick(next() < 0.6 && named.length ? named : things()), note = from in one.shelf.files;
      const to = `${next() < 0.4 && from.includes('/') ? `${from.slice(0, from.lastIndexOf('/'))}/${pick(NAMES)}` : place()}${note ? '.md' : ''}`;
      if (what < 0.45) {
        if (!can(from, to)) continue;
        // Another program renames what he excluded. Obsidian tells only of a new and a gone path.
        if (next() < 0.3 && (from === real || inside(real, from)) && !off) {
          const before = [one.shelf.notes(), one.shelf.folders()] as const;
          log.push(`${from} > ${to} without events`);
          for (const [i, vault] of both.entries()) {
            const events = vault.move(from, to), all = lists(vault, [...before[0], ...vault.shelf.notes()], [...before[1], ...vault.shelf.folders()]);
            for (const [, path] of events) finders[i]!.changed(path);
            if (i) await finders[i]!.find(asking('heron'));
            for (const text of await open(finders[i]!, vault.shelf.files)) ok(!guarded.has(text), `between ${text}\n${log.join('\n')}`);
            all();
            for (const [path] of events) finders[i]!.changed(path);
          }
          count.silent++; forgotten();
        } else move(from, to);
      } else if (what < 0.6 && !note) { // Two folders change names.
        const other = pick([...one.dirs]);
        if (other === from || inside(other, from) || inside(from, other)) continue;
        move(from, 'tmp'); move(other, from); move('tmp', other);
        count.swaps++;
      } else if (what < 0.75 && !note) { // It gets another name, and something new takes the old one.
        if (!can(from, to)) continue;
        move(from, to);
        const path = next() < 0.5 ? `${from}/${pick([...Object.keys(files), 'new.md']).split('/').at(-1)}` : `${from}.md`;
        if (!(path in one.shelf.files)) { for (const vault of both) vault.put(path, `heron new${count.steps}`); for (const finder of finders) finder.changed(path); log.push(`new ${path}`); }
        count.taken++;
      } else if (what < 0.85 && note) { // Several notes, one after the other.
        for (const path of mixed(Object.keys(one.shelf.files)).slice(0, 2)) { move(path, `Open/taken${count.steps}${groups.length}.md`); }
      } else if (what < 0.92) { for (const vault of both) vault.remove(from); for (const finder of finders) finder.changed(from); log.push(`deleted ${from}`); }
      else { const path = `${place()}.md`; if (path in one.shelf.files || one.dirs.has(path)) continue; for (const vault of both) vault.put(path, `heron new${count.steps}`); for (const finder of finders) finder.changed(path); log.push(`new ${path}`); }
      for (const events of groups) tell(finders[1]!, events);
      count.steps++;
      if (closes) { off = false; await new Promise(done => setImmediate(done)); await begin(); count.restarts++; forgotten(); log.push('restart'); }
      for (const finder of finders) for (const text of await open(finder, one.shelf.files)) ok(!guarded.has(text), `early ${text}\n${log.join('\n')}`);
      const results = [], places: string[][] = [];
      for (const finder of finders) { await finder.ready(); const { state, questions } = await finder.find(asking('heron')); results.push({ state, waits: questions?.map(({ entry, why }) => [entry, why]), open: await open(finder, one.shelf.files) }); places.push(questions?.flatMap(({ now }) => now) ?? []); }
      const [{ state, open: now }] = results as [{ state: string; open: string[] }, unknown];
      assert.deepEqual(results[1], results[0], `the order counts\n${log.join('\n')}`);
      // One can know the folder and the other only the note in it.
      const near = (a: string, b: string) => a === b || inside(a, b) || inside(b, a);
      ok([places, [...places].reverse()].every(([a, b]) => a!.every(path => b!.some(other => near(path, other)))), `${JSON.stringify(places)}\n${log.join('\n')}`);
      assert.deepEqual(kept[1], kept[0], log.join('\n'));
      if (state === 'confirm') {
        count.stopped++;
        assert.deepEqual(now, []);
        if (next() < 0.5) continue;
        await answer(); await settled();
        if (!excluded.length) break;
        continue;
      }
      for (const text of [...guarded]) if (!now.includes(text)) count.refused++; else assert.fail(`${text}\n${log.join('\n')}`);
      for (const text of Object.values(one.shelf.files)) if (!now.includes(text)) guarded.add(text);
    }
  }
  if (process.env.SEED) console.log(JSON.stringify(count));
  ok(count.steps > 500 && Object.values(count).every(many => many > 9), JSON.stringify(count));
});
