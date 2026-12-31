import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NoteRules, recoveryMarker } from '../src/app/note-rules';

function setup(from: 'whole' | 'folders' = 'whole') {
  const folder = mkdtempSync(path.join(tmpdir(), 'cc-rules-taken-'));
  const file = path.join(folder, 'notes.json');
  const state = { marker: null as unknown, moves: null as unknown, noWrite: false, movesFail: false, noQuestions: false, existed: false, during: undefined as (() => void) | undefined };
  function open() {
    const rules = new NoteRules({
      folder(make) { if (make) { if (state.noWrite) throw new Error('No folder.'); state.during?.(); } return folder; },
      existed: { get: () => state.existed, set: on => { state.existed = on; } },
      checkQuestions() { if (state.noQuestions) throw new Error('Questions are not current.'); },
      changed() {}, target: ai => ai, pendingIdentity: ai => ai,
      unsaved: recoveryMarker(() => state.marker, value => { state.marker = value; }),
      moves: { read: () => structuredClone(state.moves), write: value => { if (state.movesFail && Array.isArray(value)) throw new Error('No room.'); state.moves = structuredClone(value); } },
    });
    rules.load();
    return rules;
  }
  const first = open();
  first.choose(from === 'whole' ? { scope: 'whole', chats: true } : { scope: 'folders', folders: ['One', 'Two'], chats: true });
  first.allow('codex', true);
  first.mark('Always.md', 'print');
  first.setRemoved('Chat.md', ['A.md']);
  return { first, file, state, open };
}

interface Case { from?: 'folders'; take: (rules: NoteRules) => void; holds: (rules: NoteRules) => void }
const cases: Record<string, Case> = {
  'an added exclusion': { take: r => r.choose({ excluded: ['Private/'] }), holds: r => assert.ok(r.choice.excluded.includes('Private/')) },
  'an added left-out note': { take: r => r.setRemoved('Chat.md', ['A.md', 'B.md']), holds: r => assert.ok(r.removed('Chat.md').includes('B.md')) },
  'an AI switched off': { take: r => r.allow('codex', false), holds: r => assert.equal(r.allowed('codex'), false) },
  'notes switched off': { take: r => r.choose({ scope: 'off' }), holds: r => assert.equal(r.choice.scope, 'off') },
  'a narrower scope': { take: r => r.choose({ scope: 'folders', folders: ['One'] }), holds: r => { assert.notEqual(r.choice.scope, 'whole'); assert.ok(r.choice.folders.every(it => it === 'One')); } },
  'a removed folder': { from: 'folders', take: r => r.choose({ folders: ['One'] }), holds: r => assert.ok(!r.choice.folders.includes('Two')) },
  'chats switched off': { take: r => r.choose({ chats: false }), holds: r => assert.equal(r.choice.chats, false) },
  'notes left out from the start': { take: r => r.choose({ leftOut: true }), holds: r => assert.equal(r.choice.leftOut, true) },
  'a removed mark': { take: r => r.unmark('Always.md'), holds: r => assert.deepEqual(r.always(), []) },
};

const failures = ['the write fails', 'the questions cannot be checked', 'the file is missing', 'the file is truncated', 'the file goes missing at the last check'];
for (const failure of failures) for (const [what, it] of Object.entries(cases)) {
  test(`${what}, while ${failure}, is still taken away after a restart and Save again`, () => {
    const { first, file, state, open } = setup(it.from);
    const hide = (text?: string) => { renameSync(file, file + '.kept'); if (text !== undefined) writeFileSync(file, text); };
    if (failure === 'the write fails') state.noWrite = true;
    if (failure === 'the questions cannot be checked') state.noQuestions = true;
    if (failure === 'the file is missing') hide();
    if (failure === 'the file is truncated') hide('{');
    if (failure === 'the file goes missing at the last check') state.during = () => { state.during = undefined; hide(); };
    try { it.take(first); } catch { /* Refused or not saved. */ }
    state.noWrite = state.noQuestions = false;
    state.during = undefined;
    if (failure.startsWith('the file')) { rmSync(file, { force: true }); try { renameSync(file + '.kept', file); } catch { /* It was never moved. */ } }
    const later = open();
    it.holds(later);
    later.saveAgain();
    it.holds(later);
    // Any later save writes it, after which the record is settled.
    later.setRemoved('Other.md', ['C.md']);
    it.holds(later);
    assert.equal(state.moves, null);
    it.holds(open());
  });
}

for (const [what, it] of Object.entries(cases)) {
  test(`${what}: a window that was already open does not save over it`, () => {
    const { first, state, open } = setup(it.from);
    state.noWrite = true;
    // Something is pending already, so the marker does not change with the next failure.
    assert.throws(() => first.renamed('A.md', 'B.md'));
    const second = open();
    assert.equal(second.pendingSave, true);
    try { it.take(first); } catch { /* Not saved. */ }
    state.noWrite = false;
    assert.throws(() => second.saveAgain(), /Restart Obsidian/);
    assert.equal(second.allowed('codex'), false);
    const later = open();
    later.saveAgain();
    it.holds(later);
    assert.ok(later.removed('Chat.md').includes('B.md'));
    it.holds(open());
  });

  test(`${what}, taken away in a window that is out of date, is still taken away`, () => {
    const { first, state, open } = setup(it.from);
    const second = open();
    second.choose({ excluded: ['Elsewhere/'] });
    try { it.take(first); } catch { /* Refused. */ }
    state.marker = null;
    const later = open();
    later.saveAgain();
    it.holds(later);
  });
}

test('a healthy open window stops when only the record has a refused exclusion', () => {
  const { first, state, open } = setup();
  const second = open();
  state.noQuestions = true;
  assert.throws(() => first.choose({ excluded: ['Private/'] }));
  state.noQuestions = false;
  assert.ok(second.bounds().excluded.includes('Private/'));
  assert.equal(second.allowed('codex'), false);
  assert.throws(() => second.allow('claude', true), /Restart Obsidian/);
  assert.ok(open().choice.excluded.includes('Private/'));
});

type Move = [string, string];
const later: Record<string, { before: Move; after: Move; holds: (rules: NoteRules) => void }> = {
  'the second move of a left-out note': { before: ['A.md', 'B.md'], after: ['B.md', 'C.md'], holds: r => assert.ok(['A.md', 'B.md', 'C.md'].every(it => r.removed('Chat.md').includes(it)), r.removed('Chat.md').join()) },
  'a chat rename': { before: ['A.md', 'B.md'], after: ['Chat.md', 'Talk.md'], holds: r => assert.ok(['A.md', 'B.md'].every(it => r.removed('Talk.md').includes(it)), r.removed('Talk.md').join()) },
  'a note moved out of an excluded folder': { before: ['A.md', 'B.md'], after: ['Private/Diary.md', 'Out.md'], holds: r => assert.ok(r.bounds().excluded.includes('Out.md'), r.bounds().excluded.join()) },
};
for (const [what, it] of Object.entries(later)) test(`${what}, after a second window opened, holds there and after a restart`, () => {
  const { first, state, open } = setup();
  first.choose({ excluded: ['Private/'] });
  state.noWrite = true;
  assert.throws(() => first.renamed(...it.before));
  const second = open();
  assert.equal(second.pendingSave, true);
  // The marker says the same before and after, so only the record tells.
  const marker = JSON.stringify(state.marker);
  try { first.renamed(...it.after); } catch { /* Not saved. */ }
  assert.equal(JSON.stringify(state.marker), marker);
  state.noWrite = false;
  it.holds(second);
  assert.equal(second.allowed('codex'), false);
  assert.throws(() => second.saveAgain(), /Restart Obsidian/);
  it.holds(second);
  const fresh = open();
  it.holds(fresh);
  fresh.saveAgain();
  it.holds(fresh);
  it.holds(open());
});

const renames: Move[] = [['A.md', 'Moved.md'], ['Trips/Secret', 'Trips/Open'], ['Private', 'Public']];
const moved = (rules: NoteRules) => {
  assert.ok(rules.removed('Chat.md').includes('Moved.md'), rules.removed('Chat.md').join());
  assert.ok(['Trips/Open', 'Public/'].every(it => rules.bounds().excluded.includes(it)), rules.bounds().excluded.join());
};

test('renames while the file is missing from the start hold when it returns', () => {
  const { first, file, open } = setup();
  first.choose({ excluded: ['Private/', 'Trips/Secret'] });
  renameSync(file, file + '.kept');
  const without = open();
  assert.equal(without.cleared, 'missing');
  for (const it of renames) without.renamed(...it);
  renameSync(file + '.kept', file);
  moved(open());
});

test('the stand-in for a missing file does not settle what the old file never got', () => {
  const { first, file, state, open } = setup();
  first.choose({ excluded: ['Private/', 'Trips/Secret'] });
  state.noWrite = true;
  for (const it of renames) try { first.renamed(...it); } catch { /* Not saved. */ }
  assert.throws(() => first.allow('codex', false));
  state.noWrite = false;
  renameSync(file, file + '.kept');
  const without = open();
  without.saveAgain();
  // Another start and save with the stand-in file.
  open().setRemoved('Other.md', ['C.md']);
  rmSync(file);
  renameSync(file + '.kept', file);
  const back = open();
  moved(back);
  assert.equal(back.allowed('codex'), false);
});

test('a rename after the stand-in was saved holds when the old file returns', () => {
  const { first, file, open } = setup();
  renameSync(file, file + '.kept');
  open().setRemoved('Other.md', ['C.md']);
  open().renamed('A.md', 'Moved.md');
  rmSync(file);
  renameSync(file + '.kept', file);
  assert.ok(open().removed('Chat.md').includes('Moved.md'));
});

test('what cannot be recorded or saved leaves notes off, also after Save again', () => {
  const { first, state, open } = setup();
  state.movesFail = state.noWrite = true;
  assert.throws(() => first.choose({ excluded: ['Private/'] }));
  assert.match(first.recoveryWarning, /could not record what you took away/);
  state.movesFail = state.noWrite = false;
  const later = open();
  later.saveAgain();
  assert.equal(later.choice.scope, 'off');
  assert.equal(later.allowed('codex'), false);
});
