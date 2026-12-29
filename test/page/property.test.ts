import assert from 'node:assert/strict';
import test from 'node:test';
import { engine } from '../../src/page/engine';
import type { Edit, RawProposal } from '../../src/page/contract';
import type { Page } from '../../src/page/model';

// Reproduce one case: PAGE_SEED=<seed> PAGE_CASES=1 npx tsx --test test/page/property.test.ts
const cases = Number(process.env.PAGE_CASES ?? 3200);
const first = Number(process.env.PAGE_SEED ?? 29012);
function random(seed: number) {
  return (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
}

const turn = { at: '2026-12-29 09:14', by: 'Codex', question: 'What about deposits?' };
const run = { device: 'dock', until: '2026-12-29T10:14:00Z' };
const review: RawProposal = { kind: 'challenge', target: 'd1', text: 'No deposits', restsOn: [], source: null };
const pasted = { at: turn.at, from: 'Rental shop', chat: 'Twelve kayaks.' };

function page(text: string) {
  const parsed = engine.parse(text);
  if (!parsed.ok) assert.fail(parsed.why);
  return parsed.page;
}

function ok<T>(edit: Edit<T>) {
  if (!edit.ok) assert.fail(edit.why);
  return edit;
}

// Every preexisting line, including its whitespace, must remain in order.
// The caller supplies only the replacements allowed by this particular edit.
function unchanged(before: string, after: string, newline: string) {
  assert.equal(after.endsWith(newline), before.endsWith(newline));
  assert.equal(after.startsWith('\ufeff'), before.startsWith('\ufeff'));
  assert.doesNotMatch(after.split(newline).join(''), /[\r\n]/);
  const lines = after.split(newline);
  let i = 0;
  for (const line of before.split(newline)) {
    const found = lines.indexOf(line, i);
    if (found === -1) assert.fail('Changed or missing line: ' + JSON.stringify(line));
    i = found + 1;
  }
}

function shape(p: Page) {
  return [p.decisions.length, p.questions.length, p.next.length, p.turns.length,
    p.turns.reduce((sum, t) => sum + t.proposals.length, 0)];
}

function editSequence(seed: number) {
  const pick = random(seed);
  const nl = ['\r\n', '\n', '\r'][pick(3)]!;
  const space = ['  ', '\t', '\t ', ' '][pick(4)]!;
  const bullet = ['-', '+', '*', '1.'][pick(4)]! + space;
  const manual = bullet + 'Allow walk-ins' + space;
  const label = ['Calendar', 'Calendar and cards', 'Kayak rental plan', 'Bookings: [[Booking questions]]'][pick(4)]!;
  const decision = bullet + label + space + '^d1' + space;
  const sections = [
    ['## Decided', decision, space + '- note: in April' + space, manual],
    ['## Goal', 'Compare plans', '````md', '## Thread', '- Not an item ^q8', '```', '````'],
    ['## Other', 'See [[#^d6]], [[#^p9]], [[#^t5]]', '~~~', '## Next', '~~~'],
    ['## Next', bullet + '[ ] Ask the shop ^n1', space + '- rests on [[#^d1]]'],
    ['## Thread', '> Old calendar' + space],
  ];
  if (pick(2)) sections.push(['## Open', '']);
  for (let i = sections.length - 1; i > 0; --i) {
    const j = pick(i + 1);
    [sections[i], sections[j]] = [sections[j]!, sections[i]!];
  }
  let text = (pick(2) ? '\ufeff' : '') + ['---', 'crosscheck: 1', 'boats: 12', '---', '# Bookings',
    ...sections.flatMap(section => ['', ...section])].join(nl).replace(/[\r\n]+$/, '') + (pick(2) ? nl : '');
  // Only insert outside code regions and properties so this part always has well-defined semantics.
  const hand = () => {
    const anchor = ['## Goal', '## Decided', '## Other', '## Next' + nl + bullet, '## Thread' + nl + '>'][pick(5)]!;
    text = text.replace(anchor, space + '- Rental note ' + pick(10000) + space + nl + anchor);
  };
  const change = <T>(edit: Edit<T>, expected: string = text) => {
    const saved = ok(edit);
    unchanged(expected, saved.text, nl);
    text = saved.text;
    return page(text);
  };
  hand();
  const before = page(text);
  assert.deepEqual(shape(before), [2, 0, 1, 0, 0]);
  const waiting = change(engine.begin(text, turn, run), text.replace(manual, manual + ' ^d7'));
  assert.deepEqual(shape(waiting), [2, 0, 1, 1, 0]);
  assert.equal(waiting.decisions[1]!.id, 'd7');
  assert.equal(waiting.turns[0]!.id, 't6');
  assert.deepEqual(waiting.turns[0]!.run, run);
  hand();
  const kind = pick(2) ? 'open' : 'next';
  const answer = engine.readReply(JSON.stringify({ reply: 'Check the plan.', proposals: [review,
    { kind, target: 'Open', text: 'Check the plans', source: null, restsOn: ['d1', 'q8'] }] }), waiting);
  const marker = '> [!todo] Waiting for Codex' + nl + '> Run dock, gives up at ' + run.until;
  const finished = change(engine.finish(text, 't6', turn, { state: 'answered', answer }),
    text.replace(marker, '> [!quote] Codex answered' + nl + '> Check the plan.'));
  assert.deepEqual(shape(finished), [2, 0, 1, 1, 2]);
  assert.equal(finished.decisions[0]!.state, 'challenged');
  assert.equal(finished.turns[0]!.proposals[1]!.id, 'p11');
  assert.deepEqual(finished.turns[0]!.proposals[1]!.restsOn, ['d1']);
  hand();
  const accept = pick(4) !== 0;
  const settled = change(engine.settle(text, 'p11', accept ? { accept, text: 'Check prices' } : { accept }),
    text.replace('**Proposed**', accept ? '**Accepted**' : '**Rejected**'));
  const questions = Number(accept && kind === 'open'), tasks = 1 + Number(accept && kind === 'next');
  assert.deepEqual(shape(settled), [2, questions, tasks, 1, 2]);
  if (accept) assert.equal((kind === 'open' ? settled.questions : settled.next).at(-1)!.text, 'Check prices');
  assert.equal(engine.settle(text, 'p11', { accept: true }).ok, false);
  hand();
  const reopen = pick(3) !== 0;
  const reviewed = change(engine.answerChallenge(text, 'p10', reopen ? 'reopen' : 'keep'),
    text.replace('challenged in', reopen ? 'reopened after' : 'kept after')
      .replace('**Challenge**', reopen ? '**Reopened**' : '**Kept**')
      .replace(decision, reopen ? decision.replace(label, '~~' + label + '~~') : decision));
  assert.deepEqual(shape(reviewed), [2, questions + Number(reopen), tasks, 1, 2]);
  assert.equal(reviewed.decisions[0]!.state, reopen ? 'reopened' : 'standing');
  assert.equal(reviewed.decisions[0]!.text, label);
  assert.equal(reviewed.next[0]!.checkAgain.length, Number(reopen));
  assert.equal(engine.answerChallenge(text, 'p10', 'keep').ok, false);
  if (reopen) {
    hand();
    const prefix = text.indexOf('^n1' + nl);
    const removed = nl + '  - check again: [[#^d1]] was reopened';
    const checked = change(engine.stillHolds(text, 'n1'), text.slice(0, prefix) + text.slice(prefix).replace(removed, ''));
    assert.deepEqual(checked.next[0]!.checkAgain, []);
    assert.deepEqual(shape(checked), shape(reviewed));
  }
  hand();
  const chat = change(engine.paste(text, pasted));
  assert.deepEqual(shape(chat), [2, questions + Number(reopen), tasks, 2, 2]);
  assert.equal(chat.turns[1]!.reply, pasted.chat);

  const bad = [text + nl + '## Thread', text + nl + '## Next', text + nl + '- Another ^n1',
    text + nl + '~~~~js' + nl + '~~~', text.replaceAll('## Thread', '## Notes')][pick(5)]!;
  const parsed = engine.parse(bad);
  assert.ok(!parsed.ok && parsed.reason === 'unreadable');
  for (const saved of [ok(engine.begin(bad, turn, run)), ok(engine.finish(bad, 't6', turn, { state: 'answered', answer })),
    ok(engine.paste(bad, pasted))]) {
    assert.equal(saved.how, 'appended');
    assert.ok(saved.text.startsWith(bad + nl));
  }
  assert.ok(!engine.settle(bad, 'p10', { accept: false }).ok);
  assert.ok(!engine.stillHolds(bad, 'n1').ok);
  assert.ok(!engine.answerChallenge(bad, 'p10', 'keep').ok);
}

const hostile = [
  '## Decided', '## Thread', '- Book ^d12', '### 2026-12-29 09:14 Codex ^t8', '> [!todo] Waiting for Codex',
  '- **Proposed** decide: Pay ^p2', '---', 'crosscheck: 1', '[!question] You asked', '%% hide %%',
  '`$= calendar` and `= calendar`', '<% calendar %>', '<img src="https://example.com/image.png">',
  '![[Booking questions]]', '![Calendar](https://example.com/image.png)', '\u202e## Open', '\u2067^d1',
  '```dataviewjs', '`````dataview', '~~~~dataviewjs', '~~~', '```', '`````', ' ` ` ', '```js',
  '```npm test``` fails at the shop', '~~~ custom calendar setup', '```js\nplan\n```\u00a0\n```',
  '```\ufeff', '```\f', '~~~~\u2003', '```\t', '\t```', '`\n$= calendar`', '`\n  = bookings`',
  '- [x] Closed ^q99', '> ## Open', '    ```dataviewjs', '~~Book~~', '[[#^d45]]', '  - from [[#^t9]]',
  '$$', '[season:: spring]', '#calendar', '> [!question] You asked', '- ## Thread', '```js\n$= calendar\n```',
];

function hostileCase(seed: number) {
  const pick = random(seed);
  const input = Array.from({ length: 12 }, () => hostile[pick(hostile.length)]!)
    .join(['\n', '\r', '\r\n', '\u2028', '\u2029', '\u0085'][pick(6)]!);
  const note = engine.create({ title: input, goal: input, date: '2026-12-29' });
  assert.deepEqual(shape(page(note)), [0, 0, 0, 0, 0]);
  const request = { ...turn, question: input };
  const waiting = ok(engine.begin(note, request, run));
  const answer = engine.readReply(JSON.stringify({ reply: input, proposals: [
    { ...review, kind: 'decide', text: input, source: input },
  ] }), page(waiting.text));
  const saved = ok(engine.finish(waiting.text, waiting.value, request, { state: 'answered', answer }));
  assert.deepEqual(shape(page(saved.text)), [0, 0, 0, 1, 1]);
  const settled = ok(engine.settle(saved.text, saved.value.proposals[0]!, { accept: true }));
  const chat = ok(engine.paste(settled.text, { ...pasted, from: input, chat: input }));
  const p = page(chat.text);
  assert.deepEqual(shape(p), [1, 0, 0, 2, 1]);
  assert.equal(p.decisions[0]!.state, 'standing');
  assert.equal(p.turns[0]!.state, 'answered');
  assert.equal(p.turns[1]!.state, 'pasted');
  assert.doesNotMatch(chat.text, /<%|[\u2028\u2029\u202e\u2067\r\u0085]/);
  for (const word of ['fails', 'custom', 'setup']) {
    if (!input.includes(word)) continue;
    for (const saved of [p.title, p.goal, p.turns[0]!.question, p.turns[0]!.reply, p.turns[1]!.reply]) {
      assert.ok(saved.includes(word), 'Lost word: ' + word);
    }
  }
}

function fenceCase(seed: number) {
  const pick = random(seed);
  const marker = (pick(2) ? '`' : '~').repeat(3 + pick(5));
  const space = ['\u00a0', '\ufeff', '\f', '\t', '\u2003', '\u200b', '  ', ''][pick(8)]!;
  const nl = ['\r\n', '\n', '\r', '\u2028'][pick(4)]!;
  const lang = ['', 'js', 'python', 'dataviewjs'][pick(4)]!;
  const raw = [marker + lang, 'Kayaks', marker + space, marker, '![shop](https://example.com/calendar.png)',
    '<img src="https://example.com/boats.png">', 'Use `', space + '$= calendar` and `', ' = boats`'].join(nl);
  const note = engine.create({ title: 'Kayaks', goal: raw, date: '2026-12-29' });
  const saved = ok(engine.paste(note, { ...pasted, chat: raw }));
  const p = page(saved.text);
  assert.ok(p.goal.includes('Kayaks'));
  assert.equal(p.goal, p.turns[0]!.reply);
  if (/^[ \t]*$/.test(space)) {
    // A real closer makes the next marker a fresh block. Media and split
    // inline syntax are then literal code; they must stay inside the fences.
    const literal = raw.split(nl).slice(4).join('\n');
    assert.ok(p.goal.endsWith('\n' + marker + '\n' + literal + '\n' + marker));
  } else {
    // A false closer makes the next marker the real closer. The rest is prose.
    assert.doesNotMatch(saved.text, /!\[|<img|`\n(?:> )?\s*\$?=/);
  }
}

function shuffledEdits(seed: number) {
  const pick = random(seed);
  let text = engine.create({ title: 'Bookings', goal: 'Before spring', date: '2026-12-29' })
    .replace('## Decided', '## Decided\n- Calendar ^d1')
    .replace('## Next', '## Next\n- [ ] Compare plans ^n1\n  - rests on [[#^d1]]');
  const notes: string[] = [];
  for (let i = 0; i < 16; ++i) {
    // Interrupt any block, even between two lines of a waiting callout.
    const rows = text.split('\n');
    const note = ['\t- ', '  ', '> ', ''][pick(4)]! + 'Shop note ' + i + ': ' + pick(1000000) + '\t ';
    rows.splice(4 + pick(rows.length - 4), 0, note);
    notes.push(note);
    text = rows.join('\n');
    const p = page(text);
    const pending = p.turns.flatMap(t => t.proposals).filter(item => item.state === 'pending');
    const item = pending[pick(pending.length)];
    const waiting = p.turns.filter(t => t.state === 'waiting');
    const id = waiting[pick(waiting.length)]?.id ?? 't99';
    const answer = engine.readReply(JSON.stringify({ reply: 'Choose a plan.', proposals: [
      review, { ...review, kind: 'open', text: 'Take cards?' },
    ] }), p);
    const actions = [
      () => engine.begin(text, turn, run),
      () => engine.finish(text, id, turn, { state: 'answered', answer }),
      () => engine.finish(text, id, turn, { state: 'stopped', message: 'Stopped.', partial: 'Plans' }),
      () => engine.paste(text, pasted),
      () => engine.settle(text, item?.id ?? 'p1', { accept: !!pick(2) }),
      () => engine.answerChallenge(text, item?.id ?? 'p1', pick(2) ? 'keep' : 'reopen'),
      () => engine.stillHolds(text, 'n1'),
    ];
    const saved = actions[pick(actions.length)]!();
    if (saved.ok) text = saved.text;
    page(text);
    const after = new Set(text.split('\n'));
    for (const line of notes) assert.ok(after.has(line), 'Lost a hand edit: ' + line);
  }
}

test(cases + ' seeded pages with hand edits, unreadable pages and hostile input', () => {
  for (let seed = first; seed < first + cases; ++seed) {
    try {
      editSequence(seed);
      hostileCase(seed);
      fenceCase(seed);
      if (seed % 10 === 0) shuffledEdits(seed);
    } catch (cause) {
      console.error('Page test failed at seed ' + seed);
      throw cause;
    }
  }
});

test('ordinary fenced code stays correct, while prose and unknown languages are made inert', () => {
  const code = '````python\nif boats < 12:\n    print("![Calendar](plan.png)")\n```\n````';
  const raw = ['A'.repeat(200000) + ' ^d12', code, '![Calendar](plan.png)', '![[Booking questions]]',
    '`$= calendar`', '`= calendar`', '%% hidden %%', '<img>', '<% calendar %>', '~~~~dataviewjs', 'calendar'].join('\r');
  const saved = ok(engine.paste(engine.create({ title: 'Bookings', goal: '', date: '2026-12-29' }), { ...pasted, chat: raw }));
  const reply = page(saved.text).turns[0]!.reply;
  assert.ok(reply.includes(code));
  assert.ok(reply.endsWith('Code: dataviewjs\n~~~~text\ncalendar\n~~~~'));
  assert.ok(reply.includes(' \\^d12'));
  assert.ok(reply.includes('[Calendar](plan.png)\n[[Booking questions]]'));
  assert.doesNotMatch(reply.replace(code, ''), /!\[|<|%%|`\$?=|(?:~{3,}|`{3,})dataviewjs/);
});
