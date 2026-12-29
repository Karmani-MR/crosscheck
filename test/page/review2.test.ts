// Second review, commit aefa9d4. Each case fails there. Numbers match reviewer_page_engine_2.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engine } from '../../src/page/engine';
import { inert } from '../../src/page/markdown';

const T = { by: 'Codex', at: '2026-12-29 09:14', question: 'Why?' };
const R = { device: 'dock', until: '2026-12-29T10:14:00Z' };
const S = (decided = '', open = '', next = '') => ['---', 'crosscheck: 1', '---', '# P', '', '## Goal', 'G', '',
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

test('2 a code block in a list item, indented with a tab, leaves the page readable', () => {
  assert.equal(read(S('- Run this ^d1\n- ```js\n\tx\n\t```', '- q ^q1')).questions.length, 1);
});
test('2 a tab after the bullet does not hide the headings that follow', () => {
  const page = read(S('-\t```js\n\tx\n\t```\n- real ^d1', '- q ^q1', '- ```js\n  y\n  ```'));
  assert.deepEqual([page.decisions.some(d => d.id === 'd1'), page.questions.length], [true, 1]);
});
test('2 a list code block ends with its item, as in Obsidian', () => {
  assert.equal(read(S('- ```js\n  x', '- q ^q1', '- ```js\n  y\n  ```')).questions.length, 1);
});
test('3 a maths block in a list item leaves the page readable', () => {
  assert.equal(read(S('- Formula ^d1\n- $$\n  x\n  $$', '- q ^q1')).questions.length, 1);
});
test('4 text after a code block that starts on a list marker is not turned into code', () => {
  const out = inert('1. ```bash\n   npm i\n   ```\n2. Then **edit** the file').split('\n');
  const at = out.findIndex(l => l.startsWith('2. Then'));
  assert.equal(out.slice(0, at).filter(l => /^\s*(?:\d+\. )?`{3,}/.test(l)).length % 2, 0);
});
test('5 a note the user adds to an answer title keeps the answer', () => {
  const b = engine.begin(S(), T, R); assert.ok(b.ok);
  const f = engine.finish(b.text, 't1', T, { state: 'answered', answer: engine.readReply('The answer.', read(b.text)) }); assert.ok(f.ok);
  assert.equal(read(f.text.replace('Codex answered', 'Codex answered (useful!)')).turns[0]!.reply, 'The answer.');
});
test('6 an indented comment marker is example code, not an open comment', () => {
  read(S('See:\n\n    <!-- sample\n\n- a ^d1'));
});
test('7 a generated ID does not differ from the user\'s ID only by case', () => {
  const r = engine.begin(S('- first ^D1\n- second'), T, R); assert.ok(r.ok);
  assert.doesNotMatch(r.text, /\^d1\b/);
});
test('8 a code block starting with == does not start with a Dataview prefix', () => assert.doesNotMatch(inert('```js\n==1\n```'), /js\n=/));
