// The whole-vault choice, through the real gate, the real process code and a stand-in for Codex.
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FileGate } from '../src/agent-files';
import { NotesConnector } from '../src/context/connector';
import { diskLook, diskReader } from '../src/context/disk';
import { Finder, type Bounds } from '../src/context/index';
import { diskEmpty, diskHoldsOnly, diskStamp, withRaw } from '../src/context/raw';
import { refused, setup, value } from './agents-setup';
import { monday, op, reply, test } from './agent-files/fixture';

const whole = (more: Partial<{ edit: boolean; create: boolean }> = {}) => ({ path: '.', whole: true as const, edit: false, create: false, ...more });
const EVERY = ['Archive/April.md', 'Other/Other.md', 'Shop/April/Plan.md', 'Shop/Monday.md', 'Top.md'];

function ready(t: Parameters<typeof setup>[0], answer?: (prompt: string) => string) {
  const s = setup(t, answer);
  s.write('Top.md', 'At the top');
  s.write('Shop/Answers/Saved.md', 'A saved answer');
  s.around.tree = () => ({ folders: ['Shop', 'Archive', 'Other', 'Shop/April', 'Shop/Answers'], notes: [...EVERY, 'Shop/Answers/Saved.md'] });
  value(s.agents.turnOn(true));
  const save = (folders: unknown[]) => s.agents.saveAgent({ ...s.draft, folders: folders as never });
  return { ...s, save };
}

test('one choice reaches top-level notes and every allowed folder, and no protected one', t => {
  const s = ready(t), id = value(s.save([whole()]));
  assert.deepEqual(s.agents.notes(id), EVERY);
  assert.deepEqual(s.agents.get().agents[0]!.folders, [whole()]);
  assert.equal(s.local().agents[0].grants[0].scope, 'vault');
  const plan = value(s.agents.prepare({ agent: id, task: 'Read them.', notes: ['Top.md', 'Other/Other.md'] }));
  assert.ok(plan.text.includes('At the top') && plan.text.includes('Not granted'));
  refused(s.agents.prepare({ agent: id, task: 'Read it.', notes: ['Shop/Answers/Saved.md'] }), /./);
});

test('a half-written or damaged choice is never the whole vault', t => {
  const s = ready(t);
  for (const bad of [
    { path: '.', edit: false, create: false }, { path: '', edit: false, create: false }, { path: '', whole: true, edit: false, create: false },
    { path: 'Shop', whole: true, edit: false, create: false }, { path: '.', whole: false, edit: false, create: false }, { path: '.', whole: 'true', edit: false, create: false },
    { path: '*', edit: false, create: false }, { path: '/', edit: false, create: false },
  ]) assert.equal(s.save([bad]).ok, false, JSON.stringify(bad));
  assert.equal(s.agents.get().agents.length, 0);
});

test('a damaged saved file gives no agent at all', t => {
  const s = ready(t);
  value(s.save([whole()]));
  const good = s.local();
  for (const change of [(g: any) => delete g.scope, (g: any) => { g.scope = 'all'; }, (g: any) => { g.path = 'Shop'; }, (g: any) => { g.path = ''; }]) {
    const file = structuredClone(good);
    change(file.agents[0].grants[0]);
    writeFileSync(s.file, JSON.stringify(file));
    assert.deepEqual(s.reopen().get().agents, []);
  }
});

test('an agent saved before keeps exactly its folders', t => {
  const s = ready(t), id = value(s.save(s.draft.folders));
  // The list of a folder agent goes by its folders, as before. Protected notes are refused when picked.
  assert.deepEqual(s.agents.notes(id), ['Archive/April.md', 'Shop/Answers/Saved.md', 'Shop/April/Plan.md', 'Shop/Monday.md']);
  refused(s.agents.prepare({ agent: id, task: 'Read it.', notes: ['Top.md'] }), /./);
});

test('read only changes nothing, also when the answer asks for it', async t => {
  const s = ready(t, prompt => reply(op('append', { file: / id="([^"]+)" name="Top\.md"/.exec(prompt)![1]!, text: 'More' })));
  const id = value(s.save([whole()]));
  value(s.agents.run(value(s.agents.prepare({ agent: id, task: 'Add a line.', notes: ['Top.md'] }))));
  await s.begun(); s.release(); await s.over();
  assert.equal(s.read('Top.md'), 'At the top');
});

test('with the right to make notes, a new one goes to the top or beside a chosen note, and a deletion still waits', async t => {
  const s = ready(t, prompt => {
    const top = /^- (\S+): The top of the vault$/m.exec(prompt)![1]!;
    assert.doesNotMatch(prompt, /: (Archive|Other)$/m, 'no other folder is named');
    return reply(op('create', { folder: top, name: 'Summary.md', text: '# Summary' }),
      op('delete', { file: / id="([^"]+)" name="Monday\.md"/.exec(prompt)![1]! }));
  });
  const id = value(s.save([whole({ edit: true, create: true })]));
  value(s.agents.run(value(s.agents.prepare({ agent: id, task: 'Summarize.', notes: ['Top.md', monday] }))));
  await s.begun(); s.release(); await s.over();
  assert.ok(s.exists('Summary.md'), JSON.stringify(s.last()));
  assert.equal(s.read('Summary.md'), '# Summary');
  assert.ok(s.exists(monday), 'the deletion waits for him');
  assert.equal(s.last().state, 'needs-you');
});

/** The real connector under the real agents, with a note choice that can be changed while they work. */
async function chosen(t: Parameters<typeof setup>[0], answer: (prompt: string) => string) {
  const s = ready(t, answer);
  s.write('Landing.md', 'Landing');
  let choice: Pick<Bounds, 'whole' | 'folders'> = { whole: false, folders: ['Shop'] }, version = 1;
  const names: string[] = [...EVERY, 'Landing.md', 'Fresh/A.md', 'Fresh/B.md'];
  s.around.tree = () => ({ folders: ['Shop', 'Archive', 'Other', 'Shop/April', ...(s.exists('Fresh') ? ['Fresh'] : [])], notes: names.filter(name => s.exists(name)) });
  const shelf = withRaw({ notes: () => s.around.tree().notes, folders: () => s.around.tree().folders, links: () => ({}), version: () => version, gone: diskLook(s.root), stamp: diskStamp(s.root), empty: diskEmpty(s.root), holdsOnly: diskHoldsOnly(s.root), read: diskReader(s.root) });
  const finder = new Finder(shelf, { pause: async () => {}, patience: 5 });
  const connector = new NotesConnector(finder, shelf, { bounds: () => ({ ...choice, excluded: [], fixed: [], missing: [], chats: false }), about: () => ({}), allowed: () => true, always: () => [], version: () => version });
  const choose = async (next: typeof choice) => { choice = next; version++; connector.refresh(); await finder.ready(); };
  await choose(choice);
  s.around.gate = history => new FileGate({ ...s.options, policy: connector, history: `${history}-real` });
  const agents = s.reopen();
  value(agents.turnOn(true));
  const id = value(agents.saveAgent({ ...s.draft, folders: [whole({ edit: true, create: true })] }));
  const plan = () => value(agents.prepare({ agent: id, task: 'Work.', notes: [monday] }));
  const go = async (during = async () => {}) => {
    value(agents.run(plan()));
    await s.begun(); await during(); s.release(); await s.over(agents);
    return s.last(agents);
  };
  return { ...s, agents, id, choose, plan, go, connector, names };
}
const folderIds = (prompt: string) => Object.fromEntries([...prompt.matchAll(/^- (\S+): (.+)$/gm)].map(m => [m[2]!, m[1]!]));

test('his note choice of one folder narrows the whole vault: no top of the vault is offered, read or written', async t => {
  let ids: Record<string, string> = {};
  const s = await chosen(t, prompt => { ids = folderIds(prompt); return reply(op('create', { folder: ids.Shop!, name: 'Inside.md', text: 'Inside' })); });
  assert.deepEqual(s.agents.notes(s.id), ['Shop/April/Plan.md', monday]);
  for (const note of ['Landing.md', 'Top.md', 'Other/Other.md']) refused(s.agents.prepare({ agent: s.id, task: 'Read it.', notes: [note] }), /./);
  const who = { kind: 'agent' as const, ai: 'codex', whole: true as const, folders: [] };
  assert.notEqual(s.connector.mayName('.', who).use, 'yes');
  assert.ok(!s.plan().text.includes('top of the vault'));
  await s.go();
  assert.ok(!('The top of the vault' in ids));
  assert.equal(s.read('Shop/Inside.md'), 'Inside', 'the chosen folder stays usable');
});

test('an answer that asks for the top of the vault, or a folder outside the choice, writes nothing there', async t => {
  for (const folder of ['.', '', 'Archive', 'The top of the vault']) {
    const s = await chosen(t, () => reply(op('create', { folder, name: 'NewRoot.md', text: 'x' })));
    await s.go();
    assert.ok(!s.exists('NewRoot.md') && !s.exists('Archive/NewRoot.md'), folder);
  }
  const s = await chosen(t, prompt => reply(op('move', { file: / id="([^"]+)" name="Monday\.md"/.exec(prompt)![1]!, folder: '.', name: 'Monday.md' })));
  await s.go();
  assert.ok(s.exists(monday) && !s.exists('Monday.md'));
});

test('a choice narrowed after the plan was shown sends nothing and writes nothing at the top', async t => {
  const answer = (prompt: string) => reply(op('create', { folder: folderIds(prompt)['The top of the vault'] ?? '', name: 'NewRoot.md', text: 'x' }));
  const before = await chosen(t, answer);
  await before.choose({ whole: true, folders: [] });
  const plan = before.plan();
  assert.ok(plan.text.includes('The top of the vault'), 'the control: with the whole vault chosen it is offered');
  await before.choose({ whole: false, folders: ['Shop'] });
  const result = before.agents.run(plan);
  if (result.ok) await before.over(before.agents);
  assert.ok(!before.exists('NewRoot.md'));

  const during = await chosen(t, answer);
  await during.choose({ whole: true, folders: [] });
  await during.go(() => during.choose({ whole: false, folders: ['Shop'] }));
  assert.ok(!during.exists('NewRoot.md'));

  const control = await chosen(t, answer);
  await control.choose({ whole: true, folders: [] });
  await control.go();
  assert.ok(control.exists('NewRoot.md'));
});

test('a waiting deletion of a top-level note is not approved after the choice was narrowed', async t => {
  const s = await chosen(t, prompt => reply(op('delete', { file: / id="([^"]+)" name="Landing\.md"/.exec(prompt)![1]! })));
  await s.choose({ whole: true, folders: [] });
  value(s.agents.run(value(s.agents.prepare({ agent: s.id, task: 'Remove it.', notes: ['Landing.md'] }))));
  await s.begun(); s.release(); await s.over(s.agents);
  assert.equal(s.last(s.agents).state, 'needs-you');
  await s.choose({ whole: false, folders: ['Shop'] });
  const run = s.last(s.agents);
  assert.equal((await s.agents.approve(run.id, run.version, 0)).ok, false);
  assert.ok(s.exists('Landing.md'));
});

for (const [name, folders] of [['whole-vault', [whole({ edit: true, create: true })]], ['folder', [{ path: 'Shop', edit: true, create: true }, { path: 'Archive', edit: true, create: true }]]] as const) {
  test(`a ${name} agent: a choice narrowed between two changes of one answer stops the second`, async t => {
    const s = await chosen(t, prompt => reply(
      op('append', { file: / id="([^"]+)" name="Monday\.md"/.exec(prompt)![1]!, text: 'First' }),
      op('append', { file: / id="([^"]+)" name="April\.md"/.exec(prompt)![1]!, text: 'Second' })));
    await s.choose({ whole: false, folders: ['Shop', 'Archive'] });
    value(s.agents.saveAgent({ ...s.draft, folders: [...folders] }, s.id));
    const process = s.host.process;
    s.host.process = async (path, compare) => { await process(path, compare); await s.choose({ whole: false, folders: ['Shop'] }); };
    t.after(() => { s.host.process = process; });
    value(s.agents.run(value(s.agents.prepare({ agent: s.id, task: 'Add lines.', notes: [monday, 'Archive/April.md'] }))));
    await s.begun(); s.release(); await s.over(s.agents);
    assert.match(s.read(monday), /First/);
    assert.equal(s.read('Archive/April.md'), 'Look only');
  });
}

test('two new notes in one empty folder are both made', async t => {
  const s = await chosen(t, prompt => { const id = folderIds(prompt).Shop!; return reply(op('create', { folder: id, name: 'A.md', text: 'A' }), op('create', { folder: id, name: 'B.md', text: 'B' })); });
  await s.go();
  assert.ok(s.exists('Shop/A.md') && s.exists('Shop/B.md'));
});

test('a move waiting for approval copies nothing once its note is no longer in the choice', async t => {
  const s = await chosen(t, prompt => reply(op('move', { file: / id="([^"]+)" name="April\.md"/.exec(prompt)![1]!, folder: folderIds(prompt).Shop!, name: 'Moved.md' })));
  await s.choose({ whole: false, folders: ['Shop', 'Archive'] });
  value(s.agents.saveAgent({ ...s.draft, folders: [{ path: 'Shop', edit: true, create: true }, { path: 'Archive', edit: true, create: true }] }, s.id));
  value(s.agents.run(value(s.agents.prepare({ agent: s.id, task: 'Move it.', notes: ['Archive/April.md'] }))));
  await s.begun(); s.release(); await s.over(s.agents);
  await s.choose({ whole: false, folders: ['Shop'] });
  const run = s.agents.get().runs[0]!;
  assert.equal(run.changes.length, 1);
  assert.equal(run.changes[0]!.state, 'held');
  refused(await s.agents.approve(run.id, run.version, 0), /./);
  assert.equal(s.exists('Shop/Moved.md'), false);
  assert.equal(s.read('Archive/April.md'), 'Look only');
});

const twoInEmpty = (prompt: string) => { const id = folderIds(prompt).Fresh!; return reply(op('create', { folder: id, name: 'A.md', text: 'A' }), op('create', { folder: id, name: 'B.md', text: 'B' })); };
type Chosen = Awaited<ReturnType<typeof chosen>>;
const arrives = (s: Chosen, note: string) => { s.names.push(note); s.connector.changed(note); (s.connector as unknown as { unlist(): void }).unlist(); };

for (const [what, spoil, second] of [
  ['nothing', () => {}, true],
  ['a policy read that throws', (s: Chosen) => { (s.connector as unknown as { closed(): never }).closed = () => { throw new Error('No list.'); }; }, false],
  ['a kept-out note arriving there', (s: Chosen) => { s.write('Fresh/Private.md', '---\nai: false\n---\nPrivate'); arrives(s, 'Fresh/Private.md'); }, false],
  ['a kept-out note that Obsidian has not told of', (s: Chosen) => { s.write('Fresh/Private.md', '---\ncrosscheck-context: false\n---\nPrivate'); }, false],
  ['a kept-out note listed without an event', (s: Chosen) => { s.write('Fresh/Private.md', '---\ncrosscheck-context: false\n---\nPrivate'); s.names.push('Fresh/Private.md'); }, false],
  ['an ordinary file appearing there', (s: Chosen) => { s.write('Fresh/data.csv', 'x'); }, true],
  ['a note below it that Obsidian has not told of', (s: Chosen) => { mkdirSync(join(s.root, 'Fresh/Below')); s.write('Fresh/Below/Private.md', 'Private'); }, false],
  ['a cloud-only note appearing there', (s: Chosen) => { s.write('Fresh/Private.md.icloud', 'x'); }, false],
  ['a link appearing there', (s: Chosen) => { symlinkSync(join(s.root, 'Landing.md'), join(s.root, 'Fresh/Link.md')); }, false],
  ['its own first note being kept out', (s: Chosen) => { s.write('Fresh/A.md', '---\nai: false\n---\nA'); }, false],
] as const) {
  test(`${what} between two new notes in an empty folder: the second is ${second ? 'made' : 'not made'}`, async t => {
    const s = await chosen(t, twoInEmpty);
    mkdirSync(join(s.root, 'Fresh'));
    await s.choose({ whole: false, folders: ['Shop', 'Fresh'] });
    value(s.agents.saveAgent({ ...s.draft, folders: [{ path: 'Fresh', edit: true, create: true }] }, s.id));
    const mayName = s.connector.mayName;
    let spoiled = false;
    s.connector.mayName = (folder, who) => {
      if (!spoiled && s.exists('Fresh/A.md')) { spoiled = true; spoil(s); }
      return mayName.call(s.connector, folder, who);
    };
    value(s.agents.run(value(s.agents.prepare({ agent: s.id, task: 'Make two.', notes: [] }))));
    await s.begun(); s.release(); await s.over(s.agents);
    assert.ok(spoiled, JSON.stringify(s.agents.get().runs[0]));
    assert.equal(s.exists('Fresh/B.md'), second);
  });
}
