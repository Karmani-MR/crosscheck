import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { memory } from './memory';
const engine = memory();
import type { Edit, RawProposal } from '../../src/page/contract';
import { partText } from '../../src/page/reply';

const fresh = engine.create({
  title: 'Pick a booking system', goal: 'Choose one before April.', date: '2026-12-29', sample: true,
});
const turn = { by: 'Codex', model: 'gpt-6.2-sol', at: '2026-12-29 09:14', question: 'Compare the options.' };
const run = { device: 'dock', until: '2026-12-29T10:14:00Z' };
const calendar: RawProposal = { kind: 'decide', text: 'Use a hosted calendar', target: 'Decided', source: null, restsOn: [] };
const deposits: RawProposal = { ...calendar, kind: 'open', text: 'Does it take deposits?', target: 'Open' };
const challenge: RawProposal = { kind: 'challenge', target: 'd1', text: 'The free plan has no deposits',
  source: 'https://example.com/plans', restsOn: [] };
const close: RawProposal = { ...calendar, kind: 'close', target: 'q1', text: 'Only on the paid plan' };

function page(text: string) {
  const parsed = engine.parse(text);
  if (!parsed.ok) assert.fail(parsed.why);
  return parsed.page;
}

function ok<T>(edit: Edit<T>) {
  if (!edit.ok) assert.fail(edit.why);
  return edit;
}

function answer(text: string, ...proposals: RawProposal[]) {
  const begun = ok(engine.begin(text, turn, run));
  const raw = JSON.stringify({ reply: 'A hosted calendar is quickest.', proposals });
  const answer = engine.readReply(raw, page(begun.text));
  return ok(engine.finish(begun.text, begun.value, turn, { state: 'answered', answer })).text;
}

test('the documented example still parses as written', () => {
  const doc = readFileSync('docs/PAGE_FORMAT.md', 'utf8');
  const example = doc.split('~~~~markdown\n')[1]!.split('\n~~~~')[0]!;
  const p = page(example);
  assert.ok(p.turns[0]!.missing);
  assert.equal(p.decisions[1]!.reopenedAs, 'q2');
  assert.equal(p.questions[0]!.answer, 'only on the paid plan');
  assert.deepEqual(p.next[0]!.checkAgain, ['d2']);
  assert.deepEqual(p.turns[0]!.proposals, []);
  const vault = memory();
  const bodies = doc.split('```json\n').slice(1).map(block => block.split('\n```')[0]!);
  p.turns.forEach((t, i) => vault.files.set(t.file!, bodies[i]!));
  const parsed = vault.parse(example);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.page.turns[0]!.proposals[0]!.restsOn, ['d1']);
  assert.equal(parsed.page.turns[1]!.proposals[0]!.became, 'q2');
});

test('fenced code comes back byte for byte in questions and answers, even with no label', () => {
  const body = [
    'Map<Object, List<Source>> m;', '<img src="logo.png">', '<script src="a.js"></script>',
    'UPDATE `plans` SET `price` = 5', 'WHERE `id`', '\t= 1', 'let g = vec![[0; 3]; 3];',
    '#include <stdio.h>', 'printf("100%%");', 'std::vector<int> v;', '![plan](https://example.com/p.png)',
    '# Kayaks', '## Thread', 'plan ^d1', '    return boats * 2;  ', '', '`$= calendar`', '$= later',
  ].join('\n');
  for (const lang of ['', 'java', 'sql', 'html', 'js', 'rust', 'c++', 'dockerfile', 'markdown', 'python',
    'shell', 'json', 'yaml', 'tsx', 'text', 'go', 'ruby', 'calendar-lang', 'dataviewjs', 'python title="p.py"']) {
    const block = '```' + lang + '\n' + body + '\n```';
    const request = { ...turn, question: block };
    const waiting = ok(engine.begin(fresh, request, run));
    const reply = engine.readReply(JSON.stringify({ reply: block, proposals: [] }), page(waiting.text));
    const result = ok(engine.finish(waiting.text, waiting.value, request, { state: 'answered', answer: reply }));
    const t = page(result.text).turns[0]!;
    for (const text of [t.question, t.reply]) {
      assert.equal(text, block, lang);
    }
  }
});

test('inline code, list and indented examples retain all punctuation and indentation', () => {
  for (const text of [
    'Run this: `npm test`', 'Use `a` and `b`.', '1. Open `main.ts`: it holds the entry point.',
    'Use `List<T>` and `vec![1]`', '- ```python\n def boats():\n   return 12\n  ```',
    '- Run:\n\n      make 100%% vec![1] <a>\n- Next', '1. ```text\n   Calendar ^t1\n   ```\n2. Reserve',
  ]) {
    const waiting = ok(engine.begin(fresh, { ...turn, question: text }, run));
    assert.equal(page(waiting.text).turns[0]!.question, text);
  }
});

test('an item after a hand-written paragraph starts a new paragraph', () => {
  const plan = fresh.replace('## Decided', '## Decided\nCalendar options');
  const accepted = ok(engine.settle(answer(plan, calendar), 'p1', { accept: true }));
  assert.match(accepted.text, /Calendar options\n\n- Use a hosted calendar/);
});

test('reopening a decision with a blank first line keeps the bullet intact', () => {
  const plan = fresh.replace('## Decided', '## Decided\n- \n  Use a calendar');
  const reviewed = answer(plan, challenge);
  const reopened = ok(engine.answerChallenge(reviewed, 'p1', 'reopen'));
  assert.ok(reopened.text.includes('- \n  ~~Use a calendar~~ ^d1'));
  assert.equal(page(reopened.text).decisions[0]!.state, 'reopened');
});

test('reopening replaces the last period with a question mark only in the new question', () => {
  const wording = 'Check for closures.';
  const manual = fresh.replace('## Decided', '## Decided\n- ' + wording + ' ^d1');
  const accepted = ok(engine.settle(answer(fresh, { ...calendar, text: wording }), 'p1', { accept: true })).text;
  for (const plan of [manual, accepted]) {
    const reviewed = answer(plan, challenge);
    const id = page(reviewed).turns.at(-1)!.proposals[0]!.id;
    const reopened = page(ok(engine.answerChallenge(reviewed, id, 'reopen')).text);
    assert.equal(reopened.decisions[0]!.text, page(plan).decisions[0]!.text);
    assert.equal(reopened.questions[0]!.text, 'Check for closures?');
  }
});

test('choose a booking system, edit one suggestion, then have another provider challenge it', () => {
  assert.ok(page(fresh).sample);
  const first = answer(fresh, calendar, deposits);
  assert.deepEqual(page(first).turns[0], {
    ...turn, file: page(first).turns[0]!.file, id: 't1', state: 'answered', reply: 'A hosted calendar is quickest.',
    proposals: [
      { kind: 'decide', target: null, text: calendar.text, restsOn: [], id: 'p1', state: 'pending' },
      { kind: 'open', target: null, text: deposits.text, restsOn: [], id: 'p2', state: 'pending' },
    ],
  });
  const decided = ok(engine.settle(first, 'p1', { accept: true })).text;
  assert.equal(engine.settle(decided, 'p1', { accept: true }).ok, false);
  const asked = ok(engine.settle(decided, 'p2', { accept: true, text: 'Can it take a deposit?' })).text;
  assert.equal(page(asked).questions[0]!.text, 'Can it take a deposit?');
  assert.equal(page(asked).turns[0]!.proposals[1]!.text, deposits.text);
  const review = { by: 'Perplexity', question: 'Check this.', at: '2026-12-29 09:20' };
  const waiting = ok(engine.begin(asked, review, run));
  assert.deepEqual(page(waiting.text).turns[1]!.run, run);
  const raw = 'There is a problem.\n\n```crosscheck\n' + JSON.stringify({ proposals: [close, challenge] }) + '\n```';
  const answer2 = engine.readReply(raw, page(waiting.text));
  assert.equal(answer2.reply, 'There is a problem.');
  const reviewed = ok(engine.finish(waiting.text, waiting.value, review, { state: 'answered', answer: answer2 }));
  assert.deepEqual(reviewed.value, { turn: 't2', proposals: ['p3', 'p4'] });
  const decision = page(reviewed.text).decisions[0]!;
  assert.equal(decision.state, 'challenged');
  assert.deepEqual(decision.challenges, [
    { proposal: 'p3', turn: 't2', by: review.by, text: challenge.text, source: challenge.source! },
  ]);
  assert.ok(!engine.settle(reviewed.text, 'p3', { accept: false }).ok);
  const kept = ok(engine.answerChallenge(reviewed.text, 'p3', 'keep')).text;
  assert.equal(page(kept).decisions[0]!.state, 'standing');
  assert.ok(kept.includes('Challenge, kept · [[#^d1]] ^p3'));
  const closed = ok(engine.settle(kept, 'p4', { accept: true })).text;
  assert.equal(page(closed).questions[0]!.answer, close.text);
  assert.equal(page(closed).turns[1]!.proposals[1]!.became, 'q1');
  assert.equal(engine.answerChallenge(closed, 'p3', 'reopen').ok, false);
});

test('a dependency cycle flags each affected item once, not the original decision', () => {
  const plan = fresh.replace('## Decided', '## Decided\n- Use a calendar ^d1\n  - rests on [[#^n1]]\n- Take cards ^d2\n  - rests on [[#^d1]], [[#^n1]]')
    .replace('## Next', '## Next\n- [x] Check plans ^n1\n  - rests on [[#^q1]]\n- [ ] Inspect boats ^n2')
    .replace('## Open', '## Open\n- Which cards? ^q1\n  - rests on [[#^d2]]');
  const disputed = answer(plan, challenge);
  assert.deepEqual(engine.restingOn(page(disputed), 'd1'), ['d2', 'q1', 'n1']);
  const reopened = ok(engine.answerChallenge(disputed, 'p1', 'reopen'));
  assert.deepEqual(reopened.value.flagged, ['d2', 'q1', 'n1']);
  const p = page(reopened.text);
  assert.equal(p.decisions[0]!.reopenedAs, 'q2');
  assert.equal(p.questions[1]!.text, 'Use a calendar?');
  assert.equal(p.next[0]!.done, true);
  assert.deepEqual(p.next[1]!.checkAgain, []);
  const confirmed = ok(engine.stillHolds(reopened.text, 'n1')).text;
  assert.deepEqual(page(confirmed).next[0]!.checkAgain, []);
  assert.deepEqual(page(confirmed).questions[0]!.checkAgain, ['d1']);
  assert.ok(!engine.stillHolds(confirmed, 'n1').ok);
});

test('changes made while waiting take precedence; the answer survives a deleted turn', () => {
  const plan = fresh.replace('## Open', '## Open\n- Deposit? ^q1').replace('## Decided', '## Decided\n- Calendar ^d1');
  const waiting = ok(engine.begin(plan, turn, run));
  const result = { state: 'answered' as const,
    answer: engine.readReply(JSON.stringify({ reply: 'Use the paid plan.', proposals: [challenge, close] }), page(plan)) };
  const changed = waiting.text.replace('Deposit?', '[x] Deposit?').replace('- Calendar ^d1', '> My own comment');
  const finished = ok(engine.finish(changed, waiting.value, turn, result));
  assert.ok(finished.text.includes('> My own comment'));
  assert.ok(!finished.text.includes(challenge.text));
  assert.match(page(finished.text).turns[0]!.reply, /\*\*Comment\*\* Challenge to d1: /);
  assert.ok(page(finished.text).turns[0]!.reply.includes(challenge.text));
  // The question was closed meanwhile, so the answer to it is kept as text.
  assert.ok(page(finished.text).turns[0]!.reply.includes('Answer to q1: ' + close.text));
  assert.equal(page(finished.text).turns[0]!.question, turn.question);
  assert.deepEqual(finished.value.proposals, []);
  assert.ok(!engine.finish(finished.text, waiting.value, turn, result).ok);
  assert.ok(!engine.finish(plan, waiting.value, turn, result).ok);
  const restored = engine.rescue({ title: 'Saved separately', goal: 'Lost booking note', date: '2026-12-29' }, turn, result);
  engine.files.set(restored.record.name, restored.record.body);
  assert.ok(page(restored.text).turns[0]!.reply.includes('Use the paid plan.'));
});

test('unrecognized notes cannot be changed, even by appending', () => {
  for (const text of ['crosscheck: 2', '---\ntitle: Kayaks\n---\ncrosscheck: 2', fresh.replace(': 2', ': 10'),
    fresh.replace('crosscheck: 2', 'other:\n  crosscheck: 2'), fresh.replace(': 2', ': 1\ncrosscheck: 2')]) {
    const parsed = engine.parse(text);
    assert.ok(!parsed.ok && parsed.reason === 'not-ours');
    assert.ok(!engine.begin(text, turn, run).ok);
    assert.ok(!engine.finish(text, 't1', turn, { state: 'failed', message: '', partial: '' }).ok);
    assert.ok(!engine.paste(text, { at: turn.at, chat: 'Deposits', from: 'Shop' }).ok);
    assert.ok(!engine.settle(text, 'p1', { accept: true }).ok);
    assert.ok(!engine.answerChallenge(text, 'p1', 'keep').ok);
    assert.ok(!engine.stillHolds(text, 'd1').ok);
  }
});

test('a changed provider in the index makes the turn damaged and unfinishable', () => {
  const waiting = ok(engine.begin(fresh, turn, run));
  const text = waiting.text.replace('Codex', 'Perplexity');
  assert.ok(page(text).turns[0]!.damaged);
  assert.ok(!engine.finish(text, 't1', turn, { state: 'interrupted', message: 'Stopped.', partial: '' }).ok);
});

test('moving an item preserves the old link and never adds a second anchor', () => {
  const text = fresh.replace('## Next', '## Next\n- Compare plans ^q3');
  const saved = ok(engine.begin(text, turn, run));
  assert.equal(page(saved.text).next[0]!.id, null);
  assert.ok(saved.text.includes('- Compare plans ^q3\n'));
});

test('a continued list paragraph keeps its anchor and all new details below its text', () => {
  const item = '- Use a hosted calendar\n  because it is quick';
  const text = fresh.replace('## Decided', '## Decided\n' + item);
  const challenged = answer(text, challenge);
  assert.ok(challenged.includes(item + ' ^d1\n'));
  assert.equal(page(challenged).decisions[0]!.text, 'Use a hosted calendar because it is quick');
  const reopened = ok(engine.answerChallenge(challenged, 'p1', 'reopen'));
  assert.ok(reopened.text.includes('- ~~Use a hosted calendar\n  because it is quick~~ ^d1\n  - reopened as'));
  assert.equal(page(reopened.text).questions[0]!.text, 'Use a hosted calendar because it is quick?');
});

test('same minute and provider but a different run mark never replaces the wrong question', () => {
  const current = { ...turn, question: 'What about deposits?' };
  const result = { state: 'answered' as const, answer: engine.readReply('Use a calendar.', page(fresh)) };
  for (const mark of [{ ...run, device: 'shop' }, { ...run, until: '2026-12-29T10:14:05Z' }]) {
    const other = ok(engine.begin(fresh, current, mark));
    assert.ok(!engine.finish(other.text, 't1', turn, result, run).ok);
    assert.ok(!engine.finish(other.text, 't1', current, result, run).ok);
  }
});

test('hand-written display math remains readable and empty decisions cannot become fences', () => {
  const math = fresh.replace('## Decided', () => '## Decided\n$$\n- This is not a decision\n$$');
  assert.equal(engine.parse(math).ok, true);
  const empty = answer(fresh.replace('## Decided', '## Decided\n- ^d1'), challenge);
  assert.ok(!engine.answerChallenge(empty, 'p1', 'reopen').ok);
});

test('record text cannot allocate a six-digit decision ID', () => {
  const waiting = ok(engine.begin(fresh, turn, run));
  const reply = JSON.stringify({ reply: 'Example ^d999999', proposals: [calendar] });
  const saved = ok(engine.finish(waiting.text, waiting.value, turn, {
    state: 'answered', answer: engine.readReply(reply, page(waiting.text)),
  }));
  assert.equal(ok(engine.settle(saved.text, 'p1', { accept: true })).value, 'd1');
});

test('very long numbers cannot dominate allocation or cause a duplicate', () => {
  const text = fresh.replace('## Decided', '## Decided\n- Calendar ^d999999999\n- Cards ^d1000000000');
  const proposals = answer(text, calendar);
  assert.equal(ok(engine.settle(proposals, 'p1', { accept: true })).value, 'd1000000001');
});

test('readReply is strict about the envelope and shape, then prioritizes real challenges', () => {
  const p = page(fresh.replace('## Decided', '## Decided\n- Calendar ^d1\n- ~~Cards only~~ ^d2'));
  for (const bad of [null, { reply: 1, proposals: [] }, { reply: 'Plans', proposals: [], extra: 1 },
    ...[null, [], { ...calendar, restsOn: [1] }, { ...calendar, source: 12 }, { ...calendar, kind: 'book' },
      { ...calendar, target: {} }, { ...calendar, extra: true }].map(item => ({ reply: 'Plans', proposals: [item] }))]) {
    const raw = JSON.stringify(bad);
    assert.deepEqual(engine.readReply(raw, p), { reply: raw, format: 'none', proposals: [], comments: [] });
  }
  const block = '```crosscheck\n' + JSON.stringify({ proposals: [calendar] }) + '\n```';
  for (const bad of [block + '\nMore', '````text\n' + block + '\n````', block.slice(0, -1), block.replace('crosscheck', 'json')]) {
    assert.equal(engine.readReply(bad, p).format, 'none');
  }
  const checked = engine.readReply(JSON.stringify({ reply: 'Plans', proposals: [
    { ...calendar, restsOn: ['q9', 'd1', 'd1'] }, deposits, close, challenge, { ...challenge, target: 'd2' },
  ] }), p);
  assert.deepEqual(checked.proposals.map(p => p.kind), ['challenge', 'decide']);
  assert.deepEqual(checked.proposals[1]!.restsOn, ['d1']);
  // Over the limit, not open, not standing: kept as text, in full.
  assert.deepEqual(checked.comments, [`Answer to q1: ${close.text}`, `Challenge to d2: ${challenge.text}`, `Question: ${deposits.text}`]
    .map((text, i) => { const { source } = [close, challenge, deposits][i]!; return source ? `${text} (source given by the model, not checked: ${source})` : text; }));
});

test('nothing in an answer is dropped, however many changes it proposes', () => {
  const words = Array.from({ length: 12 }, (_, i) => `Wording number ${i}.`);
  const kinds = ['decide', 'open', 'close', 'next', 'challenge'] as const;
  for (const target of [null, 'd1', 'd9', 'q1']) {
    const plan = fresh.replace('## Decided', '## Decided\n- Calendar ^d1').replace('## Open', '## Open\n- Deposit? ^q1');
    const waiting = ok(engine.begin(plan, turn, run));
    const raw = JSON.stringify({ reply: '', proposals: words.map((text, i) => ({ kind: kinds[i % 5], text, target, restsOn: [], source: `Source ${i}` })) });
    const saved = page(ok(engine.finish(waiting.text, waiting.value, turn, { state: 'answered', answer: engine.readReply(raw, page(plan)) })).text).turns[0]!;
    assert.equal(saved.proposals.length, 2);
    const shown = [saved.reply, ...saved.proposals.map(p => `${p.text} ${p.source}`)].join('\n');
    assert.deepEqual(words.filter((text, i) => shown.split(text).length !== 2 || !shown.includes(`Source ${i}`)), []);
  }
});

test('failure states and pasted chats are preserved and never parsed for proposals', () => {
  const waiting = ok(engine.begin(fresh, turn, run));
  for (const state of ['stopped', 'failed', 'interrupted'] as const) {
    const result = { state, message: 'See https://example.com/calendar', partial: 'Only half\n## Decided' };
    const finished = ok(engine.finish(waiting.text, waiting.value, turn, result));
    const t = page(finished.text).turns[0]!;
    assert.equal(t.state, state);
    assert.equal(t.message, result.message);
    assert.ok(t.reply.startsWith('Only half'));
    assert.equal(t.run, undefined);
  }
  const pasted = ok(engine.paste(fresh, { from: 'Shop', at: turn.at, chat: '## Next\n- **Proposed** decide: Calendar ^p1' }));
  const t = page(pasted.text).turns[0]!;
  assert.equal(t.question, '');
  assert.equal(t.state, 'pasted');
  assert.deepEqual(t.proposals, []);
});

test('Part of an answer is kept: a whole one as text, anything else as it came', () => {
  const raw = { reply: 'Not yet.', proposals: [{ kind: 'challenge', target: 'd1', text: 'No deposits', source: null, restsOn: [] }] };
  assert.equal(partText(JSON.stringify(raw)), 'Not yet.\n\nChallenge to d1: No deposits');
  assert.equal(partText(JSON.stringify({ reply: '', proposals: [] })), '');
  for (const half of ['{"reply": "Not y', '{"other": 1}', 'Half an answer']) assert.equal(partText(half), half);
});
