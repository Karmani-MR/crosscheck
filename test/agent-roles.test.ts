// The role and the "ask me first" text of an agent: shown word for word in what is sent, and kept.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hiddenCharacters } from '../src/hidden';
import { refused, setup, value } from './agents-setup';
import { monday } from './agent-files/fixture';

const ASK = 'A date or a price would change.';

test('“Ask me first” is in the text that is shown, only when it is written, and a save that does not mention it keeps it', t => {
  const s = setup(t);
  value(s.agents.turnOn(true));
  const id = value(s.agents.saveAgent(s.draft));
  const plan = () => value(s.agents.prepare({ agent: id, task: 'Add owners.', notes: [monday] }));
  assert.doesNotMatch(plan().text, /Ask the user before/);
  value(s.agents.saveAgent({ ...s.draft, ask: `  ${ASK}\u200b ` }, id));
  const asked = plan();
  assert.ok(asked.text.includes(`Ask the user before you do any of this. Leave it out of operations and ask about it in reply:\n${ASK}\u200b`));
  assert.equal(asked.invisible.length, 1);
  assert.equal(asked.invisible[0]!.part, 'instructions');
  assert.equal(hiddenCharacters(asked.text).length, 1);
  value(s.agents.saveAgent({ ...s.draft, name: 'Editor two' }, id));
  assert.equal(s.agents.get().agents[0]!.ask, `${ASK}\u200b`, 'a save without the field keeps it');
  value(s.agents.saveAgent({ ...s.draft, ask: ' ' }, id));
  assert.equal(s.agents.get().agents[0]!.ask, undefined);
  assert.doesNotMatch(plan().text, /Ask the user before/);
  refused(s.agents.saveAgent({ ...s.draft, ask: 'x'.repeat(2001) }, id), /“ask me first” text is too long/);
  refused(s.agents.saveAgent({ ...s.draft, job: 'x'.repeat(301) }, id), /role is too long/);
});
