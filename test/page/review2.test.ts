// Second review, commit aefa9d4. Each case fails there. Numbers match reviewer_page_engine_2.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memory } from './memory';
const engine = memory();

const T = { by: 'Codex', at: '2026-12-29 09:14', question: 'Why?' };
const R = { device: 'dock', until: '2026-12-29T10:14:00Z' };
const S = (decided = '', open = '', next = '') => ['---', 'crosscheck: 2', '---', '# P', '', '## Goal', 'G', '',
  '## Decided', decided, '', '## Open', open, '', '## Next', next, '', '## Thread', ''].join('\n');
const read = (text: string) => { const p = engine.parse(text); assert.ok(p.ok, p.ok ? '' : p.why); return p.page; };
const saved = (question: string) => { const r = engine.begin(S(), { ...T, question }, R); assert.ok(r.ok); return read(r.text).turns[0]!.question; };

const code: Record<string, string> = {
  'Java generics': '```java\nMap<Object, List<Source>> m;\n```',
  'HTML tags': '```html\n<img src="logo.png">\n<script src="a.js"></script>\n```',
  'MySQL names': '```sql\nUPDATE t SET `price` = 5 WHERE `id` = 1\n```',
  'Rust macros': '```rust\nlet g = vec![[0; 3]; 3];\n```',
  'a line starting with =': '```sql\nON a.id\n  = b.id\n```',
  'an unlabelled block': '```\n#include <stdio.h>\ngit clone <your-repo>\nprintf("100%%");\nvec![1]\n```',
};
for (const [name, text] of Object.entries(code)) test('1 code in a question is saved as written: ' + name, () => assert.equal(saved(text), text));

test('2 a tab-indented closer ends a list fence', () => {
  assert.equal(engine.parse(S('- Run this ^d1\n- ```js\n\tx\n\t```', '- q ^q1')).ok, true);
});
test('2 a tab after the bullet and a tab-indented closer keep the headings', () => {
  assert.equal(engine.parse(S('-\t```js\n\tx\n\t```\n- real ^d1', '- q ^q1', '- ```js\n  y\n  ```')).ok, true);
});
test('2 refuse a list fence left open, even if a later item contains a fence', () => {
  assert.equal(engine.parse(S('- ```js\n  x', '- q ^q1', '- ```js\n  y\n  ```')).ok, false);
});
test('4 text after a code block that starts on a list marker is not turned into code', () => {
  const input = '1. ```bash\n   npm i\n   ```\n2. Then **edit** the file';
  assert.equal(saved(input), input);
});
test('7 a generated ID does not differ from the user\'s ID only by case', () => {
  const r = engine.begin(S('- first ^D1\n- second'), T, R); assert.ok(r.ok);
  assert.doesNotMatch(r.text, /\^d1\b/);
});
