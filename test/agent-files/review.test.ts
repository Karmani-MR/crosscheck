import assert from 'node:assert/strict';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { FileGate } from '../../src/agent-files';
import { prepare } from '../../src/agent-files/prose';
import { fixture, monday, op, reply } from './fixture';

const waits = (before: string, after: string) => {
  assert.ok(prepare(before, 'replace', after, []).reasons.length, after);
};

test('changed rows must belong to the ordinary language, including when surrounded by markup', () => {
  for (const line of [
    'Owner: [k:: &#96;$= example&#96;]', '(&#x60;)', '&grave;', '&amp;', 'field:: value',
    '[//]: # (text)', '[^z]: text', '[x](y "text")', '<? text ?>', '<![CDATA[ text ]]>', '\u3164',
    '![a](&#104;ttp://example.org)', '![a](http&colon;//example.org)', '![a](http\\://example.org)',
    '![a](< http://example.org>)', '![a\\]](https://example.org)', '![a [b [c]] d](https://example.org)',
    '> [r]: https://example.org', '- [r]: https://example.org', '> [r\\]]: https://example.org',
    '[r]: &#104;ttp://example.org', '> [!note]\n> [r]: https://example.org',
  ]) waits('', line);
  for (const prefix of ['- - ', '1. - ', '- > ', '- [ ] ', '[^a]: ']) {
    const open = prefix + '~~~dataviewjs\n';
    waits(open + '~~~', open + '    example\n~~~');
  }
  for (const close of ['    ~~~', '> ~~~', '- ~~~']) {
    const original = '~~~dataviewjs\n' + close;
    waits(original, original + '\nexample');
  }
  for (const prefix of ['<!--', '%%', '$$', '~~~', '\x60', 'Try \x60$= 1,']) {
    waits(prefix + '\nend', prefix + '\nexample\nend');
  }
  const inline = 'Try \x60$= 1,\n2\x60';
  waits(inline, inline.replace('\n', '\nexample\n'));
  waits(inline, inline.replace('2', '3'));
  waits('    ~~~dataviewjs\n    example\n    ~~~', '- b\n    ~~~dataviewjs\n    example\n    ~~~');
  waits('![a][r]', '![a][r]\n> [r]: http://example.org');
  waits('\\![a](http://example.org)', '\\\\![a](http://example.org)');
  waits('\x60![a](http://example.org)\x60', '\x60\n![a](http://example.org)\n\x60');
  for (const line of ['[//]: # (Pay Ana)', '[^z]: Pay Ana', '[x](y "Pay Ana")', '$\\phantom{Pay Ana}$']) {
    waits('Pay Ana', line);
  }
});

test('the parser can veto a newly changed block kind and ordinary lines cannot be emptied', () => {
  waits('Heading', 'Heading\n===');
  waits('A line', '> A line');
  waits('- Call', '- ');
  waits('- [ ] Call', '- [x]');
  waits('1. Call', '1.');
  waits('Pay Ana\nPay Bob', 'Pay Bob');
  waits('Pay Ana', '   ');
  waits('A\nB', 'A\n\nB\n---');
});

test('only narrow comparison, URL and resolved local note spellings pass', async t => {
  const f = fixture(t);
  f.write('Shop/notes.md', '# Part two');
  for (const line of ['x < 4', 'x <4', 'x <', '<http://example.org>', '<https://example.org/2#foo>',
    '![[notes]]', '![[notes.md]]', '![[notes#Part two]]']) {
    const p = f.preview();
    const result = await f.gate.apply(p, reply({ ...f.append, file: p.files[0]!.id, text: line }), f.control);
    assert.equal(result.entries[0]!.state, 'applied', line);
  }
  for (const line of ['x <word', '<https://example.org/ 2>', '<https://example.org/"x">',
    '<https://example.org/a&b>', '<https://example.org', '<file://example.org>', '![[missing]]',
    '![[file.png]]', '![[notes|alias]]', '![[notes|]]', '![[https://example.org]]', '![photo](notes.md)']) {
    const p = f.preview();
    const result = await f.gate.apply(p, reply({ ...f.append, file: p.files[0]!.id, text: line }), f.control);
    assert.equal(result.entries[0]!.state, 'held', line);
  }
  const p = f.preview();
  let resolved = false;
  f.host.resolvesNote = () => { if (resolved) return false; resolved = true; return true; };
  const result = await f.gate.apply(p, reply({ ...f.append, file: p.files[0]!.id, text: '![[notes]]' }), f.control);
  assert.equal(result.entries[0]!.state, 'conflict');
});

test('the local result lists every ordinary replacement; Undo can target just that file', async t => {
  const f = fixture(t);
  const before = ['Pay Ana 50', 'Meet Dan', 'Owe 50', 'Leave now', '- No', 'can do'];
  const after = ['Pay Andrea 50', 'Meet Dylan', 'Owe 500', 'Leave nothing for tomorrow', '- Nobody objected', 'cannot do'];
  f.write(monday, before.join('\n'));
  const p = f.preview();
  const result = await f.gate.apply(p, reply(op('replace', { file: p.files[0]!.id, text: after.join('\n') }),
    { ...f.create, folder: p.folders[0]!.id }), f.control);
  assert.deepEqual(result.entries.map(e => e.state), ['applied', 'applied']);
  assert.deepEqual(result.entries[0]!.replacements, before.map((line, i) =>
    ({ before: line, after: after[i], beforeLine: i + 1, afterLine: i + 1 })));
  assert.equal(f.read(monday), after.join('\n'));
  const again = new FileGate(f.options);
  const run = again.history()[0]!;
  assert.deepEqual(run, result);
  await assert.rejects(again.undoEntry(run, f.control, -1));
  const undone = await again.undoEntry(run, f.control, 0);
  assert.deepEqual(undone.entries.map(e => e.state), ['undone', 'applied']);
  assert.equal(f.read(monday), before.join('\n'));
  assert.equal(f.read('Shop/Handoff.md'), f.create.text);
  await assert.rejects(again.undoEntry(run, f.control, 1));
});

test('type changes, value loss, public intent and look-alike properties are not remembered', t => {
  const f = fixture(t);
  const note = (s: string) => '---\n' + s + '\n---\nBody';
  for (const [before, after] of [
    ['owner: Ana, Bob', 'owner: Ana'], ['tags: shop', 'tags: [new]'], ['tags: shop', 'tags: new'],
    ['description: A long description', 'description: x'], ['owner: Ana # keep', 'owner: Ana'],
    ['status: draft', 'status: publish'], ['status: draft', 'status: public'], ['status: draft', 'status: shared'],
    ['status: draft', 'status: Published'], ['status: draft', '\u0440ublish: yes'],
  ] as const) {
    const edit = prepare(note(before), 'replace', note(after), [], f.host.parseYaml);
    assert.ok(edit.reasons.some(reason => reason.includes(after.split(':')[0]!)), after);
    assert.deepEqual(edit.allowProperties, []);
  }
  for (const prior of [{ project: { course: 'math' } }, { project: 12 }, { project: true }]) {
    const edit = prepare(note('project: before'), 'replace', note('project: x'), [], s =>
      s.includes('before') ? prior : { project: 'x' });
    assert.ok(edit.reasons.length);
  }
  const edit = prepare(note('owner: Ana'), 'replace', note('owner: Kim'), [], f.host.parseYaml);
  assert.deepEqual(edit.replacements, [{ property: 'owner', before: 'owner: Ana\n', after: 'owner: Kim\n' }]);
});

test('ordinary names and property names survive appends; report protected selections by name', async t => {
  const f = fixture(t);
  const contents = '---\n# Keep this\n' + ['name[1]', 'a/b', 'a+b', '\u{1f6f6}', 'why?', "Ana’s", "Ana's", '_first']
    .map(name => name + ': normal').join('\n') + '\n---\nBody';
  const paths = ['Rules', 'House-rules', 'Travel-agent', 'People_skills', 'Instructions', 'Cursor-notes',
    'Ana’s plan', 'A+B', '50%'].map(n => 'Shop/' + n + '.md');
  paths.forEach(path => f.write(path, contents));
  const bad = ['Shop/AGENTS copy.md', 'Shop/CLAUDE 1.md', 'Shop/Page.md'];
  bad.forEach(path => f.write(path, '---\ncrosscheck: 1\n---\nPage'));
  const p = f.preview([...paths, ...bad]);
  assert.deepEqual(p.files.map(o => o.path), paths);
  assert.deepEqual(p.skipped?.map(o => o.path), bad);
  assert.match(p.skipped![2]!.message, /crosscheck/);
  assert.ok(!JSON.stringify(f.gate.packet(p, f.control)).includes('AGENTS'));
  const result = await f.gate.apply(p, reply(...p.files.map(file => ({ ...f.append, file: file.id }))), f.control);
  assert.ok(result.entries.every(entry => entry.state === 'applied'));
  paths.forEach(path => assert.equal(f.read(path), contents + '\n' + f.append.text));
  for (const name of ['AGENTS copy.md', 'CLAUDE 1.md']) {
    const q = f.preview();
    await assert.rejects(f.gate.apply(q, reply({ ...f.create, name, folder: q.folders[0]!.id }), f.control), /reserved/);
  }
});

test('Finder metadata is not a prior setup; a missing key has a clear recovery message', t => {
  const f = fixture(t);
  const history = join(f.dir, 'fresh');
  mkdirSync(history, { mode: 0o700 });
  writeFileSync(join(history, '.DS_Store'), '');
  assert.deepEqual(new FileGate({ ...f.options, history }).history(), []);
  unlinkSync(join(history, 'key'));
  assert.throws(() => new FileGate({ ...f.options, history }), /history key is missing/);
});
