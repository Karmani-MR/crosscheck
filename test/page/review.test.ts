// Failing cases from the page engine review of b7ed6d9. Each asserts what should happen.
import assert from 'node:assert/strict';
import test from 'node:test';
import { engine } from '../../src/page/engine';
import type { RawProposal } from '../../src/page/contract';

const T = { by: 'Codex', at: '2026-12-29 09:14', question: 'Why?' };
const R = { device: 'dock', until: '2026-12-29T10:14:00Z' };
const S = (d = '', q = '', n = '', after = '') =>
  `---\ncrosscheck: 1\n---\n# P\n\n## Goal\nG\n\n## Decided\n${d}\n\n## Open\n${q}\n\n## Next\n${n}\n\n${after}## Thread\n`;
const ok = <T extends { ok: boolean }>(e: T) => { assert.ok(e.ok, (e as { why?: string }).why); return e as Extract<T, { ok: true }>; };
const page = (t: string) => ok(engine.parse(t)).page;
const p = (x: Partial<RawProposal>): RawProposal => ({ kind: 'decide', target: null, text: 'x', source: null, restsOn: [], ...x });
function ask(text: string, reply: string, ...proposals: RawProposal[]) {
  const b = ok(engine.begin(text, T, R));
  const answer = engine.readReply(JSON.stringify({ reply, proposals }), page(b.text));
  return ok(engine.finish(b.text, b.value, T, { state: 'answered', answer })).text;
}

test('1 words after three backticks on one line are kept', () => {
  for (const question of ['```npm test``` fails on my laptop, why?\nIt is urgent.', '``` one two three', '~~~ my own words'])
    for (const word of question.match(/[a-z]{3,}/g)!)
      assert.ok(ok(engine.begin(S(), { ...T, question }, R)).text.split('## Thread')[1]!.includes(word), word);
});
test('2 false closing fences do not expose media', () => {
  for (const space of ['\u00a0', '\ufeff', '\f', '\u2003']) {
    const text = '```\ncode\n```' + space + '\n```\n![x](https://example.com/a.png)\n<img src="https://example.com/b.png">';
    const saved = ask(S(), text);
    assert.ok(saved.includes('````crosscheck-answer\nStored as plain text by Crosscheck.\n' + text + '\n````'));
    assert.equal(page(saved).turns[0]!.reply, text);
  }
});
test('3 inline code broken over two lines stays inside the stored block', () => {
  const text = 'see `\n$= alert(1)` and `\n= 1 + 1`';
  assert.ok(ask(S(), text).includes('Stored as plain text by Crosscheck.\n' + text + '\n````'));
});
test('4 finishing a waiting turn always ends that turn, or the store marks it interrupted again for ever', () => {
  const b = ok(engine.begin(S(), T, R)).text.replace('Codex ^t1', 'Codex  ^t1');
  const t = page(b).turns[0]!;
  const after = ok(engine.finish(b, t.id, { by: t.by, at: t.at, question: t.question }, { state: 'interrupted', message: 'm', partial: '' })).text;
  assert.equal(page(after).turns.filter(x => x.state === 'waiting').length, 0);
});
test('5 a decision is not saved under another heading after a list item that opens with a fence', () => {
  const t = ask(S('- ```js\n  x()\n  ```', '- Deposits?', '- ```sh\n  ls\n  ```'), 'r', p({ text: 'NEW' }));
  const saved = ok(engine.settle(t, 'p1', { accept: true })).text;
  assert.ok(saved.indexOf('- NEW') < saved.indexOf('## Open'));
});
test('6 a list under a top-level heading after Next belongs to the user', () => {
  const mine = '# My notes\n\n- milk\n- secret\n\n';
  assert.ok(ok(engine.begin(S('', '', '- [ ] a', mine), T, R)).text.includes(mine));
});
test('7 a rule made of spaced dashes or stars is not an item', () => {
  const t = S('- a\n\n- - -\n\n* * *\n\n- b');
  assert.match(ok(engine.begin(t, T, R)).text, /\n- - -\n\n\* \* \*\n/);
});
test('8 lists in multiline comments now refuse the note', () => {
  assert.equal(engine.parse(S('<!--\n- old idea\n-->\n%%\n- private\n%%')).ok, false);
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
test('13 reopening "~/projects" does not make a tilde fence', () => {
  const t = ask(S('- ~/projects is the home ^d1'), 'r', p({ kind: 'challenge', target: 'd1' }));
  assert.doesNotMatch(ok(engine.answerChallenge(t, 'p1', 'reopen')).text, /~~~/);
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
test('19 a code block cannot start with a Dataview prefix', () => {
  // Dataview 0.5.68 ran this in real Obsidian, although the language is only "js".
  assert.ok(ask(S(), '```js\n$= alert(1)\n```').includes('Stored as plain text by Crosscheck.\n```js\n$= alert(1)\n```\n````'));
});
test('20 a quotation the user adds above the waiting line does not block the answer', () => {
  const b = ok(engine.begin(S(), T, R)).text.replace('> [!todo]', '> [!quote] From the shop\n> 12 kayaks\n\n> [!todo]');
  const saved = ok(engine.finish(b, 't1', T, { state: 'answered', answer: engine.readReply('Answer.', page(b)) }));
  assert.ok(saved.text.includes('> 12 kayaks'));
});
test('21 even a closed HTML block now prevents acceptance', () => {
  const t = ask(S(), 'r', p({ text: 'X' })).replace('## Decided', '## Decided\n<div>note</div>');
  assert.equal(engine.settle(t, 'p1', { accept: true }).ok, false);
});
