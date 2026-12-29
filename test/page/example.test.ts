import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { engine } from '../../src/page/engine';
import type { Edit, RawProposal } from '../../src/page/contract';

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
  const example = readFileSync('docs/PAGE_FORMAT.md', 'utf8').split('```markdown\n')[1]!.split('\n```')[0]!;
  const p = page(example);
  assert.equal(p.decisions[0]!.challenges[0]!.source, challenge.source);
  assert.equal(p.decisions[1]!.reopenedAs, 'q2');
  assert.equal(p.questions[0]!.answer, 'only on the paid plan');
  assert.deepEqual(p.next[0]!.checkAgain, ['d2']);
  assert.deepEqual(p.turns[0]!.proposals[1]!.restsOn, ['d1']);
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
      if (['calendar-lang', 'dataviewjs', 'python title="p.py"'].includes(lang)) {
        assert.equal(text, 'Code: ' + lang + '\n```text\n' + body + '\n```');
      } else assert.equal(text, block, lang);
    }
  }
});

test('simple inline comparisons and types survive; active prefixes and template tags do not', () => {
  const sql = 'Why does `List<T>` and `<div>` work, and WHERE `id` = 1?';
  assert.equal(engine.readReply(sql, page(fresh)).reply, sql);
  const code = '```sql\n \n  = 1\n= 2\n<% plan %>\n```';
  assert.equal(engine.readReply(code, page(fresh)).reply, '```sql\n \n  \\= 1\n= 2\n< % plan %>\n```');
});

test('a list block ends before the next step, and nested code keeps its relative indent', () => {
  const steps = '1. Install:\n\n    ```python\n    def boats():\n        return 12\n    ```\n2. Reserve';
  const answer = engine.readReply(steps, page(fresh));
  assert.equal(answer.reply, '1. Install:\n\n   ```python\n   def boats():\n       return 12\n   ```\n2. Reserve');
  const numbered = '1. ```text\n   Calendar ^t1\n   ```\n2. Reserve';
  const saved = ok(engine.begin(fresh, { ...turn, question: numbered }, run));
  assert.equal(page(saved.text).turns[0]!.question, numbered);
  const plan = fresh.replace('## Decided', () => '## Decided\n- $$\n\tx\n\t$$\n- $$\n  y\n  $$\n- Use the calendar');
  assert.equal(page(ok(engine.begin(plan, turn, run)).text).decisions.length, 1);
});

test('an item after a multiline HTML block starts a new paragraph', () => {
  const plan = fresh.replace('## Decided', '## Decided\n<div>\nCalendar options');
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

test('choose a booking system, edit one suggestion, then have another provider challenge it', () => {
  assert.ok(page(fresh).sample);
  const first = answer(fresh, calendar, deposits);
  assert.deepEqual(page(first).turns[0], {
    ...turn, id: 't1', state: 'answered', reply: 'A hosted calendar is quickest.',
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
    { proposal: 'p3', turn: 't2', by: review.by, text: challenge.text, source: challenge.source },
  ]);
  assert.ok(!engine.settle(reviewed.text, 'p3', { accept: false }).ok);
  const kept = ok(engine.answerChallenge(reviewed.text, 'p3', 'keep')).text;
  assert.equal(page(kept).decisions[0]!.state, 'standing');
  assert.ok(kept.includes('kept after [[#^p3|Perplexity]]'));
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
  const changed = waiting.text.replace('Deposit?', '[x] Deposit?').replace('- Calendar ^d1', '')
    .replace('Compare the options.', 'What about deposits?').replace('> Run', '> My own comment\n> Run');
  const finished = ok(engine.finish(changed, waiting.value, turn, result));
  assert.ok(finished.text.includes('> My own comment'));
  assert.ok(finished.text.includes('**Comment** ' + challenge.text));
  assert.ok(page(finished.text).turns[0]!.reply.includes('**Comment** ' + challenge.text));
  assert.equal(page(finished.text).turns[0]!.question, 'What about deposits?');
  assert.deepEqual(finished.value.proposals, []);
  assert.ok(!engine.finish(finished.text, waiting.value, turn, result).ok);
  const restored = ok(engine.finish(plan, waiting.value, turn, result));
  assert.equal(page(restored.text).turns[0]!.reply, 'Use the paid plan.');
  const stale = restored.text.replace('Deposit?', '[x] Deposit?');
  assert.ok(!engine.settle(stale, 'p2', { accept: true }).ok);
  assert.ok(!engine.answerChallenge(stale.replace('- Calendar ^d1', ''), 'p1', 'keep').ok);
});

test('unrecognized notes cannot be changed, even by appending', () => {
  for (const text of ['crosscheck: 1', '---\ntitle: Kayaks\n---\ncrosscheck: 1', fresh.replace(': 1', ': 10'),
    fresh.replace('crosscheck: 1', 'other:\n  crosscheck: 1'), fresh.replace(': 1', ': 1\ncrosscheck: 2')]) {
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

test('a reused ID cannot replace a different run, and a hand-written status line survives', () => {
  const next = { ...turn, by: 'Perplexity', at: '2026-12-29 09:22' };
  const waiting = ok(engine.begin(fresh, next, run));
  const result = { state: 'interrupted' as const, message: 'Stopped.', partial: '' };
  const saved = ok(engine.finish(waiting.text, 't1', turn, result));
  assert.deepEqual(page(saved.text).turns.map(t => t.state), ['waiting', 'interrupted']);
  const edited = saved.text.replace('Waiting for Perplexity', 'Waiting for Perplexity until the shop opens.');
  const finished = ok(engine.finish(edited, 't1', next, result));
  assert.ok(finished.text.includes('Waiting for Perplexity until the shop opens.'));
  assert.equal(page(finished.text).turns[0]!.state, 'interrupted');
  const duplicate = engine.parse(finished.text.replace('Compare the options.', 'Shop note ^t1'));
  assert.ok(!duplicate.ok && duplicate.reason === 'unreadable');
});

test('recovery always ends the parsed turn, even after hand edits to a provider heading', () => {
  const waiting = ok(engine.begin(fresh, { ...turn, model: undefined }, run));
  for (const by of ['Codex ', 'Codex <retry>', 'Codex (small (fast))', 'Codex  (renamed)', 'Codex \u202e']) {
    const text = waiting.text.replace('Codex ^t1', by + ' ^t1');
    const pending = page(text).turns[0]!;
    assert.equal(pending.state, 'waiting');
    const saved = ok(engine.finish(text, pending.id, pending, { state: 'interrupted', message: 'Stopped.', partial: '' }));
    assert.deepEqual(page(saved.text).turns.map(t => t.state), ['interrupted']);
    assert.equal(saved.value.turn, pending.id);
  }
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
  assert.ok(challenged.includes(item + ' ^d1\n  - challenged in '));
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
    const saved = ok(engine.finish(other.text, 't1', turn, result, run));
    assert.deepEqual(page(saved.text).turns.map(t => [t.id, t.state, t.question]),
      [['t1', 'waiting', current.question], ['t2', 'answered', turn.question]]);
    const edited = other.text.replace(/^> Run .+/m, '> Hand-written note');
    const done = ok(engine.finish(edited, 't1', current, result, run));
    assert.ok(done.text.includes('> Hand-written note'));
    assert.equal(done.value.turn, 't1');
  }
});

test('display maths are not items and empty decisions cannot become fences', () => {
  const math = fresh.replace('## Decided', () => '## Decided\n$$\n- This is not a decision\n$$');
  assert.equal(page(math).decisions.length, 0);
  const empty = answer(fresh.replace('## Decided', '## Decided\n- ^d1'), challenge);
  assert.ok(!engine.answerChallenge(empty, 'p1', 'reopen').ok);
});

test('escaped text cannot allocate a six-digit decision ID', () => {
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
  assert.deepEqual(checked.comments, [challenge.text]);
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
