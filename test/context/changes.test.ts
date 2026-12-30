import assert from 'node:assert/strict';
import test from 'node:test';
import { Finder, type Bounds } from '../../src/context/index';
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
async function start(files: Record<string, string>, excluded: string[], more: Partial<Bounds> = {}) {
  const vault = world(files), finder = new Finder(vault.shelf), use = (next: Partial<Bounds> = {}) => { finder.use({ ...WHOLE, excluded, fixed: [], missing: [], ...more, ...next }); return finder.ready(); };
  await use();
  const state = async () => { await finder.ready(); const { state, missing, questions } = await finder.find(asking('heron')); return { state, missing, questions, open: await open(finder, vault.shelf.files) }; };
  const step = async (from: string, to: string) => { send(finder, vault.move(from, to)); return state(); };
  return { ...vault, finder, use, state, step };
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
    ['a folder taken out of it', { 'Private/Labs/x.md': SECRET, 'Private/y.md': PLAIN }, 'Private', v => v.move('Private/Labs', 'Labs'), ['Labs']],
    ['one of two that look the same', { 'Private/x.md': SECRET, 'private/y.md': PLAIN }, 'Private', v => v.move('Private', 'Old'), ['Old']],
    ['with a slash', { 'Private/x.md': SECRET, 'Private.md': PLAIN }, 'private/', v => { const events = v.move('Private', 'Old'); v.put('Private/z.md', PLAIN); return events; }, ['Old']],
    ['with a star', { 'Private/x.md': SECRET }, 'Private/*', v => { const events = v.move('Private', 'Old'); v.put('Private/z.md', PLAIN); return events; }, ['Old']],
  ];
  for (const [name, files, entry, change, now] of cases) for (const order of ['as they come', 'notes first']) for (const stale of [[], [entry]]) {
    const vault = await start(files, [entry], { missing: stale }), events = change(vault);
    // The notes first within each rename. The renames themselves stay in order.
    if (order === 'notes first') for (let i = 0; i < events.length; i++) for (let j = i; j > 0 && events[j]![0].endsWith('.md') && !events[j - 1]![0].endsWith('.md') && inside(events[j]![0], events[j - 1]![0]) && inside(events[j]![1], events[j - 1]![1]); j--) [events[j - 1], events[j]] = [events[j]!, events[j - 1]!];
    send(vault.finder, events);
    // At once, not only after the turn.
    assert.deepEqual(await open(vault.finder, vault.shelf.files), [], name);
    const waits = { state: 'confirm', missing: [entry], questions: [{ entry, why: 'moved', now }], open: [] };
    assert.deepEqual(await vault.state(), waits, `${name}, ${order}`);
    // Neither a new change of the settings, nor off and on, nor an old confirmation is an answer.
    await vault.use({ chats: true }); assert.deepEqual(await vault.state(), waits, name);
    vault.finder.use(); await vault.use(); assert.deepEqual(await vault.state(), waits, name);
    // Closed and started again. What has the name by now is no answer either.
    vault.finder.close();
    await vault.use({ missing: [], open: [entry] });
    const again = await vault.state();
    assert.deepEqual([again.state, again.missing, again.open], ['confirm', [entry], []], name);
    // He says it is right as it is, although the list still has it, and that stays so.
    await vault.use({ missing: [entry], open: [entry] });
    const secret = Object.keys(vault.shelf.files).find(path => vault.shelf.files[path] === SECRET)!;
    for (let i = 0; i < 2; i++) { vault.finder.changed(secret); const { state, open } = await vault.state(); assert.deepEqual([state, open.includes(SECRET)], ['ready', true], name); }
    // Corrected instead.
    await vault.use({ excluded: now, missing: [], open: [entry] });
    const right = await vault.state();
    assert.deepEqual([right.state, right.open.includes(SECRET)], ['ready', false], name);
    // Removed.
    await vault.use({ excluded: [], missing: [], open: [entry] });
    assert.equal((await vault.state()).state, 'ready', name);
  }
});

test('after an answer the next change asks again, and a confirmation from before does not count', async () => {
  const vault = await start({ 'Private/x.md': SECRET }, ['Private']);
  assert.equal((await vault.step('Private', 'Old')).state, 'confirm');
  await vault.use({ missing: ['Private'] });
  assert.deepEqual((await vault.state()).open, [SECRET]);
  assert.deepEqual((await vault.step('Old', 'Private')).open, []);
  for (let i = 0; i < 2; i++) { assert.equal((i ? await vault.state() : await vault.step('Private', 'Old')).state, 'confirm'); await vault.use({ missing: ['Private'] }); }
  // Taken out and confirmed anew.
  await vault.use();
  await vault.use({ missing: ['Private'] });
  assert.equal((await vault.state()).state, 'ready');
});

test('each of two exclusions that change names shows its own new path', async () => {
  const vault = await start({ 'A/x.md': SECRET, 'B/y.md': SECRET }, ['A', 'B']);
  send(vault.finder, [...vault.move('A', 'tmp'), ...vault.move('B', 'A'), ...vault.move('tmp', 'B')]);
  assert.deepEqual((await vault.state()).questions, [{ entry: 'A', why: 'moved', now: ['B'] }, { entry: 'B', why: 'moved', now: ['A'] }]);
});

test('no question without a reason', async () => {
  const files = { 'Private/x.md': SECRET, 'Private/y.md': SECRET, 'Private/z.md': SECRET, 'Fixed/x.md': PLAIN, 'Work/a.md': PLAIN };
  const fresh = (more: Partial<Bounds> = {}) => start(files, ['Private'], { fixed: ['Fixed'], ...more });
  // Capitals only, and there and back.
  let vault = await fresh();
  assert.equal((await vault.step('Private', 'PRIVATE')).state, 'ready');
  assert.equal((await vault.step('PRIVATE', 'Old')).state, 'confirm');
  assert.deepEqual([(await vault.step('Old', 'Private')).state, (await vault.state()).open], ['ready', [PLAIN]]);
  // Something that is always excluded, and something else.
  vault = await fresh();
  assert.equal((await vault.step('Fixed', 'Other')).state, 'ready');
  assert.equal((await vault.step('Work', 'Job')).state, 'ready');
  // Within the folder.
  assert.equal((await vault.step('Private/x.md', 'Private/Sub/x.md')).state, 'ready');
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

test('notes he moves out by hand are free, but only once it is clear that their folder was not renamed', async () => {
  const files = { 'Private/x.md': 'heron 1', 'Private/y.md': 'heron 2', 'Private/z.md': 'heron 3', 'Work/a.md': PLAIN };
  let vault = await start(files, ['Private']);
  send(vault.finder, vault.move('Private/x.md', 'Work/x.md'));
  // In the same turn nobody can tell yet.
  assert.deepEqual([(await vault.finder.find(asking('heron'))).state, await vault.finder.open('Work/x.md')], ['ready', undefined]);
  assert.deepEqual([(await vault.state()).state, (await vault.state()).open], ['ready', ['heron 1', PLAIN]]);
  assert.deepEqual((await vault.step('Private/y.md', 'Work/y.md')).open, ['heron 1', 'heron 2', PLAIN]);
  // The last one, and the empty folder stays.
  assert.deepEqual((await vault.step('Private/z.md', 'Work/z.md')).open, ['heron 1', 'heron 2', 'heron 3', PLAIN]);
  // Two at once.
  vault = await start(files, ['Private']);
  send(vault.finder, [...vault.move('Private/x.md', 'Work/x.md'), ...vault.move('Private/y.md', 'Work/y.md')]);
  assert.deepEqual((await vault.state()).open, ['heron 1', 'heron 2', PLAIN]);
  // All at once looks like a renamed folder whose own event is missing, and so does a folder with something new in it.
  vault = await start(files, ['Private']);
  send(vault.finder, ['x', 'y', 'z'].flatMap(name => vault.move(`Private/${name}.md`, `Work/${name}.md`)));
  assert.deepEqual([(await vault.state()).state, (await vault.state()).open], ['confirm', []]);
  vault = await start({ 'Private/x.md': SECRET }, ['Private']);
  const events = vault.move('Private', 'Old').filter(([from]) => from.endsWith('.md'));
  vault.put('Private/new.md', PLAIN);
  send(vault.finder, events);
  assert.deepEqual([(await vault.state()).state, (await vault.state()).open], ['confirm', []]);
  // An exclusion that names the note itself asks.
  vault = await start(files, ['Private', 'Private/x.md']);
  assert.deepEqual((await vault.step('Private/x.md', 'Work/x.md')).missing, ['Private/x.md']);
});

/** The changes over time that a reviewer went through, with what was once excluded in S. Only an answer may ever open it. */
test('a list of changes over time, with and without the events', async () => {
  const S = SECRET, Z = PLAIN;
  type Step = [string, string | null] | 'confirm';
  const list: [Record<string, string>, string[], Step[], string][] = [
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
    [{ 'Diary.md': S }, ['Diary'], ['confirm', ['Diary.md', 'Diary2/Diary.md']], 'ready confirm'],
    // Its folder stays, so he moved it by hand.
    [{ 'Private/x.md': S }, ['Private'], [['Private/x.md', 'Other/x.md']], 'ready+S'],
  ];
  for (const [files, excluded, steps, wanted] of list) for (const events of [true, false]) for (const during of [false, true]) {
    const vault = await start({ 'Other/y.md': Z, ...files }, excluded), said: string[] = [];
    for (const step of steps) {
      if (step === 'confirm') await vault.use({ missing: excluded });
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
 * The one way out is a note that he takes out of an excluded folder by hand. Any other fails the test.
 */
test('no change to the vault opens a note that was protected, in whatever order the events come', async () => {
  const next = chance(Number(process.env.SEED ?? 23)), pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const mixed = <T>(list: T[]) => { const out = [...list]; for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; } return out; };
  const NAMES = ['Health', 'health', 'Health ', 'Health.', 'He alth', 'He\u0301alth', 'H\u00e9alth', 'Health old', 'Work', 'work', 'Plan', 'Open'];
  const place = () => [...Array.from({ length: Math.floor(next() * 3) }, () => pick(NAMES)), pick(NAMES)].join('/');
  const count = { steps: 0, stopped: 0, refused: 0, byHand: 0, swaps: 0, taken: 0, answered: 0 };
  for (let round = 0; round < 250; round++) {
    const files: Record<string, string> = {};
    for (let i = 0; i < 8; i++) files[`${place()}.md`] = `heron number${i}`;
    // Two finders over two vaults that change alike. One hears of each change at once, the other of all of them at the end.
    const both = [world(files), world(files)], [one, two] = both as [ReturnType<typeof world>, ReturnType<typeof world>], things = () => [...one.dirs, ...Object.keys(one.shelf.files)];
    const real = pick(things()), entry = one.dirs.has(real) && next() < 0.3 ? `${real}${pick(['/', '/*'])}` : real, finders = both.map(vault => new Finder(vault.shelf));
    const use = async (missing: string[]) => { for (const finder of finders) { finder.use({ ...WHOLE, excluded: [entry], fixed: [], missing }); await finder.ready(); } };
    await use([]);
    if ((await finders[0]!.find(asking('heron'))).state !== 'ready') await use([entry]);
    let free = await open(finders[0]!, one.shelf.files), guarded = new Set(Object.values(one.shelf.files).filter(text => !free.includes(text)));
    assert.ok(guarded.size || one.dirs.has(real), entry);
    const log = [`excluded ${JSON.stringify(entry)}`, ...Object.keys(files)], groups: Event[][] = [];
    const tell = (finder: Finder, events: Event[]) => { for (const [from, to] of mixed(events)) { const note = to.endsWith('.md'); for (const call of mixed([() => finder.renamed(from, to), ...note ? [() => finder.changed(from), () => finder.changed(to)] : []])) call(); } };
    const move = (from: string, to: string) => { log.push(`${from} > ${to}`); const events = one.move(from, to); two.move(from, to); if (events.length) groups.push(events); tell(finders[0]!, events); };
    const can = (from: string, to: string) => !things().includes(to) && !inside(to, from) && from !== to && !things().some(path => inside(path, to));
    for (let step = 0; step < 6; step++) {
      groups.length = 0;
      const byHand = new Set<string>(), what = next(), named = things().filter(path => path === real || inside(real, path) || inside(path, real)), from = pick(next() < 0.6 && named.length ? named : things()), note = from in one.shelf.files;
      const to = `${next() < 0.4 && from.includes('/') ? `${from.slice(0, from.lastIndexOf('/'))}/${pick(NAMES)}` : place()}${note ? '.md' : ''}`;
      if (what < 0.45) {
        if (!can(from, to)) continue;
        if (note) byHand.add(one.shelf.files[from]!);
        move(from, to);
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
        for (const path of mixed(Object.keys(one.shelf.files)).slice(0, 2)) { const goal = `Open/taken${count.steps}${byHand.size}.md`; byHand.add(one.shelf.files[path]!); move(path, goal); }
      } else if (what < 0.92) { for (const vault of both) vault.remove(from); for (const finder of finders) finder.changed(from); log.push(`deleted ${from}`); }
      else { const path = `${place()}.md`; if (path in one.shelf.files || one.dirs.has(path)) continue; for (const vault of both) vault.put(path, `heron new${count.steps}`); for (const finder of finders) finder.changed(path); log.push(`new ${path}`); }
      for (const events of groups) tell(finders[1]!, events);
      count.steps++;
      // Before the turn is over nothing that was protected is free, not even what he took out himself.
      for (const finder of finders) for (const text of await open(finder, one.shelf.files)) assert.ok(!guarded.has(text), `early ${text}\n${log.join('\n')}`);
      const results = [];
      for (const finder of finders) { await finder.ready(); const { state, questions } = await finder.find(asking('heron')); results.push({ state, questions, open: await open(finder, one.shelf.files) }); }
      const [{ state, open: now }] = results as [{ state: string; open: string[] }, unknown];
      assert.deepEqual(results[1], results[0], `the order counts\n${log.join('\n')}`);
      if (state === 'confirm') {
        count.stopped++;
        assert.deepEqual(now, []);
        if (next() < 0.5) continue;
        await use([]); await use([entry]);
        const after = await finders[0]!.find(asking('heron'));
        if (after.state === 'confirm') { assert.deepEqual(after.unreadable, [entry], log.join('\n')); break; }
        // From here on he wants it as it is now.
        count.answered++; log.push('confirmed');
        await use([]); if ((await finders[0]!.find(asking('heron'))).state === 'confirm') await use([entry]);
        free = await open(finders[0]!, one.shelf.files); guarded = new Set(Object.values(one.shelf.files).filter(text => !free.includes(text)));
        continue;
      }
      for (const text of [...guarded]) if (!now.includes(text)) count.refused++; else { assert.ok(byHand.has(text), `${text}\n${log.join('\n')}`); count.byHand++; guarded.delete(text); }
      for (const text of Object.values(one.shelf.files)) if (!now.includes(text)) guarded.add(text);
    }
  }
  if (process.env.SEED) console.log(JSON.stringify(count));
  assert.ok(count.steps > 500 && Object.values(count).every(many => many > 9), JSON.stringify(count));
});
