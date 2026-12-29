import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Edit } from '../../src/page/contract';
import { engine } from '../../src/page/engine';
import { externalField, field, firstLine, newlines, plain, restore, store } from '../../src/page/markdown';

const examples: Record<'blocks' | 'adjacent' | 'fields', Record<string, string>> =
  JSON.parse(readFileSync('test/page/storage-cases.json', 'utf8'));
const note = engine.create({ title: 'Booking', goal: 'Check the rates', date: '2026-12-29' });
const turn = { at: '2026-12-29 09:14', by: 'Codex', question: 'Price:: $50' };
const chat = { at: turn.at, from: 'Shop', chat: 'Check the calendar' };
const run = { device: 'dock', until: '2026-12-29T10:14:00Z' };
function ok<T>(edit: Edit<T>) {
  if (!edit.ok) assert.fail(edit.why);
  return edit;
}
function read(text: string) {
  const result = engine.parse(text);
  if (!result.ok) assert.fail(result.why);
  return result.page;
}
const waiting = ok(engine.begin(note, turn, run)).text;
const answer = engine.readReply(JSON.stringify({ reply: 'Dates:: April', proposals: [
  { kind: 'decide', text: 'Use the calendar.', target: null, source: null, restsOn: [] },
] }), read(waiting));
const result = { state: 'answered' as const, answer };

test('a comment for an unknown decision is decoded once, without touching the reply', () => {
  const text = 'Check \\: &lt;% and \\boats.';
  const answer = engine.readReply(JSON.stringify({ reply: text, proposals: [
    { kind: 'challenge', target: 'd9', text, source: null, restsOn: [] },
  ] }), read(waiting));
  const saved = ok(engine.finish(waiting, 't1', turn, { state: 'answered', answer }));
  assert.ok(saved.text.includes('- **Comment** ' + externalField(text)));
  const first = read(saved.text).turns[0]!;
  assert.equal(first.reply, text + '\n\n**Comment** ' + text);
  assert.deepEqual(first.proposals, []);
});

function block(input: string) {
  const rows = store(input).split('\n');
  const fence = rows.at(-1)!;
  assert.match(fence, /^`{4,}$/);
  assert.ok(!input.includes(fence));
  assert.equal(rows[0], fence + 'crosscheck-answer');
  assert.equal(rows[1], 'Stored as plain text by Crosscheck.');
  assert.doesNotMatch(rows.slice(2, -1).join('\n'), /`\$?=|<%|::|\r/);
  assert.equal(restore(rows), newlines(input));
}

test('all hostile note samples round trip, with no early closure or extra section', () => {
  for (const [name, input] of Object.entries({ ...examples.blocks, ...examples.adjacent })) {
    block(input);
    const pasted = ok(engine.paste(note, { ...chat, chat: input })).text;
    const p = read(pasted.replaceAll('\n', '\r\n'));
    assert.equal(p.turns.length, 1, name);
    assert.equal(p.turns[0]!.reply, newlines(input), name);
    assert.equal(p.turns[0]!.proposals.length + p.decisions.length + p.questions.length + p.next.length, 0);
  }
});

test('marks are reversible and not added to ordinary comparisons or spaced backticks', () => {
  const input = '<% <\\% ::: :\\: `= `$= ` = ` $= == $=';
  assert.equal(store(input).split('\n')[2], '<\\% <\\\\% :\\:\\: :\\\\: `\\= `\\$= ` = ` $= == $=');
  for (const text of ['`'.repeat(100000), ':'.repeat(100000), ':' + '\\'.repeat(100000) + ':',
    '<'.repeat(100000) + '%', '`\\'.repeat(50000) + '=', ('`' + '\\'.repeat(300)).repeat(300)]) block(text);
});

test('damage is local and a damaged waiting turn cannot be finished', () => {
  const saved = ok(engine.finish(waiting, 't1', turn, result)).text;
  for (const damaged of [saved.replace(firstLine + '\n', ''), saved.replace(firstLine, 'Changed'),
    saved.replace('Dates:\\:', 'Dates::'), saved.replace('````crosscheck-answer', '```crosscheck-answer'),
    saved.replace(store(answer.reply), ''), saved.replace(store(turn.question), '')]) {
    const next = ok(engine.paste(damaged, chat));
    assert.ok(next.text.startsWith(damaged.trimEnd()));
    const [first, second] = read(next.text).turns;
    assert.equal(first!.damaged, true);
    assert.deepEqual([first!.question, first!.reply, first!.message], ['', '', '']);
    assert.deepEqual([first!.state, first!.by, first!.at, first!.proposals[0]!.id], ['answered', turn.by, turn.at, 'p1']);
    assert.equal(second!.reply, chat.chat);
    assert.ok(engine.settle(next.text, 'p1', { accept: true }).ok);
  }
  const broken = waiting.replace(firstLine, 'Changed');
  assert.equal(read(broken).turns[0]!.state, 'waiting');
  assert.equal(engine.finish(broken, 't1', turn, result).ok, false);
  assert.equal(ok(engine.begin(broken, turn, run)).value, 't2');
});

test('no edit can put a block after a construct left open in the note', () => {
  const saved = ok(engine.finish(waiting, 't1', turn, result)).text;
  const missingClose = saved.replace('\n````\n\n> [!quote]', '\n\n> [!quote]');
  const broken = engine.parse(missingClose);
  assert.ok(!broken.ok && broken.reason === 'unreadable' && broken.why.includes('line '));
  const literal = store('Example');
  assert.equal(read(ok(engine.paste(note, { ...chat, chat: literal })).text).turns[0]!.reply, literal);
  for (const marker of ['```js', '~~~~', '- ```js', '1. ~~~', '  - ```js', '%%', '$$', 'Rate $$ now',
    '<PRE class="sample">', '<script>', '<style>', '<textarea>', '<!--', '<?', '<!X', '<![CDATA[']) {
    for (const input of [note + marker, waiting.replace('> [!todo]', () => marker + '\n> [!todo]'),
      waiting.replace('## Goal', () => marker + '\n## Goal')]) {
      const line = input.slice(0, input.indexOf(marker)).split('\n').length;
      const parsed = engine.parse(input);
      assert.ok(!parsed.ok && parsed.reason === 'unreadable', marker);
      assert.ok(parsed.why.includes('line ' + line), parsed.why);
      for (const e of [engine.begin(input, turn, run), engine.paste(input, chat), engine.finish(input, 't1', turn, result)]) {
        assert.ok(!e.ok && !('text' in e), marker);
      }
    }
  }
});

function normalized(text: string) {
  return text.replace(/[\u0000\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim().replace(/\s+/g, ' ').replaceAll('<%', '< %');
}
function oneLine(text: string) {
  const saved = externalField(text);
  const shown = saved.replace(/\\([!-\/:-@[-`{-~])|&lt;/g, (_, escaped) => escaped ?? '<');
  assert.doesNotMatch(shown, /<%|::/);
  assert.equal(shown, normalized(text).replace(/:(?=:)/g, ': '));
  assert.equal(plain(saved), shown);
  assert.equal(plain(field(text)), shown);
}

test('the new rule splits all colon pairs in titles, goals and model fields; escapes undo once', () => {
  for (const text of [...Object.values(examples.fields), '::', ':::', '::::', '[key::value]', '::price::',
    'due:: 2026-01-01', '&lt;', '\\&lt;', '\\\\', '\\`', '`$= 42`', 'Pay $50 for C++: plans.md, a_b_c, 50%']) {
    oneLine(text);
    const saved = ok(engine.paste(note, { ...chat, from: text })).text;
    assert.equal(read(saved).turns[0]!.by, externalField(text));
    const proposal = { ...answer.proposals[0]!, text, source: text };
    const finished = ok(engine.finish(waiting, 't1', turn, { state: 'answered', answer: { ...answer, proposals: [proposal] } }));
    const p = read(finished.text).turns[0]!.proposals[0]!;
    assert.equal(p.text, externalField(text));
    assert.equal(p.source, externalField(text));
    assert.equal(read(ok(engine.settle(finished.text, 'p1', { accept: true })).text).decisions[0]!.text, p.text);
  }
  const goal = 'due:: 2026-01-01\n[[Booking questions]] <% plan %>';
  const p = read(engine.create({ title: goal, goal, date: '2026-12-29' }));
  assert.equal(plain(p.goal), goal.replace('::', ': :').replace('<%', '< %'));
  assert.equal(plain(p.title), normalized(goal).replace('::', ': :'));
  assert.equal(p.goal.split('\n')[0], 'due: : 2026-01-01');
});

const attempts = Number(process.env.STORAGE_CASES ?? 5000);
test(attempts + ' random block and field pairs: the new rule splits every field colon pair', () => {
  const tokens = ['`', '`', '\\', '=', '$', ' ', '<', '%', ':', ':', '\n', 'a', '\t', '~', '>', '-', '#',
    '\u2028', '\u0085', '\ufeff', '[', '```', '````crosscheck-answer', firstLine + '\n', '%>', '$=', '<%', '::'];
  const fields = [':', ':', '<', '%', '\\', '&#58;', '&colon;', '\n', '\r', ' ', 'a', '`', '&lt;', '\u200b'];
  for (let seed = 1; seed <= attempts; ++seed) {
    let n = seed;
    function pick(max: number) {
      n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
      return Math.floor((n / 2 ** 32) * max);
    }
    const make = (a: string[], count: number) => Array.from({ length: 1 + pick(count) }, () => a[pick(a.length)]).join('');
    try {
      const value = make(tokens, 20);
      block(value);
      if (seed % 10 === 0) block(store(value));
      oneLine(make(fields, 14));
    } catch (error) {
      console.error('Storage test failed at seed ' + seed);
      throw error;
    }
  }
});
