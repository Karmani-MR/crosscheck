import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { NotesConnector } from '../src/context/connector';
import { Finder } from '../src/context/index';
import { withRaw } from '../src/context/raw';
import { shelfOf } from './context/vault';

// Real VaultNotes, NoteRules, registered provider and receipt checks. Only
// Obsidian, preferences and the synthetic vault filesystem are stand-ins.
const code = await build({
  stdin: { contents: "export { VaultNotes } from './src/app/notes'; export { providers } from './src/providers';", resolveDir: process.cwd() },
  platform: 'node', bundle: true, write: false, format: 'esm',
  plugins: [{ name: 'stand-in', setup(builder) {
    builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'stub' }));
    builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents:
      'export class FileSystemAdapter {} export class TFile {} export class TFolder {}' }));
  } }],
});
const { VaultNotes, providers } = await import('data:text/javascript;base64,' + Buffer.from(code.outputFiles[0]!.contents).toString('base64'));
const id = 'perplexity', registered = providers.find((p: { id: string }) => p.id === id);

function setup() {
  const folder = mkdtempSync(path.join(tmpdir(), 'cc-route-'));
  const storage = new Map<string, unknown>();
  const state = { file: 'A', fail: '', set: '', ignoreWrites: false, resolvedFile: path.resolve('synthetic-A') as string | undefined };
  const plugin = { manifest: { id: 'demo' }, register() {}, app: {
    workspace: { onLayoutReady() {} },
    vault: { adapter: {} }, loadLocalStorage: (key: string) => storage.get(key),
    saveLocalStorage(key: string, value: unknown) { if (!state.ignoreWrites) storage.set(key, value); },
  } };
  function window(starting = false) {
    let notify = () => {};
    const view = { id, name: 'Perplexity', file: state.file, model: '', state: starting ? 'checking' : 'signed-in',
      resolvedFile: starting ? undefined : state.resolvedFile };
    const rows = [view];
    const notes = new VaultNotes(plugin, {
      get: () => ({ providers: rows, settings: { folder: '', answers: '' } }),
      subscribe(callback: () => void) { notify = callback; return () => {}; },
      recipient: () => {
        if (state.fail === 'missing') return;
        if (state.fail === 'throw') throw new Error('PRIVATE-DIAGNOSTIC');
        return { ai: state.fail === 'copy' ? { ...registered } : registered, provider: id,
          name: view.name, model: view.model, set: state.set, file: state.file,
          resolvedFile: view.state === 'checking' ? undefined : state.resolvedFile };
      },
    });
    Object.assign(notes.rules.host, { folder: () => folder, questionsExist: () => false, checkQuestions: () => {} });
    notes.rows = rows;
    notes.notify = () => notify();
    notes.checked = (resolvedFile?: string) => {
      view.state = resolvedFile ? 'signed-in' : 'failed';
      state.resolvedFile = view.resolvedFile = resolvedFile;
      notify();
    };
    if (starting) notes.start(); else notes.rules.load();
    return notes;
  }
  const a = window(), b = window();
  const move = (to: string) => {
    assert.equal(b.beforeProvider(id, true), true);
    state.file = to;
  };
  return { a, b, state, move, window };
}

test('Finishing a check can reorder the AI menu without clearing a reviewed note; real target changes still notify', () => {
  const { window } = setup(), notes = window(true);
  notes.checked(path.resolve('synthetic-A'));
  const codex = { id: 'codex', name: 'Codex', model: '', file: '', state: 'checking' };
  notes.rows.push(codex);
  notes.notify();
  let changes = 0;
  notes.subscribe(() => { changes++; });
  codex.state = 'answered';
  notes.rows.reverse();
  notes.notify();
  assert.equal(changes, 0);
  assert.equal(notes.rows[0], codex);
  codex.file = '/synthetic/alternate';
  notes.notify();
  assert.equal(changes, 1);
  codex.model = 'another';
  notes.notify();
  assert.equal(changes, 2);
});

for (const outcome of ['same', 'different', 'failed']) test('startup with a saved grant: no access until verification, outcome ' + outcome, () => {
  const { a, state, window } = setup();
  assert.ok(a.reviewPerplexityNotes()().ok);
  const original = state.resolvedFile;
  const next = window(true);
  assert.equal(next.permission(id), 'off');
  assert.equal(next.reviewPerplexityNotes(), undefined);
  next.rules.choose({ leftOut: true });
  assert.equal(next.permission(id), 'off');
  next.checked(outcome === 'same' ? original : outcome === 'different' ? path.resolve('synthetic-B') : undefined);
  assert.equal(next.permission(id), outcome === 'same' ? 'on' : 'off');
  next.checked(original);
  assert.equal(window().permission(id), outcome === 'same' ? 'on' : 'off');
});

for (const changed of [undefined, path.resolve('synthetic-B')]) test('a later ' + (changed ? 'replacement' : 'failed check') + ' revokes through restart', () => {
  const { a, state, window } = setup();
  assert.ok(a.reviewPerplexityNotes()().ok);
  const original = state.resolvedFile, next = window(true);
  next.checked(original);
  assert.equal(next.permission(id), 'on');
  next.checked(changed);
  next.checked(original);
  assert.equal(next.permission(id), 'off');
  assert.equal(window().permission(id), 'off');
});

for (const back of [true, false]) test('an old warning cannot authorize after a different window changes executable, restored: ' + back, () => {
  const { a, move, window } = setup();
  const confirm = a.reviewPerplexityNotes();
  assert.ok(confirm);
  move('B');
  if (back) move('A');
  assert.equal(confirm().ok, false);
  assert.equal(a.permission(id), 'off');
  assert.equal(window().permission(id), 'off');
});

test('an uninformed window changing A → B → A invalidates the grant through restart', () => {
  const { a, b, move, window } = setup();
  const confirm = a.reviewPerplexityNotes();
  assert.ok(confirm().ok);
  assert.equal(confirm().ok, false);
  assert.equal(a.permission(id), 'on');
  assert.equal(b.permission(id), 'off');
  move('B');
  move('A');
  assert.equal(a.permission(id), 'off');
  assert.equal(window().permission(id), 'off');
});

test('an unverified revision blocks a preference change, even in an uninformed window', () => {
  const { a, b, state } = setup();
  assert.ok(a.reviewPerplexityNotes()().ok);
  state.ignoreWrites = true;
  assert.equal(b.beforeProvider(id, true), false);
});

for (const file of ['', 'A']) test('only the same verified executable can use a grant, configured path: ' + (file || 'automatic'), () => {
  const { state, window } = setup();
  state.file = file;
  state.resolvedFile = undefined;
  assert.equal(window().reviewPerplexityNotes(), undefined);
  state.resolvedFile = 'relative';
  assert.equal(window().reviewPerplexityNotes(), undefined);
  state.resolvedFile = path.resolve('synthetic-A');
  const a = window();
  assert.ok(a.reviewPerplexityNotes()().ok);
  assert.equal(window().permission(id), 'on');
  state.resolvedFile = path.resolve('synthetic-B');
  assert.equal(a.permission(id), 'off');
  assert.equal(window().permission(id), 'off');
});

for (const fail of ['missing', 'throw', 'copy', 'path', 'model', 'auto', 'lost', 'explicit', 'explicit-lost']) test('stale or invalid live recipient blocks confirmation and final send: ' + fail, async () => {
  const { state, window } = setup();
  if (fail === 'auto' || fail === 'lost') Object.assign(state, { file: '', resolvedFile: path.resolve('synthetic-A') });
  const original = { ...state }, a = window();
  const confirm = a.reviewPerplexityNotes();
  const change = () => {
    if (fail === 'path') state.file = 'B';
    else if (fail === 'auto' || fail === 'explicit') state.resolvedFile = path.resolve('synthetic-B');
    else if (fail === 'lost' || fail === 'explicit-lost') state.resolvedFile = undefined;
    else if (fail === 'model') state.set = 'auto-router';
    else state.fail = fail;
  };
  change();
  assert.equal(a.reviewPerplexityNotes(), undefined);
  const result = confirm();
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.message, /PRIVATE-DIAGNOSTIC/);
  Object.assign(state, original);
  assert.ok(a.reviewPerplexityNotes()().ok);
  const name = 'Demo.md', text = 'Kayaks return by noon.';
  const shelf = shelfOf({ [name]: text });
  const raw = withRaw({ ...shelf, stamp: p => shelf.files[p], version: () => 1 });
  const finder = new Finder(raw, { pause: async () => {} });
  const notes = new NotesConnector(finder, raw, {
    ...a.choices, version: () => a.rules.version(),
    bounds: () => ({ whole: true, folders: [], excluded: [], fixed: [], missing: [], chats: false }),
  });
  const who = { ai: id, model: 'high', kind: 'chat' as const };
  notes.refresh();
  await finder.ready();
  const opened = await notes.open(who, name);
  assert.ok(opened);
  const item = { path: name, text, print: opened.print };
  const packed = await notes.pack(who, [item]);
  assert.ok(packed.ok);
  assert.equal(packed.still(), undefined);
  change();
  assert.ok(packed.still());
  assert.equal(a.permission(id), 'off');
  assert.equal((await notes.pack(who, [item])).ok, false);
});
