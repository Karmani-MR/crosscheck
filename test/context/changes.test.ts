import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diskLook, Finder, type Bounds, type Saved } from '../../src/context/index';
import { asking, WHOLE } from './rate';
import { chance, shelfOf } from './vault';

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
const OFF = { whole: false, folders: [] };
/** A finder and what a connector does for it: it keeps what `save` was given last. */
async function start(files: Record<string, string> | ReturnType<typeof world>, excluded: string[], more: Partial<Bounds> = {}) {
  const vault = 'shelf' in files ? files as ReturnType<typeof world> : world(files as Record<string, string>), kept = { open: more.open ?? [], missing: more.missing ?? [], times: 0 };
  const save = (lists: Saved) => { Object.assign(kept, lists); kept.times++; }, finder = new Finder(vault.shelf, { save }), use = (next: Partial<Bounds> = {}) => { finder.use({ ...WHOLE, excluded, fixed: [], ...more, missing: kept.missing, open: kept.open, ...next }); return finder.ready(); };
  await use();
  /** Obsidian is closed, something may happen, and it starts again. */
  const again = (next: Partial<Bounds> = {}) => { finder.close(); return start(vault, excluded, { ...more, ...next, open: kept.open, missing: kept.missing }); };
  const state = async () => { await finder.ready(); const { state, missing, questions } = await finder.find(asking('heron')); return { state, missing, questions, open: await open(finder, vault.shelf.files) }; };
  const step = async (from: string, to: string) => { send(finder, vault.move(from, to)); return state(); };
  return { ...vault, finder, use, state, step, kept, again };
}
const SECRET = 'heron secret', PLAIN = 'heron plain';

test('a question stays open whatever has the old name now, and one answer closes it for good', async () => {
  const cases: [string, Record<string, string>, string, (v: Awaited<ReturnType<typeof start>>) => Event[], string[]][] = [
    ['note beside, folder renamed', { 'Health/x.md': SECRET, 'Health.md': PLAIN }, 'Health', v => v.move('Health', 'Health old'), ['Health old']],
    ['folder beside, note renamed', { 'Diary.md': SECRET, 'Diary/y.md': PLAIN }, 'Diary', v => v.move('Diary.md', 'Diary old.md'), ['Diary old.md']],
    ['renamed, and a new folder has the name', { 'Private/x.md': SECRET }, 'Private', v => { const events = v.move('Private', 'Old'); v.put('Private/x.md', PLAIN); return events; }, ['Old']],
    ['renamed, and a new note has the name', { 'Private/x.md': SECRET }, 'Private', v => { const events = v.move('Private', 'Old'); v.put('Private.md', PLAIN); return events; }, ['Old']],
    ['swapped', { 'Private/x.md': SECRET, 'Trips/x.md': PLAIN }, 'Private', v => [...v.move('Private', 'tmp'), ...v.move('Trips', 'Private'), ...v.move('tmp', 'Trips')], ['Trips']],
    ['folder above renamed', { 'Work/Private/x.md': SECRET, 'Open.md': 'x' }, 'Work/Private', v => v.move('Work', 'Job'), ['Job/Private']],
    ['folder above renamed, only its own event, and a new one has the name', { 'Work/Private/x.md': SECRET }, 'Work/Private', v => { const [event] = v.move('Work', 'Job'); v.put('Work/Private/x.md', PLAIN); return [event!]; }, ['Job/Private']],
    ['a chain', { 'Private/x.md': SECRET }, 'Private', v => [...v.move('Private', 'B'), ...v.move('B', 'C'), ...v.move('C', 'D/E')], ['D/E']],
    ['a folder taken out of it', { 'Private/Labs/x.md': SECRET, 'Private/y.md': PLAIN }, 'Private', v => v.move('Private/Labs', 'Labs'), ['Labs', 'Private']],
    ['one of two that look the same', { 'Private/x.md': SECRET, 'private/y.md': PLAIN }, 'Private', v => v.move('Private', 'Old'), ['Old']],
    ['with a slash', { 'Private/x.md': SECRET, 'Private.md': PLAIN }, 'private/', v => { const events = v.move('Private', 'Old'); v.put('Private/z.md', PLAIN); return events; }, ['Old']],
    ['with a star', { 'Private/x.md': SECRET }, 'Private/*', v => { const events = v.move('Private', 'Old'); v.put('Private/z.md', PLAIN); return events; }, ['Old']],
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
    // It stays if things only left it, and then he confirms it too.
    assert.equal(await half.finder.confirm(entry), now.includes(entry), name);
    const right = await half.state();
    assert.deepEqual([right.state, right.open.includes(SECRET), half.kept.open], ['ready', false, []], name);
    // Removed.
    await half.use({ excluded: [] });
    assert.equal((await half.state()).state, 'ready', name);
    // He says it is right as it is, and that stays so, also with the next settings.
    assert.equal(await next.finder.confirm(entry), !note.length, name);
    if (note.length) continue;
    assert.deepEqual([next.kept.open, await next.finder.confirm(entry)], [[], false], name);
    const secret = Object.keys(vault.shelf.files).find(path => vault.shelf.files[path] === SECRET)!;
    for (let i = 0; i < 2; i++) { next.finder.changed(secret); const { state, open } = await next.state(); assert.deepEqual([state, open.includes(SECRET)], ['ready', true], name); await next.use({ missing: [], open: [entry] }); }
  }
});

test('after an answer the next change asks again, and a confirmation from before does not count', async () => {
  const vault = await start({ 'Private/x.md': SECRET }, ['Private']);
  assert.equal((await vault.step('Private', 'Old')).state, 'confirm');
  assert.equal(await vault.finder.confirm('Private'), true);
  assert.deepEqual([(await vault.state()).open, vault.kept.missing], [[SECRET], ['Private']]);
  assert.deepEqual([(await vault.step('Old', 'Private')).open, vault.kept.missing], [[], []]);
  assert.equal((await vault.step('Private', 'Old')).state, 'confirm');
  await vault.use({ missing: ['Private'], open: [] });
  assert.equal((await vault.state()).state, 'confirm');
});

test('each of two exclusions that change names shows its own new path', async () => {
  const vault = await start({ 'A/x.md': SECRET, 'B/y.md': SECRET }, ['A', 'B']);
  send(vault.finder, [...vault.move('A', 'tmp'), ...vault.move('B', 'A'), ...vault.move('tmp', 'B')]);
  assert.deepEqual((await vault.state()).questions, [{ entry: 'A', why: 'moved', now: ['B'] }, { entry: 'B', why: 'moved', now: ['A'] }]);
});

test('no question without a reason', async () => {
  const files = { 'Private/x.md': SECRET, 'Private/y.md': SECRET, 'Private/z.md': SECRET, 'Fixed/x.md': PLAIN, 'Work/a.md': PLAIN };
  const fresh = (more: Partial<Bounds> = {}) => start(files, ['Private'], { fixed: ['Fixed'], ...more });
  // Capitals only. There and back is a question: only he closes one.
  let vault = await fresh();
  assert.equal((await vault.step('Private', 'PRIVATE')).state, 'ready');
  assert.equal((await vault.step('PRIVATE', 'Old')).state, 'confirm');
  assert.deepEqual([(await vault.step('Old', 'Private')).questions, (await vault.state()).open], [[{ entry: 'Private', why: 'other', now: [] }], []]);
  assert.deepEqual([await vault.finder.confirm('Private'), (await vault.state()).open], [true, [PLAIN]]);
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
    assert.deepEqual(await vault.state(), { state: 'confirm', missing: ['Private'], questions: [{ entry: 'Private', why: events ? 'moved' : 'other', now: events ? ['Private', ...now] : [] }], open: [] });
    assert.deepEqual([vault.kept.open, await vault.finder.confirm('Private'), (await vault.state()).open], [['Private'], true, [...names.map((_, i) => `heron ${i + 1}`), PLAIN]]);
  }
  // Deleted. Nobody can tell that from a note that another program took out.
  const vault = await start(files, ['Private']);
  vault.remove('Private/x.md'); vault.finder.changed('Private/x.md');
  assert.deepEqual((await vault.state()).questions, [{ entry: 'Private', why: 'other', now: [] }]);
  // Another one goes while the answer is being saved.
  const early = vault.finder.confirm('Private');
  vault.remove('Private/y.md');
  assert.deepEqual([await early, (await vault.state()).state, await vault.finder.confirm('Private'), (await vault.state()).state], [false, 'confirm', true, 'ready']);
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
    assert.ok(!(await under)?.notes.some(note => note.path === file));
    assert.equal(vault.finder.safe(), false);
    assert.deepEqual([(await vault.state()).state, (await vault.state()).open, vault.kept.open], ['confirm', [], [entry]]);
    settle(); vault.finder.changed(file);
    assert.deepEqual([(await vault.state()).state, (await vault.state()).open], ['confirm', []]);
    assert.ok(!vault.shelf.asked.includes(file));
    // Something new with the old name, and with the same name for the note.
    vault.put(entry === 'Private' ? 'Private/x.md' : entry, PLAIN);
    assert.equal((await vault.state()).state, 'confirm');
    assert.deepEqual([await vault.finder.confirm(entry), (await vault.state()).state, vault.finder.safe()], [true, 'ready', true]);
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
  assert.deepEqual(asked, [['Private'], ['Private']]);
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
  assert.deepEqual(await vault.state(), waits);
  later();
  assert.deepEqual(await vault.state(), waits);
  // Back again. That is no answer.
  const old = vault.shelf.notes(), [first, ...rest] = vault.move('Old', 'Private'), settle = lists(vault, old, vault.shelf.folders());
  send(vault.finder, [first!]);
  await turn();
  assert.deepEqual([(await vault.state()).state, (await vault.state()).open], ['confirm', []]);
  settle(); send(vault.finder, rest);
  assert.deepEqual([(await vault.state()).state, (await vault.state()).open, vault.kept.open], ['confirm', [], ['Private']]);
  assert.deepEqual([await vault.finder.confirm('Private'), (await vault.state()).open], [true, [PLAIN]]);
  // An answer in between counts only for what had moved by then.
  ({ vault, later } = await fresh());
  assert.equal(await vault.finder.confirm('Private'), true);
  later();
  assert.deepEqual([(await vault.state()).open, await vault.finder.confirm('Private'), (await vault.state()).state], [[], true, 'ready']);
  // And one in the same turn. If more of it has moved, he is asked again, and can answer again.
  for (const wait of [false, true]) {
    const deep = await start({ 'Work/Private/x.md': SECRET, 'Work/a.md': PLAIN }, ['Work/Private']), [top, ...others] = deep.move('Work', 'Job');
    send(deep.finder, [top!]);
    if (wait) await turn();
    const answer = deep.finder.confirm('Work/Private');
    if (wait) assert.equal(await answer, true);
    send(deep.finder, others);
    await answer;
    for (let i = 0; i < 2 && (await deep.state()).state === 'confirm'; i++) { assert.deepEqual((await deep.state()).open, []); await deep.finder.confirm('Work/Private'); }
    assert.equal((await deep.state()).state, 'ready');
  }
});

test('a confirmation covers only what he saw, also after a restart', async () => {
  // Confirmed while something has the name, or as gone and it came back. Then renamed while Obsidian was closed.
  for (const back of [false, true]) {
    let vault = await start({ 'Private/x.md': SECRET, 'Work/a.md': PLAIN }, ['Private'], back ? OFF : {});
    send(vault.finder, vault.move('Private', 'Old'));
    if (!back) vault.put('Private/y.md', SECRET);
    assert.equal(await vault.finder.confirm('Private'), true);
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
    assert.deepEqual([questions![0]!.now, (await vault.finder.find(asking('heron'))).unreadable, await vault.finder.confirm(entry), (await vault.state()).open], [entry === 'Private' ? ['Old', 'Private.md'] : ['Old'], [entry], false, []]);
    await vault.use({ excluded: ['Old'] });
    assert.deepEqual((await vault.state()).open, [PLAIN]);
  }
});

test('an answer counts once it is saved, and a question that could not be saved is saved later', async () => {
  const vault = world({ 'Private/x.md': SECRET, 'Work/a.md': PLAIN }), calls: Saved[] = [];
  let act: () => unknown = () => undefined;
  const finder = new Finder(vault.shelf, { save: lists => { calls.push(lists); return act(); } }), bounds = { ...WHOLE, excluded: ['Private'], fixed: [] };
  const state = async () => { await finder.ready(); return (await finder.find(asking('heron'))).state; };
  finder.use(bounds);
  assert.deepEqual([await state(), calls, await finder.confirm('Private'), await finder.confirm('Work')], ['ready', [], false, false]);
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
    await assert.rejects(finder.confirm('Private'), { message: 'This could not be saved.' });
    assert.deepEqual([times > 1, calls.at(-1)], [true, { open: ['Private'], missing: [] }]);
    assert.deepEqual([await state(), calls.at(-1)], ['confirm', { open: ['Private'], missing: [] }]);
    act = () => undefined;
    // The question itself could not be saved: it is tried again, without another change.
    send(finder, vault.move('Old', 'Private'));
    assert.deepEqual([await finder.confirm('Private'), await state(), calls.at(-1)], [true, 'ready', { open: [], missing: [] }]);
  }
  // Something changes while the answer is being saved, so it is another question by then.
  send(finder, vault.move('Private', 'Old'));
  assert.equal(await state(), 'confirm');
  let times = 0;
  act = async () => { if (!times++) { await null; send(finder, vault.move('Old', 'Older')); } };
  assert.deepEqual([await finder.confirm('Private'), await state(), calls.at(-1)], [false, 'confirm', { open: ['Private'], missing: [] }]);
  act = () => undefined;
  assert.deepEqual([await finder.confirm('Private'), await state(), calls.at(-1)], [true, 'ready', { open: [], missing: ['Private'] }]);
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
  assert.equal(await finder.confirm('Private'), true);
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
  await finder.confirm('Private'); await finder.ready();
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
    assert.deepEqual([finder.doubts(), finder.safe()], [[], !('whole' in more)]);
    send(finder, move('Private', 'Old'));
    assert.deepEqual([finder.doubts(), finder.safe(), kept.open], [waits, false, ['Private']]);
    const answer = finder.confirm('Private');
    assert.deepEqual([finder.doubts(), finder.safe()], [waits, false]);
    await answer;
    assert.deepEqual([finder.doubts(), finder.safe()], [[], !('whole' in more)]);
    finder.changed('Work/a.md'); shelf.notes = () => { throw new Error('Private'); };
    assert.throws(() => finder.doubts(), { message: 'The list of notes in the vault could not be read.' });
    finder.use();
    assert.deepEqual([finder.doubts(), finder.safe()], [[], false]);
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
  const list: [Record<string, string>, string[], Step[], string][] = [
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old']], 'confirm'],
    [{ 'Health/x.md': S, 'Health.md': Z }, ['Health'], [['Health', 'Health old']], 'confirm'],
    [{ 'Diary.md': S, 'Diary/y.md': Z }, ['Diary'], [['Diary.md', 'Diary old.md']], 'confirm'],
    [{ 'Diary.md': S }, ['Diary'], ['confirm', ['Diary.md', 'Diary old.md']], 'confirm confirm'],
    [{ 'Diary.md': S, 'Diary/y.md': Z }, ['Diary.md'], [['Diary.md', 'Diary old.md']], 'confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old'], ['Private/new.md', 'NEW']], 'confirm confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old'], ['Private.md', 'NEW']], 'confirm confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old'], ['private./n.md', 'NEW']], 'confirm confirm'],
    [{ 'Private/x.md': S, 'Pri-vate/n.md': Z }, ['Private'], [['Private', 'Old']], 'confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old'], 'confirm', ['Old', 'Private'], ['Private', 'Old']], 'confirm ready+S ready confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'PRIVATE']], 'ready'],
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
    [{ 'Diary.md': S }, ['Diary'], ['confirm', ['Diary.md', 'Diary2/Diary.md']], 'confirm confirm'],
    // The same names are no answer, only the event that brings the same thing back.
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old'], ['Private/x.md', 'NEW']], 'confirm confirm'],
    [{ 'Health.md': S }, ['Health.md'], [['Health.md', 'Old.md'], ['Health.md', 'NEW']], 'confirm confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', null], ['Private/x.md', 'NEW']], 'confirm confirm'],
    // Its folder stays, or it comes back.
    [{ 'Private/x.md': S }, ['Private'], [['Private/x.md', 'Other/x.md']], 'confirm'],
    [{ 'Private/x.md': S }, ['Private'], [['Private', 'Old'], ['Old', 'Private'], 'confirm'], 'confirm confirm ready'],
  ];
  for (const [files, excluded, steps, wanted] of list) for (const events of [true, false]) for (const during of [false, true]) {
    const vault = await start({ 'Other/y.md': Z, ...files }, excluded), said: string[] = [];
    for (const step of steps) {
      if (step === 'confirm') for (const entry of excluded) await vault.finder.confirm(entry);
      else {
        const under = during ? vault.finder.find(asking('heron')) : undefined, [from, to] = step;
        if (to === 'NEW') { vault.put(from, Z); if (events) vault.finder.changed(from); }
        else if (to === null) vault.remove(from);
        else { const moved = vault.move(from, to); if (events) send(vault.finder, moved); }
        if (under && !said.at(-1)?.includes('S')) assert.ok(!(await under).notes.some(note => note.text.includes(S)));
      }
      const { state, open } = await vault.state();
      said.push(state + (open.includes(S) ? '+S' : ''));
    }
    assert.equal(said.join(' '), wanted, JSON.stringify([files, excluded, steps, events, during]));
  }
});

/**
 * He excludes something and then changes the vault again and again. Whatever was once protected stays refused, or everything stops.
 * The one way out is his answer. Any other fails the test.
 */
test('no change to the vault opens a note that was protected, in whatever order the events come', async () => {
  const next = chance(Number(process.env.SEED ?? 23)), pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const mixed = <T>(list: T[]) => { const out = [...list]; for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; } return out; };
  const NAMES = ['Health', 'health', 'Health ', 'Health.', 'He alth', 'He\u0301alth', 'H\u00e9alth', 'Health old', 'Work', 'work', 'Plan', 'Open'];
  const place = () => [...Array.from({ length: Math.floor(next() * 3) }, () => pick(NAMES)), pick(NAMES)].join('/');
  const count = { steps: 0, stopped: 0, refused: 0, swaps: 0, taken: 0, answered: 0, silent: 0, restarts: 0 };
  for (let round = 0; round < 250; round++) {
    const files: Record<string, string> = {};
    for (let i = 0; i < 8; i++) files[`${place()}.md`] = `heron number${i}`;
    // Two finders over two vaults that change alike. One hears of each change at once, the other of all of them at the end.
    const both = [world(files), world(files)], [one, two] = both as [ReturnType<typeof world>, ReturnType<typeof world>], things = () => [...one.dirs, ...Object.keys(one.shelf.files)];
    const real = pick(things()), entry = one.dirs.has(real) && next() < 0.3 ? `${real}${pick(['/', '/*'])}` : real, kept: Saved[] = [{ open: [], missing: [] }, { open: [], missing: [] }], finders: Finder[] = [];
    /** Always from what was saved last. */
    const begin = async (off = false) => { for (const [i, vault] of both.entries()) { finders[i]?.close(); const finder = finders[i] = new Finder(vault.shelf, { save: lists => { kept[i] = lists; } }); finder.use({ ...WHOLE, ...off ? OFF : {}, excluded: [entry], fixed: [], ...kept[i]! }); await finder.ready(); } };
    const answer = async () => { const said = []; for (const finder of finders) said.push(await finder.confirm(entry)); assert.equal(said[0], said[1]); return said[0]; };
    await begin();
    if ((await finders[0]!.find(asking('heron'))).state !== 'ready' && !await answer()) continue;
    let free = await open(finders[0]!, one.shelf.files), guarded = new Set(Object.values(one.shelf.files).filter(text => !free.includes(text)));
    assert.ok(guarded.size || one.dirs.has(real), entry);
    const log = [`excluded ${JSON.stringify(entry)}`, ...Object.keys(files)], groups: Event[][] = [];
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
            for (const text of await open(finders[i]!, vault.shelf.files)) assert.ok(!guarded.has(text), `between ${text}\n${log.join('\n')}`);
            all();
            for (const [path] of events) finders[i]!.changed(path);
          }
          count.silent++;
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
      if (closes) { off = false; await new Promise(done => setImmediate(done)); await begin(); count.restarts++; log.push('restart'); }
      for (const finder of finders) for (const text of await open(finder, one.shelf.files)) assert.ok(!guarded.has(text), `early ${text}\n${log.join('\n')}`);
      const results = [], places: string[][] = [];
      for (const finder of finders) { await finder.ready(); const { state, questions } = await finder.find(asking('heron')); results.push({ state, waits: questions?.map(({ entry, why }) => [entry, why]), open: await open(finder, one.shelf.files) }); places.push(questions?.flatMap(({ now }) => now) ?? []); }
      const [{ state, open: now }] = results as [{ state: string; open: string[] }, unknown];
      assert.deepEqual(results[1], results[0], `the order counts\n${log.join('\n')}`);
      // One can know the folder and the other only the note in it.
      const near = (a: string, b: string) => a === b || inside(a, b) || inside(b, a);
      assert.ok([places, [...places].reverse()].every(([a, b]) => a!.every(path => b!.some(other => near(path, other)))), `${JSON.stringify(places)}\n${log.join('\n')}`);
      assert.deepEqual(kept[1], kept[0], log.join('\n'));
      if (state === 'confirm') {
        count.stopped++;
        assert.deepEqual(now, []);
        if (next() < 0.5) continue;
        if (!await answer()) { assert.deepEqual((await finders[0]!.find(asking('heron'))).unreadable, [entry], log.join('\n')); break; }
        // From here on he wants it as it is now.
        count.answered++; log.push('confirmed');
        assert.equal((await finders[0]!.find(asking('heron'))).state, 'ready', log.join('\n'));
        free = await open(finders[0]!, one.shelf.files); guarded = new Set(Object.values(one.shelf.files).filter(text => !free.includes(text)));
        continue;
      }
      for (const text of [...guarded]) if (!now.includes(text)) count.refused++; else assert.fail(`${text}\n${log.join('\n')}`);
      for (const text of Object.values(one.shelf.files)) if (!now.includes(text)) guarded.add(text);
    }
  }
  if (process.env.SEED) console.log(JSON.stringify(count));
  assert.ok(count.steps > 500 && Object.values(count).every(many => many > 9), JSON.stringify(count));
});
