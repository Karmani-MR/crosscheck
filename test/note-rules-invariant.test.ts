import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LOST_PROBLEM, NoteRules, recoveryMarker } from '../src/app/note-rules';

/** What counts is what the file holds, less everything in the record, until he gives an item back and that is saved. */
function setup() {
  const folder = mkdtempSync(path.join(tmpdir(), 'cc-rules-less-'));
  const file = path.join(folder, 'notes.json');
  const state = { marker: null as unknown, moves: null as unknown, noWrite: false, noRecord: '' as '' | 'refuses' | 'ignores', noQuestions: false, existed: false };
  function open() {
    const rules = new NoteRules({
      folder(make) { if (make && state.noWrite) throw new Error('No folder.'); return folder; },
      existed: { get: () => state.existed, set: on => { state.existed = on; } },
      checkQuestions() { if (state.noQuestions) throw new Error('Questions are not current.'); },
      changed() {}, target: ai => ai, pendingIdentity: ai => ai,
      unsaved: recoveryMarker(() => state.marker, value => { state.marker = value; }),
      moves: { read: () => structuredClone(state.moves), write: value => {
        if (state.noRecord === 'refuses') throw new Error('No room.');
        if (!state.noRecord) state.moves = structuredClone(value);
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
  return { first, state, open, hide, restore };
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
  const ITEMS = ['codex', 'claude', 'on', 'whole', 'chats', 'X/', 'Y/', 'note'] as const;
  type Item = (typeof ITEMS)[number];
  for (let seed = 1; seed <= 600; seed++) {
    let random = seed;
    const pick = (n: number) => { random = (random * 48271) % 2147483647; return random % n; };
    const { first, state, open, hide, restore } = setup();
    const may = new Set<Item>(ITEMS), windows = [first, open()], waiting = [new Set<Item>(), new Set<Item>()], log: string[] = [];
    let note = 'N0.md', renames = 0;
    // An exclusion or left-out note that could not be recorded at all cannot be known after a restart. Everything
    // is off then and he is told to check. It still has to hold in the window that was asked, while that one runs.
    const held = [new Set<Item>(), new Set<Item>()];
    for (let step = 0; step < 40; step++) {
      const w = pick(2), rules = windows[w]!, op = pick(16);
      const take = (...items: Item[]) => { for (const it of items) { may.delete(it); for (const set of waiting) set.delete(it); } };
      const give = (work: () => unknown, ...items: Item[]) => {
        const done = attempt(work);
        if (done) for (const it of items) for (const set of held) set.delete(it);
        for (const it of items) if (done && !rules.pendingSave) may.add(it); else if (rules.pendingSave) waiting[w]!.add(it);
      };
      const path = (it: 'X/' | 'Y/' | 'note') => {
        if (!state.noRecord) return take(it);
        held[w]!.add(it);
        for (const set of waiting) set.delete(it);
      };
      const item = pick(2) ? 'X/' : 'Y/', ai = pick(2) ? 'codex' : 'claude';
      let said = '';
      if (op === 0) { said = `off ${ai}`; take(ai); attempt(() => rules.allow(ai, false)); }
      else if (op === 1) { said = `on ${ai}`; give(() => rules.allow(ai, true), ai); }
      else if (op === 2) {
        const scope = (['off', 'folders', 'whole'] as const)[pick(3)]!;
        said = `scope ${scope}`;
        const up: Item[] = scope === 'off' ? [] : scope === 'folders' ? ['on'] : ['on', 'whole'];
        // While he is still asked about exclusions, picking a place for notes is refused, and from there it takes nothing away.
        if (scope !== rules.choice.scope && !(rules.cleared && scope !== 'off')) { take(...(['on', 'whole'] as Item[]).filter(it => !up.includes(it))); give(() => rules.choose({ scope, folders: ['One'] }), ...up); }
      } else if (op === 3) {
        const { excluded } = rules.choice;
        if (excluded.includes(item)) { said = `include ${item}`; give(() => rules.choose({ excluded: excluded.filter(it => it !== item) }), item); }
        else { said = `exclude ${item}`; path(item); attempt(() => rules.choose({ excluded: [...excluded, item] })); }
      } else if (op === 4) {
        const paths = rules.removed('Chat.md');
        if (paths.includes(note)) { said = 'put note back'; give(() => rules.setRemoved('Chat.md', paths.filter(it => it !== note)), 'note'); }
        else { said = 'leave note out'; path('note'); attempt(() => rules.setRemoved('Chat.md', [...paths, note])); }
      } else if (op === 5) {
        const chats = !rules.choice.chats;
        said = `chats ${chats}`;
        if (chats) give(() => rules.choose({ chats }), 'chats'); else { take('chats'); attempt(() => rules.choose({ chats })); }
      } else if (op === 6) {
        said = 'save again';
        if (attempt(() => rules.saveAgain()) && !rules.pendingSave) { for (const it of waiting[w]!) may.add(it); waiting[w]!.clear(); }
      } else if (op === 7) { said = 'no exclusions'; attempt(() => rules.acknowledgeNone()); attempt(() => rules.keepExclusions()); }
      else if (op === 8) { said = 'restart'; windows[w] = open(); waiting[w]!.clear(); held[w]!.clear(); }
      else if (op === 9) { said = 'writes fail or work'; state.noWrite = !state.noWrite; }
      else if (op === 10) { said = 'questions fail or work'; state.noQuestions = !state.noQuestions; }
      else if (op === 11) { said = 'record fails or works'; state.noRecord = state.noRecord ? '' : pick(2) ? 'refuses' : 'ignores'; }
      else if (op === 12) { said = 'file missing'; attempt(() => hide()); }
      else if (op === 13) { said = 'file damaged'; attempt(() => hide('{')); }
      else if (op === 14) { said = 'file returns'; restore(); }
      else { const next = `N${++renames}.md`; said = `rename ${note} ${next}`;
        if (state.noRecord) { for (const [n, it] of windows.entries()) if (!may.has('note') && it === rules) held[n]!.add('note'); may.add('note'); for (const set of held.filter((_, n) => n !== w)) set.delete('note'); } attempt(() => rules.renamed(note, next)); note = next; }
      log.push(`${w}: ${said}`);
      for (const [n, it] of windows.entries()) {
        const allowed = (['codex', 'claude'] as const).filter(ai => it.allowed(ai));
        if (!allowed.length) continue;
        const bounds = it.bounds(), where = () => `seed ${seed}, window ${n}\n${log.join('\n')}`;
        for (const ai of allowed) assert.ok(may.has(ai), `${ai}: ${where()}`);
        if (bounds.whole) assert.ok(may.has('whole'), `whole: ${where()}`);
        if (bounds.whole || bounds.folders.length) assert.ok(may.has('on'), `on: ${where()}`);
        if (bounds.chats) assert.ok(may.has('chats'), `chats: ${where()}`);
        for (const path of ['X/', 'Y/'] as const) if (!may.has(path) || held[n]!.has(path)) assert.ok(bounds.excluded.includes(path), `${path}: ${where()}`);
        if (!may.has('note') || held[n]!.has('note')) assert.ok(it.removed('Chat.md').includes(note), `${note}: ${where()}`);
      }
    }
  }
});
