// Spellings that got past the address check once. Each one is something Obsidian makes a link of, or could.
import assert from 'node:assert/strict';
import test from 'node:test';
import { addresses } from '../../src/agent-files/markdown';
import { prepare } from '../../src/agent-files/prose';

const old = '# Fleet\n\n- Boat 7 leaks near the stern.\n';
const held = (before: string, text: string) =>
  prepare(before, 'append', text, [], undefined, [], () => true).reasons.filter(r => /^Check the (web|e-mail) address: /.test(r));
const all = (lines: readonly string[]) => {
  const through = lines.filter(line => !held(old, `- ${line}`).length);
  assert.deepEqual(through, []);
};

test('www. waits whatever stands in front, also with a digit', () => all([
  'a/www.far.example/c?d=4200', 'and/www.far.example/c?d=Plan+budget+4200', 'x.www.plan-4200.far.example', 'a.www.far.example', 'awww.far.example',
  '@www.far.example/4200', '/www.far.example', '...www.far.example', '1.www.far.example', '--www.far.example', ':www.far.example', 'éwww.far.example',
  'WWW.far.example', 'wWw.far.example', 'www2.far.example', 'www2.far.example/c?d=4200', '_www.far.example', '**www.far.example**',
]));

test('a word with a colon waits, whatever the word and the sign after it', () => all([
  'skype:bob', 'callto:123', 'magnet:abc', 'magnet:?xt=a', 'magnet:%3Fxt', 'news:abc', 'geo:1,2', 'geo:-1,2', 'file:abc', 'file:?x', 'x-foo:4200',
  'data:text', 'javascript:alert(1)', 'zoommtg:abc', 'foo:bar', 'xmpp:me', 'h323:4200', 'web+foo:bar', 'ms-word:x', 'SKYPE:bob', 'skype:+4200',
  'skype:?chat', 'skype:.bob', 'skype:-bob', 'skype:_bob', 'skype:éa', 'skype:(4200)', 'skype:#4200', 'tel:*67', 'sms:&body=4200', 'skype:.,.,.,',
  'https:4200.far.example', 'http:far.example',
  'https:-a.far.example', 'https:_a.far.example', 'https:.far.example', 'https:~a.far.example', 'https:!a.far.example', "https:'far.example",
  'https:(far.example)', 'https:*far.example', 'https:+far.example', 'https:&far.example', 'https:=far.example', 'https:#far.example', 'facetime:+4200', 'https:/far.example/x', 'see.skype:bob', '(skype:bob)', '**skype:bob**', '10:skype:bob',
  'https:**far.example**', '**https:**far.example', '_https:_far.example', 'https:__a.far.example', 'https:)far.example', 'https:==far.example',
  "'https:\"far.example'", 'skype:**4200**', 'https:10:15', 'https:16909060', 'skype:10', 'https:%65far.example', 'http:4200',
]));

test('a site with a path waits after any sign', () => all([
  '/far.example/c?d=4200', '@far.example/c?d=4200', '.far.example/c?d=4200', '-far.example/c?d=4200', '...far.example/x', 'a//far.example/x',
  '10:15//far.example/x', '+far.example/x', 'far.example:80/x', 'far.example?d=4200', 'far.example#4200',
]));

test('a mail address waits, with all that stands before the @', () => {
  all(['budget4200@far.example', 'a+b=4200@far.example', 'Call Ana@far.example.', '(ana@far.example)', '**ana@far.example**', 'x@far.co.example', 'ana@far.example/c?d=4200']);
  assert.deepEqual(held(old, 'Write to budget4200@far.example.'), ['Check the e-mail address: budget4200@far.example']);
  const own = old + 'Mail ana@shop.example.\n';
  for (const same of ['ana@shop.example', '**ana@shop.example**', '==ana@shop.example.==', '_ana@shop.example_']) assert.deepEqual(held(own, same), [], same);
  assert.equal(held(own, 'ana@shop.example..........').length, 1);
  assert.equal(held(own, 'ana@shop.example_').length, 1);
  for (const other of ['4200.ana@shop.example', '*ana@shop.example', 'ana@shop.example.far', 'ana@far.example']) assert.equal(held(own, other).length, 1, other);
});

test('the part before the @ may hold almost any sign, and dashes after the domain count', () => {
  all(['’é@far.example', '‘’4200@far.example', '…”a+b=4200@far.example', '«a!b@far.example-«|', '&’4200@far.example\">|', 'ana👍@far.example', 'ana—4200@far.example', 'ana@.far.example', 'ana@far..example']);
  const own = old + 'Mail ana@shop.example.\n';
  for (const same of ['ana@shop.example...', '"ana@shop.example"', '(ana@shop.example),']) assert.deepEqual(held(own, same), [], same);
  for (const other of ['‘ana@shop.example:’', '“ana@shop.example”', "'ana@shop.example'", '4200’ana@shop.example', '…ana@shop.example', 'ana@shop.example-.', 'ana@shop.example_.', 'ana@shop.example-']) assert.equal(held(own, other).length, 1, other);
});

test('an @ in front of a known address makes it another one', () => {
  // The editor opens https://ar.example/u?id=1 for this, which is another site.
  const own = `${old}https://f_ar.example/u?id=1\n`;
  assert.equal(held(own, '@https://f_ar.example/u?id=1').length, 1);
  assert.deepEqual(held(own, 'https://f_ar.example/u?id=1'), []);
});

test('a bracket before a semicolon is part of what Obsidian opens', () => {
  const own = `${old}https://shop.example/x\n`;
  for (const other of ['https://shop.example/x);', 'https://shop.example/x).;', 'https://shop.example/x];']) assert.equal(held(own, other).length, 1, other);
  assert.equal(held(own, '{https://shop.example/x{').length, 1);
  for (const same of ['(https://shop.example/x),', '(https://shop.example/x).', 'https://shop.example/x;']) assert.deepEqual(held(own, same), [], same);
});

test('signs added to a known address make it another one', () => {
  const site = 'https://shop.example/u?id=1', own = `${old}${site}\n`;
  // Obsidian opens each of these with the signs, in one view or the other.
  for (const [front, back] of [['=', '==='], ['|', '|||'], ['', '|'], ["'", `'''"""`], ['', '"'], ['*', '**'], ['~', '~~~'], ['_', '__'], ['', '='], ['', '…'], ['', '。'], ['', '）'], ['', ']'], ['', '}'], ['', ';;;'], ['', '..........'], ['', '!?!?!?']]) {
    assert.equal(held(own, `${front}${site}${back}`).length, 1, `${front}${site}${back}`);
  }
  for (const [front, back] of [['', ''], ['**', '**'], ['"', '"'], ['“', '”'], ["'", "'."], ['==', '=='], ['~~', '~~'], ['**"', '"**,'], ['(', ').'], ['', '...'], ['', ':'], ['[', ']'], ['{', '}'], ['', ';'], ['', '?!']]) {
    assert.deepEqual(held(own, `See ${front}${site}${back}`), [], `${front}${site}${back}`);
  }
});

test('ordinary writing is not taken for an address', () => {
  for (const line of ['Note: buy milk', 'Call at 10:30', '**Owner:** Ana', '10:30', '**Owner:** Ana', '_Time:_ 10:15', '**Note**: buy', 'Note:', 'due:: 2026', 'due::2026-01-01',
    '2026-01-02T10:15', '2026-01-02T10:15:30Z', '14:30', '(see below:)', '**Owner:**', 'Ratio 1:2', '1.5:1', '16:9', '10:15/11:15', 'Re: Monday', '(see: below)', 'Meet @ 5', '@ana', 'See www.',
    'The old www. form', '3.5/4', 'and/or', 'km/h', 'i.e./or', 'Guide/Map.md#Head', 'Monday.md', 'e.g. today', ':tada: done', 'Key:**, then']) {
    assert.deepEqual([...addresses(line)], [], line);
  }
});

test('a long run of signs stays quick', () => {
  for (const text of ['a@'.repeat(65536), '@' + 'a.'.repeat(65536), 'a'.repeat(65536) + '@' + 'a'.repeat(65536), 'a.bb'.repeat(32768),
    'a:*'.repeat(43000), 'a:' + '*'.repeat(131000), '*'.repeat(65536) + 'a@b.example' + '*'.repeat(65536), 'a@b.c '.repeat(21000)]) {
    const before = process.cpuUsage();
    addresses(text);
    const { user, system } = process.cpuUsage(before);
    assert.ok(user + system < 1_500_000, `${text.slice(0, 20)} took ${Math.round((user + system) / 1000)} ms`);
  }
});
