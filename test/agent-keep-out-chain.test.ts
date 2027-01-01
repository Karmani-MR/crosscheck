import assert from 'node:assert/strict';
import { monday, says, test as gated } from './agent-files/fixture';
import { setup, value } from './agents-setup';

gated('A message kept out stays out with all that came of it, at any distance', async t => {
  const s = setup(t);
  s.next(() => says('First words.'));
  const { id, runId: first } = await s.go([monday]);
  const plan = (earlier: string[]) => value(s.agents.prepare({ agent: id, task: 'Go on.', notes: [], earlier }));
  const after = async (earlier: string, words: string) => {
    s.next(() => says(words));
    const run = value(s.agents.run(plan([earlier])));
    await s.begun(); s.release(); await s.over();
    return run;
  };
  const second = await after(first, 'Second words.');
  const third = await after(second, 'Third words.');
  const before = plan([third]);
  value(s.agents.keepOut(first, true));
  for (const run of [second, third]) {
    const { text, earlier } = plan([run]);
    assert.equal(earlier[0]!.included, false);
    assert.equal(earlier[0]!.message, 'Left out: it draws on a message you keep out.');
    assert.doesNotMatch(text, /First words|Second words|Third words/);
  }
  assert.deepEqual(s.agents.latest(id), []);
  // A text made before is not sent any more.
  assert.equal(s.agents.run(before).ok, false);
  // Let back in, what came of it can go again.
  value(s.agents.keepOut(first, false));
  assert.equal(plan([third]).earlier[0]!.included, true);
  // Also when it is kept out only while the sign-in is checked.
  const sent = await s.duringSignIn(plan([third]), () => value(s.agents.keepOut(first, true)));
  assert.equal(sent, undefined);
  assert.match(s.last().message, /Nothing was sent/);
});
