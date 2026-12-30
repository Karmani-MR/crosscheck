import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MAX_QUESTION_BYTES, MAX_RECORD_BYTES } from '../../src/page/contract';
import type { AnswerFile, Records, TurnResult } from '../../src/page/contract';
import { engine } from '../../src/page/engine';
import { MAX_ANSWER } from '../../src/runtime/text';
import { memory } from './memory';

const examples: Record<'blocks' | 'adjacent' | 'fields', Record<string, string>> =
  JSON.parse(readFileSync('test/page/storage-cases.json', 'utf8'));
const note = engine.create({ title: 'Booking', goal: 'Check the rates', date: '2026-12-29' }).text
  .replace('## Decided', '## Decided\n- Calendar ^d1').replace('## Open', '## Open\n- Plans? ^q1');
const turn = { at: '2026-12-29 09:14', by: 'Codex', question: 'Secret question' };
const run = { device: 'dock', until: '2026-12-29T10:14:00Z' };
const chat = { from: 'Secret source', chat: 'Secret chat', at: turn.at };
const hash = (body: string) => createHash('sha256').update(body).digest('hex') + '.json';
function ok<T extends { ok: boolean }>(e: T) {
  assert.ok(e.ok, 'why' in e ? String(e.why) : undefined);
  return e as Extract<T, { ok: true }>;
}
function read(text: string, records?: Records) { return ok(engine.parse(text, records)).page; }
function files(...records: AnswerFile[]) { return new Map(records.map(r => [r.name, r.body])); }
const begun = ok(engine.begin(note, turn, run));
const key = begun.record!.name;
const request = files(begun.record!);
function finish(result: TurnResult) { return ok(engine.finish(begun.text, 't1', turn, result, run, request, key)); }
function answer(kind: string, target: string | null, source: string | null = null) {
  return engine.readReply(JSON.stringify({ reply: 'Secret reply', proposals: [
    { kind, text: 'Secret wording', target, source, restsOn: ['d1'] },
  ] }), read(note));
}

test('the longest answer that is taken fits next to the longest question, whatever is in it', () => {
  const asks = (length: number) => engine.begin(note, { ...turn, question: 'q'.repeat(length) }, run);
  const over = asks(MAX_QUESTION_BYTES);
  assert.match(over.ok ? '' : over.why, /question is too long/);
  const long = { ...turn, question: 'q'.repeat(MAX_QUESTION_BYTES - 300) }, asked = ok(asks(long.question.length));
  for (const sign of ['\u0001', '\u754c', '"', 'a\n']) {
    const reply = sign.repeat(MAX_ANSWER / sign.length);
    for (const result of [{ state: 'answered', answer: engine.readReply(reply, read(note)) }, { state: 'failed', message: 'Cut off.', partial: reply }] as const) {
      const e = ok(engine.finish(asked.text, 't1', long, result, run, files(asked.record!), asked.record!.name));
      assert.ok(Buffer.byteLength(e.record!.body) <= MAX_RECORD_BYTES);
      const kept = read(e.text, files(e.record!)).turns[0]!;
      assert.deepEqual([kept.state, kept.question.length], [result.state, long.question.length], JSON.stringify(sign));
    }
  }
});

test('every checked reply kind, with or without source, survives finish; comments and failures stay out of the note', () => {
  for (const kind of ['decide', 'open', 'next', 'close', 'challenge']) {
    const target = kind === 'challenge' ? 'd1' : kind === 'close' ? 'q1' : null;
    for (const source of [null, 'https://example.com/shop']) {
      const e = finish({ state: 'answered', answer: answer(kind, target, source) });
      const t = read(e.text, files(e.record!)).turns[0]!;
      assert.equal(t.question, turn.question);
      assert.equal(t.reply, 'Secret reply');
      assert.equal(t.proposals[0]!.kind, kind);
      assert.equal(t.proposals[0]!.source, source ?? undefined);
      assert.doesNotMatch(e.text, /Secret|example.com/);
    }
  }
  for (const result of [answer('challenge', 'd9'), engine.readReply('plain text', read(note)),
    engine.readReply(JSON.stringify({ reply: 'Secret', proposals: [] }), read(note))]) {
    const e = finish({ state: 'answered', answer: result });
    const t = read(e.text, files(e.record!)).turns[0]!;
    assert.deepEqual(t.proposals, []);
    assert.equal(t.reply, result.reply + (result.comments.length ? '\n\n**Comment** Challenge to d9: Secret wording' : ''));
    assert.doesNotMatch(e.text, /Secret|plain text/);
  }
  for (const state of ['failed', 'stopped', 'interrupted'] as const) for (const partial of ['', 'Secret part']) {
    const e = finish({ state, message: 'Secret reason', partial });
    const t = read(e.text, files(e.record!)).turns[0]!;
    assert.deepEqual([t.state, t.message, t.reply], [state, 'Secret reason', partial]);
    assert.doesNotMatch(e.text, /Secret/);
  }
});

test('apply requires the current snapshot and the correct record bytes and name', () => {
  const written = begun.record!;
  assert.doesNotMatch(written.body, /[\r\n]/);
  assert.equal(MAX_RECORD_BYTES, 4 * 1024 * 1024);
  assert.equal(hash(written.body), key);
  assert.match(key, /^[0-9a-f]{64}\.json$/);
  assert.deepEqual(engine.parse(begun.text).names, [key]);
  assert.equal(engine.apply(note, begun).ok, false);
  assert.equal(engine.apply(note, begun, { ...written, body: written.body + ' ' }).ok, false);
  assert.equal(engine.apply(note, begun, { ...written, name: 'elsewhere' }).ok, false);
  assert.equal(engine.apply(note + ' ', begun, written).ok, false);
  assert.equal(ok(engine.apply(note, begun, written)).text, begun.text);
  const saved = finish({ state: 'answered', answer: answer('decide', null) });
  const accept = ok(engine.settle(saved.text, 'p1', { accept: true }, files(saved.record!)));
  for (const changed of [saved.text.replace('^p1', '^p3'), saved.text.replace('^d1', '^d3')]) {
    assert.ok(!engine.apply(changed, accept).ok);
  }
});

test('a live run with its waiting name can finish through missing or corrupt storage, never through a swapped key', () => {
  const outcome = { state: 'stopped' as const, partial: '', message: 'Stopped' };
  const other = ok(engine.begin(note, { ...turn, question: 'Different' }, run));
  for (const records of [new Map(), new Map([[key, null]]), new Map([[key, 'bad']])]) {
    const pending = read(begun.text, records).turns[0]!;
    assert.deepEqual([pending.file, pending.state, pending.id], [key, 'waiting', 't1']);
    assert.ok(!engine.finish(begun.text, 't1', turn, outcome, run, records).ok);
    const e = ok(engine.finish(begun.text, 't1', turn, outcome, run, records, key));
    assert.equal(read(e.text, files(e.record!)).turns[0]!.question, turn.question);
    assert.ok(!engine.finish(other.text, 't1', turn, outcome, run, records, key).ok);
    assert.ok(!engine.finish(note, 't1', turn, outcome, run, records, key).ok);
  }
});

test('missing and damaged records withhold text and actions but retain an unread challenge', () => {
  const saved = finish({ state: 'answered', answer: answer('challenge', 'd1') });
  const pasted = ok(engine.paste(saved.text, chat));
  const { name, body } = saved.record!;
  for (const bytes of [undefined, null, body + '\n', '', begun.record!.body]) {
    const map = new Map<string, string | null>(files(pasted.record!));
    if (bytes !== undefined) map.set(name, bytes);
    const page = read(pasted.text, map), t = page.turns[0]!;
    assert.equal(t.file, name);
    assert.equal(!!t.damaged, bytes !== undefined);
    assert.equal(!!t.missing, bytes === undefined);
    assert.deepEqual([t.question, t.reply, t.message, t.run, t.proposals], ['', '', undefined, undefined, []]);
    assert.equal(page.turns[1]!.reply, chat.chat);
    assert.equal(page.decisions[0]!.state, 'challenged');
    assert.deepEqual(page.decisions[0]!.challenges, [
      { proposal: 'p1', turn: 't1', by: 'Codex', text: '', unread: true },
    ]);
    assert.ok(!engine.answerChallenge(pasted.text, 'p1', 'keep', map).ok);
    map.set(name, body);
    assert.equal(read(pasted.text, map).decisions[0]!.state, 'challenged');
  }
});

test('a proposal line deleted by hand cannot give its ID to the next suggestion', () => {
  const first = finish({ state: 'answered', answer: answer('decide', null) });
  const text = first.text.replace(/^  - Decision, pending.*\^p1\n/m, '');
  const records = files(first.record!);
  assert.ok(read(text, records).turns[0]!.damaged);
  const waiting = ok(engine.begin(text, turn, run, records));
  records.set(waiting.record!.name, waiting.record!.body);
  const next = ok(engine.finish(waiting.text, 't2', turn,
    { state: 'answered', answer: answer('open', null) }, run, records));
  assert.deepEqual(next.value.proposals, ['p2']);
});

test('the same record used twice damages both turns, even the one with the right ID', () => {
  const a = ok(engine.paste(note, chat));
  const b = ok(engine.paste(a.text, chat));
  const changed = b.text.replace(b.record!.name, a.record!.name);
  const p = read(changed, files(a.record!));
  assert.deepEqual(p.turns.map(t => [t.id, t.damaged, t.reply]), [['t1', true, ''], ['t2', true, '']]);
});

test('exact title and goal restore independently, falling back when a record or a line changes', () => {
  const title = 'Budget: $5', goal = 'x != 0\n---\nC#';
  const args = { date: '2026-12-29', title, goal };
  assert.equal(engine.create({ ...args, title: 'Shop', goal: 'Compare' }).record, undefined);
  const made = engine.create({ ...args, from: '[[Plan]]' }), file = made.record!;
  assert.deepEqual(engine.parse(made.text).names, [file.name]);
  assert.deepEqual(JSON.parse(file.body), { version: 2, title, goal: 'From [[Plan]]\n\n' + goal });
  assert.doesNotMatch(file.body, /[\r\n]/);
  const map = files(file), original = read(made.text, map);
  assert.ok(original.titleQuoted && original.goalQuoted);
  assert.equal(original.title, title);
  assert.equal(original.goal, 'From [[Plan]]\n\n' + goal);
  const changed = read(made.text.replace('＄5', '$10'), map);
  assert.equal(changed.title, 'Budget: $10');
  assert.ok(!changed.titleQuoted && changed.goalQuoted);
  const other = read(made.text.replace('C＃', 'C++'), map);
  assert.ok(other.titleQuoted && !other.goalQuoted);
  assert.match(other.goal, /C\+\+$/);
  for (const records of [new Map(), new Map([[file.name, null]]), new Map([[file.name, 'bad']])]) {
    const fallback = read(made.text, records);
    assert.ok(!fallback.titleQuoted && !fallback.goalQuoted);
    assert.equal(fallback.title, 'Budget: ＄5');
    assert.equal(fallback.goal, 'From [[Plan]]\n\nx ！＝ 0\nC＃');
  }
  const saved = engine.rescue(args, turn, { state: 'failed', message: 'Lost', partial: '' });
  const fixed = read(saved.text, files(saved.record, saved.exact!));
  assert.ok(fixed.titleQuoted && fixed.goalQuoted);
  assert.equal(fixed.turns[0]!.message, 'Lost');
});

test('a correct digest cannot excuse a malformed shape, unexpected field, excessive size or index mismatch', () => {
  const saved = finish({ state: 'answered', answer: answer('challenge', 'd1') });
  const file = saved.record!, data = JSON.parse(file.body);
  for (const body of ['null', '', '{', JSON.stringify({ ...data, extra: true }),
    JSON.stringify({ ...data, reply: 'a'.repeat(MAX_RECORD_BYTES) }),
    JSON.stringify({ ...data, state: 'waiting', run: { ...run, extra: true } }),
    JSON.stringify({ ...data, proposals: [{ ...data.proposals[0], untrusted: true }] }),
    JSON.stringify({ ...data, proposals: [{ ...data.proposals[0], target: 'q1' }] }),
    JSON.stringify({ ...data, id: 't5' }), JSON.stringify({ ...data, version: 1 })]) {
    const name = hash(body), text = saved.text.replace(file.name, name);
    const turn = read(text, files({ name, body })).turns[0]!;
    assert.ok(turn.damaged && !turn.reply);
  }
  for (const changed of [saved.text.replace('Codex', 'Claude'), saved.text.replace('^p1', '^p4'),
    saved.text.replace('answered', 'waiting'), saved.text.replace('^t1', '^t9')]) {
    assert.ok(read(changed, files(file)).turns[0]!.damaged);
  }
  assert.deepEqual(engine.parse(saved.text.replace(file.name, '../outside.json')).names, []);
});

test('hostile examples, original line endings and pasted source stay only in JSON', () => {
  const vault = memory();
  for (const value of Object.values({ ...examples.blocks, ...examples.adjacent, ...examples.fields })) {
    const saved = ok(vault.paste(note, { ...chat, chat: value }));
    assert.equal(saved.record!.name, hash(saved.record!.body));
    const page = ok(vault.parse(saved.text.replaceAll('\n', '\r\n'))).page;
    assert.equal(page.turns[0]!.reply, value);
    assert.equal(page.turns[0]!.by, chat.from);
    assert.equal(saved.text.replace(saved.record!.name, 'FILE'), note + '\n- ' + turn.at + ' · Pasted chat · pasted · FILE ^t1\n');
  }
});

test('a rescue is a separate regular page with an actionable proposal', () => {
  const result = { state: 'answered' as const, answer: answer('decide', null) };
  const made = engine.rescue({ title: 'Saved', date: '2026-12-29', goal: 'Lost page', from: '[[Prior]]' }, turn, result);
  const t = read(made.text, files(made.record)).turns[0]!;
  assert.equal(t.question, turn.question);
  assert.equal(t.reply, 'Secret reply');
  assert.doesNotMatch(made.text, /Secret/);
  assert.ok(engine.settle(made.text, 'p1', { accept: true }, files(made.record)).ok);
});

test('The model that answered takes the place of the name the question was saved with', () => {
  const e = ok(finish({ state: 'answered', model: 'claude-opus-9; you chose opus-old', answer: { reply: 'Yes', proposals: [], comments: [], format: 'ok' } }));
  assert.match(e.text, /\(claude-opus-9; you chose opus-old\)/);
});
