import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { noteLine } from '../../src/page/markdown';
import { Edits } from '../../src/page/edits';
import { scan } from '../../src/page/scan';
import { memory } from './memory';

const engine = memory();
const input = { title: 'Booking', goal: 'Check dates', date: '2026-12-29' };
const note = engine.create(input);
const turn = { at: '2026-12-29 09:14', by: 'Codex', question: 'Which plan?' };
const run = { device: 'dock', until: '2026-12-29T10:14:00Z' };
const ok = <T extends { ok: boolean }>(e: T) => {
  assert.ok(e.ok, 'why' in e ? String(e.why) : undefined);
  return e as Extract<T, { ok: true }>;
};
const read = (text: string) => ok(engine.parse(text)).page;
function ask(text: string, kind: string, wording: string) {
  const waiting = ok(engine.begin(text, turn, run));
  const target = kind === 'challenge' ? 'd1' : kind === 'close' ? 'q1' : null;
  const answer = engine.readReply(JSON.stringify({ reply: 'April', proposals: [
    { kind, text: wording, source: null, target, restsOn: [] },
  ] }), read(waiting.text));
  return ok(engine.finish(waiting.text, waiting.value, turn, { state: 'answered', answer })).text;
}

function safe(line: string, goal = false) {
  assert.match(line, /^[\p{L}\p{M}\p{N}\p{P}\p{S}\u200c\u200d ]*$/u);
  assert.match(line.replace(/[^\x00-\x7F]/gu, ''), /^[a-zA-Z0-9 .,:;?()'"\/+%-]*$/);
  assert.doesNotMatch(line, /::|%%|^-(?: *-)+$/);
  if (!goal) assert.doesNotMatch(line, /^(?:[-+]|\d+[.)])(?: |$)/);
}

test('goals keep list markers; generated titles and item lines cannot become lists or rules', () => {
  const text = engine.create({ ...input, title: '- Title', goal: '- [ ] do\n1. do\n+ next\n---', from: '[[Booking questions]]' });
  assert.ok(text.includes('# Title\n\n## Goal\nFrom [[Booking questions]]\n\n- ［ ］ do\n1. do\n+ next\n\n## Decided'));
  assert.equal(read(text).title, '- Title');
  assert.equal(noteLine('3. Buy'), '3 Buy');
  assert.equal(noteLine('+ Buy'), 'Buy');
  for (const s of ['-5 °C is fine', '--force is allowed', '+5 °C']) assert.equal(noteLine(s), s);
  assert.equal(noteLine('-'), '…');
  assert.equal(noteLine('---', true), '');
});

test('full-width signs preserve comparisons, currencies, punctuation and non-ASCII symbols', () => {
  const ascii = Array.from({ length: 94 }, (_, i) => String.fromCharCode(i + 33)).join('');
  assert.equal(noteLine(ascii), '！"＃＄%＆\'()＊+,-./0123456789:;＜＝＞?＠ABCDEFGHIJKLMNOPQRSTUVWXYZ［＼］＾＿｀abcdefghijklmnopqrstuvwxyz｛｜｝～');
  assert.equal(noteLine('x != 0 < 5% C# :: %% $400'), 'x ！＝ 0 ＜ 5% C＃ :： %％ ＄400');
  assert.equal(noteLine('Café 中文 ४५ £ ≤ → \u{1F6F6}'), 'Café 中文 ४५ £ ≤ → \u{1F6F6}');
  assert.equal(noteLine('a\u0000b\u202Ec\ud800d\uE000e\u2028f'), 'a b c d e f');
  assert.equal(noteLine('https://example.com/boats https://example.com/?n=3&d=$5'),
    'https：//example.com/boats https：//example.com/?n＝3＆d＝＄5');
  assert.equal(noteLine('http://example.com/a_b'), 'http：//example.com/a＿b');
  assert.equal(noteLine('www.a.b/x?v=1 www.a.b/x'), 'www．a.b/x?v＝1 www．a.b/x');
  assert.equal(noteLine('می\u200cروم ک\u200dک a\u200cb ب\u200da'), 'می\u200cروم ک\u200dک a b ب a');
});

test('addresses stay exact in the view and safe in generated lines, leaving the source link alone', () => {
  const title = 'www.example.com', goal = 'https://www.example.com/boats', from = '[[www.example.com]]';
  const text = engine.create({ ...input, title, goal, from });
  assert.ok(text.includes('# www．example.com\n\n## Goal\nFrom [[www.example.com]]\n\nhttps：//www．example.com/boats'));
  assert.equal(read(text).title, title);
  assert.equal(read(text).goal, 'From ' + from + '\n\n' + goal);
  const saved = ok(engine.settle(ask(text, 'decide', goal), 'p1', { accept: true })).text;
  assert.ok(saved.includes('- https：//www．example.com/boats ^d1'));
  assert.equal(read(saved).decisions[0]!.text, goal);
});

test('a condition or bullet after an anchored decision is reported, not deleted or silently treated as part of the decision', () => {
  const accepted = ok(engine.settle(ask(note, 'decide', 'Rent a van'), 'p1', { accept: true })).text;
  const added = '  only if under 400\n  - include tax';
  const text = accepted.replace(' ^d1\n', ' ^d1\n' + added + '\n');
  const line = text.split('\n').findIndex(v => v.includes('under 400')) + 1;
  assert.deepEqual(read(text).problems, ['Crosscheck does not read these lines: ' + line + '–' + (line + 1) + '.']);
  const reviewed = ask(text, 'challenge', 'Check price');
  const result = ok(engine.answerChallenge(reviewed, 'p2', 'reopen')).text;
  assert.ok(result.includes(added));
  assert.equal(read(result).problems?.length, 1);
  assert.equal(read(text.replace(' ^d1\n  only if under 400\n  - include tax', '\n  only if under 400 ^d1')).problems, undefined);
});

test('a renamed section warns even if a third-level heading became part of the goal', () => {
  for (const name of ['## Decisions', '## decided', '## Decided:', '### Decided']) {
    const text = note.replace('## Decided', name + '\n- Van ^d1');
    const { problems, goal } = read(text);
    assert.ok(problems?.includes('Missing heading: ## Decided.'));
    const line = text.split('\n').indexOf(name) + 1;
    if (name.startsWith('###')) assert.ok(goal.includes('Van'));
    else assert.ok(problems?.[0]?.includes(line + '–' + (line + 1)));
    assert.ok(ok(engine.begin(text, turn, run)).text.includes(name + '\n- Van ^d1'));
  }
});

test('skipped prose above the goal, under extra headings and between items is reported in one-based ranges', () => {
  const text = note.replace('## Goal', 'Reminder\n## Goal').replace('Check dates', 'Check dates\n## Budget\nCap: 400')
    .replace('## Open', '## Open\n  - Indented\nParagraph\n> [!info]\n| A | B |\n| - | - |')
    .replace('## Next', '## Next\n- Compare\n  offers\n  - rests on [[#^d1]]');
  const line = (s: string) => text.split('\n').indexOf(s) + 1;
  const ranges = [line('Reminder'), line('## Budget') + '–' + line('Cap: 400'), line('  - Indented') + '–' + line('| - | - |')];
  assert.deepEqual(read(text).problems, ['Crosscheck does not read these lines: ' + ranges.join(', ') + '.']);
  assert.equal(read(text).next[0]!.text, 'Compare offers');
  const accepted = ok(engine.settle(ask(text, 'decide', 'Rent a van'), 'p1', { accept: true })).text;
  assert.equal(read(accepted).decisions[0]!.text, 'Rent a van');
  assert.ok(accepted.includes('  - Indented\nParagraph\n> [!info]'));
});

test('an edit that would break the page is refused before saving', () => {
  const edits = new Edits(note, scan(note));
  edits.add('Decided', '- Van\n  ~~~\n  words\n  ~~~ ^d1');
  const result = edits.done(null);
  assert.ok(!result.ok && result.why.includes('Nothing was saved'));
});

test('an indented fence ends the decision paragraph before Send adds its ID', () => {
  for (const mark of ['~~~', '```']) {
    const open = note.replace('## Decided', '## Decided\n- Standard size\n  ' + mark + 'js\n  words');
    assert.equal(engine.begin(open, turn, run).ok, false);
    const closed = open.replace('  words', '  words\n  ' + mark);
    const answered = ask(closed, 'challenge', 'Check size');
    assert.ok(answered.includes('- Standard size ^d1\n  ' + mark + 'js\n  words\n  ' + mark + '\n'));
    assert.equal(read(answered).decisions[0]!.text, 'Standard size');
    assert.equal(read(answered).turns[0]!.state, 'answered');
  }
});

test('a damaged or misplaced ID anywhere blocks dismissal until repaired', () => {
  const reviewed = ask(note.replace('## Decided', '## Decided\n- Van ^d1'), 'challenge', 'Check terms');
  for (const edit of ['- Van ^d1 if available', '- Van ^D1', '- Van ^d 1', '- Other ^d2 if late', '- Other ^d 2']) {
    const changed = reviewed.replace('- Van ^d1', edit);
    const proposal = read(changed).turns[0]!.proposals[0]!;
    assert.equal(proposal.noDecision, undefined);
    assert.equal(proposal.repairIds, true);
    assert.equal(engine.settle(changed, 'p1', { accept: false }).ok, false);
  }
});

test('a missing Decided heading or a target ID on a skipped line is not a deletion', () => {
  const original = '## Decided\n- Van ^d1';
  const reviewed = ask(note.replace('## Decided', original), 'challenge', 'Check terms');
  for (const edit of ['## Decisions\n- Van ^d1', '## Decisions', '## Decided\n  - Van ^d1',
    '## Decided\n- Van\n\n  ^d1', '## Decided\nParagraph ^D1']) {
    const changed = reviewed.replace(original, edit);
    assert.equal(read(changed).turns[0]!.proposals[0]!.repairIds, true);
    assert.equal(engine.settle(changed, 'p1', { accept: false }).ok, false);
    assert.equal(read(changed.replace(edit, original)).decisions[0]!.state, 'challenged');
  }
});

test('a dismissal keeps the 0.1 status vocabulary and remains settled even if the decision returns', () => {
  const reviewed = ask(note.replace('## Decided', '## Decided\n- Van ^d1'), 'challenge', 'Check terms');
  assert.ok(!engine.settle(reviewed, 'p1', { accept: false }).ok);
  for (const edit of ['', '- ~~Van~~ ^d1']) {
    const text = reviewed.replace('- Van ^d1', edit);
    assert.equal(read(text).turns[0]!.proposals[0]!.noDecision, true);
    for (const action of ['keep', 'reopen'] as const) {
      const result = engine.answerChallenge(text, 'p1', action);
      assert.ok(!result.ok && result.why.includes('Dismiss'));
    }
    assert.ok(!engine.settle(text, 'p1', { accept: true }).ok);
    const dismissed = ok(engine.settle(text, 'p1', { accept: false })).text;
    assert.equal(dismissed, text.replace('Challenge, pending', 'Challenge, kept'));
    assert.equal(read(dismissed).turns[0]!.proposals[0]!.state, 'rejected');
    assert.equal(read(dismissed).turns[0]!.proposals[0]!.noDecision, true);
    assert.ok(!engine.settle(dismissed, 'p1', { accept: false }).ok);
    const restored = dismissed.replace('## Decided\n' + edit, '## Decided\n- Van ^d1');
    assert.equal(read(restored).turns[0]!.proposals[0]!.noDecision, undefined);
    assert.equal(read(restored).turns[0]!.proposals[0]!.state, 'rejected');
    assert.equal(read(restored).decisions[0]!.state, 'standing');
  }
  assert.ok(!engine.parse(reviewed.replace('Challenge, pending', 'Challenge, dismissed')).ok);
});

test('an ID followed by more words or written in capitals gets a line warning, never another ID', () => {
  for (const item of ['- Van ^d1 but only in May', '- Van ^D1', '- Van\n  rental ^d1 in May\n  after Friday']) {
    const text = note.replace('## Decided', '## Decided\n' + item + '\n- Bike');
    const line = text.split('\n').findIndex(v => /\^d1/i.test(v)) + 1;
    assert.ok(read(text).problems?.[0]?.includes('line ' + line + '.'));
    assert.ok(ok(engine.begin(text, turn, run)).text.includes(item + '\n- Bike ^d2'));
  }
});

test('spaced item IDs get repair suggestions, never a second ID, and reserve the number', () => {
  const text = note.replace('## Decided', '## Decided\n- Calendar ^d 1\n- Walk-ins')
    .replace('## Open', '## Open\n- Deposit? ^q 3')
    .replace('## Next', '## Next\n- [ ] Compare\n  plans ^n 5') + '\n```\n- Code ^q 9\n```';
  const expected = ['^d 1', '^q 3', '^n 5'].map(id => 'Line ' +
    (text.split('\n').findIndex(line => line.endsWith(id)) + 1) + ' ends in "' + id +
    '", which looks like a damaged ID. Write "' + id.replace(' ', '') + '" to repair it.');
  assert.deepEqual(read(text).problems, expected);
  const waiting = ok(engine.begin(text, turn, run));
  assert.ok(waiting.text.includes('Calendar ^d 1\n- Walk-ins ^d2\n'));
  assert.ok(waiting.text.includes('Deposit? ^q 3\n'));
  assert.ok(waiting.text.includes('  plans ^n 5\n'));
  assert.deepEqual(read(waiting.text).problems, expected);
});

test('spaced turn or proposal IDs withhold actions and leave an unread challenge until repaired', () => {
  const original = ask(note.replace('## Decided', '## Decided\n- Calendar ^d1'), 'challenge', 'Check terms');
  for (const id of ['t', 'p']) {
    const text = original.replace('^' + id + '1\n', '^' + id + ' 1\n');
    const page = read(text);
    assert.equal(page.problems?.length, 1);
    assert.ok(page.problems![0]!.includes('Write "^' + id + '1" to repair it.'));
    assert.equal(page.turns[0]!.damaged, true);
    assert.equal(page.decisions[0]!.challenges[0]!.unread, true);
    assert.ok(!engine.answerChallenge(text, 'p1', 'keep').ok);
    assert.equal(ok(engine.begin(text, turn, run)).value, 't2');
  }
  assert.equal(read(original).problems, undefined);
});

test('all hostile samples meet the same written-line rule; handwritten wording stays verbatim', () => {
  const lines: string[] = JSON.parse(readFileSync('test/page/gate-lines.json', 'utf8'));
  for (const text of [...lines, '![the plan](https://example.com)', '`$= work`', '<% x %>', '[k:: a\n~~~dataviewjs]',
    '$x%$', 'Boats: $400, 20% off for A$', '::::', '%%%%', '$$$$', '+ - - plans']) {
    safe(noteLine(text));
    safe(noteLine(text, true), true);
  }
  const manual = '[[Booking questions]] [due:: Friday] <b>price</b> $$ %% $x%$';
  const plan = note.replace('## Decided', () => '## Decided\n- ' + manual + ' ^d1');
  const reviewed = ask(plan, 'challenge', 'Check terms');
  assert.equal(read(reviewed).decisions[0]!.text, manual);
  const reopened = ok(engine.answerChallenge(reviewed, 'p1', 'reopen')).text;
  assert.ok(reopened.includes('~~' + manual + '~~'));
  assert.equal(read(reopened).questions[0]!.text, noteLine(manual + '?'));
});

test('verified wording wins only while the matching board line is unchanged, including edited acceptances', () => {
  const wording = 'Try **this** [calendar](https://example.com).\nPrice:: $5 #shop';
  for (const kind of ['decide', 'open', 'next', 'close']) for (const edited of [false, true]) {
    const base = kind === 'close' ? note.replace('## Open', '## Open\n- Deposit? ^q1') : note;
    const reviewed = ask(base, kind, wording);
    assert.ok(!reviewed.includes('calendar'));
    const exact = edited ? 'Edited: <20% & Plan_A' : wording;
    const edit = ok(engine.settle(reviewed, 'p1', { accept: true, ...(edited ? { text: exact } : {}) }));
    assert.equal(!!edit.record, edited);
    assert.ok(edit.text.includes(noteLine(exact)));
    assert.ok(!edit.text.includes(exact));
    const parsed = read(edit.text);
    const item = parsed.decisions[0] ?? parsed.questions[0] ?? parsed.next[0]!;
    if (kind !== 'close') assert.equal(item.quoted, true);
    const get = (text: string) => {
      const p = read(text);
      return kind === 'close' ? p.questions[0]!.answer : (p.decisions[0] ?? p.questions[0] ?? p.next[0]!).text;
    };
    assert.equal(get(edit.text), exact);
    assert.equal(get(edit.text.replace(noteLine(exact), 'My [[calendar]]')), 'My [[calendar]]');
    assert.equal(read(reviewed).turns[0]!.proposals[0]!.state, 'pending');
    const key = parsed.turns[0]!.file!;
    const body = engine.files.get(key)!;
    engine.files.delete(key);
    assert.equal(get(edit.text), noteLine(exact));
    engine.files.set(key, body);
  }
});

test('a copied page keeps its history while its own edited proposal points to a different record', () => {
  const original = ask(note, 'decide', 'Check [[closures]].');
  const first = ok(engine.settle(original, 'p1', { accept: true })).text;
  const second = ok(engine.settle(original, 'p1', { accept: true, text: 'My own words' })).text;
  assert.notEqual(read(first).turns[0]!.file, read(second).turns[0]!.file);
  const reopened = ok(engine.answerChallenge(ask(first, 'challenge', 'Why?'), 'p2', 'reopen')).text;
  const question = read(reopened).questions[0]!;
  assert.equal(question.text, 'Check [[closures]]?');
  assert.equal(question.quoted, true);
  assert.ok(!reopened.includes('[[closures]]'));
});

test('unreleased notes and unclosed fences are never changed; closed hand-written code is ignored', () => {
  for (const [text, why] of [[note.replace('crosscheck: 2', 'crosscheck: 1'), /unreleased/],
    [note + '```js\nx', /line \d+/], [note + '- ~~~\n  example', /line \d+/]] as const) {
    const parsed = engine.parse(text);
    assert.ok(!parsed.ok && parsed.reason === 'unreadable');
    assert.match(parsed.why, why);
    assert.ok(!engine.begin(text, turn, run).ok);
    assert.ok(!engine.paste(text, { from: 'Shop', at: turn.at, chat: 'text' }).ok);
  }
  assert.equal(read(note + '  ```js title\n## Decided\n```').decisions.length, 0);
});

test('deleted turn IDs cannot be reused through surviving links', () => {
  for (const ref of ['[[#^t1|Codex]]', '[[#^T1]]', '[April](#^t1)', '[April](#%5Et1)']) {
    const text = note.replace('## Decided', '## Decided\n- Calendar ^d1\n  - from ' + ref);
    assert.equal(ok(engine.begin(text, turn, run)).value, 't2', ref);
  }
});

const attempts = Number(process.env.STORAGE_CASES ?? 5000);
test(attempts + ' random lines and record bodies: exact JSON text, allowed note text', () => {
  const tokens = [...'``~\\$%<:a\n\r\t!|^+()- …0.', '## Thread', '```', '![', '::', '<%', '---', '$x%$', '中文', '\u2028'];
  for (let seed = 1; seed <= attempts; ++seed) {
    let n = seed;
    function pick(max: number) {
      n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
      return Math.floor((n / 2 ** 32) * max);
    }
    const value = Array.from({ length: pick(60) + 1 }, () => tokens[pick(tokens.length)]).join('');
    try {
      safe(noteLine(value));
      safe(noteLine(value, true), true);
      const vault = memory();
      const e = ok(vault.paste(note, { from: value, chat: value, at: turn.at }));
      assert.equal(ok(vault.parse(e.text)).page.turns[0]!.reply, value);
    } catch (cause) {
      console.error('Storage test failed at seed ' + seed);
      throw cause;
    }
  }
});
