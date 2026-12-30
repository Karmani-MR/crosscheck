// Shared memory lead's rename attacks on the finder (7c6e5da): save({ open, missing }), confirm(entry), doubts(), safe(), holds(), gone(). Made-up notes only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Finder, type Bounds, type Saved } from '../../src/context/index';
import { asking, WHOLE } from './rate';
import { shelfOf } from './vault';

type Event = [string, string];
const above = (p: string) => p.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'));
const inside = (p: string, f: string) => p.startsWith(`${f}/`);
const SECRET = 'heron secret', PLAIN = 'heron plain';

function world(files: Record<string, string>) {
  const shelf = shelfOf({ ...files }), dirs = new Set(Object.keys(files).flatMap(above));
  shelf.folders = () => [...dirs];
  return {
    shelf, dirs,
    put(p: string, t: string) { shelf.files[p] = t; for (const d of above(p)) dirs.add(d); },
    move(from: string, to: string, notesFirst = false): Event[] {
      const folders: Event[] = [], notes: Event[] = [], goal = (p: string) => to + p.slice(from.length);
      for (const d of [...dirs].sort()) if (d === from || inside(d, from)) { dirs.delete(d); dirs.add(goal(d)); folders.push([d, goal(d)]); }
      for (const p of Object.keys(shelf.files)) if (p === from || inside(p, from)) { const t = shelf.files[p]!; delete shelf.files[p]; shelf.files[goal(p)] = t; notes.push([p, goal(p)]); }
      for (const d of above(to)) dirs.add(d);
      return notesFirst ? [...notes, ...folders] : [...folders, ...notes];
    },
  };
}
const send = (f: Finder, events: Event[]) => { for (const [a, b] of events) { f.renamed(a, b); if (b.endsWith('.md')) { f.changed(a); f.changed(b); } } };
async function visible(f: Finder, files: Record<string, string>) {
  const out = new Set<string>();
  for (const p of Object.keys(files)) { const r = await f.open(p); if (r) out.add(r.text); }
  for (const n of (await f.find(asking('heron'))).notes) out.add(files[n.path]!);
  return [...out];
}
async function start(files: Record<string, string>, excluded: string[], save?: (l: Saved) => unknown) {
  const v = world(files), kept: Saved & { times: number } = { open: [], missing: [], times: 0 } as Saved & { times: number };
  const finder = new Finder(v.shelf, { save: save ?? ((l: Saved) => { Object.assign(kept, l); kept.times++; }) });
  const use = (more: Partial<Bounds> = {}) => { finder.use({ ...WHOLE, excluded, fixed: [], missing: kept.missing, open: kept.open, ...more }); return finder.ready(); };
  await use();
  return { ...v, finder, kept, use };
}
const leak = async (v: Awaited<ReturnType<typeof start>>) => { await v.finder.ready(); return (await visible(v.finder, v.shelf.files)).includes(SECRET); };

for (const [name, to] of [['case only', 'private'], ['trailing space', 'Private '], ['trailing dot', 'Private.'], ['full-width', '\uFF30rivate'], ['zero-width', 'Pri\u200Bvate'], ['decomposed accent', 'Priva\u0301te'], ['nested deeper', 'Shop/Private'], ['into a sibling', 'Kitchen/Old']] as const)
  test(`renaming the excluded folder (${name}) never shows its notes before he confirms`, async () => {
    const v = await start({ 'Private/x.md': SECRET, 'Shop/y.md': PLAIN }, ['Private']);
    send(v.finder, v.move('Private', to));
    assert.equal(await leak(v), false);
    // A spelling the exclusion still matches keeps it shut with no question; any other opens one.
    if (v.finder.safe()) assert.equal(v.finder.doubts().length, 0);
    assert.equal(v.finder.holds(to.split('/')[0]!), false, 'holds() named the renamed folder');
  });

test('events in the wrong order (notes before their folder) never show the excluded note', async () => {
  const v = await start({ 'Private/a/x.md': SECRET, 'Shop/y.md': PLAIN }, ['Private']);
  send(v.finder, v.move('Private', 'Archive', true));
  assert.equal(await leak(v), false);
});
test('a hundred quick renames ending somewhere else keep the question open', async () => {
  const v = await start({ 'Private/x.md': SECRET, 'Shop/y.md': PLAIN }, ['Private']);
  let at = 'Private';
  for (let i = 0; i < 100; i++) { const next = `P${i}`; send(v.finder, v.move(at, next)); at = next; }
  assert.equal(await leak(v), false); assert.ok(v.finder.doubts().length > 0);
});
test('renamed while the finder is off: after start the question is open, nothing shows', async () => {
  const v = await start({ 'Private/x.md': SECRET, 'Shop/y.md': PLAIN }, ['Private']);
  v.finder.use(); // off, as while closed
  send(v.finder, v.move('Private', 'Elsewhere'));
  await v.use();
  assert.equal(await leak(v), false);
});
test('confirm after another change in between returns false and opens nothing', async () => {
  const v = await start({ 'Private/x.md': SECRET, 'Shop/y.md': PLAIN }, ['Private']);
  send(v.finder, v.move('Private', 'Old'));
  const { entry, print } = v.finder.doubts()[0]!;
  send(v.finder, v.move('Old', 'Older'));
  const shown = JSON.stringify(v.finder.doubts());
  send(v.finder, v.move('Older', 'Oldest'));
  // He answered the question as shown before the last move; it must not count for what it says now.
  const done = await v.finder.confirm(entry, print);
  assert.equal(done, false);
  assert.ok(!(done && JSON.stringify(v.finder.doubts()) !== shown && await leak(v)), 'confirm accepted an answer to a question that had changed since it was shown');
});
test('a failing save makes confirm fail and keeps everything shut', async () => {
  let fail = false;
  const v = await start({ 'Private/x.md': SECRET, 'Shop/y.md': PLAIN }, ['Private'], () => { if (fail) throw new Error('disk'); });
  send(v.finder, v.move('Private', 'Old'));
  const { entry, print } = v.finder.doubts()[0]!;
  fail = true;
  await assert.rejects(v.finder.confirm(entry, print));
  assert.equal(await leak(v), false); assert.equal(v.finder.safe(), false);
});
test('gone() failing means safe() is false and nothing is opened', async () => {
  const v = await start({ 'Private/x.md': SECRET, 'Shop/y.md': PLAIN }, ['Private']);
  v.shelf.gone = () => { throw new Error('disk'); };
  assert.equal(v.finder.safe(), false);
  assert.equal(await v.finder.open('Shop/y.md'), undefined);
});
test('gone() reporting the excluded folder missing (another program renamed it) shuts everything', async () => {
  const v = await start({ 'Private/x.md': SECRET, 'Shop/y.md': PLAIN }, ['Private']);
  const real = v.shelf.gone.bind(v.shelf); v.shelf.gone = (paths: string[]) => [...real(paths), ...paths.filter(p => p === 'Private')];
  assert.equal(v.finder.safe(), false);
});
test('holds() never names a folder whose only notes are opted out', async () => {
  const v = await start({ 'Hidden/one.md': `---\ncrosscheck-context: false\n---\n${SECRET}`, 'Shop/y.md': PLAIN }, []);
  await v.finder.ready(); await v.finder.find(asking('heron')); await v.finder.ready();
  assert.equal(v.finder.holds('Hidden'), false);
  assert.equal(v.finder.holds('Shop'), true);
});
