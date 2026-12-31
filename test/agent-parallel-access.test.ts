// Two runs at work against the real finder, connector and file gate: each write is checked again, run by run.
// The notes are made up and the only sender is a local stand-in whose answers are let go by hand.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import type { TestContext } from 'node:test';
import { FileGate } from '../src/agent-files';
import { AgentRuns } from '../src/app/agents';
import type { AgentDraft, Plan } from '../src/app/agents-contract';
import type { Result } from '../src/app/store';
import { NotesConnector } from '../src/context/connector';
import { Finder, type Bounds } from '../src/context/index';
import { withRaw } from '../src/context/raw';
import { existsSync, readFileSync } from 'node:fs';
import { fixture, monday, op, says, test, text } from './agent-files/fixture';
import { shelfOf } from './context/vault';

const april = 'Shop/April/Plan.md';
const value = <T>(result: Result<T>) => { assert.ok(result.ok, result.ok ? '' : result.message); return result.value; };

async function setup(t: TestContext) {
  const disk = fixture(t);
  const files: Record<string, string> = { [monday]: text, [april]: text, 'Other/Other.md': 'Other marker' };
  for (const [path, body] of Object.entries(files)) disk.write(path, body);
  const shelf = shelfOf(files);
  const raw = withRaw({ ...shelf, version: () => shelf.notes().length, stamp: path => files[path] });
  const finder = new Finder(raw, { pause: async () => {} });
  t.after(() => finder.close());
  const bounds: Bounds = { whole: true, folders: [], excluded: [], fixed: [...disk.excluded], chats: false, missing: [] };
  const connector = new NotesConnector(finder, raw, {
    bounds: () => bounds, allowed: ai => ai === 'codex', about: () => ({ program: false, address: '' }), always: () => [], version: () => 0,
  });
  const gate = new FileGate({ ...disk.options, policy: connector, history: disk.history + '-parallel' });
  const answers: ((created: string) => void)[] = [];
  const agents = new AgentRuns({
    folder: () => disk.dir, gate: () => gate, tool: () => '', closed: () => false,
    tree: () => ({ folders: shelf.folders(), notes: shelf.notes() }),
    ask: ({ prompt, stillAllowed }) => new Promise(done => {
      assert.equal(stillAllowed!(), undefined);
      // By the note each one was given, not by who asked first.
      const note = /<note-\w+ id="([^"]+)"/.exec(prompt)![1]!, folder = /new notes:\n- ([\w-]+):/.exec(prompt)![1]!;
      answers[prompt.includes('Monday.md') ? 0 : 1] = created => done({ status: 'answered', text: says('Done.',
        op('append', { file: note, text: 'Added line.' }), op('create', { folder, name: created, text: 'New note.' })) });
    }),
  });
  agents.start();
  value(agents.turnOn(true));
  const make = (name: string, folder: string) => value(agents.saveAgent({ name, job: '', instructions: '', model: '', enabled: true, folders: [{ path: folder, edit: true, create: true }] }));
  const one = make('Shop keeper', 'Shop'), two = make('April planner', 'Shop/April');
  connector.refresh();
  await finder.ready();
  const run = (agent: string, note: string) => value(agents.run(value(agents.prepare({ agent, task: 'Add a line.', notes: [note] }))));
  const runs = [run(one, monday), run(two, april)];
  for (let i = 0; i < 200 && answers.filter(Boolean).length < 2; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(answers.filter(Boolean).length, 2);
  const state = (id: string) => agents.get().runs.find(r => r.id === id)!;
  const done = async (id: string) => {
    for (let i = 0; i < 400 && ['working', 'changing'].includes(state(id).state); i++) await new Promise(resolve => setTimeout(resolve, 5));
    return state(id);
  };
  const read = (path: string) => readFileSync(disk.path(path), 'utf8');
  return { runs, answers, done, read, bounds, connector, disk };
}

test('Two runs that answer together are each checked against his choices and both written', async t => {
  const s = await setup(t);
  s.answers[0]!('First.md');
  s.answers[1]!('Second.md');
  for (const id of s.runs) assert.equal((await s.done(id)).state, 'done', JSON.stringify(await s.done(id)));
  for (const path of [monday, april]) assert.match(s.read(path), /Added line/);
  for (const path of ['Shop/First.md', 'Shop/April/Second.md']) assert.ok(existsSync(s.disk.path(path)));
});

test('An exclusion made while one run has written stops the writes of the other, and only those', async t => {
  const s = await setup(t);
  s.answers[0]!('First.md');
  assert.equal((await s.done(s.runs[0]!)).state, 'done');
  s.bounds.excluded = ['Shop/April'];
  s.connector.refresh();
  s.answers[1]!('Second.md');
  await s.done(s.runs[1]!);
  assert.equal(s.read(april), text);
  assert.ok(!existsSync(s.disk.path('Shop/April/Second.md')));
  assert.match(s.read(monday), /Added line/);
});
