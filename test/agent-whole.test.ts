// The whole-vault choice, through the real gate, the real process code and a stand-in for Codex.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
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
