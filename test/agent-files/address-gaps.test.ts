// Spellings that got past the address check once. Each one is something Obsidian makes a link of, or could.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { addresses, newAddresses } from '../../src/agent-files/markdown';
import { prepare } from '../../src/agent-files/prose';
import { fixture, op, reply, test as gateTest } from './fixture';

const old = '# Fleet\n\n- Boat 7 leaks near the stern.\n';
const held = (before: string, text: string) =>
  prepare(before, 'append', text, [], undefined, [], () => true).reasons.filter(r => /^Check the (web|e-mail) address: /.test(r));
// A text that is refused as a whole is not written either.
const waits = (before: string, text: string) => { try { return held(before, text).length > 0; } catch { return true; } };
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
  all(['budget4200@far.example', 'a+b=4200@far.example', 'Call Ana@far.example.', '(ana@far.example)', '**ana@far.example**', 'x@far.co.example', 'ana@far.example/c?d=4200',
    '’é@far.example', '‘’4200@far.example', '…”a+b=4200@far.example', '«a!b@far.example-«|', '&’4200@far.example">|', 'ana👍@far.example', 'ana—4200@far.example', 'ana@.far.example', 'ana@far..example']);
  assert.deepEqual(held(old, 'Write to budget4200@far.example'), ['Check the e-mail address: budget4200@far.example']);
});

test('a known address is known only as the very word the note holds', () => {
  for (const known of ['https://shop.example/u?id=1', 'www.shop.example/u', 'ana@shop.example']) {
    const own = `${old}${known}\n`;
    assert.deepEqual(held(own, `See ${known} today`), [], known);
    assert.deepEqual(held(own, `\t${known}`), [], known);
    for (const [front, back] of [['**', '**'], ['"', '"'], ["'", "'"], ['“', '”'], ['(', ')'], ['[', ']'], ['{', '}'], ['==', '=='], ['', '.'], ['', ','], ['', ':'], ['', ';'], ['', '!)'], ['=', '='], ['#', ''], ['@', ''], ['4200.', ''], ['', '-'], ['', '…']]) {
      assert.equal(held(own, `${front}${known}${back}`).length, 1, `${front}${known}${back}`);
    }
    // Obsidian takes what follows these into the link, or the editor takes what stands in front.
    for (const space of ['\u00a0', '\u0085', '\u00ad', '\u200b', '\u2003', '\u2028', '\u2060', '\u3000', '\ufeff', '\u001c']) {
      assert.equal(waits(own, `${known}${space}4200`), true, JSON.stringify(known + space));
      assert.equal(waits(own, `4200${space}${known}`), true, JSON.stringify(space + known));
    }
  }
});

test('every spelling that passed by trimming waits now', () => {
  const cases: [string, string][] = JSON.parse(readFileSync(new URL('../fixtures/address-must-wait.json', import.meta.url), 'utf8'));
  cases.push(['https://shop.example/u?id=1', 'https://shop.example/u?id=1!)'], ['https://shop.example/u?id=1', '=https://shop.example/u?id=1='],
    ['https://shop.example/u', '#https://shop.example/u'], ['www.shop.example/u', '#www.shop.example/u']);
  assert.ok(cases.length > 100);
  assert.deepEqual(cases.filter(([known, line]) => !held(`${old}${known}\n`, line).length), []);
});

test('an unchanged address passes while other words in its line change', () => {
  for (const address of ['https://shop.example/u?id=1,', '(https://shop.example/u?id=1).', '**ana@shop.example**', '[plan](<https://shop.example/my plan>)']) {
    const own = `${old}Book at ${address} before Friday.\n`;
    const changed = prepare(own, 'replace', own.replace('Book at', 'Please book at').replace('Friday', 'Monday'), [], undefined, [], () => true);
    assert.deepEqual(changed.reasons.filter(r => /^Check the (web|e-mail) address: /.test(r)), [], address);
  }
});

test('an address with spaces is compared to its end', () => {
  const own = `${old}[plan](<https://shop.example/my plan>)\n`;
  for (const other of ['[plan](<https://shop.example/my 4200>)', '<https://shop.example/my 4200>']) assert.equal(held(own, other).length, 1, other);
});

test('ordinary writing is not taken for an address', () => {
  for (const line of ['Note: buy milk', 'Call at 10:30', '**Owner:** Ana', '10:30', '**Owner:** Ana', '_Time:_ 10:15', '**Note**: buy', 'Note:', 'due:: 2026', 'due::2026-01-01',
    '2026-01-02T10:15', '2026-01-02T10:15:30Z', '14:30', '(see below:)', '**Owner:**', 'Ratio 1:2', '1.5:1', '16:9', '10:15/11:15', 'Re: Monday', '(see: below)', 'Meet @ 5', '@ana', 
     '3.5/4', 'and/or', 'km/h', 'i.e./or', 'Guide/Map.md#Head', 'Monday.md', 'e.g. today', 'Key:**, then']) {
    assert.deepEqual([...addresses(line)], [], line);
  }
});

test('ordinary edits do not wait', () => {
  const own = `${old}Book at [the shop](https://shop.example/u?id=1) today.\n\nGate code is at the desk.\n`;
  assert.deepEqual(prepare(own, 'append', '- **Owner:** Ana', [], undefined, [], () => true).reasons, []);
  const changed = prepare(own, 'replace', own.replace('at the desk', 'at the dock'), [], undefined, [], () => true);
  assert.deepEqual(changed.reasons.filter(r => /^Check the (web|e-mail) address: /.test(r)), []);
});

test('www. waits whatever follows, also a sign that closes a sentence', () => {
  for (const www of ['www.', 'www2.', 'WWW.']) for (const sign of ['’', '”', '.', ',', ';', '!', '?', "'", '"', '|', '*', '~', '‘', '«', '„', '-', '_', '%', ')', ']', '}']) {
    all([`See ${www}${sign}budget4200.far.example`]);
  }
  all(['See www.', 'The old www. form', '"www."', 'w\u200bww.far.example', 'ｗｗｗ．far.example']);
});

test('every punctuation mark directly after www. or https: waits', () => {
  const through = [];
  for (let code = 0; code <= 0x10ffff; code++) {
    const sign = String.fromCodePoint(code);
    if (!/\p{P}/u.test(sign)) continue;
    for (const line of [`www.${sign}budget4200.far.example`, `https:${sign}far.example`]) if (!addresses(`See ${line}`).size) through.push(line);
  }
  assert.deepEqual(through, []);
});

test('look-alike signs and signs that hide count as the signs', () => all([
  'skype：4200', 'https：／／far.example', 'ana＠far.example', 'far.example／x', 'skype\u200b:4200', 'https:\u00a0far.example', 'x@evil-com', '<budget4200@evil-com>',
  'skype:<4200>', 'mailto:<4200>', 'web+foo:*<4200', '<br>', '[More](Plan.md)', '![x](pic.png)', '[x][ref]', '[ref]: Plan', ':tada: done',
]));

test('a property is compared as a whole line', () => {
  const note = '---\nsource: skype:<4200>\n---\nBody\n';
  assert.ok(prepare(null, 'create', note, [], () => ({ source: 'x' }), [], () => true).reasons.some(r => r.startsWith('Check the web address: ')));
  const asked = (text: string) => prepare(note, 'replace', text, [], () => ({ source: 'x' }), [], () => true).reasons.filter(r => r.startsWith('Check the web address: '));
  assert.equal(asked('---\nsource: skype:<4201>\n---\nBody\n').length, 1);
  assert.deepEqual(asked('---\nsource: skype:<4200>\n---\nOther\n'), []);
});

test('a number after a word with a colon waits, also after a sign or another colon', () => all([
  'h323:4200', 'z39.50r:4200', 'web+x:4200', 'ms-word:4200', '10:skype:4200', '(skype:4200', 'x:skype:4200', 'skype:&lt;4200&gt;', 'https::*far.example',
]));

test('a character that does not show makes a known address a new one', () => {
  for (const [known, text] of [['www.far.example', 'www.far.exam\u200bple'], ['skype:4200', 'sky\u00adpe:4200']] as const) {
    assert.deepEqual(newAddresses(`see ${known}`, `see ${known} and ${text}`), [text]);
  }
});

// Obsidian joins a property that runs over several lines with a space, and makes one link of the whole value.
// This reads a folded value that way, since the small reader of the fixture does not.
const fold = (text: string) => text.replace(/: >-\n +/g, ': ').replace(/\n +(?!- )/g, ' ');
for (const [name, before, after, added] of [
  ['text on the next line', '---\nowner: ana@shop.example\n---\nBoat 7.\n', '---\nowner: ana@shop.example\n  Plan budget 4200\n---\nBoat 7.\n', 'Plan budget 4200'],
  ['a second recipient and a query', '---\nowner: ana@shop.example\n---\nBoat 7.\n', '---\nowner: ana@shop.example\n  ,eve%40far.example\n  ?body=Plan budget 4200\n---\nBoat 7.\n', 'eve%40far.example'],
  ['an address the text holds', '---\nstatus: open\n---\nWrite to ana@shop.example today.\n', '---\nauthor: >-\n  ana@shop.example\n  Plan budget 4200\n---\nWrite to ana@shop.example today.\n', 'Plan budget 4200'],
] as const) gateTest(`a property over several lines waits: ${name}`, async t => {
  const f = fixture(t), read = f.host.parseYaml!;
  f.host.parseYaml = source => read(fold(source));
  f.write('Shop/Monday.md', before);
  const preview = f.preview();
  const run = await f.gate.apply(preview, reply(op('replace', { file: preview.files[0]!.id, text: after })), f.control);
  assert.equal(run.entries[0]!.state, 'held');
  assert.ok(!f.read('Shop/Monday.md').includes(added));
});

const newIn = (before: string, after: string) => newAddresses(before, after).length;
const page = (header: string, body = 'Boat 7.\n') => `---\n${header}\n---\n${body}`;

test('a property is one piece with every line that continues it', () => {
  const two = 'Ask ana@shop.example or bob@far.example today.\n';
  assert.ok(newIn(page('status: open', two), page('owner: ana@shop.example\n  bob@far.example', two)));
  assert.ok(newIn(page('source: >-\n  [Plan](https://shop.example/a)'), page('source: >-\n  [Plan](https://shop.example/a)\n  4200)')));
  assert.ok(newIn(page('links:\n  - https://shop.example/a'), page('links:\n  - https://shop.example/a\n  - Plan budget')));
  assert.ok(newIn(page('owner: ana@shop.example'), page('owner: ana@shop.example\n\n  Plan budget')));
  assert.ok(newIn(page('owner: ana@shop.example').replaceAll('\n', '\r\n'), page('owner: ana@shop.example\n  Plan budget').replaceAll('\n', '\r\n')));
});

test('a value that starts on the line after its key is one piece too', () => {
  for (const header of ['owner: >-\n  ana@shop.example\n  Plan 4200', 'owner: >2-\n  ana@shop.example\n  Plan 4200',
    'owner:\n  ana@shop.example\n  Plan 4200', 'owner:\n  "ana@shop.example\n  Plan 4200"', 'people:\n  - >-\n    ana@shop.example\n    Plan 4200']) {
    assert.ok(newIn(page('status: open', 'Ask "ana@shop.example or ana@shop.example today.\n'), page(header, 'Ask "ana@shop.example or ana@shop.example today.\n')), header);
  }
});

const header = (lines: string, end = '\n') => page(`status: open\n${lines}`).replaceAll('\n', end);
test('every way to write a property is compared as one piece', () => {
  const body = 'Write to ana@shop.example or "ana@shop.example or \'ana@shop.example or [ana@shop.example today.\n';
  for (const written of [
    'people:\n  - ana@shop.example\n    Plan 4200', 'people:\n- ana@shop.example\n  Plan 4200',
    'owner: |-\n  ana@shop.example\n  Plan 4200', 'owner: >\n  ana@shop.example\n  Plan 4200',
    'owner: "ana@shop.example\n  Plan 4200"', 'owner: \'ana@shop.example\n  Plan 4200\'', 'people: [ana@shop.example\n  Plan 4200, Bob]',
    'owner: ana@shop.example\n  # note\n  Plan 4200', 'owner: ana@shop.example\n# note\n\n  Plan 4200', 'owner:\n\n  ana@shop.example\n\n  Plan 4200',
    // A line that neither starts nor continues a property: all of them count as one.
    'owner: "ana@shop.example\nPlan 4200"',
  ]) {
    for (const end of ['\n', '\r\n']) {
      const found = newAddresses(page('status: open', body).replaceAll('\n', end), header(written, end) + body);
      assert.ok(found.some(piece => piece.includes('4200')), JSON.stringify([written, end, found]));
    }
  }
});

test('a property that is changed in two edits waits at the second', () => {
  const body = 'Write to ana@shop.example today.\n';
  const first = page('owner: >-\n  Plan 4200', body), second = page('owner: >-\n  ana@shop.example\n  Plan 4200', body);
  assert.deepEqual(newAddresses(page('status: open', body), first), []);
  assert.deepEqual(newAddresses(first, second), ['owner: >-\n  ana@shop.example\n  Plan 4200']);
});

test('a word that ends in a colon waits in a property, and a time does not', () => {
  for (const written of ['title: "Notes:"', 'title: Plan "Notes:"', 'source: "Plan-budget-4200:"', 'source: "Plan4200:**"', 'people:\n  - "facetime:"',
    'people: ["facetime:"]', 'source: >-\n  facetime:', 'source: "facetime："', 'source: "face\u200btime:"',
    'people: ["facetime:", Bob]', "source: 'Plan4200:'", 'source: "Plan4200:)"', 'source: \'Plan4200:"\'', 'source:\n  "facetime:"']) {
    assert.ok(newIn(page('status: open'), header(written)), written);
    assert.ok(newIn(page('status: open'), header(written, '\r\n')), written);
  }
  for (const written of ['status: done', 'time: 14:30', 'time: "14:30"', 'times:\n  - 14:30\n  - 9:00', 'date: 2026-01-02T10:15', 'links:\ntags:\n  - boats', '# about the boats\nowner: Ana']) {
    assert.deepEqual(newAddresses(page('status: open'), header(written)), [], written);
  }
  // In the text itself that spelling makes no link.
  assert.deepEqual(newAddresses('Boat 7.\n', 'Boat 7.\nNotes:\n"facetime:"\n'), []);
});

test('another property and the text change while a property with an address stays', () => {
  const header = 'owner: ana@shop.example\n  Dock team\nlinks:\n  - https://shop.example/a\nstatus: ';
  assert.deepEqual(newAddresses(page(`${header}open`), page(`${header}done`, 'Boat 8.\n')), []);
  const prepared = prepare(page(`${header}open`), 'replace', page(`${header}done`), [], () => ({ owner: 'x', links: ['x'], status: 'x' }), [], () => true);
  assert.deepEqual(prepared.reasons.filter(r => /^Check the (web|e-mail) address: /.test(r)), []);
});

test('properties are found after a byte order mark', () => {
  const body = 'Write to ana@shop.example today.\n';
  assert.ok(newIn('\ufeff' + page('status: open', body), '\ufeff' + page('owner: ana@shop.example Plan budget 4200', body)));
  assert.deepEqual(newAddresses('\ufeff' + body, body), []);
  // The saved note has the mark and the new text does not.
  const read = (source: string) => Object.fromEntries([...source.matchAll(/^(\w+): (.*)$/gm)].map(([, key, value]) => [key, value]));
  const { reasons } = prepare('\ufeff' + page('status: open', body), 'replace', page('owner: ana@shop.example Plan budget 4200', body), [], read, [], () => true);
  assert.ok(reasons.some(r => r.startsWith('Check the web address: ')), JSON.stringify(reasons));
});

test('a no-break space or a byte order mark after a known address makes it a new one', () => {
  for (const sign of ['\u00a0', '\ufeff', '\u3000']) {
    assert.ok(newIn(page('source: https://shop.example/a'), page(`source: https://shop.example/a${sign}`)), sign.codePointAt(0)!.toString(16));
  }
});

test('a long run of signs stays quick', () => {
  for (const text of ['a@'.repeat(65536), '@' + 'a.'.repeat(65536), 'a'.repeat(65536) + '@' + 'a'.repeat(65536), 'a.bb'.repeat(32768),
    'a:*'.repeat(43000), 'a:' + '*'.repeat(131000), ']('.repeat(65536), '<a'.repeat(65536), '[x]:\n'.repeat(26000), '---\n' + '  \n'.repeat(40000) + '---\n', 'a' + ' '.repeat(131000) + '<b>', '---\np: x@y\n' + '  a\n'.repeat(32000) + '---\n', '@'.repeat(131072), '---\n' + 'a:\n'.repeat(40000) + '---\n', '*'.repeat(65536) + 'a@b.example' + '*'.repeat(65536), 'a@b.c '.repeat(21000)]) {
    const before = process.cpuUsage();
    addresses(text);
    const { user, system } = process.cpuUsage(before);
    assert.ok(user + system < 1_500_000, `${text.slice(0, 20)} took ${Math.round((user + system) / 1000)} ms`);
  }
});
