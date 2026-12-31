// Right after an approved change the finder has not read the note yet. The task view works the list out again when it has,
// with the real connector on a real folder whose only note is the one that was changed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FileGate } from '../src/agent-files';
import { NotesConnector } from '../src/context/connector';
import { diskLook, diskReader } from '../src/context/disk';
import { Finder, type Bounds } from '../src/context/index';
import { diskEmpty, diskStamp, withRaw } from '../src/context/raw';
import { caughtUp } from '../src/ui/agents/caught-up';
import { op, says, test } from './agent-files/fixture';
import { setup, value } from './agents-setup';

const note = 'Rentals/Rates.md', full = 'One day costs 40.\nThe old price was 731.\n', short = 'One day costs 40.\n';

test('What was worked out while the finder was reading is worked out again, and only the user adds a changed reply back', async t => {
  const s = setup(t), base = s.options.root, at = (name: string) => path.join(base, name);
  fs.mkdirSync(at('Rentals'));
  fs.writeFileSync(at(note), full);
  const list = (folders: boolean, dir = ''): string[] => fs.readdirSync(at(dir), { withFileTypes: true }).flatMap(one => {
    const name = dir ? `${dir}/${one.name}` : one.name;
    return one.isDirectory() ? [...folders ? [name] : [], ...list(folders, name)] : folders ? [] : [name];
  });
  const bounds: Bounds = { whole: true, folders: [], excluded: [], fixed: [], missing: [], chats: false };
  const shelf = withRaw({ notes: () => list(false), folders: () => list(true), links: () => ({}), version: () => 0, gone: diskLook(base), stamp: diskStamp(base), empty: diskEmpty(base), read: diskReader(base) });
  const finder = new Finder(shelf, { pause: async () => {}, patience: 5 });
  t.after(() => finder.close());
  const policy = new NotesConnector(finder, shelf, { bounds: () => bounds, about: () => ({}), allowed: () => true, always: () => [], version: () => 0 });
  policy.refresh();
  await finder.ready();
  s.around.gate = history => new FileGate({ ...s.options, history: `${history}-real`, policy });
  const agents = s.reopen();
  value(agents.turnOn(true));
  const agent = value(agents.saveAgent({ ...s.draft, folders: [{ path: 'Rentals', edit: true, create: false }] }));
  const run = async (answer: (p: string) => string) => {
    s.next(answer);
    value(agents.run(value(agents.prepare({ agent, task: 'Look.', notes: [note], earlier: [] }))));
    await s.begun(); s.release(); await s.over(agents);
    policy.changed(note);
    await finder.ready();
    return s.last(agents).id;
  };
  const quoting = await run(() => says('The old price was 731.'));
  await run(p => says('One line less.', op('replace', { file: / id="([^"]+)" name="Rates\.md"/.exec(p)![1]!, text: short })));
  value(await agents.approve(s.last(agents).id, s.last(agents).version, 0));
  // Obsidian tells of the write, and the view is drawn before the finder has read the note.
  policy.changed(note);

  const seen: ReturnType<typeof look>[] = [];
  const look = () => value(agents.prepare({ agent, task: 'Next.', notes: [], earlier: [quoting] }));
  const behind = caughtUp(() => finder.busy(), () => draw());
  const draw = () => { seen.push(look()); behind.check(); };
  draw();
  behind.check();
  assert.match(seen[0]!.omitted[0]!.message, /Rentals is not shared with this AI now\./);
  await finder.ready();
  await new Promise(done => setImmediate(done));
  assert.equal(seen.length, 2, 'once, however often it was asked');
  const [now] = seen[1]!.omitted;
  assert.match(now!.message, /removed or replaced lines in Rentals\/Rates\.md/);
  assert.ok(now!.changed, 'it can be added back');
  assert.ok(!seen[1]!.earlier.some(e => e.included), 'and is not until he does');
  assert.doesNotMatch(seen[1]!.text, /731/);
  assert.equal(finder.busy(), undefined);
});

test('A closed view is not drawn again, and nothing waits when nothing is read', async () => {
  let drawn = 0, done!: () => void, work: Promise<void> | undefined;
  const behind = caughtUp(() => work, () => { drawn++; });
  behind.check();
  work = new Promise<void>(resolve => { done = resolve; });
  behind.check();
  behind.stop();
  done();
  await work;
  assert.equal(drawn, 0);
});
