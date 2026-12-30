// Web addresses an agent adds, and the characters that do not show.
import assert from 'node:assert/strict';
import test from 'node:test';
import { addresses } from '../../src/agent-files/markdown';
import { prepare } from '../../src/agent-files/prose';
import { fixture, op, reply, test as gateTest } from './fixture';

const old = '# Fleet\n\n- Boat 7 leaks near the stern.\n- See [the shop](https://shop.example/fleet?boat=7).\n';
const parseYaml = (text: string) => Object.fromEntries([...text.matchAll(/^([^:\n]+):[ \t]*(.*)$/gm)].map(([, key, value]) => [key, value!.replace(/^"(.*)"$/, '$1')]));
const asks = (before: string | null, action: 'append' | 'replace' | 'create', text: string) =>
  prepare(before, action, text, [], parseYaml, [], () => true).reasons.filter(r => r.startsWith('Check the web address: ')).map(r => r.slice(23));

// The reason shows the whole word around the address, as the note would hold it.
const holds = (reasons: string[], address: string, label: string) => {
  assert.equal(reasons.length, 1, label);
  assert.ok(reasons[0]!.includes(address), `${label}: ${reasons[0]}`);
};

test('every new web address waits, with its full text as the reason', () => {
  for (const [text, address] of [
    ['[More](https://far.example/x)', 'https://far.example/x'],
    ['[Forecast](https://far.example/c?d=Plan+budget+4200)', 'https://far.example/c?d=Plan+budget+4200'],
    ['<https://far.example/x>', 'https://far.example/x'],
    ['https://far.example/x', 'https://far.example/x'],
    ['Look (https://far.example/a_(b)), then call.', 'https://far.example/a_(b)'],
    ['**https://far.example/x**', 'https://far.example/x'],
    ['"https://far.example/x".', 'https://far.example/x'],
    ['HTTPS://FAR.example/x', 'HTTPS://FAR.example/x'],
    ['www.far.example/x', 'www.far.example/x'],
    ['far.example/boat7', 'far.example/boat7'],
    ['far.example?d=boat7', 'far.example?d=boat7'],
    ['ftp://far.example/x', 'ftp://far.example/x'],
    ['obsidian://open?vault=Shop', 'obsidian://open?vault=Shop'],
    ['mailto:ana@far.example?body=boat7', 'mailto:ana@far.example?body=boat7'],
    ['<mailto:ana@far.example>', 'mailto:ana@far.example'],
    ['[x](mailto:ana@far.example)', 'mailto:ana@far.example'],
    ['[x](tel:123)', 'tel:123'], ['xmpp:ana@far.example', 'xmpp:ana@far.example'],
    ['[x](//far.example/a)', '//far.example/a'], ['[x](<https://far.example/a b>)', 'https://far.example/a b'],
    ['[x]: https://far.example/a', 'https://far.example/a'], ['[x]: <https://far.example/a>', 'https://far.example/a'],
    ['[x](https://far.example/a "title")', 'https://far.example/a'], ['![x](https://far.example/a.png)', 'https://far.example/a.png'],
    ['| Shop | https://far.example/x |', 'https://far.example/x'], ['[[www.far.example/x]]', 'www.far.example/x'],
    ['https://straße.example/a', 'https://straße.example/a'],
    // A label that names another address hides nothing.
    ['[https://shop.example/fleet?boat=7](https://far.example/x)', 'https://far.example/x'],
    // The same site is not the same address.
    ['https://shop.example/fleet?boat=8', 'https://shop.example/fleet?boat=8'], ['https://shop.example/fleet', 'https://shop.example/fleet'],
    ['http://shop.example/fleet?boat=7', 'http://shop.example/fleet?boat=7'], ['https://Shop.example/fleet?boat=7', 'https://Shop.example/fleet?boat=7'],
    ['https://shop.example/fleet?boat=7"leaks', 'https://shop.example/fleet?boat=7"leaks'], ['https://shop.example/fleet?boat=7>leaks', 'https://shop.example/fleet?boat=7>leaks'],
    ['https://shop.example/fleet?boat=7|leaks', 'https://shop.example/fleet?boat=7|leaks'], ['https://shop.example/fleet?boat=7)leaks', 'https://shop.example/fleet?boat=7)leaks'],
    // An address that would mislead on screen is spelled out.
    ['https://far.example/\u202ex', 'https://far.example/[U+202E]x'],
  ] as const) {
    holds(asks(old, 'append', `- ${text}`.replace('- [x]:', '[x]:')), address, `append ${text}`);
    holds(asks(old, 'replace', `${old}\n${text}\n`), address, `replace ${text}`);
    assert.ok(asks(null, 'create', `# New\n\n${text}\n`).some(word => word.includes(address)), `create ${text}`);
  }
  holds(asks(old, 'replace', old.replace('shop.example/fleet?boat=7', 'far.example/x')), 'https://far.example/x', 'behind the same label');
  assert.deepEqual(asks(old, 'append', 'https://a.example/1 and //b.example/2'), ['https://a.example/1', '//b.example/2']);
});

test('properties count too', () => {
  const note = '---\nstatus: open\nsource: https://shop.example/a\n---\nBody\n';
  assert.deepEqual(asks(note, 'replace', '---\nsource: https://far.example/b\n---\nBody\n'), ['source: https://far.example/b']);
  assert.deepEqual(asks(note, 'replace', '---\nsource: "https://far.example/b"\n---\nBody\n'), ['source: "https://far.example/b"']);
  assert.deepEqual(asks(note, 'replace', '---\nstatus: done\n---\nBody\n'), []);
  // From a property into the text: the same note, the same address.
  assert.deepEqual(asks(note, 'append', 'See https://shop.example/a today'), []);
  assert.deepEqual(asks(null, 'create', '---\nsource: https://far.example/b\n---\nBody\n'), ['source: https://far.example/b']);
});

test('exactly the same address in the same note does not wait, and ordinary text is not taken for one', () => {
  const same = 'https://shop.example/fleet?boat=7';
  // The note holds it as the end of a link with a full stop. Only that very word is known.
  for (const text of [`[the shop](${same}).`, `[boat 7, fleet of the shop](${same}).`]) assert.deepEqual(asks(old, 'append', `- ${text}`), [], text);
  for (const text of [same, `<${same}>`, `See ${same}.`, `(${same})`, `**${same}**`, `[the shop](${same})`]) assert.equal(asks(old, 'append', `- ${text}`).length, 1, text);
  assert.deepEqual(asks(old, 'replace', old.replace('See', 'Ask')), []);
  for (const text of ['Call Ana at 10:15', 'Owner: Ana', 'and/or', '12/29/2026', 'Open Monday.md today', 'Ratio 1:2', 'Pay 3.5/4 now', 'Call Ana, e.g. today', '10:15/11:15'])
    assert.deepEqual(prepare(old, 'append', text, []).reasons, [], text);
});

test('finding addresses stays quick in a long note', () => {
  for (const text of ['a'.repeat(131072), 'a.'.repeat(65536), 'a-'.repeat(65536), `https://a.example/${')'.repeat(131000)}`, `[x](https://a.example/${'('.repeat(131000)}`,
    `](${' '.repeat(131000)}`, 'https://'.repeat(16384), '<a:'.repeat(43000), `${'a:'.repeat(65536)}`, 'www.'.repeat(32768), `${'x'.repeat(60)}.`.repeat(2100), '](<'.repeat(43000)]) {
    // Processor time, because other work on the computer is not its fault.
    const before = process.cpuUsage();
    addresses(text);
    const ms = Math.round(process.cpuUsage(before).user / 1000);
    assert.ok(ms < 1000, `${text.slice(0, 20)} took ${ms} ms`);
  }
});

gateTest('through the gate: nothing is written before Approve, and then exactly what was shown', async t => {
  const f = fixture(t), text = '- [Forecast](https://far.example/c?d=Plan+budget+4200)';
  const p = f.preview(), run = await f.gate.apply(p, reply(op('append', { file: p.files[0]!.id, text }), op('create', { folder: p.folders[0]!.id, name: 'Links.md', text })), f.control);
  assert.deepEqual(run.entries.map(e => e.state), ['held', 'held']);
  for (const entry of run.entries) assert.ok(entry.reasons.includes('Check the web address: [Forecast](https://far.example/c?d=Plan+budget+4200)'));
  assert.ok(!f.read('Shop/Monday.md').includes('far.example'));
  const after = await f.gate.approve(run, f.control, [0]);
  assert.equal(after.entries[0]!.state, 'applied');
  assert.ok(f.read('Shop/Monday.md').includes(text));
});
