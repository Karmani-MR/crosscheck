// What the screen says about a note behind an earlier message that is not there any more. With the real connector on a real folder:
// it refuses a missing note like any other, and what happened to it is said only where this AI may still have the folder's name.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { FileGate } from '../src/agent-files';
import { NotesConnector } from '../src/context/connector';
import { diskLook, diskReader } from '../src/context/disk';
import { Finder, type Bounds } from '../src/context/index';
import { diskEmpty, diskStamp, withRaw } from '../src/context/raw';
import { monday, op, says, test } from './agent-files/fixture';
import { ids, setup, value } from './agents-setup';

const plan = 'Shop/April/Plan.md', quote = 'The code is SECRET4200.';
const GENERIC = 'Left out: Shop/Monday.md is not shared with this AI now.';
const TRASH = 'Left out: Shop/Monday.md was moved to the trash. Its reply can quote words from it.';
const MOVED = 'Left out: Shop/Monday.md was moved or deleted, or the teammate can no longer read it. Its reply can quote words from it.';

async function real(t: TestContext) {
  const s = setup(t, p => says(quote, ...remove ? [op('delete', { file: ids(p).file! })] : []));
  let remove = false, version = 0, allowed = true;
  const base = s.options.root, at = (name: string) => path.join(base, name);
  const bounds: Bounds = { whole: true, folders: [], excluded: [], fixed: [], missing: [], chats: false };
  const list = (folders: boolean, dir = ''): string[] => fs.readdirSync(at(dir), { withFileTypes: true }).flatMap(one => {
    const name = dir ? `${dir}/${one.name}` : one.name;
    return one.isDirectory() ? [...folders ? [name] : [], ...list(folders, name)] : folders ? [] : [name];
  });
  const shelf = withRaw({ notes: () => list(false), folders: () => list(true), links: () => ({}), version: () => version, gone: diskLook(base), stamp: diskStamp(base), empty: diskEmpty(base), read: diskReader(base) });
  const finder = new Finder(shelf, { pause: async () => {}, patience: 5 });
  t.after(() => finder.close());
  const policy = new NotesConnector(finder, shelf, { bounds: () => bounds, about: () => ({}), allowed: () => allowed, always: () => [], version: () => version });
  const sync = async () => { version++; policy.refresh(); await finder.ready(); };
  await sync();
  s.around.gate = history => new FileGate({ ...s.options, history: `${history}-real`, policy });
  const agents = s.reopen();
  value(agents.turnOn(true));
  const agent = value(agents.saveAgent(s.draft));
  /** A run that read Monday.md and quoted it. With `deleting`, it also asked to delete it, and that was approved. */
  const run = async (deleting: boolean, notes = [monday]) => {
    remove = deleting;
    s.next(p => says(quote, ...remove ? [op('delete', { file: ids(p).file! })] : []));
    const shown = value(agents.prepare({ agent, task: 'Look.', notes, earlier: [] }));
    value(agents.run(shown));
    await s.begun(); s.release(); await s.over(agents);
    const id = s.last(agents).id;
    if (deleting) value(await agents.approve(id, s.last(agents).version, 0));
    await sync();
    return id;
  };
  const said = async (of: string, next: string[] = []) => {
    await sync();
    const shown = value(agents.prepare({ agent, task: 'Next.', notes: next, earlier: [] }));
    assert.doesNotMatch(shown.text, /SECRET4200|Monday\.md was|not shared/, 'neither the reply nor the reason is sent');
    return shown.omitted.find(e => e.run === of)!.message;
  };
  return { s, agents, agent, bounds, at, run, said, sync, forbid: () => { allowed = false; } };
}
type Real = Awaited<ReturnType<typeof real>>;

test('The run that read a note moved it to the trash: the screen says so', async t => {
  const r = await real(t), id = await r.run(true);
  assert.ok(!fs.existsSync(r.at(monday)));
  assert.equal(await r.said(id), TRASH);
});

test('A note deleted or renamed by hand, or trashed by a later run, is only said to be moved or deleted', async t => {
  for (const how of ['deleted', 'renamed', 'another run'] as const) {
    const r = await real(t), id = await r.run(false);
    if (how === 'deleted') fs.rmSync(r.at(monday));
    if (how === 'renamed') fs.renameSync(r.at(monday), r.at('Shop/Tuesday.md'));
    if (how === 'another run') await r.run(true);
    assert.equal(await r.said(id), MOVED, how);
  }
});

/** The next run is refused, or the message is left out. Neither says what became of the note. */
async function silent(r: Real, id: string) {
  await r.sync();
  const next = r.agents.prepare({ agent: r.agent, task: 'Next.', notes: [], earlier: [] });
  const said = next.ok ? next.value.omitted.find(e => e.run === id)!.message : next.message;
  assert.doesNotMatch(said, /trash|moved|deleted|Monday|Tuesday|SECRET4200/, said);
  return said;
}

const hidden: [string, string, (r: Real) => void][] = [
  ['in a folder the note settings no longer allow', 'This folder is not allowed.', r => { r.bounds.whole = false; r.bounds.folders = ['Archive']; }],
  ['whose AI lost its permission after the run', 'This AI is not allowed to receive notes.', r => { r.forbid(); }],
  ['excluded by itself', 'Check the excluded notes and folders in settings first.', r => { r.bounds.excluded = [monday]; }],
];
for (const [what, refused, change] of hidden) {
  test(`Nothing is told about a note ${what}, deleted or renamed`, async t => {
    for (const how of ['trashed by the run, then forbidden', 'renamed, then forbidden', 'forbidden, then renamed']) {
      const r = await real(t), id = await r.run(how.startsWith('trashed'));
      const rename = () => fs.renameSync(r.at(monday), r.at('Shop/Tuesday.md'));
      if (how.startsWith('renamed')) rename();
      change(r);
      if (how.startsWith('forbidden')) rename();
      assert.equal(await silent(r, id), refused, how);
    }
  });
}

test('Nothing is told about a note in an excluded folder, whether it was excluded before or after it was deleted or renamed', async t => {
  for (const how of ['deleted', 'renamed']) for (const first of ['excluded', 'changed']) {
    const r = await real(t), id = await r.run(false, [plan]);
    const change = () => how === 'deleted' ? fs.rmSync(r.at(plan)) : fs.renameSync(r.at(plan), r.at('Shop/April/Later.md'));
    if (first === 'changed') change();
    r.bounds.excluded = ['Shop/April'];
    if (first === 'excluded') change();
    assert.equal(await r.said(id, [monday]), 'Left out: Shop/April/Plan.md is not shared with this AI now.', `${how}, ${first} first`);
  }
});

test('A note whose whole folder is gone is only said to be in a folder the teammate may no longer read', async t => {
  const r = await real(t), id = await r.run(false, [plan]);
  fs.rmSync(r.at('Shop/April'), { recursive: true });
  assert.equal(await r.said(id, [monday]), 'Left out: the teammate may no longer read Shop/April.');
});

test('Nothing is told about a note that has a password in it now', async t => {
  const r = await real(t), id = await r.run(false);
  fs.writeFileSync(r.at(monday), 'password: otter77Q\n');
  assert.equal(await r.said(id), GENERIC);
});
