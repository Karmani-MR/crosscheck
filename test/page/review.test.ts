// Failing cases from the page engine review of b7ed6d9. Each asserts what should happen.
import assert from 'node:assert/strict';
import test from 'node:test';
import { memory } from './memory';
const engine = memory();
import type { RawProposal } from '../../src/page/contract';

const T = { by: 'Codex', at: '2026-12-29 09:14', question: 'Why?' };
const R = { device: 'dock', until: '2026-12-29T10:14:00Z' };
const S = (d = '', q = '', n = '', after = '') =>
  `---\ncrosscheck: 2\n---\n# P\n\n## Goal\nG\n\n## Decided\n${d}\n\n## Open\n${q}\n\n## Next\n${n}\n\n${after}## Thread\n`;
const ok = <T extends { ok: boolean }>(e: T) => { assert.ok(e.ok, (e as { why?: string }).why); return e as Extract<T, { ok: true }>; };
const page = (t: string) => ok(engine.parse(t)).page;
const p = (x: Partial<RawProposal>): RawProposal => ({ kind: 'decide', target: null, text: 'x', source: null, restsOn: [], ...x });
function ask(text: string, reply: string, ...proposals: RawProposal[]) {
  const b = ok(engine.begin(text, T, R));
  const answer = engine.readReply(JSON.stringify({ reply, proposals }), page(b.text));
  return ok(engine.finish(b.text, b.value, T, { state: 'answered', answer })).text;
}

test('code in a question is kept only in its immutable file', () => {
  for (const question of ['```npm test``` fails on my laptop, why?\nIt is urgent.', '``` one two three', '~~~ my own words']) {
    const saved = ok(engine.begin(S(), { ...T, question }, R));
    assert.ok(!saved.text.includes(question));
    assert.equal(page(saved.text).turns[0]!.question, question);
  }
});

test('false closing fences and multiline inline code cannot expose media', () => {
  for (const space of ['\u00a0', '\ufeff', '\f', '\u2003']) {
    const text = '```\ncode\n```' + space + '\n```\n![x](https://example.com/a.png)\n<img src="https://example.com/b.png">';
    const saved = ask(S(), text);
    assert.doesNotMatch(saved, /!\[|<img|```/);
    assert.equal(page(saved).turns[0]!.reply, text);
  }
});
test('6 a list under a top-level heading after Next belongs to the user', () => {
  const mine = '# My notes\n\n- milk\n- secret\n\n';
  assert.ok(ok(engine.begin(S('', '', '- [ ] a', mine), T, R)).text.includes(mine));
});
test('7 a rule made of spaced dashes or stars is not an item', () => {
  const t = S('- a\n\n- - -\n\n* * *\n\n- b');
  assert.match(ok(engine.begin(t, T, R)).text, /\n- - -\n\n\* \* \*\n/);
});
test('8 comments no longer refuse the note', () => {
  assert.equal(engine.parse(S('<!--\n- old idea\n-->\n%%\n- private\n%%')).ok, true);
});
test('9 a model name with brackets finishes its own turn', () => {
  const turn = { ...T, model: 'gpt-6 (fast)' }, b = ok(engine.begin(S(), turn, R));
  assert.equal(ok(engine.finish(b.text, b.value, turn, { state: 'failed', message: 'm', partial: '' })).value.turn, b.value);
});
test('10 text the user adds under the waiting line does not become part of the answer', () => {
  const b = ok(engine.begin(S(), T, R)).text.trimEnd() + '\n> My note: call the shop\n';
  const answer = engine.readReply('Answer.', page(b));
  const saved = ok(engine.finish(b, 't1', T, { state: 'answered', answer })).text;
  assert.ok(saved.includes('My note: call the shop'));
  assert.doesNotMatch(page(saved).turns[0]!.reply, /My note/);
});
test('11 an item accepted after its decision was reopened is flagged', () => {
  const t = ask(S('- A ^d1'), 'r', p({ kind: 'challenge', target: 'd1' }), p({ kind: 'next', restsOn: ['d1'] }));
  const saved = ok(engine.settle(ok(engine.answerChallenge(t, 'p1', 'reopen')).text, 'p2', { accept: true })).text;
  assert.deepEqual(page(saved).next[0]!.checkAgain, ['d1']);
});
test('12 the second challenge can still be settled after the first reopened the decision', () => {
  const t = ask(S('- A ^d1'), 'r', p({ kind: 'challenge', target: 'd1' }), p({ kind: 'challenge', target: 'd1' }));
  const saved = ok(engine.answerChallenge(t, 'p1', 'reopen')).text;
  assert.ok(page(saved).turns[0]!.proposals.every(x => x.state !== 'pending') || engine.answerChallenge(saved, 'p2', 'keep').ok);
});
test('13 the new question for "~/projects" has no tilde', () => {
  const t = ask(S('- ~/projects is the home ^d1'), 'r', p({ kind: 'challenge', target: 'd1' }));
  const saved = ok(engine.answerChallenge(t, 'p1', 'reopen'));
  assert.doesNotMatch(page(saved.text).questions[0]!.text, /~/);
});
test('14 a model cannot push the next ID to a huge number', () => {
  const t = ask(S(), 'see ^d99999999999999999999999', p({}));
  assert.equal(ok(engine.settle(t, 'p1', { accept: true })).value, 'd1');
});
test('15 dropped challenges do not flood the page', () => {
  assert.ok(ask(S(), 'r', ...Array.from({ length: 5000 }, () => p({ kind: 'challenge', target: 'd9' }))).split('\n').length < 100);
});
test('16 a 200 KB "rests on" line is read quickly', () => {
  const start = performance.now();
  engine.parse(S('- a ^d1\n  - rests on ' + '[[#^d1|'.repeat(28000)));
  assert.ok(performance.now() - start < 1000);
});
test('17 only the inserted lines get a new line end in a note with mixed line ends', () => {
  const t = S('- A ^d1').replace('\n', '\r\n');
  assert.ok(ask(t, 'r', p({ kind: 'challenge', target: 'd1' })).includes('- A ^d1\n'));
});
test('18 an item moved to another section by hand is still on the page', () => {
  assert.equal(page(S('- Use Bookly ^q3')).decisions.length, 1);
});
test('19 a code block with a Dataview prefix stays out of Markdown', () => {
  assert.ok(!ask(S(), '```js\n$= alert(1)\n```').includes('alert(1)'));
});
test('20 a quotation the user adds above the waiting line does not block the answer', () => {
  const b = ok(engine.begin(S(), T, R)).text.replace('## Thread', '## Thread\n> 12 kayaks');
  const saved = ok(engine.finish(b, 't1', T, { state: 'answered', answer: engine.readReply('Answer.', page(b)) }));
  assert.ok(saved.text.includes('> 12 kayaks'));
});
test('21 hand-written HTML remains untouched on acceptance', () => {
  const t = ask(S(), 'r', p({ text: 'X' })).replace('## Decided', '## Decided\n<div>note</div>');
  assert.ok(ok(engine.settle(t, 'p1', { accept: true })).text.includes('<div>note</div>'));
});
