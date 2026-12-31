import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { App, Plugin } from 'obsidian';
import { FileGate } from '../src/agent-files';
import { obsidianFiles } from '../src/agent-files/obsidian';
import { AgentRuns } from '../src/app/agents';
import type { AgentsView } from '../src/app/agents-contract';
import type { Choices, openNotes } from '../src/app/note-shelf';
import { watchNamesForDraft, mayNameForDraft, noteQuestions, notesFailed, refreshNotes, sharedNotes, startNotes } from '../src/app/shared-notes';
import { reached, unconfirmed } from '../src/app/agent-draft';
import { AgentDrafter } from '../src/app/agent-drafter';
import { providers } from '../src/providers';
import type { Result } from '../src/app/store';
import { NotesConnector } from '../src/context/connector';
import { Finder } from '../src/context/index';
import { withRaw } from '../src/context/raw';
import { fixture, monday, reply, test, text } from './agent-files/fixture';
import { shelfOf } from './context/vault';

const chat = { kind: 'chat', ai: 'codex' } as const;
function setup(t: TestContext) {
  const f = fixture(t), layouts: (() => void)[] = [], listeners = new Set<() => void>();
  const app = { workspace: { onLayoutReady: (cb: () => void) => { layouts.push(cb); } },
    vault: { adapter: { getBasePath: () => f.root, getFullPath: (path: string) => join(f.root, path) } } } as unknown as App;
  const state = { on: true, broken: false, fail: false, version: 0, folders: [] as string[], excluded: ['Private'], allowed: true, program: false, address: '', model: '' };
  const noteChoices: Choices = {
    bounds: () => {
      if (state.broken) throw new Error('unreadable exclusions');
      return { whole: state.on, folders: state.on ? state.folders : [], excluded: state.excluded, fixed: [], chats: false };
    },
    about: () => ({ program: state.program, address: state.address }), allowed: () => state.allowed, always: () => [],
    version: () => state.version,
  };
  const agent = { id: 'a', version: 0, model: '', enabled: true, folders: [{ path: 'Shop', edit: false, create: false }] };
  const store = { noteChoices: noteChoices as Choices | undefined, agents: {
    get: () => ({ on: true, agents: [agent] }) as AgentsView,
    subscribe: (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
  } };
  const shelf = shelfOf({ [monday]: text, 'Private/Diary.md': 'Never shared' });
  let count = 0, current!: Choices, finder!: Finder;
  const start = (agents?: AgentRuns) => {
    const stops: (() => void)[] = [], unload = () => { for (const cb of stops.splice(0)) cb(); };
    t.after(unload);
    const plugin = { app, register: (cb: () => void) => stops.push(cb) } as unknown as Plugin;
    const make: typeof openNotes = (plugin, choices) => {
      count++;
      if (state.fail) throw new Error('Do not retain the path to a private note.');
      current = choices;
      const raw = withRaw({ ...shelf, stamp: path => shelf.files[path], version: () => 0 });
      finder = new Finder(raw, { pause: async () => {} });
      plugin.register(() => finder.close());
      const notes = new NotesConnector(finder, raw, { ...choices, bounds: () => {
        const b = choices.bounds();
        return b && { ...b, missing: [] };
      } });
      notes.refresh();
      return { finder, notes, version: () => 0 };
    };
    startNotes(plugin, agents ? { ...store, agents } : store, () => ({}), make);
    return unload;
  };
  const layout = () => { for (const cb of layouts) cb(); };
  const gate = () => obsidianFiles(app, f.history + '-live', true, () => []);
  return { f, app, agent, store, state, shelf, start, layout, gate, listeners, count: () => count, choices: () => current, finder: () => finder };
}

test('No connector before layout; reloading leaves one live instance and one agent listener', t => {
  const s = setup(t), closed = s.start();
  assert.equal(sharedNotes(s.app), undefined);
  assert.equal(noteQuestions(s.app), undefined);
  assert.equal(notesFailed(s.app), false);
  assert.equal(s.count(), 0);
  assert.throws(() => s.gate().access([]).policy.mayRead(monday, chat), /cannot check/);
  closed();
  const off = s.start();
  s.layout(); s.layout();
  const old = sharedNotes(s.app)!;
  assert.equal(s.count(), 1);
  assert.equal(s.listeners.size, 1);
  assert.equal(old.mayRead(monday, chat).use, 'yes');
  off();
  assert.equal(s.listeners.size, 0);
  assert.equal(sharedNotes(s.app), undefined);
  assert.equal(noteQuestions(s.app), undefined);
  s.start(); s.layout();
  assert.equal(s.count(), 2);
  assert.equal(s.listeners.size, 1);
  assert.notEqual(old, sharedNotes(s.app));
  assert.equal(old.mayRead(monday, chat).use, 'no');
});

test('A failed open is reported only in that session and leaves an early agent gate closed until reload', t => {
  const s = setup(t), gate = s.gate(), stop = s.start();
  s.state.fail = true;
  assert.equal(notesFailed(s.app), false);
  s.layout(); s.layout();
  assert.equal(notesFailed(s.app), true);
  assert.equal(noteQuestions(s.app), undefined);
  assert.equal(sharedNotes(s.app), undefined);
  assert.equal(s.count(), 1);
  assert.equal(s.listeners.size, 0);
  assert.throws(() => gate.access([]).policy.mayRead(monday, chat), /cannot check/);
  stop();
  assert.equal(notesFailed(s.app), false);
  s.state.fail = false;
  s.start(); s.layout();
  assert.equal(gate.access([]).policy, sharedNotes(s.app));
  assert.equal(notesFailed(s.app), false);
  assert.deepEqual(noteQuestions(s.app), []);
});

test('The same finder supplies questions and a vault-list failure reaches the caller', t => {
  const s = setup(t);
  s.start(); s.layout();
  const error = new Error('vault list unavailable');
  s.finder().doubts = () => { throw error; };
  assert.throws(() => noteQuestions(s.app), cause => cause === error);
  assert.equal(notesFailed(s.app), false);
});

test('Layout before stored choices: block access until startup refreshes the same connector', async t => {
  const s = setup(t), choices = s.store.noteChoices;
  s.store.noteChoices = undefined;
  s.start(); s.layout();
  const notes = sharedNotes(s.app)!, { policy, who } = s.gate().access([{ path: 'Shop', identity: '', edit: false, create: false }]);
  assert.equal(policy, notes);
  assert.equal(notes.mayRead(monday, chat).use, 'no');
  assert.equal(policy.mayRead(monday, who).use, 'no');
  assert.deepEqual(s.shelf.asked, []);
  s.store.noteChoices = choices;
  refreshNotes(s.app);
  await s.finder().ready();
  assert.equal(s.count(), 1);
  assert.equal(notes.mayRead(monday, chat).use, 'yes');
  assert.equal(policy.mayRead(monday, who).use, 'yes');
  assert.equal(policy.mayRead('Private/Diary.md', who).use, 'no');
});

test('Agent and chat hold the same object, see a changed exclusion together and stop together on a read failure', async t => {
  const s = setup(t);
  s.start(); s.layout();
  const notes = sharedNotes(s.app)!, gate = s.gate(), { policy, who } = gate.access([{ path: 'Shop', identity: '', edit: false, create: false }]);
  assert.equal(policy, notes);
  assert.deepEqual([notes.mayRead(monday, chat).use, policy.mayRead(monday, who).use], ['yes', 'yes']);
  s.state.excluded.push(monday); refreshNotes(s.app);
  assert.deepEqual([notes.mayRead(monday, chat).use, policy.mayRead(monday, who).use], ['no', 'no']);
  s.state.excluded.pop(); refreshNotes(s.app);
  const still = policy.watch(who);
  await notes.openForUser(monday);
  const decision = policy.mayUse(monday, text, who);
  assert.notEqual(decision.use, 'no');
  if (decision.use === 'no') return;
  const sent = [{ path: monday, print: decision.print }] as const;
  assert.equal(still(sent), undefined);
  s.state.broken = true;
  assert.ok(still(sent));
  assert.deepEqual([notes.mayRead(monday, chat).use, policy.mayRead(monday, who).use, policy.mayName('Shop', who).use], ['no', 'no', 'no']);
  assert.equal(await notes.open(chat, monday), undefined);
});

test('Notes off: still follow an excluded folder rename without reading notes', async t => {
  const s = setup(t);
  s.state.on = false;
  s.start(); s.layout();
  const notes = sharedNotes(s.app)!;
  await s.finder().ready();
  assert.deepEqual(s.choices().bounds(), { whole: false, folders: [], excluded: ['Private'], fixed: [], chats: false });
  assert.equal(notes.mayRead(monday, chat).use, 'no');
  s.shelf.files['Moved/Diary.md'] = s.shelf.files['Private/Diary.md']!;
  delete s.shelf.files['Private/Diary.md'];
  notes.renamed('Private', 'Moved');
  const questions = noteQuestions(s.app)!;
  assert.deepEqual(questions, s.finder().doubts());
  assert.equal(questions[0]!.entry, 'Private');
  assert.ok(questions[0]!.now.includes('Moved'));
  assert.deepEqual(s.shelf.asked, []);
  s.state.on = true; refreshNotes(s.app);
  await s.finder().ready();
  assert.deepEqual(notes.mayRead('Moved/Diary.md', chat), { use: 'no', why: 'confirm' });
  assert.deepEqual(s.shelf.asked, []);
});

const value = <T>(result: Result<T>) => { assert.ok(result.ok, result.ok ? '' : result.message); return result.value; };

function earlyAgent(t: TestContext) {
  const s = setup(t), { f } = s, early = s.gate(), sent: string[] = [];
  const events = { opened: 0, beforeStart: () => {} };
  // The real adapter supplies the connector. Only the editor and disk operations are fixtures.
  const agents = new AgentRuns({
    folder: () => f.dir, tree: () => ({ folders: ['Shop'], notes: [monday] }), closed: () => false, tool: () => '',
    gate: history => {
      events.opened++;
      return new FileGate({ ...f.options, history, policy: () => early.access([]).policy });
    },
    ask: async input => {
      events.beforeStart();
      const message = input.stillAllowed?.();
      if (message) return { status: 'failed', message, partial: '', mayStillBeRunning: false };
      sent.push(input.prompt);
      return { status: 'answered', text: reply() };
    },
  });
  const start = () => s.start(agents), stop = start();
  agents.start();
  value(agents.turnOn(true));
  const agent = value(agents.saveAgent({ name: 'Reader', job: '', instructions: 'Read.', model: '', enabled: true,
    folders: [{ path: 'Shop', edit: false, create: false }] }));
  const ask = { agent, task: 'Read.', notes: [monday] };
  return { ...s, start, stop, agents, events, sent, ask, early };
}

test('Agents opened before layout and switched off and on keep one gate that uses the current connector', async t => {
  const s = earlyAgent(t), { agents, ask } = s;
  assert.equal(agents.prepare(ask).ok, false);
  s.layout(); await s.finder().ready();
  const notes = sharedNotes(s.app)!;
  assert.equal(s.early.access([]).policy, notes);
  assert.equal(value(agents.prepare(ask)).files.length, 1);
  const watch = notes.watch(chat);
  assert.equal(watch('nothing'), undefined);
  value(agents.turnOn(false));
  assert.equal(agents.prepare(ask).ok, false);
  value(agents.turnOn(true));
  assert.ok(watch('nothing'));
  assert.equal(value(agents.prepare(ask)).files.length, 1);
  assert.equal(s.events.opened, 1);
  assert.equal(s.count(), 1);
});

test('Reload with an open review: neither the old Add nor its already prepared plan is usable', async t => {
  const s = earlyAgent(t), { agents, ask } = s;
  s.f.write(monday, s.shelf.files[monday] = 'Birthday: 1990-03-04');
  s.layout(); await s.finder().ready();
  const review = value(agents.prepare(ask)).skipped[0]!.review!;
  assert.equal(await agents.openReview(review), true);
  const added = { ...ask, added: [review] }, plan = value(agents.prepare(added));
  assert.equal(plan.files.length, 1);
  s.stop(); s.start(); s.layout(); await s.finder().ready();
  assert.equal(await agents.openReview(review), false);
  assert.equal(value(agents.prepare(added)).files.length, 0);
  assert.equal(agents.run(plan).ok, false);
  assert.deepEqual(s.sent, []);
});

test('Reload during sign-in cannot lend the new connector to a run already in progress', async t => {
  const s = earlyAgent(t), { agents, ask } = s;
  s.layout(); await s.finder().ready();
  const old = sharedNotes(s.app);
  s.events.beforeStart = () => { s.stop(); s.start(); s.layout(); };
  value(agents.run(value(agents.prepare(ask))));
  await new Promise(done => setImmediate(done));
  assert.notEqual(sharedNotes(s.app), old);
  assert.equal(agents.get().runs[0]!.state, 'failed');
  assert.deepEqual(s.sent, []);
  assert.equal(value(agents.prepare(ask)).files.length, 1);
});

test('Changing a permission back never revives a launch, including agent folders, rights and model', t => {
  const s = setup(t);
  s.start(); s.layout();
  const notes = sharedNotes(s.app)!, choices = s.choices();
  const changes = [
    () => s.state.folders.length ? s.state.folders.pop() : s.state.folders.push('Shop'),
    () => s.state.excluded.length > 1 ? s.state.excluded.pop() : s.state.excluded.push(monday),
    () => { s.state.allowed = !s.state.allowed; },
    () => { s.state.address = s.state.address ? '' : 'https://example.invalid'; },
    () => { s.state.program = !s.state.program; },
    () => { s.state.model = s.state.model ? '' : 'new-model'; },
    () => { s.agent.folders[0]!.path = s.agent.folders[0]!.path === 'Shop' ? 'Archive' : 'Shop'; },
    () => { s.agent.folders[0]!.edit = !s.agent.folders[0]!.edit; },
    () => { s.agent.folders[0]!.create = !s.agent.folders[0]!.create; },
    () => { s.agent.model = s.agent.model ? '' : 'other'; },
  ];
  for (const [i, change] of changes.entries()) {
    const still = notes.watch({ kind: 'agent', ai: 'codex', folders: ['Shop'] });
    assert.equal(still('nothing'), undefined);
    let last = choices.version();
    for (let n = 0; n < 2; n++) {
      change();
      if (i < 6) { s.state.version++; refreshNotes(s.app); }
      else for (const cb of s.listeners) cb();
      assert.ok(choices.version() > last, 'change ' + i);
      last = choices.version();
    }
    assert.ok(still('nothing'), 'the first launch is gone: ' + i);
  }
  const still = notes.watch(chat);
  s.state.version += 2; // Both saves took place between looks.
  assert.ok(still('nothing'));
});

test('chat consent cannot expose folder names when drafting an agent, including the final check', async t => {
  const s = setup(t);
  const info = { program: false, chatNotesConsent: true };
  s.store.noteChoices!.about = () => info;
  s.start(); s.layout();
  await s.finder().ready();
  const policy = sharedNotes(s.app)!;
  const seen: string[] = [];
  const name = policy.mayName.bind(policy), watch = policy.watch.bind(policy);
  policy.mayName = (folder, who) => { seen.push(who.kind); return name(folder, who); };
  policy.watch = who => { seen.push(who.kind); return watch(who); };
  for (const model of ['', 'other']) {
    assert.equal(mayNameForDraft(s.app, 'Shop', 'perplexity', model, 'draft'), false);
    assert.equal(watchNamesForDraft(s.app, 'perplexity', model, 'draft')(['Shop']), false);
  }
  assert.deepEqual(seen, ['draft', 'draft', 'draft', 'draft']);
  for (const wrong of [undefined, 'chat'] as unknown as 'draft'[]) {
    assert.equal(mayNameForDraft(s.app, 'Shop', 'codex', '', wrong), false);
    assert.equal(watchNamesForDraft(s.app, 'codex', '', wrong)(['Shop']), false);
  }
  assert.ok(mayNameForDraft(s.app, 'Shop', 'codex', '', 'draft'));
  const pending = watchNamesForDraft(s.app, 'codex', '', 'draft');
  s.state.allowed = false;
  refreshNotes(s.app);
  assert.equal(pending(['Shop']), false);
});

test('A drafting AI gets the names the real connector lets it have, and no other', async t => {
  const s = setup(t), codex = providers.find(p => p.id === 'codex')!;
  Object.assign(s.shelf.files, { 'PublicKayak/Plan.md': 'Plan', 'PrivateKayak/Plan.md': 'Plan', 'QuietKayak/Plan.md': '---\ncrosscheck-context: false\n---\nPlan' });
  const folders = s.shelf.folders;
  s.shelf.folders = () => [...folders(), 'EmptyKayak'];
  s.state.excluded = ['Private', 'PrivateKayak'];
  s.store.noteChoices!.allowed = ai => ai === 'codex';
  const sent: string[] = [];
  const drafter = new AgentDrafter({
    mayName: (folder, ai, model) => mayNameForDraft(s.app, folder, ai, model, 'draft'),
    watchNames: (ai, model) => watchNamesForDraft(s.app, ai, model, 'draft'),
    ai: id => ({ provider: providers.find(p => p.id === id)!, model: '' }), closed: () => false, explain: o => o.message,
    runs: { holdForDraft: () => ({ ok: true as const, value: () => {} }) },
    ask: async input => {
      const refused = input.stillAllowed!();
      if (refused) return { status: 'failed', message: refused, notSent: true, partial: '', mayStillBeRunning: false };
      sent.push(input.prompt);
      return { status: 'failed', message: 'No.', partial: '', mayStillBeRunning: false };
    },
  });
  const plan = (provider = codex.id) => {
    const made = drafter.prepare({ provider, wish: 'Tidy', now: { name: '', job: '', instructions: '' }, folders: s.shelf.folders() });
    assert.ok(made.ok, made.ok ? '' : made.message);
    return made.value;
  };
  assert.deepEqual(plan().folders, [], 'no names before the note settings are there');
  s.start(); s.layout();
  await s.finder().ready();
  const shown = plan();
  assert.deepEqual(shown.folders, ['Shop', 'PublicKayak']);
  assert.ok(shown.text.includes('PublicKayak') && !/PrivateKayak|QuietKayak|EmptyKayak/.test(shown.text));
  assert.deepEqual(plan('claude').folders, [], 'an AI that may get no notes gets no name');
  await drafter.write(shown, new AbortController());
  assert.deepEqual(sent, [shown.text]);
  // What an answer records, per AI. Claude got no name, so one that Codex then writes into the form is asked about.
  const claude = new Set(reached(plan('claude').folders, [])), got = new Set(reached(shown.folders, []));
  assert.deepEqual([...claude], []);
  assert.deepEqual(unconfirmed(['PublicKayak'], claude), ['PublicKayak']);
  assert.deepEqual(unconfirmed(['PublicKayak', 'PrivateKayak'], got), ['PrivateKayak']);
  // Excluded after the preview: the approved text does not go, and the next one is without the name.
  s.state.excluded = ['Private', 'PrivateKayak', 'PublicKayak'];
  s.state.version++;
  refreshNotes(s.app);
  await s.finder().ready();
  const refused = await drafter.write(shown, new AbortController());
  assert.ok(!refused.ok && /Nothing was sent/.test(refused.message));
  assert.equal(sent.length, 1);
  assert.deepEqual(plan().folders, ['Shop']);
});

for (const when of ['before Ask', 'during sign-in']) test(`A note closed outside Obsidian ${when}, with no event yet, keeps its folder name from being sent`, async t => {
  const s = setup(t), codex = providers.find(p => p.id === 'codex')!;
  Object.assign(s.shelf.files, { 'Work/a.md': 'Plan' });
  const close = () => { s.shelf.files['Work/a.md'] = '---\ncrosscheck-context: false\n---\nPlan'; };
  const sent: string[] = [];
  const drafter = new AgentDrafter({
    mayName: (folder, ai, model) => mayNameForDraft(s.app, folder, ai, model, 'draft'),
    watchNames: (ai, model) => watchNamesForDraft(s.app, ai, model, 'draft'),
    ai: () => ({ provider: codex, model: '' }), closed: () => false, explain: o => o.message,
    runs: { holdForDraft: () => ({ ok: true as const, value: () => {} }) },
    ask: async input => {
      if (when === 'during sign-in') close();
      const refused = input.stillAllowed!();
      if (refused) return { status: 'failed', message: refused, notSent: true, partial: '', mayStillBeRunning: false };
      sent.push(input.prompt);
      return { status: 'failed', message: 'No.', partial: '', mayStillBeRunning: false };
    },
  });
  s.start(); s.layout();
  await s.finder().ready();
  const plan = () => {
    const made = drafter.prepare({ provider: codex.id, wish: 'Tidy', now: { name: '', job: '', instructions: '' }, folders: ['Work'] });
    assert.ok(made.ok, made.ok ? '' : made.message);
    return made.value;
  };
  const shown = plan();
  assert.deepEqual(shown.folders, ['Work']);
  if (when === 'before Ask') close();
  // What was read before still says yes. Only the disk knows.
  assert.ok(mayNameForDraft(s.app, 'Work', 'codex', '', 'draft'));
  const refused = await drafter.write(shown, new AbortController());
  assert.ok(!refused.ok && /folder names .* changed\. Nothing was sent/.test(refused.message), refused.ok ? 'sent' : refused.message);
  assert.deepEqual(sent, []);
  await s.finder().ready();
  const next = plan();
  assert.deepEqual(next.folders, [], 'the new text is shown without the name');
  assert.ok(!next.text.includes('"Work"'));
  await drafter.write(next, new AbortController());
  assert.deepEqual(sent, [next.text]);
});
