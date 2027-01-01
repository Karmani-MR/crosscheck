import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { defaultOffer, defaultRecipient } from '../src/app/note-defaults';
import { NoteRules, recoveryMarker } from '../src/app/note-rules';
import { pendingIdentity } from '../src/app/notes-words';
import { startNotes, mayNameForDraft as mayName, watchNamesForDraft as watchNames } from '../src/app/shared-notes';
import type { ProviderView } from '../src/app/store';
import { NotesConnector } from '../src/context/connector';
import { Finder } from '../src/context/index';
import { withRaw } from '../src/context/raw';
import { shelfOf } from './context/vault';

const codex = { id: 'codex', name: 'Codex', file: '', model: '' } as ProviderView;
const claude = { id: 'claude', name: 'Claude', file: '', model: 'sonnet' } as ProviderView;
const pair = [codex, claude];

// The launch branch requires the explicit draft purpose. The isolated
// consent base accepts the same calls but does not use that argument yet.
type App = Parameters<typeof mayName>[0];
const mayNameForDraft: (app: App, folder: string, ai: string, model: string, purpose: 'draft') => boolean = mayName;
const watchNamesForDraft: (app: App, ai: string, model: string, purpose: 'draft') => ReturnType<typeof watchNames> = watchNames;

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'cc-defaults-'));
  const file = path.join(dir, 'notes.json');
  const state = { existed: false, marker: null as unknown, questions: false, readable: true, writable: true,
    providers: [...pair], checks: 0, changes: 0, race: () => {}, inspect: () => {} };
  function start() {
    const rules = new NoteRules({
      folder(make) { if (!state.readable || (make && !state.writable)) throw new Error('Synthetic private path'); return dir; },
      existed: { get: () => state.existed, set: on => { state.existed = on; state.race(); } },
      questionsExist: () => state.questions,
      checkQuestions() { state.checks++; state.inspect(); },
      unsaved: recoveryMarker(() => state.marker, value => { state.marker = value; }),
      target: id => id,
      defaultRecipient: id => defaultRecipient(state.providers, id),
      pendingIdentity: id => pendingIdentity(state.providers, id),
      changed() { state.changes++; },
    });
    rules.load();
    return rules;
  }
  const rules = start();
  state.changes = 0;
  return { start, state, rules, dir, file, raw: () => readFileSync(file, 'utf8') };
}

test('one setup call, both settings at once, private file only, persists through restart', () => {
  const { rules, start, state, file, raw, dir } = fixture();
  assert.ok(rules.unconfigured());
  assert.equal(existsSync(file), false);
  assert.equal(rules.allowed('codex'), false);
  assert.equal(rules.allowed('claude'), false);
  rules.enableWholeVault();
  assert.equal(state.changes, 1);
  assert.equal(state.checks, 1);
  assert.deepEqual(readdirSync(dir), ['notes.json']);
  // Windows has no owner-only file modes.
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  const saved = raw();
  assert.deepEqual(Object.keys(JSON.parse(saved).ais), ['codex', 'claude']);
  for (const current of [rules, start()]) {
    current.reconcileProviders();
    assert.deepEqual(current.choice, { scope: 'whole', folders: [], chats: false, leftOut: false, excluded: [] });
    assert.ok(current.bounds().whole);
    assert.ok(current.allowed('codex') && current.allowed('claude'));
    for (const id of ['perplexity', 'muse', 'antigravity', 'own-codex']) assert.equal(current.allowed(id), false);
    assert.equal(current.unconfigured(), false);
    assert.throws(() => current.enableWholeVault());
    assert.equal(raw(), saved);
  }
});

test('existing choices including an empty persisted off switch never become defaults', () => {
  for (const prior of [(r: NoteRules) => r.allow('codex', false), (r: NoteRules) => r.allow('claude', true),
    (r: NoteRules) => r.choose({ scope: 'off' }), (r: NoteRules) => r.choose({ excluded: ['Private'], chats: true, leftOut: true }),
    (r: NoteRules) => r.choose({ scope: 'folders', folders: ['Chosen'] }), (r: NoteRules) => r.choose({ scope: 'whole' })]) {
    const { rules, start, raw } = fixture();
    prior(rules);
    const saved = raw();
    for (const current of [rules, start()]) {
      assert.equal(current.unconfigured(), false);
      assert.throws(() => current.enableWholeVault());
      assert.equal(raw(), saved);
    }
  }
});

test('late, uncertain or failed setup cannot overwrite, queue a retry or silently enable', () => {
  for (const mode of ['marker', 'previous', 'questions', 'read', 'write', 'race', 'broken', 'blocked', 'missing', 'stale', 'restart']) {
    const { state, rules, file, raw } = fixture();
    assert.ok(rules.unconfigured());
    if (mode === 'marker') state.marker = true;
    if (mode === 'previous') state.existed = true;
    if (mode === 'questions') state.questions = true;
    if (mode === 'read') state.readable = false;
    if (mode === 'write') state.writable = false;
    if (mode === 'race') state.race = () => writeFileSync(file, 'newer');
    if (mode === 'broken') writeFileSync(file, 'newer');
    if (mode === 'blocked') state.providers = [codex, { ...claude, model: 'sonar' }];
    if (mode === 'missing') state.providers = [claude];
    if (mode === 'stale') state.inspect = () => { state.marker = []; };
    if (mode === 'restart') state.inspect = () => { throw new Error('Synthetic private path'); };
    assert.throws(() => rules.enableWholeVault(), /^Error: Whole-vault setup was not applied\./, mode);
    assert.equal(rules.pendingSave, false);
    rules.saveAgain();
    assert.equal(state.changes, 0);
    assert.equal(rules.choice.scope, '');
    assert.ok(!rules.allowed('codex') && !rules.allowed('claude'));
    if (mode === 'race' || mode === 'broken') assert.equal(raw(), 'newer');
    else assert.equal(existsSync(file), false);
  }
});

test('revoke persists, stale access stops, file overrides never inherit setup', () => {
  const { rules, state, start, raw } = fixture();
  rules.enableWholeVault();
  const stale = start();
  rules.allow('claude', false);
  const saved = raw();
  assert.equal(stale.allowed('claude'), false);
  assert.equal(raw(), saved);
  const reboot = start();
  assert.ok(reboot.allowed('codex') && !reboot.allowed('claude'));
  state.providers = [{ ...codex, file: '/synthetic/other' }, claude];
  assert.equal(reboot.allowed('codex'), false);
  reboot.reconcileProviders();
  state.providers = [...pair];
  assert.equal(start().allowed('codex'), false);
});

test('setup preserves agent folder boundaries, exact text review and the final revocation check', async () => {
  const { rules, start } = fixture();
  const name = 'Trips/Tour.md', text = 'The kayak tour starts on Wednesday.';
  const shelf = shelfOf({ [name]: text, 'Other/Plan.md': 'A separate plan.', 'Templates/Demo.md': 'Sample.' });
  const raw = withRaw({ ...shelf, stamp: p => shelf.files[p], version: () => 1 });
  const finder = new Finder(raw, { pause: async () => {} });
  const notes = new NotesConnector(finder, raw, {
    bounds: () => ({ ...rules.bounds(), fixed: ['Templates'], missing: [] }),
    about: id => ({ setupGrant: rules.setupGrant(id) }), allowed: id => rules.allowed(id), always: () => rules.always(), version: () => rules.version(),
  });
  const who = { ai: 'codex', kind: 'chat' as const };
  assert.equal(notes.mayRead(name, who).use, 'no');
  rules.enableWholeVault();
  notes.refresh();
  await finder.ready();
  for (const { id: ai } of pair) {
    const agent = { ai, kind: 'agent' as const };
    assert.equal(notes.mayRead(name, agent).use, 'no');
    assert.equal(notes.mayRead(name, { ...agent, folders: [] }).use, 'no');
    assert.equal(notes.mayRead(name, { ...agent, folders: ['Trips'] }).use, 'yes');
    assert.equal(notes.mayRead('Other/Plan.md', { ...agent, folders: ['Trips'] }).use, 'no');
    assert.equal(notes.mayRead('Templates/Demo.md', { ...who, ai }).use, 'no');
  }
  const opened = await notes.open(who, name);
  assert.ok(opened);
  const item = { path: name, text, print: opened.print };
  const app = { workspace: { onLayoutReady(run: () => void) { run(); } } } as unknown as Parameters<typeof mayNameForDraft>[0];
  const plugin = { app, register() {} } as unknown as Parameters<typeof startNotes>[0];
  startNotes(plugin, { agents: { get: () => ({ on: true, agents: [] }), subscribe: () => () => {} } },
    () => ({}), () => ({ notes, finder, version: () => 1 }));
  for (const { id: ai } of pair) {
    for (const model of ['auto-router', 'muse', 'antigravity', 'openrouter/auto', 'sonar', 'auto', 'pplx', 'other:online']) {
      for (const kind of ['chat', 'agent', 'call'] as const) {
        const request = { kind, ai, model, folders: ['Trips'] };
        assert.equal(notes.mayRead(name, request).use, 'no', model);
        assert.equal(notes.mayName('Trips', request).use, 'no', model);
        assert.equal((await notes.pack(request, [item])).ok, false, model);
        assert.ok(notes.watch(request)([{ folder: 'Trips' }]), model);
        assert.ok(notes.watch(request)([item]), model);
      }
      assert.equal(mayNameForDraft(app, 'Trips', ai, model, 'draft'), false);
    }
    const model = ai === 'codex' ? 'gpt-5.5' : 'sonnet';
    assert.ok(mayNameForDraft(app, 'Trips', ai, model, 'draft'));
    assert.equal(notes.mayRead(name, { ...who, ai, model: 'high' }).use, 'yes');
  }
  assert.equal((await notes.pack(who, [{ ...item, text: 'Not reviewed' }])).ok, false);
  const packed = await notes.pack(who, [item]);
  assert.ok(packed.ok);
  assert.equal(packed.still(), undefined);
  const names = watchNamesForDraft(app, 'codex', 'gpt-5.5', 'draft');
  assert.ok(names(['Trips']));
  start().allow('codex', false);
  assert.ok(packed.still());
  assert.equal(names(['Trips']), false);
  assert.equal(watchNamesForDraft(app, 'claude', 'auto-router', 'draft')(['Trips']), false);
  finder.close();
});

test('whole-vault offer names exactly the built-in pair or neither', () => {
  const shown = defaultOffer(pair, 1);
  assert.match(shown!, /^[a-f0-9]{64}$/);
  assert.equal(defaultOffer([claude, codex], 1), shown);
  assert.notEqual(defaultOffer(pair, 2), shown);
  assert.notEqual(defaultOffer([codex, { ...claude, model: 'opus' }], 1), shown);
  for (const id of ['perplexity', 'pplx', 'muse', 'antigravity', 'own-codex', 'own-claude', 'Codex', 'unknown']) {
    const providers = [...pair, { ...codex, id }];
    assert.equal(defaultRecipient(providers, id), undefined);
    assert.equal(defaultOffer(providers, 1), shown);
  }
  for (const providers of [[], [codex], [claude], [...pair, codex], [...pair, claude]]) {
    assert.equal(defaultOffer(providers, 1), undefined);
  }
});

test('custom, renamed, malformed, ambiguous and blocked recipients have no shortcut', () => {
  for (const change of [
    { name: 'Codex alias' }, { id: 'own-codex' }, { file: '/synthetic/program' }, { file: undefined },
    { own: { kind: 'online', url: 'https://invalid.example' } }, { own: { kind: 'program' } }, { own: null },
    ...[null, undefined, ' ', 'muse', 'antiGravity', 'sonar', 'pplx', 'perplexity', 'auto', 'router', 'openrouter/x', 'x:online'].map(model => ({ model })),
  ]) {
    assert.equal(defaultOffer([{ ...codex, ...change } as ProviderView, claude], 1), undefined);
  }
});
