// Regression for the create-only launch on 61113c8: no notes were picked, but a
// destination folder would still have gone to the AI. Exercise the real connector.
import assert from 'node:assert/strict';
import { FileGate } from '../src/agent-files';
import { AgentRuns } from '../src/app/agents';
import { NotesConnector } from '../src/context/connector';
import { Finder } from '../src/context/index';
import { withRaw } from '../src/context/raw';
import { fixture, monday, reply, test, text } from './agent-files/fixture';
import { value } from './agents-setup';
import { shelfOf } from './context/vault';

for (const chosen of [false, true]) test('No create-only launch: ' + (chosen ? 'excluded folder' : 'unchosen bounds and locked AI'), async t => {
  const f = fixture(t), prompts: string[] = [];
  const shelf = withRaw({ ...shelfOf({ [monday]: text }), stamp: () => '1', version: () => 0 });
  const finder = new Finder(shelf);
  t.after(() => finder.close());
  const policy = new NotesConnector(finder, shelf, {
    about: () => chosen ? {} : { program: true, address: 'https://api.perplexity.ai' },
    bounds: () => chosen ? { whole: true, folders: [], fixed: [], excluded: ['Shop'], missing: [], chats: false } : undefined,
    allowed: () => chosen, always: () => [], version: () => 0,
  });
  const agents = new AgentRuns({
    folder: () => f.dir, gate: history => new FileGate({ ...f.options, history: history + '-policy', policy }),
    closed: () => false, tool: () => '', tree: () => ({ notes: [monday], folders: ['Shop'] }),
    ask: async ({ prompt }) => { prompts.push(prompt); return { status: 'answered', text: reply() }; },
  });
  agents.start();
  value(agents.turnOn(true));
  const agent = value(agents.saveAgent({ name: 'Maker', job: '', model: chosen ? '' : 'sonar', enabled: true,
    instructions: 'Make notes.', folders: [{ path: 'Shop', edit: true, create: true }] }));
  const plan = agents.prepare({ agent, task: 'Create a note.', notes: [] });
  assert.ok(!plan.ok);
  assert.match(plan.message, chosen ? /folder is excluded/i : /choose which notes/i);
  assert.deepEqual(prompts, []);
});
