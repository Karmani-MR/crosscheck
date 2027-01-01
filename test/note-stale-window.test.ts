import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NoteRules, recoveryMarker, UNSAVED_BEFORE } from '../src/app/note-rules';
import { NotesConnector } from '../src/context/connector';
import { Finder } from '../src/context/index';
import { withRaw } from '../src/context/raw';
import { shelfOf } from './context/vault';

function setup() {
  const folder = mkdtempSync(path.join(tmpdir(), 'cc-rules-windows-'));
  const file = path.join(folder, 'notes.json');
  const state = { marker: null as unknown, during: undefined as (() => void) | undefined, markerFails: false, questionsFail: false };
  function open() {
    const rules = new NoteRules({
      folder(make) { if (make) state.during?.(); return folder; },
      changed() {}, target: ai => ai, pendingIdentity: ai => ai,
      unsaved: recoveryMarker(() => { if (state.markerFails) throw new Error('No storage.'); return state.marker; }, value => { state.marker = value; }),
      checkQuestions() { if (state.questionsFail) throw new Error('Restart Obsidian before using notes.'); },
    });
    rules.load();
    return rules;
  }
  const old = open(), first = open();
  first.choose({ scope: 'whole', chats: true, excluded: ['Original'] });
  first.allow('codex', true);
  return { old, first, second: open(), file, state, open };
}

for (const action of ['exclude', 'revoke', 'marker', 'damage']) test('ordinary window refuses stale ' + action + ' without writing either store', () => {
  const { first, second, file, state } = setup();
  const original = readFileSync(file);
  assert.equal(second.allowed('codex'), true);
  if (action === 'exclude') first.choose({ excluded: ['Original', 'Private'] });
  if (action === 'revoke') first.allow('codex', false);
  if (action === 'marker') state.marker = [];
  if (action === 'damage') writeFileSync(file, '{bad');
  const expected = readFileSync(file), marker = state.marker;
  assert.equal(second.allowed('codex'), false);
  assert.equal(second.bounds().whole, false);
  assert.equal(second.bounds().chats, false);
  assert.throws(() => second.choose({ leftOut: true }), /Restart Obsidian/);
  assert.throws(() => second.allow('claude', true), /Restart Obsidian/);
  assert.equal(second.pendingSave, false);
  assert.deepEqual(readFileSync(file), expected);
  // A damaged file is not another window's choice, so the refused narrowing change leaves the recovery lock.
  if (action === 'damage') assert.deepEqual(state.marker, []); else assert.equal(state.marker, marker);
  // A transient problem cannot bring an already invalidated preview back.
  writeFileSync(file, original);
  state.marker = null;
  assert.equal(second.allowed('codex'), false);
});

test('newly created file and late exclusion both win over an unrelated stale save, without prior reads', () => {
  const { old, first, second, open, state } = setup();
  assert.throws(() => old.choose({ scope: 'off' }), /Restart Obsidian/);
  state.during = () => {
    state.during = undefined;
    first.choose({ excluded: ['Original', 'Private'] });
  };
  assert.throws(() => second.mark('Demo.md', 'text'), /Restart Obsidian/);
  assert.equal(state.marker, null);
  assert.equal(second.pendingSave, false);
  const latest = open();
  assert.equal(latest.allowed('codex'), true);
  assert.deepEqual(latest.choice.excluded, ['Original', 'Private']);
  assert.deepEqual(latest.always(), []);
});

test('a newer exclusion stops the old connector at the final send check and blocks another read', async () => {
  const { first, second } = setup();
  const name = 'Private/Demo.md', text = 'Kayaks return by noon.';
  const shelf = shelfOf({ [name]: text, 'Original/Other.md': 'Not shared.' });
  const raw = withRaw({ ...shelf, stamp: p => shelf.files[p], version: () => 1 });
  const finder = new Finder(raw, { pause: async () => {} });
  const notes = new NotesConnector(finder, raw, {
    version: () => second.version(), about: () => ({}), allowed: ai => second.allowed(ai),
    always: () => second.always(), bounds: () => ({ ...second.bounds(), fixed: [], missing: [] }),
  });
  const who = { kind: 'chat' as const, ai: 'codex' };
  notes.refresh();
  await finder.ready();
  const opened = await notes.open(who, name);
  assert.ok(opened);
  const packed = await notes.pack(who, [{ path: name, text, print: opened.print }]);
  assert.ok(packed.ok);
  assert.equal(packed.still(), undefined);
  first.choose({ excluded: ['Original', 'Private'] });
  assert.ok(packed.still());
  assert.equal(notes.mayRead(name, who).use, 'no');
  assert.equal(await notes.open(who, name), undefined);
});

// A backup or sync tool can take the file away, leave it half written or make it unreadable for a moment.
const broken = {
  missing: () => {},
  truncated: (file: string) => writeFileSync(file, '{'),
  invalid: (file: string) => writeFileSync(file, '{}'),
  unreadable: (file: string) => mkdirSync(file),
};
for (const [how, breakIt] of Object.entries(broken)) for (const check of ['first', 'last', 'earlier']) for (const action of ['exclude', 'revoke']) {
  test('a refused ' + action + ' with the choices ' + how + ' at the ' + check + ' check stays closed after a restart', () => {
    const { first, file, state, open } = setup();
    const hide = () => { renameSync(file, file + '.kept'); breakIt(file); };
    if (check === 'last') state.during = () => { state.during = undefined; hide(); }; else hide();
    // A permission check saw it before the user changed anything.
    if (check === 'earlier') assert.equal(first.allowed('codex'), false);
    const change = () => action === 'exclude' ? first.choose({ excluded: ['Original', 'Private'] }) : first.allow('codex', false);
    assert.throws(change, /Restart Obsidian/);
    assert.equal(first.bounds().whole, false);
    rmSync(file, { recursive: true, force: true });
    renameSync(file + '.kept', file);
    const later = open();
    assert.notEqual(state.marker, null);
    assert.equal(later.problem, UNSAVED_BEFORE);
    assert.equal(later.allowed('codex'), false);
    assert.equal(later.bounds().whole, false);
  });
}

test('a refused wider choice while the choices cannot be read leaves no lock', () => {
  const { first, file, state, open } = setup();
  renameSync(file, file + '.kept');
  mkdirSync(file);
  assert.throws(() => first.allow('claude', true), /Restart Obsidian/);
  rmdirSync(file);
  renameSync(file + '.kept', file);
  assert.equal(state.marker, null);
  assert.equal(open().allowed('codex'), true);
});

test('a refused narrowing change sets the lock even when the marker cannot be read', () => {
  const { first, file, state } = setup();
  renameSync(file, file + '.kept');
  state.markerFails = true;
  assert.throws(() => first.allow('codex', false), /Restart Obsidian/);
  assert.notEqual(state.marker, null);
});

test('a marker that is there is kept as it is', () => {
  const { first, file, state } = setup();
  const theirs = ['a'.repeat(64)];
  state.marker = theirs;
  renameSync(file, file + '.kept');
  assert.throws(() => first.allow('codex', false), /Restart Obsidian/);
  assert.equal(state.marker, theirs);
});

for (const [how, breakIt] of Object.entries({ ...broken, 'questions unchecked': undefined })) for (const check of ['first', 'last']) {
  if (!breakIt && check === 'last') continue;
  test('a refused rename of a left-out note (' + how + ', ' + check + ' check) stays closed after a restart', () => {
    const { first, file, state, open } = setup();
    first.setRemoved('Chat.md', ['Left.md']);
    const hide = () => { if (!breakIt) { state.questionsFail = true; return; } renameSync(file, file + '.kept'); breakIt(file); };
    if (check === 'last') state.during = () => { state.during = undefined; hide(); }; else hide();
    assert.throws(() => first.renamed('Left.md', 'Moved.md'), /Restart Obsidian/);
    if (breakIt) { rmSync(file, { recursive: true, force: true }); renameSync(file + '.kept', file); }
    state.questionsFail = false;
    const later = open();
    assert.equal(later.problem, UNSAVED_BEFORE);
    assert.equal(later.allowed('codex'), false);
    assert.equal(later.bounds().whole, false);
  });
}

test('an exclusion refused by the questions check while the file is gone stays closed after a restart', () => {
  const { first, file, state, open } = setup();
  renameSync(file, file + '.kept');
  state.questionsFail = true;
  assert.throws(() => first.choose({ excluded: ['Original', 'Private'] }), /Restart Obsidian/);
  renameSync(file + '.kept', file);
  state.questionsFail = false;
  assert.equal(open().problem, UNSAVED_BEFORE);
});
