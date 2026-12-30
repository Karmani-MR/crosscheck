import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { digest } from '../src/agent-files/guard';
import { NoteRules, recoveryMarker } from '../src/app/note-rules';
import { neverWhy, pendingIdentity } from '../src/app/notes-words';
import type { ProviderView } from '../src/app/store';
import { NotesConnector, type Rules } from '../src/context/connector';
import { Finder } from '../src/context/index';
import { isContextLockedOff, isLockedOff } from '../src/context/locked';
import { withRaw } from '../src/context/raw';
import { shelfOf } from './context/vault';

test('real warning on a stand-in modal: Cancel focused; delayed, single-use confirmation only', async () => {
  const built = await build({
    stdin: { contents: "export { PerplexityNotesWarning } from './src/ui/notes-settings';", resolveDir: process.cwd() },
    platform: 'node', bundle: true, write: false, format: 'esm',
    plugins: [{ name: 'stand-in', setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents:
        'export class Modal {} export class Setting {} export class FuzzySuggestModal {} export class Component {} export class View {} export class Notice {} export function setIcon() {}' }));
    } }],
  });
  const { PerplexityNotesWarning } = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0]!.contents).toString('base64'));
  let count = 0;
  function open() {
    const dialog = new PerplexityNotesWarning({}, () => count++);
    let focus = '', title = '', enable = () => {};
    const buttons: Record<string, HTMLButtonElement> = {}, words: string[] = [];
    dialog.setTitle = (text: string) => { title = text; };
    dialog.close = () => dialog.onClose();
    dialog.contentEl = {
      win: { setTimeout(run: () => void, delay: number) { assert.ok(delay >= 700); enable = run; } },
      createEl(_: string, { text }: { text: string }) { words.push(text); },
      createDiv: () => ({ createEl(_: string, { text }: { text: string }) {
        return buttons[text] = { isConnected: true, focus() { focus = text; } } as HTMLButtonElement;
      } }),
      empty() { for (const button of Object.values(buttons)) Object.assign(button, { isConnected: false }); },
    };
    dialog.onOpen();
    assert.equal(focus, 'Cancel');
    assert.equal(title, 'Allow Perplexity to use selected notes in chat?');
    assert.equal(words.join(' '), 'Perplexity can use services connected to your account. If automatic device switching is on, Perplexity can run tools on a connected computer without asking you first. Crosscheck cannot prevent either. Review Settings → Devices in Perplexity before continuing. Turning this on sends nothing. You’ll review the exact text before sending.');
    return { enable, press: (detail: number, label = 'Allow selected notes') => buttons[label]!.onclick!({ detail } as MouseEvent) };
  }
  const first = open();
  first.press(1);
  first.press(1, 'Cancel');
  first.enable();
  first.press(1);
  const next = open();
  next.enable();
  next.press(2);
  assert.equal(count, 0);
  next.press(1);
  next.press(1);
  assert.equal(count, 1);
});

const ai = 'perplexity';
const view = { id: ai, name: 'Perplexity', file: '', model: '' } as ProviderView;
function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'cc-chat-notes-'));
  const file = path.join(dir, 'notes.json');
  const state = { nonce: null as unknown, marker: null as unknown, disk: true, local: true, providers: [view] };
  function start() {
    const rules = new NoteRules({
      folder(make) { if (make && !state.disk) throw new Error(); return dir; },
      changed() {}, target: id => id,
      pendingIdentity: id => pendingIdentity(state.providers, id),
      chatConsent: { read: () => state.nonce, write: value => { if (state.local) state.nonce = value; } },
      unsaved: recoveryMarker(() => state.marker, v => { state.marker = v; }),
    });
    rules.load();
    rules.reconcileProviders();
    return rules;
  }
  const rules = start();
  rules.choose({ scope: 'whole' });
  return { rules, state, start, file };
}

test('exact built-in eligibility never changes agent, custom, routing or chat-only locks', () => {
  for (const scope of ['chat-notes', 'shared-memory'] as const) {
    assert.equal(isLockedOff(ai, {}), true);
    assert.equal(isContextLockedOff(ai, {}, scope, false), true);
    assert.equal(isContextLockedOff(ai, { model: 'high' }, scope, true), false);
    for (const id of ['muse', 'antigravity', 'Perplexity', 'pplx', 'sonar', 'own-perplexity']) {
      assert.equal(isContextLockedOff(id, { model: 'high' }, scope, true), true);
    }
    for (const info of [{ address: '' }, { address: 'https://example.invalid' }, { program: true },
      ...['auto', 'router', 'openrouter/auto', 'model-router', 'sonar', 'pplx', 'a:online', '@preset/a'].map(model => ({ model }))]) {
      assert.equal(isContextLockedOff(ai, info, scope, true), true);
    }
  }
  for (const id of ['muse', 'antigravity']) assert.match(neverWhy({ id, name: id }), /chat only/);
  assert.equal(pendingIdentity([view, view], ai), undefined);
  assert.equal(pendingIdentity([], ai), undefined);
});

test('a matching legacy target, a generic switch and a stale backup cannot authorize', () => {
  const { rules, start, file } = fixture();
  assert.equal(rules.allowed(ai), false);
  assert.throws(() => rules.allow(ai, true));
  const old = JSON.parse(readFileSync(file, 'utf8'));
  old.ais[ai] = digest(ai);
  writeFileSync(file, JSON.stringify(old));
  const upgraded = start();
  assert.equal(upgraded.allowed(ai), false);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).ais, {});
  upgraded.confirmPerplexityNotes();
  const backup = readFileSync(file);
  const reopened = start();
  assert.equal(reopened.allowed(ai), true);
  reopened.allow(ai, false);
  assert.equal(start().allowed(ai), false);
  writeFileSync(file, backup);
  assert.equal(start().allowed(ai), false);
});

for (const action of ['grant', 'revoke', 'unrelated edit']) test('failed ' + action + ' cannot grant via recovery or restart', () => {
  const { rules, start, state } = fixture();
  if (action !== 'grant') rules.confirmPerplexityNotes();
  state.disk = false;
  assert.throws(() => action === 'grant' ? rules.confirmPerplexityNotes() : action === 'revoke' ? rules.allow(ai, false) : rules.choose({ chats: true }));
  assert.equal(rules.allowed(ai), false);
  assert.equal(rules.pendingChoice(ai), false);
  assert.throws(() => rules.confirmPerplexityNotes());
  state.disk = true;
  const restarted = start();
  assert.equal(restarted.pendingChoice(ai), false);
  restarted.saveAgain([]);
  assert.equal(start().allowed(ai), false);
});

test('silent local write failure and missing provider fail closed', () => {
  const { rules, start, state } = fixture();
  state.local = false;
  assert.throws(() => rules.confirmPerplexityNotes());
  assert.equal(start().allowed(ai), false);
  state.local = true;
  rules.confirmPerplexityNotes();
  state.providers = [];
  assert.equal(rules.allowed(ai), false);
  assert.throws(() => rules.confirmPerplexityNotes());
  state.providers = [view];
  assert.equal(rules.allowed(ai), false);
});

for (const check of [false, true]) test('a stale window cannot restore a disk-only revoke, prior permission read: ' + check, () => {
  const { rules, state, start } = fixture();
  rules.confirmPerplexityNotes();
  const stale = start();
  assert.equal(stale.allowed(ai), true);
  state.local = false;
  rules.allow(ai, false);
  if (check) assert.equal(stale.allowed(ai), false);
  assert.equal(start().allowed(ai), false);
  assert.throws(() => stale.choose({ scope: 'folders' }), /Restart Obsidian/);
  assert.equal(start().allowed(ai), false);
});

for (const local of [true, false]) test('only chat can pack the exact opened note; final check catches revocation in another window, local write: ' + local, async () => {
  const { rules, start, state } = fixture();
  const name = 'Trips.md', text = 'The kayak tour starts on Wednesday.';
  const shelf = shelfOf({ [name]: text });
  const raw = withRaw({ ...shelf, stamp: p => shelf.files[p], version: () => 1 });
  const finder = new Finder(raw, { pause: async () => {} });
  const policy: Rules = {
    bounds: () => ({ whole: true, folders: [], excluded: [], fixed: [], missing: [], chats: false }),
    about: () => ({}), allowed: () => true, always: () => [], version: () => rules.version(),
  };
  const notes = new NotesConnector(finder, raw, policy);
  const who = { ai, model: 'high', kind: 'chat' as const };
  assert.equal(notes.mayRead(name, who).use, 'no');
  policy.about = () => ({ chatNotesConsent: rules.allowed(ai) });
  rules.confirmPerplexityNotes();
  notes.refresh();
  await finder.ready();
  for (const kind of ['agent', 'call'] as const) assert.equal(notes.mayRead(name, { ...who, kind }).use, 'no');
  const opened = await notes.open(who, name);
  assert.ok(opened);
  const item = { path: name, text, print: opened.print };
  assert.equal((await notes.pack(who, [{ ...item, text: 'Not reviewed' }])).ok, false);
  const packed = await notes.pack(who, [item]);
  assert.ok(packed.ok);
  assert.ok(packed.block.includes(text));
  assert.equal(packed.still(), undefined);
  state.local = local;
  start().allow(ai, false);
  assert.ok(packed.still());
  assert.equal((await notes.pack(who, [item])).ok, false);
});
