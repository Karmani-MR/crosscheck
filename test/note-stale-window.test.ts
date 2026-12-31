import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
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
  const state = { marker: null as unknown, during: undefined as (() => void) | undefined };
  function open() {
    const rules = new NoteRules({
      folder(make) { if (make) state.during?.(); return folder; },
      changed() {}, target: ai => ai, pendingIdentity: ai => ai,
      unsaved: recoveryMarker(() => state.marker, value => { state.marker = value; }),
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
  assert.equal(state.marker, marker);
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

// A backup or virus tool, or a full table of open files, can make the file unreadable for a moment.
for (const seen of [false, true]) for (const action of ['exclude', 'revoke']) test('a refused ' + action + ' while the choices cannot be read' + (seen ? ', after a check already failed,' : '') + ' stays closed after a restart', () => {
  const { first, file, state, open } = setup();
  // A folder where the file was: it is there, and it cannot be read.
  renameSync(file, file + '.kept');
  mkdirSync(file);
  if (seen) assert.equal(first.allowed('codex'), false);
  const change = () => action === 'exclude' ? first.choose({ excluded: ['Original', 'Private'] }) : first.allow('codex', false);
  assert.throws(change, /Restart Obsidian/);
  rmdirSync(file);
  renameSync(file + '.kept', file);
  const later = open();
  assert.notEqual(state.marker, null);
  assert.equal(later.problem, UNSAVED_BEFORE);
  assert.equal(later.allowed('codex'), false);
  assert.equal(later.bounds().whole, false);
});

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
