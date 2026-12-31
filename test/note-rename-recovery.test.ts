import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NoteRules, recoveryMarker, UNSAVED_BEFORE } from '../src/app/note-rules';

function setup() {
  const folder = mkdtempSync(path.join(tmpdir(), 'cc-rules-rename-'));
  const file = path.join(folder, 'notes.json');
  const state = { marker: null as unknown, moves: null as unknown, noWrite: false, movesFail: false, existed: false, during: undefined as (() => void) | undefined };
  function open() {
    const rules = new NoteRules({
      folder(make) { if (make) { if (state.noWrite) throw new Error('No folder.'); state.during?.(); } return folder; },
      existed: { get: () => state.existed, set: on => { state.existed = on; } },
      changed() {}, target: ai => ai, pendingIdentity: ai => ai,
      unsaved: recoveryMarker(() => state.marker, value => { state.marker = value; }),
      moves: { read: () => state.moves, write: value => { if (state.movesFail && Array.isArray(value)) throw new Error('No room.'); state.moves = structuredClone(value); } },
    });
    rules.load();
    return rules;
  }
  const first = open();
  first.choose({ scope: 'whole', excluded: ['Private/', 'Trips/Secret', 'Area/Inner'] });
  first.allow('codex', true);
  first.setRemoved('Chats/Chat.md', ['Shop/Left.md']);
  return { first, file, state, open };
}

type Move = [string, string];
const cases: Record<string, { moves: Move[]; chat?: string; left?: string; excluded?: string }> = {
  'a left-out note': { moves: [['Shop/Left.md', 'Shop/Moved.md']], left: 'Shop/Moved.md' },
  'a note renamed twice': { moves: [['Shop/Left.md', 'Shop/Moved.md'], ['Shop/Moved.md', 'Again.md']], left: 'Again.md' },
  'the folder of a left-out note': { moves: [['Shop', 'Store']], left: 'Store/Left.md' },
  'the chat': { moves: [['Chats/Chat.md', 'Chats/Talk.md']], chat: 'Chats/Talk.md', left: 'Shop/Left.md' },
  'the folder of the chat': { moves: [['Chats', 'Old chats']], chat: 'Old chats/Chat.md', left: 'Shop/Left.md' },
  'an excluded folder': { moves: [['Private', 'Open']], excluded: 'Open/' },
  'an excluded note': { moves: [['Trips/Secret.md', 'Trips/Open.md']], excluded: 'Trips/Open.md' },
  'a folder above an exclusion': { moves: [['Area', 'Zone']], excluded: 'Zone/inner' },
  'a note out of an excluded folder': { moves: [['Private/Diary.md', 'Diary.md']], excluded: 'Diary.md' },
};
const holds = (rules: NoteRules, it: (typeof cases)[string]) => {
  if (it.left) assert.ok(rules.removed(it.chat ?? 'Chats/Chat.md').includes(it.left), 'still left out');
  if (it.excluded) assert.ok(rules.bounds().excluded.includes(it.excluded), `still excluded: ${rules.bounds().excluded.join()}`);
};

const failures = ['the write fails', 'the file is missing', 'the file is truncated', 'the file goes missing at the last check', 'the file is damaged at the start'];
for (const failure of failures) for (const [what, it] of Object.entries(cases)) {
  test(`${what}, renamed while ${failure}, is still kept out after a restart and Save again`, () => {
    const setUp = setup(), { file, state, open } = setUp;
    let { first } = setUp;
    const hide = (text?: string) => { renameSync(file, file + '.kept'); if (text !== undefined) writeFileSync(file, text); };
    if (failure === 'the write fails') state.noWrite = true;
    if (failure === 'the file is missing') hide();
    if (failure === 'the file is truncated') hide('{');
    if (failure === 'the file goes missing at the last check') state.during = () => { state.during = undefined; hide(); };
    if (failure === 'the file is damaged at the start') { hide('{'); first = open(); }
    for (const [from, to] of it.moves) try { first.renamed(from, to); } catch { /* Refused or not saved. */ }
    state.noWrite = false;
    state.during = undefined;
    if (failure.startsWith('the file')) { rmSync(file, { force: true }); try { renameSync(file + '.kept', file); } catch { /* It was never moved. */ } }
    const later = open();
    holds(later, it);
    if (later.pendingSave) {
      assert.equal(later.problem, UNSAVED_BEFORE);
      assert.equal(later.allowed('codex'), false);
      later.saveAgain();
    }
    holds(later, it);
    holds(open(), it);
  });
}

for (const [what, it] of Object.entries(cases)) test(`${what} is still kept out by Save again without a restart`, () => {
  const { first, state, open } = setup();
  state.noWrite = true;
  for (const [from, to] of it.moves) try { first.renamed(from, to); } catch { /* Not saved. */ }
  // Something that is not saved at all, so that there is a pending choice for every case.
  try { first.choose({ leftOut: true }); } catch { /* Not saved. */ }
  state.noWrite = false;
  first.saveAgain();
  holds(first, it);
  holds(open(), it);
});

test('a saved rename keeps both names out, and a save does not empty the record', () => {
  const { first, state } = setup();
  first.renamed('Shop/Left.md', 'Shop/Moved.md');
  // An older file may come back under the old name, so what was left out stays left out under both.
  assert.deepEqual(first.removed('Chats/Chat.md'), ['Shop/Moved.md', 'Shop/Left.md']);
  assert.deepEqual((state.moves as unknown[]).at(-1), { removed: { 'Chats/Chat.md': ['Shop/Moved.md'] } });
});

test('another window that saves does not settle a rename that it does not follow', () => {
  const { first, file, state, open } = setup();
  const other = open();
  renameSync(file, file + '.kept');
  assert.throws(() => first.renamed('Shop/Left.md', 'Shop/Moved.md'), /Restart Obsidian/);
  renameSync(file + '.kept', file);
  state.marker = null;
  assert.throws(() => other.choose({ leftOut: true }), /Restart Obsidian/);
  assert.ok(open().removed('Chats/Chat.md').includes('Shop/Moved.md'));
});

test('a rename that cannot be recorded or saved leaves notes off, also after Save again', () => {
  const { first, state, open } = setup();
  state.movesFail = true;
  state.noWrite = true;
  assert.throws(() => first.renamed('Shop/Left.md', 'Shop/Moved.md'));
  assert.match(first.recoveryWarning, /"Shop\/Left.md" is now "Shop\/Moved.md"/);
  state.movesFail = state.noWrite = false;
  const later = open();
  assert.match(later.recoveryWarning, /lost track of a rename or of something you took away/);
  later.saveAgain();
  assert.equal(later.choice.scope, 'off');
  assert.equal(later.allowed('codex'), false);
  assert.deepEqual(state.moves, [{ scope: 'off', chats: false, only: [] }]);
});
