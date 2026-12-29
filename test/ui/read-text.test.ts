import assert from 'node:assert/strict';
import test from 'node:test';
import { readText, type Part } from '../../src/ui/read-text';

/** The parts as short tags, to compare at a glance. */
const show = (text: string) => readText(text).map((p: Part) => 'open' in p ? `<${p.open}${p.level ? `:${p.level}` : ''}${p.start !== undefined && p.start !== 1 ? `:${p.start}` : ''}${p.name ? `:${p.name}` : ''}${p.href ? ` ${p.href}${p.hidden ? ' shown' : ''}` : ''}>` : 'close' in p ? `</${p.close}>` : text.slice(p.from, p.to)).join('');
const is = (text: string, want: string) => assert.equal(show(text), want);

test('the constructs AI tools use', () => {
  is('One.\nTwo.\n\nThree.', '<p>One.\nTwo.</p><p>Three.</p>');
  is('## Plan ##\nText', '<heading:2>Plan</heading><p>Text</p>');
  is('**bold** and *it* and ***both*** and `a*b*`', '<p><strong>bold</strong> and <em>it</em> and <both>both</both> and <code>a*b*</code></p>');
  is('**bold *it***', '<p><strong>bold <em>it</em></strong></p>');
  is('__b__ _i_ snake_case_name', '<p><strong>b</strong> <em>i</em> snake_case_name</p>');
  is('- a\n- b\n  - c\n    more\n- d', '<ul><li><p>a</p></li><li><p>b</p><ul><li><p>c\nmore</p></li></ul></li><li><p>d</p></li></ul>');
  is('3. a\n4. b', '<ol:3><li><p>a</p></li><li><p>b</p></li></ol>');
  is('- a\n\n  second\n\nafter', '<ul><li><p>a</p><p>second</p></li></ul><p>after</p>');
  is('```js\na  <b>\n\n  c\n```\nx', '<code-block:js>a  <b>\n\n  c\n</code-block><p>x</p>');
  is('- a\n  ```\n  x\n    y\n  ```', '<ul><li><p>a</p><code-block>x\n  y\n</code-block></li></ul>');
  is('| a | b |\n|---|:-:|\n| 1 | **2** |\n\nx', '<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td><strong>2</strong></td></tr></table><p>x</p>');
});

test('ordinary writing that looks like Markdown', () => {
  is('2 * 3 * 4 = 24', '<p>2 * 3 * 4 = 24</p>');
  is('It costs $5\n1986. A good year', '<p>It costs $5\n1986. A good year</p>');
  is('a | b', '<p>a | b</p>');
  is('* * *', '<p>* * *</p>');
  is('#tag and # not', '<p>#tag and # not</p>');
  is('\\*not\\* \\# C:\\dir', '<p>*not* # C:\\dir</p>');
});

test('nothing it does not know is dropped', () => {
  for (const text of ['> quoted', '<b>x</b> <img src=x onerror=alert(1)>', '![alt](file.png)', '![[Other note]]', '[[Harbor plan]]', '`= this.file`', '%% hidden %%', '[a]: https://example.com', '[^1]', '~~no~~', '==mark==', '<!-- x -->']) {
    if (text === '`= this.file`') is(text, '<p><code>= this.file</code></p>'); else assert.equal(show(text).replace(/<\/?(p|a)( [^>]*)?>/g, ''), text);
  }
  is('| a |\n|---|\n| 1 | 2 | 3 |', '<table><tr><th>a</th></tr><tr><td>1 | 2 | 3</td></tr></table>');
  is('```\nnever closed', '<code-block>never closed</code-block>');
});

test('links', () => {
  is('See https://example.com/a_b_c.', '<p>See <a https://example.com/a_b_c>https://example.com/a_b_c</a>.</p>');
  is('(https://example.com/x(1))', '<p>(<a https://example.com/x(1)>https://example.com/x(1)</a>)</p>');
  is('[plans](https://example.com/plans)', '<p><a https://example.com/plans shown>plans</a></p>');
  is('[https://example.com](https://example.com)', '<p><a https://example.com/>https://example.com</a></p>');
  is('[https://bank.example](https://evil.example)', '<p><a https://evil.example/ shown>https://bank.example</a></p>');
  is('[see https://example.com now]', '<p>[see <a https://example.com/>https://example.com</a> now]</p>');
  is('<https://example.com>', '<p><a https://example.com/>https://example.com</a></p>');
  // Cyrillic letters in place of Latin ones.
  is('https://еxample.com', '<p><a https://xn--xample-2of.com/ shown>https://еxample.com</a></p>');
  for (const bad of ['[x](javascript:alert(1))', '[x](obsidian://open)', '[x](file:///etc/passwd)', '[x](Other note)', '[x](data:text/html,x)', '[x](//example.com)']) is(bad, `<p>${bad}</p>`);
  assert.doesNotMatch(show('https://bank.example@evil.example/'), /<a/);
});

/** Every character is either in a slice, in order, or one of the few marks that were read. */
function complete(text: string) {
  const parts = readText(text), open: string[] = [], names: string[] = [];
  let at = 0, missed = '';
  for (const p of parts) {
    if ('open' in p) { open.push(p.open); if (p.name) names.push(p.name); } else if ('close' in p) assert.equal(open.pop(), p.close, 'tags cross');
    else { assert.ok(p.from >= at && p.to >= p.from, 'out of order or shown twice'); missed += text.slice(at, p.from); at = p.to; }
  }
  assert.deepEqual(open, []);
  missed += text.slice(at);
  // The name of a code block is shown above it, so it is not lost.
  for (const name of names) { assert.ok(missed.includes(name)); missed = missed.replace(name, ''); }
  return missed;
}

test('any text: well formed, in order, and only marks are left out', () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const bits = ['*', '**', '***', '_', '__', '`', '``', '```', '~~~', '[', ']', '](', '](https://example.com/a)', '![', 'https://example.com', '<', '>', '\n', '\n\n', '    ', '  ', '- ', '1. ', '# ', '|', '|---|', '\n|---|---|\n', '\\', 'word', 'ä', '😀', ' ', '\t', '\r\n', '(', ')', '.'];
  for (let i = 0; i < 40000; i++) {
    const text = Array.from({ length: 1 + random(25) }, () => bits[random(bits.length)]).join('');
    const missed = complete(text).replace(/https:\/\/example\.com(\/a)?/g, '');
    assert.doesNotMatch(missed, /word|ä|😀/, JSON.stringify(text));
  }
});

test('huge and hostile text is read in time that grows with its length', () => {
  const n = 200000;
  const cases = ['*', '_', '**a ', '*a ', '*a **b ', '***a ', 'a*** ', '[', ']', '[](', '[](http://', '[a](https://example.com/', '![', '`', '`a``b', '\\', '|', '| a ', '- ', '> ', '#', '# a\n', '- a\n', '1. a\n', '```\n', '~~~~x\n', 'a|b\n|-|-|\n', '|-', ' ', '\t', 'https://', 'https://a.b/( ', 'http://a.b/)', '<https://', 'a\n', '\n', '\r\n', '*[', '[*', '*_', 'word '];
  for (const unit of cases) {
    const text = unit.repeat(Math.ceil(n / unit.length)), start = performance.now(), parts = readText(text), took = performance.now() - start;
    assert.ok(took < 1000, `${JSON.stringify(unit)} took ${Math.round(took)} ms`);
    assert.ok(parts.filter(p => 'open' in p).length < 4200, `${JSON.stringify(unit)} made too many elements`);
  }
  const nested = Array.from({ length: 3000 }, (_, i) => `${' '.repeat(i * 2)}- x`).join('\n'), both = '*a **b '.repeat(5000) + '** *'.repeat(5000);
  for (const text of [nested, both, `${'*a '.repeat(5000)}${' b*'.repeat(5000)}`]) {
    let deep = 0, deepest = 0;
    for (const p of readText(text)) { if ('open' in p) deepest = Math.max(deepest, ++deep); else if ('close' in p) deep--; }
    assert.ok(deepest < 40, `nested ${deepest} deep`);
  }
});
