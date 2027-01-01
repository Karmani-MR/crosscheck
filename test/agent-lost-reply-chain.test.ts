// A reply that went into a later run, and can no longer be read, takes with it all that came of it.
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRuns } from '../src/app/agents';
import { says, test as gated } from './agent-files/fixture';
import { refused, setup, value } from './agents-setup';

const marker = 'MARKER-ONE';
const why = 'Left out: it draws on a reply of Editor that can no longer be read or was changed.';

/** One agent, whose first run answered with the marker, and another agent. */
async function start(t: TestContext) {
  const s = setup(t), dir = join(s.dir, 'replies');
  s.next(() => says(marker));
  const { id, runId: first } = await s.go();
  const other = value(s.agents.saveAgent({ ...s.draft, name: 'B' }));
  // The only reply there is yet.
  const file = join(dir, readdirSync(dir)[0]!), good = readFileSync(file, 'utf8');
  const plan = (earlier: string[], from = s.agents) => value(from.prepare({ agent: id, task: 'Go on.', notes: [], earlier }));
  const after = async (earlier: string, words: string) => {
    s.next(() => says(words));
    const run = value(s.agents.run(plan([earlier])));
    await s.begun(); s.release(); await s.over();
    return run;
  };
  const restart = () => { const next = new AgentRuns(s.around); next.start(); return next; };
  const harms = [() => rmSync(file), () => writeFileSync(file, '"Other words."')];
  const mend = () => { rmSync(file, { force: true }); writeFileSync(file, good); };
  return { ...s, id, other, first, file, plan, after, restart, harms, mend };
}

for (const restarted of [true, false]) {
  gated(`A reply lost or changed ${restarted ? 'before a restart' : 'while agents run'} holds back every run that drew on it`, async t => {
    const s = await start(t);
    const second = await s.after(s.first, `Echo of ${marker}.`), third = await s.after(second, `And again ${marker}.`);
    for (const harm of s.harms) {
      harm();
      const agents = restarted ? s.restart() : s.agents;
      for (const run of [second, third]) {
        const { text, earlier } = s.plan([run], agents);
        assert.deepEqual([earlier[0]!.included, earlier[0]!.message], [false, why]);
        assert.doesNotMatch(text, /MARKER|Other words/);
        assert.equal(agents.handoff({ from: run, to: s.other }).ok, false);
      }
      assert.doesNotMatch(s.plan([s.first], agents).text, /MARKER|Other words/);
      assert.deepEqual(agents.latest(s.id).filter(run => run !== s.first), []);
      refused(agents.handoff({ from: s.first, to: s.other }), /could not|can no longer be read|gave no reply/);
      s.mend();
    }
    assert.equal(s.plan([third], restarted ? s.restart() : s.agents).earlier[0]!.included, true);
  });
}

gated('A reply that is only still in memory is not sent: the file is read again at the press', async t => {
  const s = await start(t), before = s.plan([s.first]);
  assert.match(before.text, /MARKER/);
  rmSync(s.file);
  refused(s.agents.run(before), /Look at the text again/);
  const { text, earlier } = s.plan([s.first]);
  assert.deepEqual([earlier[0]!.included, earlier[0]!.reply], [true, false]);
  assert.match(earlier[0]!.message, /reply could not be read, so it is not included/);
  assert.doesNotMatch(text, /MARKER/);
});

for (const down of [false, true]) {
  gated(`A source harmed during the sign-in check: nothing is sent${down ? ', also from further down the chain' : ''}`, async t => {
    const s = await start(t), from = down ? await s.after(s.first, `Echo of ${marker}.`) : s.first;
    for (const harm of s.harms) {
      const plan = s.plan([from]);
      assert.match(plan.text, /MARKER/);
      assert.equal(await s.duringSignIn(plan, harm), undefined);
      assert.match(s.last().message, /Nothing was sent/);
      s.mend();
    }
  });
}

gated('A run that got only the task and record of an earlier one is not held back by its reply', async t => {
  const s = await start(t);
  rmSync(s.file);
  const second = await s.after(s.first, 'Fresh words.');
  for (const agents of [s.agents, s.restart()]) {
    assert.equal(s.plan([second], agents).earlier[0]!.included, true);
    assert.equal(agents.handoff({ from: second, to: s.other }).ok, true);
  }
});

gated('A passed reply whose file is back only after the start stays out until the next one, never as an empty message', async t => {
  const s = await start(t);
  value(s.agents.handoff({ from: s.first, to: s.other }));
  s.next(() => says('Noted.'));
  const second = value(s.agents.run(s.agents.get().handoffs[0]!.plan));
  await s.begun(); s.release(); await s.over();
  const plan = (agents: AgentRuns) => value(agents.prepare({ agent: s.other, task: 'Go on.', notes: [], earlier: [second] }));
  rmSync(s.file);
  const next = s.restart();
  s.mend();
  const { text, earlier } = plan(next);
  assert.deepEqual([earlier[0]!.included, earlier[0]!.message], [false, why]);
  assert.doesNotMatch(text, /Message from another agent/);
  const again = plan(s.restart());
  assert.equal(again.earlier[0]!.included, true);
  assert.match(again.text, new RegExp(`which the user passed on:\\n${marker}`));
});
