import assert from 'node:assert/strict';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FileGate } from '../../src/agent-files';
import { prepare } from '../../src/agent-files/prose';
import { fixture, monday, op, reply, test } from './fixture';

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

test('only narrow comparison and resolved local note spellings pass', async t => {
  const f = fixture(t);
  f.write('Shop/notes.md', '# Part two');
  for (const line of ['x < 4', 'x <4', 'x <',
    '![[notes]]', '![[notes.md]]', '![[notes#Part two]]']) {
    const p = f.preview();
    const result = await f.gate.apply(p, reply({ ...f.append, file: p.files[0]!.id, text: line }), f.control);
    assert.equal(result.entries[0]!.state, 'applied', line);
  }
  for (const line of ['x <word', '<http://example.org>', '<https://example.org/2#foo>', '<https://example.org/ 2>', '<https://example.org/"x">',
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
  const before = ['Pay Ana 50', 'Meet Dan today', 'Owe Ben 50', 'Leave the house now'];
  const after = ['Pay Andrea 50', 'Meet Dylan today', 'Owe Ben 500', 'Leave the house tomorrow'];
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
  await assert.rejects(again.undoEntry(run, f.recovery, -1));
  const undone = await again.undoEntry(run, f.recovery, 0);
  assert.deepEqual(undone.entries.map(e => e.state), ['undone', 'applied']);
  assert.equal(f.read(monday), before.join('\n'));
  assert.equal(f.read('Shop/Handoff.md'), f.create.text);
  await assert.rejects(again.undoEntry(run, f.recovery, 1));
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

test('replacement pairs need enough visible words in order, and ambiguous neighbors wait', () => {
  waits('- Pay rent 900\n- Call Bob\n- Buy milk\n', '- Call Bob at 4\n- Buy bread\n- Rest\n');
  waits('Pay rent 900\nCall Bob\n', 'The weather is nice\nCall Bob\n');
  waits('Pay Ana 50 by Friday at the shop', 'Pay');
  waits('alpha beta gamma delta', 'delta gamma beta alpha');
  waits('- No', '- Nobody objected');
  waits('Call Bob\nBuy milk', 'Call Ben\nBuy bread');
  waits('Call Bob', 'New\nCall Ben');
  waits('Call Bob', 'Call Ben\nNew');
  waits('Call\nCall\nEnd', 'Call\nNew\nEnd');
  waits('Owner: Ana', 'Owner:');
  for (const [before, after] of [['Meet Dan', 'Meet Dylan'], ['Owe 50', 'Owe 500'],
    ['Leave now', 'Leave nothing for tomorrow'], ['can do', 'cannot do'],
    ['- [ ] Call', '- [x] Call'], ['alpha beta gamma delta', 'alpha x gamma y']] as const) {
    assert.deepEqual(prepare(before, 'replace', after, []).reasons, [], after);
  }
  const edit = prepare('# Plan\nPay Ana 50\n', 'replace', '# Plan\nNew intro.\nPay Ana 60', []);
  assert.deepEqual(edit.reasons, []);
  assert.equal(edit.text, '# Plan\nNew intro.\nPay Ana 60\n');
  assert.deepEqual(edit.replacements, [{ before: 'Pay Ana 50', after: 'Pay Ana 60', beforeLine: 2, afterLine: 3 }]);
  assert.equal(prepare('Pay Ana 50\r\n', 'replace', 'Pay Ana 60', []).text, 'Pay Ana 60\r\n');
});

test('overflow cells, hidden continuations and collapsed callouts wait', () => {
  const table = '| a | b |\n|---|---|\n| 1 | 2 |';
  waits(table, table + '\n| 3 | 4 | words |');
  waits(table, table.replace('1 | 2', '1 |  '));
  waits('[^x]: old', '[^x]: old\nwords');
  waits('> [!note]- Old\n> a\n', '> [!note]- Old\n> a\n> words');
  for (const lead of ['\x60%%\x60 a', '\\%%', '%%%']) {
    const before = lead + '\n%%\nb\n';
    waits(before, before + 'words\n');
  }
  assert.deepEqual(prepare('[^x]: old', 'append', '\nOutside', []).reasons, []);
});

test('new labels must not conceal old visible words or new unverified targets', () => {
  for (const text of ['[[words now|ok]]', '[[LF#words|ok]]', '[[Pay Ana|x]]', '[fine](https://a.example/Pay-Ana-50)']) {
    assert.ok(prepare('Pay Ana 50', 'append', text, []).reasons.length, text);
  }
  for (const text of ['Note [[Pay Ana|x]] 50', '[fine](https://a.example/Pay-Ana-50)',
    'Pay [[Ana|x]] 50', 'Pay [fine](https://a.example/Ana) 50']) {
    assert.ok(prepare('Pay Ana 50', 'replace', text, [], undefined, [], () => true).reasons.length, text);
  }
  assert.deepEqual(prepare('End', 'append', '[[Plan|overview]]', [], undefined, [], name => name === 'Plan').reasons, []);
  assert.deepEqual(prepare('End https://example.org/plan', 'append', '[Plan](https://example.org/plan)', []).reasons, []);
});

test('ordinary additions outside closed fences, tab lists and standalone rules apply', () => {
  for (const note of ['- Step\n  ~~~\n  example\n  ~~~\n\nText\n', '> ~~~\n> example\n> ~~~\n\nText\n',
    '> [!note]\n> ~~~\n> example\n> ~~~\n\nText\n', '- a\n\t- b\n']) {
    assert.deepEqual(prepare(note, 'append', 'Call Ana.', []).reasons, [], note);
  }
  const rule = prepare('Meeting', 'append', '---', []);
  assert.deepEqual(rule.reasons, []);
  assert.equal(rule.text, 'Meeting\n\n---');
  const former = '- a\n\t- Call Ana';
  assert.deepEqual(prepare(former, 'replace', former.replace('Ana', 'Bob'), []).reasons, []);
});

test('retry per-file Undo after closing the editor; skipped preview notes stay local', async t => {
  const f = fixture(t);
  f.busy.add('Shop/April/Plan.md');
  const p = f.preview(['Shop/Missing.md', monday, 'Shop/April/Plan.md']);
  assert.deepEqual(p.files.map(file => file.path), [monday]);
  assert.deepEqual(p.skipped?.map(file => file.path), ['Shop/Missing.md', 'Shop/April/Plan.md']);
  const run = await f.apply(f.append, f.create);
  f.busy.add(monday);
  const retry = await f.gate.undoEntry(run, f.recovery, 0);
  assert.equal(retry.entries[0]!.state, 'conflict');
  assert.match(retry.entries[0]!.message!, /Close the note/);
  f.busy.delete(monday);
  const done = await f.gate.undoEntry(retry, f.recovery, 0);
  assert.deepEqual(done.entries.map(e => e.state), ['undone', 'applied']);
});

test('empty properties can be filled; only tags and aliases may preserve a scalar in a list', t => {
  const f = fixture(t);
  for (const [before, after] of [['tags:', 'tags: [new]'], ['owner:', 'owner: Ana'],
    ['tags: shop', 'tags: [shop, new]'], ['aliases: old', 'aliases: [new, old]']] as const) {
    const wrap = (s: string) => '---\n' + s + '\n---\nBody';
    assert.deepEqual(prepare(wrap(before), 'replace', wrap(after), [], f.host.parseYaml).reasons, []);
  }
  for (const name of ['owner', 'course']) {
    assert.ok(prepare('---\n' + name + ': Ana\n---\nBody', 'replace', '---\n' + name + ': [Ana]\n---\nBody', [],
      f.host.parseYaml).reasons.length);
  }
});

test('common note names are distinct from instruction copies and versions', t => {
  const f = fixture(t);
  const ordinary = ['Meeting – June', 'Q3 = plan', '$ budget', '_inbox', '会议，六月'].map(name => 'Shop/' + name + '.md');
  const reserved = ['AGENTS (copy)', 'AGENTS-guide', 'AGENT_GUIDE', 'SKILL-v2', 'copilot instructions'].map(name => 'Shop/' + name + '.md');
  for (const name of [...ordinary, ...reserved]) f.write(name, 'Body');
  const p = f.preview([...ordinary, ...reserved]);
  assert.deepEqual(p.files.map(e => e.path), ordinary);
  assert.deepEqual(p.skipped?.map(e => e.path), reserved);
});

test('large paragraphs wait before a synchronous parser step; timed-out work never applies', t => {
  const start = performance.now();
  const long = '[a]('.repeat(32768);
  assert.match(prepare('', 'replace', long, []).reasons.join(), /long or complex/);
  const elapsed = performance.now() - start;
  t.diagnostic('128 KiB bounded check: ' + elapsed.toFixed(1) + ' ms');
  assert.ok(elapsed < 1000);
  let time = 0;
  t.mock.method(performance, 'now', () => time += 500);
  assert.match(prepare('Plan', 'append', 'Ordinary', []).reasons.join(), /long or complex/);
});

test('a callout needs a blank line and a new block; earlier closed comments stay local', () => {
  for (const sign of ['-', '+', '']) {
    const start = '> [!note]' + sign + ' Old notes\n> Call Bob\n';
    for (const addition of ['Call Ana at 4.', '- [ ] Call Ana.', '> More', '\n> More']) {
      assert.ok(prepare(start, 'append', addition, []).reasons.length, addition);
    }
    for (const addition of ['\nCall Ana at 4.', '\n# New block\nCall Ana.']) {
      assert.deepEqual(prepare(start, 'append', addition, []).reasons, []);
    }
    assert.deepEqual(prepare(start + '\n# Next\nText', 'append', 'Call Ana.', []).reasons, []);
  }
  assert.deepEqual(prepare('%% private %%\n\nBody', 'append', 'Visible', []).reasons, []);
  assert.deepEqual(prepare('%%\nprivate\n%%\n\nBody', 'append', 'Visible', []).reasons, []);
});

test('odd or ambiguous comment pairs require review for any body edit', () => {
  for (const before of [
    'Press \x60 to open.\n\n%%\nold, press \x60 again\n',
    'a \\\x60 b\n\n%%\nc \\\x60 d\n', 'a \x60\x60\x60 b\n\n%%\na \x60\x60\x60\n',
    '[menu](https://a.example/%%20)\n\n%%\nold\n', 'Inline \x60%% text %%\x60\n',
    '~~~\n%% private %%\n~~~\n', '[menu](https://a.example/%%20/%%20)\n',
  ]) {
    assert.ok(prepare(before, 'append', 'Call Ana', []).reasons.length, before);
    waits(before, 'Call Ana\n' + before);
  }
});

test('complex table cells and tables in lists always need review', () => {
  for (const head of ['| [[LF\\|Plan]] | Cost |', '| \x60a|b\x60 | Cost |', '- | Plan | Cost |']) {
    const indent = head.startsWith('-') ? '  ' : '';
    const before = head + '\n' + indent + '|---|---|\n' + indent + '| June | 20 |\n';
    for (const addition of ['| July | 30 | words |', '| July | 30 |']) {
      assert.ok(prepare(before, 'append', indent + addition, []).reasons.length, head);
    }
    waits(before, before.replace('20', '30'));
    assert.deepEqual(prepare(before, 'append', '\nOutside the table.', []).reasons, []);
  }
});

test('a replacement cannot match a different original line as well or better', () => {
  waits('- Pay Ana 50\n- Pay Bob 50', '- Pay Bob 60\n- Pay Cy 50');
  waits('- Pay Ana 50 euro\n- Pay Bob 50 euro', '- Pay Bob 60 euro\n- Pay Cy 50 euro');
  waits('- Pay Ana 50 euro\n- Pay Bob 50 euro', '- Pay Ana 50 euro\n- Pay Cy 50 euro');
  waits('- Call Ana about the plan\n- Call Bob about the plan', '- Call Bob about the new plan\n- Call Di about the plan');
  waits('| who | sum | due |\n|---|---|---|\n| Ana | 50 | June 1 |\n| Bob | 50 | June 1 |',
    '| who | sum | due |\n|---|---|---|\n| Bob | 60 | June 1 |\n| Cy | 50 | June 1 |');
  waits('- [ ] Email Ana 2026-12-30\n- [ ] Email Bob 2026-12-30',
    '- [ ] Email Bob 2026-12-31\n- [ ] Email Cy 2026-12-30');
  waits('Pay Ana 50 today', 'Pay Ana 50 today or later\nPay Ana 60 today');
  assert.deepEqual(prepare('Pay Bob 50', 'replace', 'Pay Bob 60', []).reasons, []);
});

test('common web terms and years are not enough to infer concealed words', () => {
  for (const [before, link] of [
    ['See the list', '[Menu](https://shop.example/the-menu)'],
    ['www is old', '[Menu](https://www.shop.example/a)'],
    ['Plan for 2026', '[Menu](https://shop.example/2026/menu)'],
  ] as const) assert.deepEqual(prepare(before, 'append', link, []).reasons, [`Check the web address: ${/\((.*)\)/.exec(link)![1]}`]);
  waits('Pay Ana 50 today', 'Pay today [fine](https://a.example/Ana50)');
  waits('Pay Ana 50 today', 'Pay today [fine](https://a.example/%41na-50)');
});

test('at least 200 typical list items and table rows fit the check', t => {
  for (const kind of ['tasks', 'table']) {
    const rows = Array.from({ length: 200 }, (_, i) => kind === 'tasks' ?
      '- [ ] Review the project handoff notes for week ' + i : '| Review project handoff notes | Week ' + i + ' |');
    const body = (kind === 'tasks' ? '' : '| Task | Week |\n|---|---|\n') + rows.join('\n');
    assert.ok(body.length > 8192);
    const started = performance.now();
    const edit = prepare(body, 'append', kind === 'tasks' ? '- [ ] Next review' : '| Next review | Week 201 |', []);
    t.diagnostic(kind + ': ' + body.length + ' bytes, ' + (performance.now() - started).toFixed(1) + ' ms');
    assert.deepEqual(edit.reasons, []);
  }
});
