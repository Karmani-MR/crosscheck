import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LOST_PROBLEM, NOT_KEPT, NoteRules, recoveryMarker } from '../src/app/note-rules';

/** What counts is what the file holds, less everything in the record, until he gives an item back and that is saved. */
function setup() {
  const folder = mkdtempSync(path.join(tmpdir(), 'cc-rules-less-'));
  const file = path.join(folder, 'notes.json');
  const state = { marker: null as unknown, moves: null as unknown, noWrite: false, noRecord: '' as '' | 'refuses' | 'ignores', noStore: '' as '' | 'refuses' | 'ignores', noQuestions: false, existed: false };
  function open() {
    const rules = new NoteRules({
      folder(make) { if (make && state.noWrite) throw new Error('No folder.'); return folder; },
      existed: { get: () => state.existed, set: on => {
        if (state.noStore === 'refuses') throw new Error('No room.');
        if (!state.noStore) state.existed = on;
      } },
      checkQuestions() { if (state.noQuestions) throw new Error('Questions are not current.'); },
      changed() {}, target: ai => ai, pendingIdentity: ai => ai,
      unsaved: recoveryMarker(() => state.marker, value => {
        if (state.noStore === 'refuses') throw new Error('No room.');
        if (!state.noStore) state.marker = value;
      }),
      moves: { read: () => structuredClone(state.moves), write: value => {
        if ((state.noStore || state.noRecord) === 'refuses') throw new Error('No room.');
        if (!state.noStore && !state.noRecord) state.moves = structuredClone(value);
      } },
    });
    rules.load();
    return rules;
  }
  const hide = (text?: string) => { if (!existsSync(file + '.kept')) renameSync(file, file + '.kept'); if (text !== undefined) writeFileSync(file, text); };
  const restore = () => { if (!existsSync(file + '.kept')) return; rmSync(file, { force: true }); renameSync(file + '.kept', file); };
  const first = open();
  first.choose({ scope: 'whole', chats: true });
  first.allow('codex', true);
  first.allow('claude', true);
  return { first, state, open, hide, restore, file };
}
const attempt = (work: () => unknown) => { try { work(); return true; } catch { return false; } };

test('a refused exclusion counts in the window that was asked for it', () => {
  const { first, state } = setup();
  state.noQuestions = true;
  assert.throws(() => first.choose({ excluded: ['Private/'] }));
  state.noQuestions = false;
  assert.equal(first.allowed('codex'), true);
  assert.deepEqual(first.bounds().excluded, ['Private/']);
  assert.deepEqual(first.choice.excluded, ['Private/']);
});

test('a failed rename counts in its own window, also after Save again', () => {
  const { first, state } = setup();
  first.choose({ excluded: ['Private/'] });
  first.setRemoved('Chat.md', ['A.md']);
  state.noWrite = true;
  assert.throws(() => first.renamed('A.md', 'B.md'));
  attempt(() => first.renamed('Private', 'Public'));
  state.noWrite = false;
  first.saveAgain();
  assert.ok(first.removed('Chat.md').includes('B.md'));
  assert.ok(first.bounds().excluded.includes('Public/'));
});

test('saying there are no exclusions gives no AI, scope or mark back', () => {
  const { first, state, open, hide, restore } = setup();
  first.mark('Always.md', 'print');
  state.noWrite = true;
  for (const take of [() => first.allow('codex', false), () => first.unmark('Always.md'), () => first.choose({ chats: false })]) assert.equal(attempt(take), false);
  state.noWrite = false;
  hide();
  const without = open();
  without.saveAgain();
  without.acknowledgeNone();
  assert.equal(without.cleared, '');
  restore();
  const back = open();
  assert.equal(back.allowed('codex'), false);
  assert.equal(back.bounds().chats, false);
  assert.deepEqual(back.always(), []);
});

test('taking something away again counts, also after it was given back earlier', () => {
  const { first, state, open } = setup();
  first.choose({ excluded: ['A/'] });
  first.choose({ excluded: [] });
  state.noQuestions = true;
  assert.throws(() => first.choose({ excluded: ['A/'] }));
  state.noQuestions = false;
  first.choose({ chats: false });
  assert.deepEqual(open().bounds().excluded, ['A/']);
});

test('exclusions kept from before are shown to the question about them, and can be kept', () => {
  const { first, state, open, hide } = setup();
  state.noWrite = true;
  assert.equal(attempt(() => first.choose({ excluded: ['Private/'] })), false);
  state.noWrite = false;
  hide();
  const without = open();
  without.saveAgain();
  without.acknowledgeNone();
  assert.ok(without.cleared, 'saying there are none is not possible');
  without.keepExclusions();
  const later = open();
  assert.equal(later.cleared, '');
  assert.deepEqual(later.choice.excluded, ['Private/']);
  assert.equal(later.choice.scope, 'off');
  assert.equal(later.allowed('codex'), false);
});

test('giving back the old name keeps the new one, also when an older file returns', () => {
  const { first, state, open, file } = setup();
  const older = readFileSync(file, 'utf8');
  first.choose({ excluded: ['A/', 'Note.md', 'Deep/In/'] });
  first.setRemoved('Chats/Chat.md', ['Left.md', 'Folder/Left.md']);
  state.noWrite = true;
  for (const [from, to] of [['A', 'B'], ['Note.md', 'Other.md'], ['Deep/In', 'Deep/Out'], ['Folder', 'Moved'], ['Left.md', 'Gone.md'], ['Chats', 'Talks']] as const) attempt(() => first.renamed(from, to));
  state.noWrite = false;
  const later = open();
  later.saveAgain();
  later.choose({ excluded: later.choice.excluded.filter(it => !['A/', 'Note.md', 'Deep/In/'].includes(it)) });
  later.setRemoved('Talks/Chat.md', later.removed('Talks/Chat.md').filter(it => !['Left.md', 'Folder/Left.md'].includes(it)));
  writeFileSync(file, older);
  const last = open();
  assert.deepEqual(last.bounds().excluded.sort(), ['B/', 'Deep/Out/', 'Other.md']);
  assert.deepEqual(last.removed('Talks/Chat.md').sort(), ['Gone.md', 'Moved/Left.md']);
  // Giving the new names back as well ends it.
  last.choose({ excluded: [] });
  last.setRemoved('Talks/Chat.md', []);
  writeFileSync(file, older);
  assert.deepEqual(open().bounds().excluded, []);
  assert.deepEqual(open().removed('Talks/Chat.md'), []);
});

test('a saved rename does not add to his list of exclusions', () => {
  const { first, open, file } = setup();
  first.choose({ excluded: ['Private/note', 'P/'] });
  first.setRemoved('Chat.md', ['P/Left.md']);
  first.renamed('Private/note.md', 'Public/note.md');
  first.renamed('P/Left.md', 'Public/Left.md');
  assert.deepEqual(first.choice.excluded, ['Private/note', 'P/']);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).excluded, ['Private/note', 'P/']);
  assert.ok(open().removed('Chat.md').includes('Public/Left.md'));
  first.choose({ excluded: [] });
  assert.deepEqual(open().choice.excluded, []);
});

test('chats turned off after a failed save on a missing file stays off when the file returns', () => {
  const { state, open, hide, restore } = setup();
  hide();
  const without = open();
  state.noWrite = true;
  attempt(() => without.choose({ excluded: ['Private/'] }));
  attempt(() => without.choose({ chats: false }));
  state.noWrite = false;
  restore();
  const back = open();
  assert.equal(back.choice.chats, false);
});

test('putting things back many times does not grow the record without end', () => {
  const { first, state } = setup();
  state.noWrite = true;
  attempt(() => first.renamed('A.md', 'B.md'));
  state.noWrite = false;
  first.saveAgain();
  for (let i = 0; i < 100; i++) {
    first.choose({ excluded: ['X/'] });
    first.choose({ excluded: [] });
  }
  assert.ok(((state.moves ?? []) as unknown[]).length < 6, JSON.stringify(state.moves).slice(0, 300));
});

for (const how of ['refuses', 'ignores'] as const) for (const written of [false, true]) {
  test(`a record that ${how} every write, with the file ${written ? 'saved' : 'failing'}, locks and offers nothing`, () => {
    const takes: ((rules: NoteRules) => void)[] = [r => r.allow('codex', false), r => r.choose({ excluded: ['Private/'] }), r => r.unmark('Always.md'), r => r.choose({ chats: false }), r => r.renamed('A.md', 'B.md')];
    for (const take of takes) {
      const { first, state, open } = setup();
      first.mark('Always.md', 'print');
      first.setRemoved('Chat.md', ['A.md']);
      state.noRecord = how;
      state.noWrite = !written;
      attempt(() => take(first));
      assert.equal(first.allowed('codex'), false);
      assert.equal(first.allowed('claude'), false);
      assert.ok(first.recoveryWarning);
      state.noWrite = false;
      const later = open();
      assert.equal(later.problem, LOST_PROBLEM);
      assert.ok(later.recoveryWarning);
      assert.equal(later.pendingChoice('codex'), false);
      assert.equal(later.pendingChoice('claude'), false);
      assert.equal(later.choice.scope, 'off');
      // While there is still no record, the lock stays.
      assert.equal(attempt(() => later.saveAgain()), false);
      assert.equal(open().allowed('codex'), false);
      state.noRecord = '';
      const last = open();
      last.saveAgain();
      assert.equal(last.pendingSave, false);
      assert.equal(last.choice.scope, 'off');
      assert.equal(last.allowed('codex'), false);
      // From off, what he chooses again counts.
      last.choose({ scope: 'whole' });
      last.allow('codex', true);
      assert.equal(open().allowed('codex'), true);
      assert.equal(open().allowed('claude'), false);
    }
  });
}

for (const how of ['refuses', 'ignores'] as const) {
  const takes: ((rules: NoteRules) => void)[] = [r => r.allow('codex', false), r => r.choose({ excluded: ['Private/'] }), r => r.unmark('Always.md'), r => r.choose({ chats: false }), r => r.choose({ scope: 'off' }), r => r.setRemoved('Chat.md', ['A.md', 'C.md']), r => r.renamed('A.md', 'B.md')];
  test(`storage that ${how} everything: the file is closed, so it holds after a restart`, () => {
    for (const take of takes) {
      const { first, state, open, file } = setup();
      first.mark('Always.md', 'print');
      first.setRemoved('Chat.md', ['A.md']);
      state.noStore = how;
      attempt(() => take(first));
      assert.equal(first.allowed('codex'), false);
      const held = JSON.parse(readFileSync(file, 'utf8'));
      assert.deepEqual([held.scope, held.ais, held.always, held.chats, held.leftOut], ['off', {}, [], false, true]);
      // Also for a window opened while storage still fails, and after it works again.
      for (const works of [false, true]) {
        if (works) state.noStore = '';
        const later = open();
        assert.equal(later.allowed('codex'), false);
        assert.equal(later.allowed('claude'), false);
        // While storage refuses writes, the choices cannot even be opened.
        if (!works && how === 'refuses') continue;
        assert.equal(later.pendingChoice('codex'), false);
        assert.equal(later.choice.scope, 'off');
        assert.deepEqual(later.choice.excluded, first.choice.excluded);
        assert.deepEqual(later.removed('Chat.md'), first.removed('Chat.md'));
      }
    }
  });
  test(`storage that ${how} everything and a file that cannot be written says that it may not hold`, () => {
    for (const take of takes) {
      const { first, state } = setup();
      first.mark('Always.md', 'print');
      first.setRemoved('Chat.md', ['A.md']);
      state.noStore = how;
      state.noWrite = true;
      attempt(() => take(first));
      assert.equal(first.allowed('codex'), false);
      assert.equal(first.recoveryWarning, NOT_KEPT);
    }
  });
}

test('what he gives back and saves is given back, also after a rename', () => {
  const { first, state, open } = setup();
  first.choose({ excluded: ['Private/'] });
  first.setRemoved('Chat.md', ['A.md']);
  first.mark('Always.md', 'print');
  state.noWrite = true;
  assert.equal(attempt(() => first.renamed('Private', 'Public')), false);
  state.noWrite = false;
  first.saveAgain();
  first.allow('codex', false);
  first.unmark('Always.md');
  first.choose({ scope: 'off' });
  first.choose({ chats: false });
  first.choose({ scope: 'whole' });
  first.choose({ chats: true });
  first.allow('codex', true);
  first.mark('Always.md', 'print');
  first.setRemoved('Chat.md', []);
  first.choose({ excluded: [] });
  const later = open();
  assert.equal(later.allowed('codex'), true);
  assert.deepEqual(later.bounds(), { whole: true, folders: [], excluded: [], chats: true });
  assert.deepEqual(later.removed('Chat.md'), []);
  assert.equal(later.always().length, 1);
});

test('one window giving something back does not drop what another recorded since', () => {
  const { first, state, open } = setup();
  first.allow('codex', false);
  const second = open();
  state.noQuestions = true;
  attempt(() => second.choose({ excluded: ['Private/'] }));
  state.noQuestions = false;
  attempt(() => first.allow('codex', true));
  assert.deepEqual(open().choice.excluded, ['Private/']);
});

test('random failures, restarts and two windows never give more than he last gave less what he took away', () => {
  const ITEMS = ['codex', 'claude', 'on', 'whole', 'chats', 'X', 'Y', 'note'] as const;
  type Item = (typeof ITEMS)[number];
  for (let seed = 1; seed <= 600; seed++) {
    let random = seed;
    const pick = (n: number) => { random = (random * 48271) % 2147483647; return random % n; };
    const { first, state, open, hide, restore, file } = setup();
    const older = readFileSync(file, 'utf8');
    const may = new Set<Item>(ITEMS), windows = [first, open()], waiting = [new Set<Item>(), new Set<Item>()], log: string[] = [];
    let note = 'N0.md', chat = 'Chat0.md', renames = 0;
    const folder = { X: 'X0/', Y: 'Y0/' };
    // What could not be written to the record at all cannot be known after a restart. Everything is off then and he
    // is told to check. It still has to hold in the window that was asked, while that one runs.
    const held = [new Set<Item>(), new Set<Item>()];
    // With no storage at all, only the file holds what was taken. An older file that returns does not.
    const inFile = new Set<Item>();
    for (let step = 0; step < 50; step++) {
      const w = pick(2), rules = windows[w]!, op = pick(21);
      const forget = (items: Item[], sets: Set<Item>[]) => { for (const set of sets) for (const it of items) set.delete(it); };
      const take = (items: Item[], work: () => unknown) => {
        attempt(work);
        forget(items, waiting);
        const paths = items.every(it => it === 'X' || it === 'Y' || it === 'note');
        if ((state.noRecord && !state.noStore && paths) || (state.noStore && rules.recoveryWarning === NOT_KEPT)) { for (const it of items) held[w]!.add(it); return; }
        for (const it of items) { may.delete(it); if (state.noStore) inFile.add(it); else inFile.delete(it); }
      };
      const give = (work: () => unknown, ...items: Item[]) => {
        const done = attempt(work);
        // Where only the file held it taken away, writing his new choice there is all there is to it.
        for (const it of items) if (done && (!rules.pendingSave || inFile.has(it))) may.add(it); else if (rules.pendingSave) waiting[w]!.add(it);
        if (done) forget(items, [...held, inFile]);
      };
      const renamed = (from: string, to: string, items: Item[]) => {
        attempt(() => rules.renamed(from.replace(/\/$/, ''), to.replace(/\/$/, '')));
        forget(items, waiting);
        // A rename that was saved cleanly leaves the new exclusion for the finder to ask about.
        const settled = !JSON.stringify(state.moves).includes(JSON.stringify([from.replace(/\/$/, ''), to.replace(/\/$/, '')]));
        for (const it of items) {
          if (state.noRecord || state.noStore) { if (!may.has(it)) held[w]!.add(it); may.add(it); held[1 - w]!.delete(it); inFile.delete(it); }
          else if (settled && (it === 'X' || it === 'Y') && !rules.choice.excluded.includes(folder[it])) may.add(it);
        }
      };
      const slot = pick(2) ? 'X' : 'Y', ai = pick(2) ? 'codex' : 'claude';
      let said = '';
      if (op === 0) { said = `off ${ai}`; take([ai], () => rules.allow(ai, false)); }
      else if (op === 1) { said = `on ${ai}`; give(() => rules.allow(ai, true), ai); }
      else if (op === 2) {
        const scope = (['off', 'folders', 'whole'] as const)[pick(3)]!;
        said = `scope ${scope}`;
        const up: Item[] = scope === 'off' ? [] : scope === 'folders' ? ['on'] : ['on', 'whole'];
        // While he is still asked about exclusions, picking a place for notes is refused, and from there it takes nothing away.
        if (scope !== rules.choice.scope && !(rules.cleared && scope !== 'off')) {
          const down = (['on', 'whole'] as Item[]).filter(it => !up.includes(it));
          if (down.length) take(down, () => rules.choose({ scope, folders: ['One'] }));
          if (up.length) give(down.length ? () => { if (rules.choice.scope !== scope) throw new Error(); } : () => rules.choose({ scope, folders: ['One'] }), ...up);
        }
      } else if (op === 3) {
        const { excluded } = rules.choice, path = folder[slot];
        if (excluded.includes(path)) { said = `include ${path}`; give(() => rules.choose({ excluded: excluded.filter(it => it !== path) }), slot); }
        else { said = `exclude ${path}`; take([slot], () => rules.choose({ excluded: [...excluded, path] })); }
      } else if (op === 4) {
        const paths = rules.removed(chat);
        if (paths.includes(note)) { said = 'put note back'; give(() => rules.setRemoved(chat, paths.filter(it => it !== note)), 'note'); }
        else { said = 'leave note out'; take(['note'], () => rules.setRemoved(chat, [...paths, note])); }
      } else if (op === 5) {
        const chats = !rules.choice.chats;
        said = `chats ${chats}`;
        if (chats) give(() => rules.choose({ chats }), 'chats'); else take(['chats'], () => rules.choose({ chats }));
      } else if (op === 6) {
        said = 'save again';
        if (attempt(() => rules.saveAgain()) && !rules.pendingSave) { for (const it of waiting[w]!) may.add(it); waiting[w]!.clear(); }
      } else if (op === 7) { said = 'no exclusions'; attempt(() => rules.acknowledgeNone()); attempt(() => rules.keepExclusions()); }
      else if (op === 8) { said = 'restart'; windows[w] = open(); waiting[w]!.clear(); held[w]!.clear(); }
      else if (op === 9) { said = 'writes fail or work'; state.noWrite = !state.noWrite; }
      else if (op === 10) { said = 'questions fail or work'; state.noQuestions = !state.noQuestions; }
      else if (op === 11) { said = 'record fails or works'; state.noRecord = state.noRecord ? '' : pick(2) ? 'refuses' : 'ignores'; }
      else if (op >= 12 && op <= 15) {
        if (op === 12) { said = 'file missing'; attempt(() => hide()); }
        else if (op === 13) { said = 'file damaged'; attempt(() => hide('{')); }
        else if (op === 14) { said = 'file returns'; restore(); }
        else { said = 'older file returns'; writeFileSync(file, older); }
        // What only the file held is gone, or cannot be read, once the file is another.
        for (const it of inFile) may.add(it);
        inFile.clear();
      } else if (op === 16) { const next = `N${++renames}.md`; said = `rename ${note} ${next}`; const from = note; note = next; renamed(from, next, ['note']); }
      else if (op === 17) { const next = `Chat${++renames}.md`; said = `rename ${chat} ${next}`; const from = chat; chat = next; renamed(from, next, ['note']); }
      else if (op === 18) { const from = folder[slot], next = `${slot}${++renames}/`; folder[slot] = next; said = `rename ${from} ${next}`; renamed(from, next, [slot]); }
      else if (op === 19) {
        // One old name alone is given back.
        const { excluded } = rules.choice, old = excluded.filter(it => it !== folder.X && it !== folder.Y), paths = rules.removed(chat), gone = paths.filter(it => it !== note);
        if (old.length && pick(2)) { const one = old[pick(old.length)]!; said = `give back ${one}`; attempt(() => rules.choose({ excluded: excluded.filter(it => it !== one) })); }
        else if (gone.length) { const one = gone[pick(gone.length)]!; said = `put ${one} back`; attempt(() => rules.setRemoved(chat, paths.filter(it => it !== one))); }
      } else { said = 'storage fails or works'; state.noStore = state.noStore ? '' : pick(2) ? 'refuses' : 'ignores'; }
      log.push(`${w}: ${said}`);
      for (const [n, it] of windows.entries()) {
        const allowed = (['codex', 'claude'] as const).filter(ai => it.allowed(ai));
        if (!allowed.length) continue;
        const bounds = it.bounds(), where = () => `seed ${seed}, window ${n}\n${log.join('\n')}`;
        const kept = (item: Item) => !may.has(item) || held[n]!.has(item);
        for (const ai of allowed) assert.ok(!kept(ai), `${ai}: ${where()}`);
        if (bounds.whole) assert.ok(!kept('whole'), `whole: ${where()}`);
        if (bounds.whole || bounds.folders.length) assert.ok(!kept('on'), `on: ${where()}`);
        if (bounds.chats) assert.ok(!kept('chats'), `chats: ${where()}`);
        for (const slot of ['X', 'Y'] as const) if (kept(slot)) assert.ok(bounds.excluded.includes(folder[slot]), `${folder[slot]}: ${where()}`);
        if (kept('note')) assert.ok(it.removed(chat).includes(note), `${note} in ${chat}: ${where()}`);
      }
    }
  }
});
