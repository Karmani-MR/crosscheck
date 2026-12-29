// Regressions from the release review of c1c1c25.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { engine } from '../../src/page/engine';
import { externalField, field, plain } from '../../src/page/markdown';

const input = { title: 'Booking', date: '2026-12-29', goal: 'Check dates' };
const note = engine.create(input);
const turn = { at: '2026-12-29 09:14', by: 'Codex', question: 'Which plan?' };
const chat = { at: turn.at, from: 'Shop', chat: 'April' };
const run = { device: 'dock', until: '2026-12-29T10:14:00Z' };
const ok = <T extends { ok: boolean }>(e: T) => {
  assert.ok(e.ok, (e as { why?: string }).why);
  return e as Extract<T, { ok: true }>;
};
const read = (text: string) => ok(engine.parse(text)).page;
const first = ok(engine.paste(note, chat)).text;
const second = ok(engine.begin(first, turn, run)).text;
function refuses(text: string, line: number) {
  const parsed = engine.parse(text);
  assert.ok(!parsed.ok && parsed.reason === 'unreadable', text);
  assert.match(parsed.why, new RegExp('line ' + line + '\\b'));
  assert.equal(engine.begin(text, turn, run).ok, false);
  assert.equal(engine.paste(text, chat).ok, false);
}

test('clipped Dataview fields with active values become plain text, not fields', () => {
  const ordinary = ['due:: 2026-01-01', '[due:: Friday]'];
  const risky = ['[k:: `$= window.RAN=1`]', '(k:: `= 2`)', 'status::: ![[Booking questions]]',
    'image:: ![plan](https://example.com/plan.png)', 'plan:: <img>', 'price:: 2 < 3'];
  const goal = ['````text', ...ordinary, ...risky, '````'].join('\n');
  const saved = read(engine.create({ ...input, goal })).goal.split('\n');
  assert.deepEqual(saved.slice(1, -1).map(plain), [...ordinary, ...risky].map(value => value.replace(/:(?=:)/g, ': ')));
  assert.equal(read(engine.create({ ...input, goal: ordinary.join('\n') })).goal, 'due: : 2026-01-01\n[due: : Friday]');
});

test('goals split multiline fields, including blank lines and code before the field', () => {
  for (const goal of ['[k:: a\n`$= code`]', '[k:: a\n\n`$= code`]', '`code`\nApril\n[due:: Friday]',
    '[k:: a\r\n![plan](plans.png)]', '<b>\rprice:: 12', 'price:: 12\n&lt;plan&gt;', '[k:: a\n~~~dataviewjs\nx\n~~~]']) {
    const saved = read(engine.create({ ...input, goal })).goal;
    assert.doesNotMatch(saved, /::/);
    assert.equal(plain(saved), goal.replace(/\r\n?/g, '\n').replace('::', ': :'));
  }
});

test('copied headings escape only their first hash, without adding a page section', () => {
  const headings = ['## Thread', '### April', '###### Rates'];
  const p = read(engine.create({ ...input, goal: headings.join('\n') }));
  assert.equal(p.goal, headings.map(h => '\\' + h).join('\n'));
  assert.equal(plain(p.goal), headings.join('\n'));
  assert.equal(field('Plan #kayaks'), 'Plan \\#kayaks');
});

test('all written titles and goals split every colon pair and separate template marks after cleanup', () => {
  for (const value of ['R&D:: 5', 'price::::12', 'plan:: &lt;', 'plan:: &#x3C;', 'plan:: &amp;lt;', '<\u202e% title %>', ':\u0000:']) {
    const source = Object.freeze({ ...input, title: value, goal: value });
    const p = read(engine.create(source));
    const expected = value.replace(/[\u0000\u202e]/g, '').replace(/:(?=:)/g, ': ').replace('<%', '< %');
    assert.equal(plain(p.title), expected);
    assert.equal(plain(p.goal), expected);
    assert.equal(source.goal, value);
  }
});

test('reopening preserves hand-written fields and links without reviving model links', () => {
  const proposal = { kind: 'decide', target: null, source: null, restsOn: [],
    text: '[plan](obsidian://open?vault=shop) [[Booking questions]] https://example.com <% &lt;% <script> &amp;lt;' };
  function ask(text: string, change: object) {
    const waiting = ok(engine.begin(text, turn, run));
    const answer = engine.readReply(JSON.stringify({ reply: 'April', proposals: [change] }), read(waiting.text));
    return ok(engine.finish(waiting.text, waiting.value, turn, { state: 'answered', answer })).text;
  }
  const accepted = ok(engine.settle(ask(note, proposal), 'p1', { accept: true })).text;
  const expected = proposal.text.replace('<%', '< %');
  assert.equal(plain(read(accepted).decisions[0]!.text), expected);
  const manual = '[[Booking questions]] [due:: Friday]';
  for (const text of [accepted, note.replace('## Decided', '## Decided\n- ' + manual + ' ^d1')]) {
    const challenged = ask(text, { ...proposal, kind: 'challenge', target: 'd1', text: 'No deposits' });
    const id = read(challenged).turns.at(-1)!.proposals[0]!.id;
    const p = read(ok(engine.answerChallenge(challenged, id, 'reopen')).text);
    assert.equal(p.questions[0]!.text, p.decisions[0]!.text + '?');
    if (text === accepted) assert.equal(plain(p.questions[0]!.text), expected + '?');
    else assert.equal(p.questions[0]!.text, manual + '?');
  }
});

test('outside fences, refuse a hand-written template opener and even a complete formula after indentation', () => {
  for (const line of ['<%', '    indented\n$$ x $$', '%% note %%', '  $$rate + tax$$ ', '<3', '<=', '<_', '<é']) {
    const text = note + line;
    refuses(text, text.split('\n').length);
    ok(engine.paste(note + '```text\n' + line + '\n```', chat));
  }
});

test('reopening a decision ending in < keeps both the struck decision and the new question readable', () => {
  for (const label of ['Less than <', '<', 'Multiple lines\n  ending in <']) {
    const text = note.replace('## Decided', '## Decided\n- ' + label + ' ^d1');
    const waiting = ok(engine.begin(text, turn, run));
    const answer = engine.readReply(JSON.stringify({ reply: 'Check', proposals: [
      { kind: 'challenge', target: 'd1', text: 'Check', source: null, restsOn: [] },
    ] }), read(waiting.text));
    const saved = ok(engine.finish(waiting.text, waiting.value, turn, { state: 'answered', answer }));
    const reopened = ok(engine.answerChallenge(saved.text, 'p1', 'reopen')).text;
    const page = read(reopened);
    assert.ok(reopened.includes('&lt;~~ ^d1'));
    assert.ok(reopened.includes('&lt;? ^q1'));
    assert.equal(plain(page.decisions[0]!.text), label.replace('\n  ', ' '));
    assert.equal(plain(page.questions[0]!.text), label.replace('\n  ', ' ') + '?');
  }
});

test('unsafe lines refuse writes, including all 137 hidden or live examples', () => {
  const cases: string[] = JSON.parse(readFileSync('test/page/gate-lines.json', 'utf8'));
  for (const pre of [...cases, 'if a <b then', 'a <b>bold', '<center>text', '<details>', 'a <b title="',
    '%% price in $$ %%', '$$ %% $$', '$%%$ %%', 'The price is in `$$` and $$ is fine',
    'text\n    $$', 'text\n    <!--', '%%%%', '$$$$', '%%  %%', '%% outside %% after', '$$a$b$$',
    '<br>', '</a>', '<!X>', '<?x?>', '$$\nformula\n$$', '%%\ncomment\n%%']) {
    const offset = pre.split('\n').findIndex(s => /<\S|%%|\$\$/.test(s));
    assert.notEqual(offset, -1, pre);
    const text = note.replace('## Goal\n', () => '## Goal\n' + pre + '\n');
    refuses(text, text.split('## Goal')[0]!.split('\n').length + 1 + offset);
  }
  const between = second.replace('### ' + turn.at + ' Codex', () => '    <div>\n### ' + turn.at + ' Codex');
  refuses(between, between.split('    <div>')[0]!.split('\n').length);
  assert.equal(engine.finish(between, 't2', turn, { state: 'failed', message: 'No plan', partial: '' }).ok, false);
  for (const allowed of ['2 < 3', 'x <\t3', 'x <', 'x <\n3', '5% of $40', '```text\n<div>\n%%%%\n$$\n```']) {
    ok(engine.paste(note + allowed, chat));
  }
});

test('a stored block missing its turn heading is refused at the block, even after a previous turn', () => {
  for (const text of [first, second]) {
    const heading = text.split('\n').filter(line => line.startsWith('### ')).at(-1)!;
    for (const edit of ['', heading.slice(1), heading.replace(/ \^t\d+$/, ''), heading.replace('09:', '9:')]) {
      const bad = text.replace(heading, edit);
      const block = bad.indexOf('````crosscheck-answer', text.indexOf(heading));
      refuses(bad, bad.slice(0, block).split('\n').length);
    }
  }
  // A heading typed under Thread ends that section, so the turns below it would vanish.
  for (const mine of ['# Mine', '## Mine']) {
    const bad = second.replace('## Thread\n', '## Thread\n' + mine + '\n');
    refuses(bad, bad.slice(0, bad.indexOf('````crosscheck-answer')).split('\n').length);
  }
});

test('deleting a whole turn cannot reuse a surviving reference, even in an encoded Markdown link', () => {
  const deleted = first.slice(0, first.indexOf('### '));
  for (const ref of ['[[#^t1|Codex]]', '[[#^T1]]', '[April](#^t1)', '[April](#%5Et1)']) {
    const text = deleted.replace('## Decided', '## Decided\n- Calendar ^d1\n  - from ' + ref);
    assert.equal(ok(engine.paste(text, chat)).value, 't2', ref);
    assert.equal(ok(engine.begin(text, turn, run)).value, 't2', ref);
  }
});

test('model fields cannot trip the raw HTML rule on the next edit', () => {
  const label = '<script> <div> </div> <!-- $$ %% <3 <=';
  assert.doesNotMatch(externalField(label), /<\S|%%|\$\$/);
  assert.equal(plain(externalField(label)), label);
});
