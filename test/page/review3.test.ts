// Third review: cases originally reported against 742cb8c.
// The same inputs now live in a single literal block, not a quoted Markdown layout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engine } from '../../src/page/engine';
import { store, restore } from '../../src/page/markdown';

const F = '```', JS = '`$= window.RAN=1`', IMG = '![x](https://example.com/a.png)';
function exactBlock(text: string) {
  const rows = store(text).split('\n');
  const mark = rows.at(-1)!;
  assert.equal(rows[0], mark + 'crosscheck-answer');
  assert.ok(mark.length >= 4 && !text.includes(mark));
  assert.doesNotMatch(rows.slice(2, -1).join('\n'), /`\$?=|<%|::/);
  assert.equal(restore(rows), text);
}
const S = (decided = '', open = '', next = '') => ['---', 'crosscheck: 1', '---', '# P', '', '## Goal', 'G', '',
  '## Decided', decided, '', '## Open', open, '', '## Next', next, '', '## Thread', ''].join('\n');
const read = (text: string) => { const p = engine.parse(text); assert.ok(p.ok, p.ok ? '' : p.why); return p.page; };

test('1 a fence on a "2." line straight after text does not leave an image live', () =>
  exactBlock(`text\n2. ${F}js\n   ${IMG}\n\n   x\n   ${F}`));
test('2 a script in a code block that starts on a bullet', () => exactBlock(`- ${F}js\n  a\n  ${JS}\n  ${F}`));
test('2 a script in a code block after a wide bullet', () => exactBlock(`-      ${F}js\n       a\n       ${JS}\n       ${F}`));
test('3 a script in a code block with three backticks inside a line', () => exactBlock(`${F}js\nconst a = '${F}';\n${JS}\n${F}`));
test('3 a script in a code block with a fence on a bullet inside it', () => exactBlock(`${F}js\n- ${F}\n${JS}\n${F}`));
test('4 HTML after a backtick left open on the line above', () =>
  exactBlock('a `\nb `<div style="background-image:url(https://example.com/a.png)">` c'));
test('4 a Dataview expression after a backtick left open on the line above', () =>
  exactBlock('a `\nx `y` = 40+2 `z` c'));

const exact: Record<string, string> = {
  'a fence four spaces under a nested bullet': '1. Setup\n    - Run:\n        ```python\n        return x![0]\n        ```',
  'a fence two levels down': '1. A\n   - B:\n\n       ```js\n       if (a < b) return vec![1]\n       ```',
  'an indented block': 'Run:\n\n    make 100%%\n    vec![1] <a>',
  'inline tags': 'Use the `<script>` tag.', 'an inline macro': 'Use `vec![1]`.', 'inline percent signs': 'Use `100%%`.', 'an inline colour': 'Use `color: #fff`.',
};
for (const [name, text] of Object.entries(exact)) test('5 code is shown as written: ' + name, () => exactBlock(text));

test('6 the bullet after a code block on a nested bullet is not turned into code', () => {
  exactBlock('- Step\n  - ```js\n    x=1\n    ```\n  - next **bold**\n- After');
});
test('7 a link under an item is still read when code comes first', () => {
  const page = read(S('- a ^d1\n  ```js\n  x\n  ```\n  - rests on [[#^n1]]',
    '- Which plan? ^q1\n  ```js\n  x\n  ```\n  - answered: Paid', '- n ^n1'));
  assert.deepEqual(page.decisions[0]!.restsOn, ['n1']);
  assert.equal(page.questions[0]!.answer, 'Paid');
});
