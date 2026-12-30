// Earlier messages once a note behind them says something else. A reply can quote words the user removed since.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Receipt } from '../src/agent-files';
import type { AgentRuns } from '../src/app/agents';
import type { Plan } from '../src/app/agents-contract';
import { openTexts } from '../src/agent-files/obsidian';
import { monday, op, says, test } from './agent-files/fixture';
import { losesLines } from '../src/app/agent-fresh';
import { ids, refused, setup, value } from './agents-setup';

type Setup = ReturnType<typeof setup>;
const plan = 'Shop/April/Plan.md', code = 'Door code SECRET4200', quote = 'The code is SECRET4200.';
const before = `# Monday\n- Check for closures.\n- ${code}\n`, without = '# Monday\n- Check for closures.\n';
const saved = (s: Setup) => JSON.parse(readFileSync(join(s.dir, 'runs.json'), 'utf8'));
const save = (s: Setup, runs: unknown) => writeFileSync(join(s.dir, 'runs.json'), JSON.stringify(runs));
type Ask = { notes?: string[]; earlier?: string[]; addBack?: { run: string; changed: string }[] };
/** What the screen asks for: the ones that go along by themselves, unless the user says otherwise. */
const look = (s: Setup, agent: string, ask: Ask = {}, agents: AgentRuns = s.agents): Plan =>
  value(agents.prepare({ agent, task: 'Next.', notes: [plan], earlier: agents.latest(agent), ...ask }));
async function again(s: Setup, agent: string, answer: (prompt: string) => string, ask: Ask = {}, agents = s.agents) {
  s.next(answer);
  const shown = look(s, agent, ask, agents);
  value(agents.run(shown));
  await s.begun(); s.release(); await s.over(agents);
  return { plan: shown, run: s.last(agents) };
}
/** A run whose reply quotes the note. */
async function quoted(t: Parameters<typeof setup>[0], answer: (prompt: string) => string = () => says(quote)) {
  const s = setup(t, answer);
  s.write(monday, before);
  return { s, ...await s.go() };
}
/** Out by itself, with its reason, and with everything it said. */
function out(shown: Plan, run: string, reason: RegExp) {
  assert.doesNotMatch(shown.text, /SECRET4200/);
  assert.ok(!shown.earlier.some(e => e.run === run && e.included));
  const entry = [...shown.earlier, ...shown.omitted].find(e => e.run === run);
  assert.ok(entry, 'it is said on screen');
  assert.match(entry.message, reason);
  assert.equal(entry.included, false);
  assert.equal(entry.at, null);
  return entry;
}
const CHANGED = /^Left out: Shop\/Monday\.md was changed since\. This reply can quote words you removed\.$/;

// Out by itself

test('A line deleted from a note: the reply that quotes it does not go along by itself, and the screen says why', async t => {
  const { s, id, runId } = await quoted(t);
  assert.match(look(s, id).text, /SECRET4200/, 'before, it did');
  assert.deepEqual(look(s, id).omitted, []);
  s.write(monday, without);
  assert.deepEqual(s.agents.latest(id), []);
  assert.ok(out(look(s, id), runId, CHANGED).changed);
  // Also when a screen still asks for it.
  assert.ok(out(look(s, id, { earlier: [runId] }), runId, CHANGED).changed);
  const { plan: sent } = await again(s, id, () => says('Fine.'));
  assert.equal(readFileSync(s.sent, 'utf8'), sent.text);
  assert.doesNotMatch(sent.text, /SECRET4200/);
});

test('A note that was emptied keeps the reply out', async t => {
  const { s, id, runId } = await quoted(t);
  s.write(monday, '');
  out(look(s, id), runId, /Monday\.md is empty now\. This reply can quote words you removed\./);
});

test('A note that says the same again lets the reply go along again', async t => {
  const { s, id, runId } = await quoted(t);
  s.write(monday, without);
  out(look(s, id), runId, CHANGED);
  s.write(monday, before);
  assert.deepEqual(s.agents.latest(id), [runId]);
});

test('A line deleted in an open editor counts before Obsidian has saved it', async t => {
  const { s, id, runId } = await quoted(t), drafts = new Map<string, string[]>();
  s.host.drafts = path => drafts.get(path) ?? [];
  // An editor has its own line ends.
  drafts.set(monday, [before.replace(/\n/g, '\r\n')]);
  assert.deepEqual(s.agents.latest(id), [runId]);
  drafts.set(monday, [before, without]);
  const entry = out(look(s, id), runId, CHANGED);
  s.write(monday, without);
  drafts.clear();
  assert.equal(out(look(s, id), runId, CHANGED).changed, entry.changed, 'saving it changes nothing more');
});

test('A line deleted outside Obsidian counts while an open tab still shows it', async t => {
  const { s, id, runId } = await quoted(t);
  s.host.drafts = path => path === monday ? [before] : [];
  assert.deepEqual(s.agents.latest(id), [runId]);
  s.write(monday, without);
  assert.deepEqual(s.agents.latest(id), []);
  const entry = out(look(s, id), runId, CHANGED);
  // Once the tab has caught up, nothing more has changed.
  s.host.drafts = () => [];
  assert.equal(out(look(s, id), runId, CHANGED).changed, entry.changed);
});

test('Added back while a tab still shows the old text: one more change in that tab takes it out, catching up does not', async t => {
  const { s, id, runId } = await quoted(t);
  let drafts = [before];
  s.host.drafts = path => path === monday ? drafts : [];
  s.write(monday, without);
  const ask = { earlier: [runId], addBack: [{ run: runId, changed: out(look(s, id), runId, CHANGED).changed }] }, shown = look(s, id, ask);
  assert.match(shown.text, /SECRET4200/);
  drafts = ['# Monday\n'];
  refused(s.agents.run(shown), /earlier message was changed/);
  drafts = [without];
  assert.match(look(s, id, ask).text, /SECRET4200/);
});

test('With several tabs, one that differs is enough, whichever it is', async t => {
  const { s, id, runId } = await quoted(t);
  for (const drafts of [[before, without], [without, before], [before, before, '']]) {
    s.host.drafts = path => path === monday ? drafts : [];
    assert.deepEqual(s.agents.latest(id), []);
    out(look(s, id), runId, /was changed since|is empty now/);
  }
  s.host.drafts = () => [before, before];
  assert.deepEqual(s.agents.latest(id), [runId]);
  // The file and the first tab differ but fit, because the agent only added a line. The second tab does not.
  await again(s, id, p => says('Added.', op('append', { file: ids(p).file, text: '- Line.' })), { notes: [monday], earlier: [] });
  s.host.drafts = path => path === monday ? [before] : [];
  assert.ok(s.agents.latest(id).includes(runId));
  s.host.drafts = path => path === monday ? [before, without] : [];
  assert.ok(!s.agents.latest(id).includes(runId));
});

test('Through a second and a third message: once the first is out of date, so is each one after it', async t => {
  const { s, id, runId: first } = await quoted(t);
  // Neither has the note itself.
  const { run: { id: second } } = await again(s, id, () => says(`As I said: ${quote}`), { notes: [plan], earlier: [first] });
  const { run: { id: third } } = await again(s, id, () => says(`Once more: ${quote}`), { notes: [plan], earlier: [second] });
  const { run: { id: apart } } = await again(s, id, () => says('The plan is short.'), { notes: [plan], earlier: [] });
  assert.deepEqual(s.agents.get().runs.map(r => r.took), [[], [second], [first], []]);
  assert.deepEqual(s.agents.latest(id), [apart, third, second, first]);
  s.write(monday, without);
  assert.deepEqual(s.agents.latest(id), [apart]);
  const shown = look(s, id), through = /^Left out: A message from before it went along with it, and that one is out of date\. Shop\/Monday\.md was changed since\. This reply can quote words you removed\.$/;
  out(shown, third, through); out(shown, second, through); out(shown, first, CHANGED);
  assert.deepEqual(shown.omitted.map(e => e.run), [third, second, first]);
  // Also after a restart.
  s.close();
  const next = s.reopen();
  assert.deepEqual(next.latest(id), [apart]);
  out(look(s, id, {}, next), third, through);
});

test('A new note the agent wrote: once words are removed from it or it is gone, the reply stays out', async t => {
  const { s, id, runId } = await quoted(t, p => says(quote, op('create', { folder: ids(p).folder, name: 'Code.md', text: `# Code\n${code}` })));
  assert.deepEqual(s.agents.latest(id), [runId]);
  s.write('Shop/Code.md', '# Code\n');
  out(look(s, id), runId, /^Left out: Shop\/Code\.md was changed since/);
  rmSync(s.path('Shop/Code.md'));
  out(look(s, id), runId, /Shop\/Code\.md, which this run wrote, was moved or deleted since.*can quote words from it/);
});

// The agent's own changes

test('A note that only the agent added lines to keeps its messages in, over several runs and a restart', async t => {
  const line = (n: number) => (p: string) => says(n === 1 ? quote : `Line ${n}.`, op('append', { file: ids(p).file, text: `- Line ${n}.` }));
  const { s, id, runId: one } = await quoted(t, line(1));
  assert.deepEqual(s.agents.latest(id), [one]);
  const { run: { id: two } } = await again(s, id, line(2), { notes: [monday] });
  // Also one in the middle, which leaves every old line in its order.
  const { run: { id: three } } = await again(s, id, p => says('One more.', op('replace', { file: ids(p).file, text: s.read(monday).replace('- Line 1.\n', '- Line 1.\n- Between.\n') })), { notes: [monday] });
  if (s.last().state === 'needs-you') value(await s.agents.approve(three, s.last().version, 0));
  assert.match(s.read(monday), /Line 1\.\n- Between\.\n- Line 2\./);
  assert.deepEqual(s.agents.latest(id), [three, two, one]);
  s.close();
  const next = s.reopen();
  assert.deepEqual(next.latest(id), [three, two, one]);
  // One change by hand after all that, and every one of them is out.
  s.write(monday, s.read(monday).replace(`- ${code}\n`, ''));
  assert.deepEqual(next.latest(id), []);
  assert.deepEqual(look(s, id, {}, next).omitted.map(e => e.run), [three, two, one]);
});

test('The agent writing after a change by hand does not make up for it', async t => {
  const { s, id, runId } = await quoted(t);
  s.write(monday, without);
  const { run: { id: later } } = await again(s, id, p => says('Added.', op('append', { file: ids(p).file, text: '- Line.' })), { notes: [monday] });
  assert.deepEqual(s.agents.latest(id), [later]);
  out(look(s, id), runId, CHANGED);
});

test('A change by hand is not taken for one the agent made before that run', async t => {
  // The agent removes the line, the user puts it back, a run quotes it, and the user removes it again.
  const s = setup(t, p => says('Removed.', op('replace', { file: ids(p).file, text: without })));
  s.write(monday, before);
  const { id, run: first } = await s.go();
  value(await s.agents.approve(first.id, first.version, 0));
  assert.equal(s.read(monday), without);
  s.write(monday, before);
  const { run: { id: later } } = await again(s, id, () => says(quote), { notes: [monday], earlier: [] });
  assert.deepEqual(s.agents.latest(id), [later]);
  s.write(monday, without);
  out(look(s, id), later, CHANGED);
});

test('What another agent changed counts as changed', async t => {
  const { s, id, runId } = await quoted(t), other = value(s.agents.saveAgent({ ...s.draft, name: 'Other' }));
  await again(s, other, p => says('Done.', op('append', { file: ids(p).file, text: '- Line.' })), { notes: [monday] });
  out(look(s, id), runId, CHANGED);
});

test('After Undo no message with the words that went goes along by itself, not from that run and not from a later one', async t => {
  const { s, id, runId, run } = await quoted(t, p => says('I wrote SECRET4200 there.', op('append', { file: ids(p).file, text: '- Spare SECRET4200.' })));
  const { run: { id: later } } = await again(s, id, () => says(quote), { notes: [monday], earlier: [] });
  assert.deepEqual(s.agents.latest(id), [later, runId]);
  value(await s.agents.undo(runId, run.version));
  assert.equal(s.read(monday), before);
  assert.deepEqual(s.agents.latest(id), []);
  const shown = look(s, id);
  out(shown, runId, /^Left out: A change of this run was undone\. This reply can quote words that went with it\.$/);
  out(shown, later, CHANGED);
});

test('Without a record of what a run changed, it stays out by itself', async t => {
  const { s, id, runId } = await quoted(t, p => says(quote, op('append', { file: ids(p).file, text: '- Line.' })));
  s.close();
  rmSync(join(s.dir, 'history-agents'), { recursive: true });
  out(look(s, id, {}, s.reopen()), runId, /It is not clear what this run changed\./);
});

// Lines the agent removed, also with approval

const AGENT = /^Left out: The agent removed or replaced lines in Shop\/Monday\.md\. This reply can quote them\.$/;
const replace = (text: string, reply = 'Removed.') => (p: string) => says(reply, op('replace', { file: ids(p).file, text }));
const approve = async (s: Setup, from = s.agents) => { const run = s.last(from); assert.equal(run.state, 'needs-you'); value(await from.approve(run.id, run.version, 0)); };
const undo = async (s: Setup, id: string) => value(await s.agents.undo(id, s.agents.get().runs.find(r => r.id === id)!.version, { trash: true }));

test('An approved removal keeps the message of that very run out, with its reason and a way to add it back', async t => {
  const { s, id, runId } = await quoted(t, replace(without, quote));
  assert.deepEqual(s.agents.latest(id), [runId], 'before the approval, the line is in the note');
  await approve(s);
  assert.equal(s.read(monday), without);
  assert.deepEqual(s.agents.latest(id), []);
  const { changed } = out(look(s, id), runId, AGENT);
  assert.ok(changed);
  const { plan: sent } = await again(s, id, () => says('Fine.'));
  assert.equal(readFileSync(s.sent, 'utf8'), sent.text);
  assert.doesNotMatch(sent.text, /SECRET4200/);
  // Also after a restart, and it can be added back.
  s.close();
  const next = s.reopen();
  out(look(s, id, {}, next), runId, AGENT);
  const [back] = look(s, id, { earlier: [runId], addBack: [{ run: runId, changed }] }, next).earlier;
  assert.deepEqual([back!.included, back!.message], [true, 'You added it back. The agent removed or replaced lines in Shop/Monday.md. This reply can quote them.']);
});

test('An approved removal in a later run keeps older messages out, and each one that was given one of them', async t => {
  const { s, id, runId: first } = await quoted(t);
  const { run: { id: second } } = await again(s, id, () => says(`As I said: ${quote}`), { notes: [plan], earlier: [first] });
  const { run: { id: apart } } = await again(s, id, () => says('The plan is short.'), { notes: [plan], earlier: [] });
  const { run: { id: remover } } = await again(s, id, replace(without), { notes: [monday], earlier: [] });
  assert.deepEqual(s.agents.latest(id), [remover, apart, second, first]);
  await approve(s);
  assert.deepEqual(s.agents.latest(id), [apart]);
  const shown = look(s, id);
  out(shown, first, AGENT); out(shown, remover, AGENT);
  out(shown, second, /^Left out: A message from before it went along with it, and that one is out of date\. The agent removed or replaced lines in Shop\/Monday\.md\. This reply can quote them\.$/);
  // One that saw the note only without the line is fine, also once the agent has added to it.
  const { run: { id: later } } = await again(s, id, p => says('Added.', op('append', { file: ids(p).file, text: '- Line.' })), { notes: [monday], earlier: [] });
  assert.deepEqual(s.agents.latest(id), [later, apart]);
  out(look(s, id), first, AGENT);
});

test('A line the agent replaced without asking counts as removed', async t => {
  const { s, id, runId } = await quoted(t);
  await again(s, id, replace(before.replace('Door code SECRET4200', 'Door code is with Ana'), 'Changed.'), { notes: [monday], earlier: [] });
  assert.equal(s.last().state, 'done', 'this did not wait');
  assert.doesNotMatch(s.read(monday), /SECRET4200/);
  out(look(s, id), runId, AGENT);
});

test('Added back after a removal, it is out again after one more, and an approval between the look and the press sends nothing', async t => {
  const { s, id, runId } = await quoted(t);
  await again(s, id, replace(without), { notes: [monday], earlier: [] });
  const waiting = s.last(), fresh = look(s, id, { earlier: [runId] });
  assert.match(fresh.text, /SECRET4200/);
  value(await s.agents.approve(waiting.id, waiting.version, 0));
  const asked = s.asked();
  refused(s.agents.run(fresh), /earlier message was changed\. Look at the text again/);
  const { changed } = out(look(s, id), runId, AGENT), ask = { earlier: [runId], addBack: [{ run: runId, changed }] };
  assert.match(look(s, id, ask).text, /SECRET4200/);
  assert.equal(s.asked(), asked);
  await again(s, id, replace('# Monday\n'), { notes: [monday], earlier: [] });
  const shown = look(s, id, ask);
  assert.match(shown.text, /SECRET4200/, 'nothing more is removed yet');
  await approve(s);
  refused(s.agents.run(shown), /earlier message was changed/);
  assert.notEqual(out(look(s, id, ask), runId, AGENT).changed, changed);
});

test('Through a second message too: added back after a removal, one more removal takes it out again', async t => {
  const { s, id, runId: first } = await quoted(t);
  const { run: { id: second } } = await again(s, id, () => says(`As I said: ${quote}`), { earlier: [first] });
  await again(s, id, replace(without), { notes: [monday], earlier: [] });
  await approve(s);
  const { changed } = out(look(s, id), second, /that one is out of date/), ask = { earlier: [second], addBack: [{ run: second, changed }] }, shown = look(s, id, ask);
  assert.match(shown.text, /SECRET4200/);
  await again(s, id, replace('# Monday\n'), { notes: [monday], earlier: [] });
  await approve(s);
  refused(s.agents.run(shown), /earlier message was changed/);
  out(look(s, id, ask), second, /that one is out of date/);
});

test('A removed line that the agent writes again brings the message back only in its old place', async t => {
  const { s, id, runId } = await quoted(t);
  const write = async (text: string) => { await again(s, id, replace(text, 'Done.'), { notes: [monday], earlier: [] }); if (s.last().state === 'needs-you') await approve(s); assert.equal(s.read(monday), text); };
  await write(without);
  out(look(s, id), runId, AGENT);
  await write(`# Monday\n- ${code}\n- Check for closures.\n`);
  assert.ok(!s.agents.latest(id).includes(runId));
  await write(before);
  assert.ok(s.agents.latest(id).includes(runId));
});

test('A property the agent adds keeps the message in, one it removes keeps it out', async t => {
  const s = setup(t, () => says(quote)), note = (...lines: string[]) => ['---', 'title: Demo', ...lines, '---', '# Monday', '- Stay.', ''].join('\n');
  s.write(monday, note(`door: ${code}`));
  const { id, runId } = await s.go();
  const write = async (text: string, more = {}) => { await again(s, id, p => says('Done.', op('replace', { file: ids(p).file, text, ...more })), { notes: [monday], earlier: [] }); if (s.last().state === 'needs-you') await approve(s); };
  await write(note(`door: ${code}`, 'tags:', '  - work'));
  assert.match(s.read(monday), /- work/);
  assert.ok(s.agents.latest(id).includes(runId));
  await write(note('tags:', '  - work'), { removeProperties: ['door'] });
  assert.doesNotMatch(s.read(monday), /SECRET4200/);
  assert.deepEqual(s.agents.latest(id), []);
  out(look(s, id), runId, AGENT);
});

test('A line removed from a note the agent wrote itself keeps the message that wrote it out', async t => {
  const { s, id, runId } = await quoted(t, p => says(quote, op('create', { folder: ids(p).folder, name: 'Draft.md', text: `# Draft\n- ${code}\n- Stay.\n` })));
  assert.deepEqual(s.agents.latest(id), [runId]);
  await again(s, id, p => says('Removed.', op('replace', { file: / id="([^"]+)" name="Draft\.md"/.exec(p)![1]!, text: '# Draft\n- Stay.\n' })), { notes: ['Shop/Draft.md'], earlier: [] });
  await approve(s);
  assert.deepEqual(s.agents.latest(id), []);
  out(look(s, id), runId, /The agent removed or replaced lines in Shop\/Draft\.md/);
});

test('Once Undo has put removed lines back, the messages go along again', async t => {
  const { s, id, runId } = await quoted(t);
  const { run: { id: remover } } = await again(s, id, replace(without, `I would remove this: ${quote}`), { notes: [monday], earlier: [] });
  await approve(s);
  assert.deepEqual(s.agents.latest(id), []);
  await undo(s, remover);
  assert.equal(s.read(monday), before);
  assert.deepEqual(s.agents.latest(id), [remover, runId]);
  // Undo of a changed line also takes the new one away, and only the run that wrote it can quote that.
  const { run: { id: changer } } = await again(s, id, replace(before.replace('closures', 'floods'), 'I wrote floods.'), { notes: [monday], earlier: [] });
  assert.match(s.read(monday), /floods/);
  assert.deepEqual(s.agents.latest(id), []);
  await undo(s, changer);
  assert.equal(s.read(monday), before);
  assert.deepEqual(s.agents.latest(id), [remover, runId]);
  assert.match(look(s, id).omitted[0]!.message, /A change of this run was undone\./);
});

for (const [what, spoil] of [['missing', f => rmSync(f)], ['unreadable', f => writeFileSync(f, 'broken')]] as [string, (file: string) => void][])
  test(`With the record of the removal ${what}, the older message and the one of that run stay out`, async t => {
    const { s, id, runId } = await quoted(t);
    const { run: { id: remover } } = await again(s, id, replace(without, quote), { notes: [monday], earlier: [] });
    await approve(s);
    s.close();
    spoil(join(s.dir, 'history-agents', `${remover}.json`));
    const next = s.reopen(), shown = look(s, id, {}, next);
    assert.deepEqual(next.latest(id), []);
    out(shown, runId, CHANGED);
    out(shown, remover, /It is not clear what this run changed\./);
  });

const plans = (p: string) => / id="([^"]+)" name="Plan\.md"/.exec(p)![1]!;
for (const [what, change, reason, back] of [
  ['emptied', p => op('replace', { file: ids(p).file, text: '' }), AGENT, true],
  ['written over by another note', p => op('move', { file: plans(p), folder: ids(p).folder, name: 'Monday.md' }), AGENT, true],
  ['moved', p => op('move', { file: ids(p).file, folder: ids(p).folder, name: 'Tuesday.md' }), /Monday\.md was moved or deleted/, false],
  ['deleted', p => op('delete', { file: ids(p).file }), /Monday\.md was moved to the trash\./, false],
] as [string, (p: string) => ReturnType<typeof op>, RegExp, boolean][]) {
  test(`A note ${what} by an approved change counts as removed`, async t => {
    const { s, id, runId } = await quoted(t);
    await again(s, id, p => says('Done.', change(p)), { notes: [monday, plan], earlier: [] });
    assert.deepEqual(s.agents.latest(id).at(-1), runId);
    await approve(s);
    assert.equal(!!out(look(s, id, { notes: [] }), runId, reason).changed, back);
  });
}

test('Lines count as kept only if each one is there as it was, as often and in the same order', () => {
  for (const [a, b] of [['', ''], ['', 'a'], ['a\nb', 'a\nb'], ['a\nb\n', 'a\r\nb  \r\nc'], ['a\nb', 'x\na\n\nx\nb'], ['a\n\n\nb', 'a\nb'], ['a\na', 'a\nb\na']] as const) assert.equal(losesLines(a, b), false, JSON.stringify([a, b]));
  for (const [a, b] of [['a', ''], ['a\nb', 'a'], ['a', 'a b'], ['a\na', 'a'], ['a\nb', 'b\na'], ['  a', 'a'], ['a', 'A'], ['\ufeffa', 'a'], ['a\u200b', 'a'], ['a\rb', 'a']] as const) assert.equal(losesLines(a, b), true, JSON.stringify([a, b]));
});

// A change nobody knows the end of, beside one that is known

const twoChanges = (p: string) => says('I wrote SECRET4200 there.', op('append', { file: ids(p).file, text: '- Line.' }), op('create', { folder: ids(p).folder, name: 'Code.md', text: `# Code\n${code}` }));
const UNCLEAR = /^Left out: It is not clear what this run changed\./;

test('An Undo that fails after it deleted the note keeps the message out, also beside another change that was made', async t => {
  const { s, id, runId, run } = await quoted(t, twoChanges);
  assert.deepEqual(s.agents.latest(id), [runId]);
  s.host.trash = async (path, verify) => { verify(); rmSync(s.path(path)); throw new Error('The disk failed.'); };
  refused(await s.agents.undo(runId, run.version, { change: 1, trash: true }), /\w/);
  assert.deepEqual(s.last().changes.map(c => c.steps[0]!.state), ['done', 'uncertain']);
  assert.deepEqual(s.agents.latest(id), []);
  out(look(s, id), runId, UNCLEAR);
  s.close();
  const next = s.reopen();
  assert.deepEqual(next.latest(id), []);
  out(look(s, id, {}, next), runId, UNCLEAR);
});

for (const state of ['uncertain', 'writing', 'undoing', 'conflict'] as const) {
  test(`A step that is "${state}" and was cut off keeps the message out, also beside one that is done`, async t => {
    const { s, id, runId } = await quoted(t, twoChanges);
    // As a crash leaves it: the note is gone, and the record was not finished.
    rmSync(s.path('Shop/Code.md'));
    const spoil = (receipt: Receipt) => { const entry = receipt.entries[1]!; entry.steps[0]!.state = state; entry.state = 'interrupted'; };
    const { receipts } = s.agents as unknown as { receipts: Map<string, Receipt> };
    spoil(receipts.get(runId)!);
    assert.equal(receipts.get(runId)!.entries[0]!.steps[0]!.state, 'done');
    assert.deepEqual(s.agents.latest(id), []);
    out(look(s, id), runId, UNCLEAR);
    s.close();
    const { journal } = s.around.gate(join(s.dir, 'history')) as unknown as { journal: { load(id: string): Receipt; save(run: Receipt): void } }, kept = journal.load(runId);
    spoil(kept);
    journal.save(kept);
    const next = s.reopen();
    assert.deepEqual(next.latest(id), []);
    out(look(s, id, {}, next), runId, state === 'undoing' ? /A change of this run was undone\./ : UNCLEAR);
  });
}

// Added back

test('The user can add one back: for one text, marked, exactly where the screen is told, and it sends nothing', async t => {
  // What it holds is in the text twice, also with characters that do not show.
  const said = `\u{1F6F6} ${quote}`, { s, id, runId } = await quoted(t, () => says(said));
  s.write(monday, without);
  s.write(plan, `Plan\nReply:\n${said}`);
  const { changed } = out(look(s, id, { notes: [monday] }), runId, CHANGED), asked = s.asked();
  const shown = look(s, id, { earlier: [runId], addBack: [{ run: runId, changed }] }), [entry] = shown.earlier;
  assert.deepEqual([entry!.included, entry!.changed, entry!.message], [true, changed, 'You added it back. Shop/Monday.md was changed since. This reply can quote words you removed.']);
  assert.deepEqual(shown.omitted, []);
  const { start, reply, end } = entry!.at!;
  assert.equal(shown.text.slice(reply, end), said);
  assert.match(shown.text.slice(start, end), /^How it ended: finished\n/);
  assert.equal(end - start, entry!.size);
  assert.match(shown.text.slice(0, start), /<earlier-\w+ date="[^"]+">\n$/);
  assert.equal(s.asked(), asked);
  // Not kept: the next text is without it again.
  assert.deepEqual(s.agents.latest(id), []);
  out(look(s, id, { notes: [monday], earlier: [runId] }), runId, CHANGED);
  s.next(() => says('Fine.'));
  value(s.agents.run(shown));
  await s.begun();
  assert.equal(readFileSync(s.sent, 'utf8'), shown.text);
  s.release(); await s.over();
  // The one that was written with it in view is out of date from its start.
  const later = s.last().id;
  assert.deepEqual(s.last().took, [runId]);
  out(look(s, id, { notes: [monday] }), later, /went along with it, and that one is out of date/);
});

test('Added back counts for exactly what was on screen: after one more change it is out again', async t => {
  const { s, id, runId } = await quoted(t);
  s.write(monday, without);
  const { changed } = out(look(s, id), runId, CHANGED), ask = { earlier: [runId], addBack: [{ run: runId, changed }] }, shown = look(s, id, ask);
  s.write(monday, '# Monday\n');
  refused(s.agents.run(shown), /earlier message was changed\. Look at the text again/);
  assert.notEqual(out(look(s, id, ask), runId, CHANGED).changed, changed);
  // A made-up or empty one adds nothing, and one that may not go for another reason cannot be added.
  for (const wrong of ['', 'x']) out(look(s, id, { earlier: [runId], addBack: [{ run: runId, changed: wrong }] }), runId, CHANGED);
  rmSync(s.path(monday));
  const gone = out(look(s, id, { earlier: [runId], addBack: [{ run: runId, changed: '' }] }), runId, /was moved or deleted.*Its reply can quote words from it\./);
  assert.equal(gone.changed, '');
});

test('A note behind the message behind it counts too: another change there takes an added one out again', async t => {
  const { s, id, runId: first } = await quoted(t);
  const { run: { id: second } } = await again(s, id, () => says(quote), { earlier: [first] });
  s.write(monday, without);
  const { changed } = look(s, id, { earlier: [second] }).earlier[0]!, ask = { earlier: [second], addBack: [{ run: second, changed }] }, shown = look(s, id, ask);
  assert.equal(shown.earlier[0]!.included, true);
  s.write(monday, '# Monday\n');
  refused(s.agents.run(shown), /earlier message was changed/);
  assert.equal(look(s, id, ask).earlier[0]!.included, false);
});

// What stays out by itself

test('Recent ones that stay out are listed with their reason, also when nothing goes along, and not those the user keeps out', async t => {
  const { s, id, runId: one } = await quoted(t);
  const { run: { id: two } } = await again(s, id, p => says(quote, op('delete', { file: / id="([^"]+)" name="Plan\.md"/.exec(p)![1]! })), { notes: [plan], earlier: [] });
  value(await s.agents.approve(two, s.last().version, 0));
  s.write(monday, without);
  assert.deepEqual(s.agents.latest(id), []);
  const shown = look(s, id, { notes: [monday] });
  assert.deepEqual(shown.earlier, []);
  assert.deepEqual(shown.omitted.map(e => [e.run, e.included]), [[two, false], [one, false]]);
  assert.equal(shown.omitted[0]!.message, 'Left out: Shop/April/Plan.md was moved to the trash. Its reply can quote words from it.');
  assert.equal(shown.omitted[0]!.changed, '');
  assert.deepEqual(look(s, id, { notes: [monday], earlier: [one] }).omitted.map(e => e.run), [two]);
  value(s.agents.keepOut(one, true));
  assert.deepEqual(look(s, id, { notes: [monday] }).omitted.map(e => e.run), [two]);
});

// Between the look and the start

test('A line deleted between the look and the press: nothing starts', async t => {
  const { s, id } = await quoted(t), shown = look(s, id), asked = s.asked();
  assert.match(shown.text, /SECRET4200/);
  s.write(monday, without);
  refused(s.agents.run(shown), /A note or an earlier message was changed\. Look at the text again/);
  assert.equal(s.asked(), asked);
});

const also = (s: Setup) => s.write(plan, 'Plan. Shorter.');
for (const [what, change, said] of [
  ['a line deleted from a note behind an earlier message', s => s.write(monday, without), /A note or an earlier message was changed\./],
  ['a line deleted outside Obsidian while a tab still shows it', s => { s.host.drafts = path => path === monday ? [before] : []; s.write(monday, without); }, /A note or an earlier message was changed\./],
  ['the note behind it emptied', s => s.write(monday, ''), /A note or an earlier message was changed\./],
  ['the note behind it moved', s => renameSync(s.path(monday), s.path('Shop/Tuesday.md')), /A note or an earlier message was changed\./],
  ['the note behind it protected', s => { s.excluded.push(monday); }, /A note or an earlier message was changed\./],
  ['a chosen note changed', also, /changed, unavailable or no longer allowed/],
  ['a chosen note moved', s => renameSync(s.path(plan), s.path('Shop/Plan.md')), /changed, unavailable or no longer allowed|missing/],
  ['a chosen note opened in a tab', s => { s.busy.add(plan); }, /A note is open/],
  ['the right to a folder taken away', s => { s.excluded.push('Shop/April'); }, /\w/],
  ['a folder no chosen note is in replaced', s => { renameSync(s.path('Archive'), s.path('Old')); mkdirSync(s.path('Archive')); }, /\w/],
  ['the agent changed: another path for Codex', s => s.setTool(join(s.dir, 'other')), /The agent was changed or turned off\./],
  ['the earlier message left out', s => { value(s.agents.keepOut(s.agents.get().runs.at(-1)!.id, true)); }, /A note or an earlier message was changed\./],
] as [string, (s: Setup) => void, RegExp][]) {
  test(`During the sign-in check, ${what}: nothing is sent, and one sentence says so`, async t => {
    const { s, id } = await quoted(t), shown = look(s, id);
    assert.match(shown.text, /SECRET4200/);
    assert.equal(await s.duringSignIn(shown, () => change(s)), undefined);
    const { state, message, noteChanges, reply } = s.last();
    assert.deepEqual([state, noteChanges, reply], ['failed', 'none', '']);
    assert.match(message, said);
    assert.match(message, /nothing was sent\. No notes were changed\.$/);
  });
}

test('During the sign-in check, agents turned off and on again: nothing is sent', async t => {
  const { s, id } = await quoted(t);
  assert.equal(await s.duringSignIn(look(s, id), () => { value(s.agents.turnOn(false)); value(s.agents.turnOn(true)); }), undefined);
  assert.deepEqual([s.last().state, s.last().noteChanges], ['stopped', 'none']);
});

test('During the sign-in check, one that was added back changes once more: nothing is sent', async t => {
  const { s, id, runId } = await quoted(t);
  s.write(monday, without);
  const { changed } = look(s, id).omitted[0]!, shown = look(s, id, { earlier: [runId], addBack: [{ run: runId, changed }] });
  assert.match(shown.text, /SECRET4200/);
  assert.equal(await s.duringSignIn(shown, () => s.write(monday, '# Monday\n')), undefined);
  // The one that did not start is not something the agent said, and holds no words of a note.
  assert.equal(s.last().reply, '');
});

test('With nothing changed during the sign-in check the text goes out as it was on screen', async t => {
  const { s, id } = await quoted(t), shown = look(s, id);
  assert.equal(await s.duringSignIn(shown, () => {}), shown.text);
  assert.equal(s.last().state, 'done');
});

// What is kept

test('A run keeps a fingerprint of each note it was sent and which messages went along, never the text, and neither is sent', async t => {
  const { s, id, runId } = await quoted(t);
  await again(s, id, () => says('Fine.'));
  const [one, two] = saved(s), file = readFileSync(join(s.dir, 'runs.json'), 'utf8');
  const [print] = s.gate.fingerprint(s.grants, monday).prints as [string];
  assert.match(print, /^[0-9a-f]{64}$/);
  assert.deepEqual([one.sent, one.took], [[{ path: monday, print }], []]);
  assert.deepEqual([two.sent.map((n: { path: string }) => n.path), two.took], [[plan], [runId]]);
  assert.doesNotMatch(file, /SECRET4200|Check for closures/);
  const { text } = look(s, id);
  assert.ok(!text.includes(print) && !text.includes(runId));
});

test('A run from before fingerprints opens, says so, stays out by itself and can be added back', async t => {
  const { s, id, runId } = await quoted(t);
  s.close();
  // As builds up to e91b23e wrote it: with its folders and notes, and nothing about their text.
  save(s, saved(s).map(({ sent: _, took: __, ...run }: Record<string, unknown>) => run));
  const next = s.reopen(), old = next.get().runs[0]!;
  assert.deepEqual([old.reply, old.state, old.took], [quote, 'done', []]);
  assert.deepEqual(next.latest(id), []);
  const { changed } = out(look(s, id, {}, next), runId, /There is no record of what its notes said then, so nobody can tell whether they were changed since\. This reply can quote words you removed\./);
  const shown = look(s, id, { earlier: [runId], addBack: [{ run: runId, changed }] }, next);
  assert.match(shown.text, /SECRET4200/);
  // Even that one press is only for how the note is now.
  s.write(monday, without);
  refused(next.run(shown), /earlier message was changed/);
});

// Obsidian's editors, with stand-ins for its windows

test('Every open editor of a note is asked, also a card in a canvas, and nothing that only names the note', () => {
  class TextFileView { constructor(public file: { path: string } | null, private data: string) {} getViewData() { return this.data; } }
  const leaves = [new TextFileView({ path: monday }, 'one'), new TextFileView({ path: plan }, 'other'), { file: { path: monday }, getViewData: () => 'a sidebar' }, new TextFileView(null, 'empty tab')];
  const workspace = { activeEditor: { file: { path: monday }, editor: { getValue: () => 'card' } }, iterateAllLeaves: (each: (leaf: unknown) => void) => leaves.forEach(view => each({ view })) };
  const texts = (path: string) => openTexts(workspace as never, path, TextFileView as never);
  assert.deepEqual(texts(monday), ['card', 'one']);
  assert.deepEqual(texts(plan), ['other']);
  assert.deepEqual(texts('Shop/None.md'), []);
});
