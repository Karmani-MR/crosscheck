import assert from 'node:assert/strict';
import test from 'node:test';
import { compare, gather, reveal, type Line } from '../../src/ui/agents/lines';

const show = (lines: Line[]) => lines.map(l => ({ same: ' ', added: '+', removed: '-' })[l.kind] + l.text);
const side = (lines: Line[], not: Line['kind']) => lines.filter(l => l.kind !== not).map(l => l.text);

test('an addition at the end, a new note and a removed one show every line', () => {
  assert.deepEqual(show(compare('a\nb', 'a\nb\nc\n')), [' a', ' b', '+c']);
  assert.deepEqual(show(compare(null, '---\nx: 1\n---\n\nText')), ['+---', '+x: 1', '+---', '+', '+Text']);
  assert.deepEqual(show(compare('a\nb\n', null)), ['-a', '-b']);
  assert.deepEqual(compare('', ''), []);
});

test('a replacement that also inserts a line shows both', () => {
  const lines = compare('# Plan\n\nTwelve kayaks, two sizes\nEnd\n', '# Plan\n\nTwelve kayaks, three sizes\nOne trailer\nEnd\n');
  assert.deepEqual(show(lines), [' # Plan', ' ', '-Twelve kayaks, two sizes', '+Twelve kayaks, three sizes', '+One trailer', ' End']);
  const [old, now] = lines.filter(l => l.mark);
  assert.equal(old!.text.slice(...old!.mark!), 'two');
  assert.equal(now!.text.slice(...now!.mark!), 'three');
});

test('both texts can be read back from the lines, whatever changed', () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let round = 0; round < 3000; round++) {
    const text = () => Array.from({ length: random(9) }, () => ['a', 'b', '', 'a b', 'c\r'][random(5)] + '\n').join('') + ['', 'end'][random(2)];
    const before = text(), after = text(), lines = compare(before, after);
    const plain = (s: string) => (s.match(/[^\n]*\n|[^\n]+$/g) ?? []).map(l => l.replace(/\r?\n$/, ''));
    assert.deepEqual(side(lines, 'added'), plain(before));
    assert.deepEqual(side(lines, 'removed'), plain(after));
    assert.deepEqual(gather(lines).flat(), lines);
  }
});

test('a note too large to compare is shown whole', () => {
  const many = (word: string) => Array.from({ length: 2500 }, (_, i) => `${word} ${i}\n`).join('');
  const lines = compare(many('old'), many('new'));
  assert.equal(lines.filter(l => l.kind === 'removed').length, 2500);
  assert.equal(lines.filter(l => l.kind === 'added').length, 2500);
});

test('a changed kind of line break counts as a change', () => {
  assert.deepEqual(show(compare('a\nb\n', 'a\r\nb\n')), ['-a', '+a', ' b']);
  assert.ok(compare('a b  \n', 'a b  \r\n').every(l => !l.mark), 'no word differs, so none is marked');
});

test('unchanged lines are gathered only away from a change', () => {
  const items = gather(compare('1\n2\n3\n4\n5\n6\n7\n8\n', '1\n2\n3\n4\n5\n6\n7\n8\n9\n'));
  assert.equal((items[0] as Line[]).length, 6);
  assert.deepEqual(items.slice(1).map(l => (l as Line).text), ['7', '8', '9']);
});

test('characters that do not show are named, and ordinary text is left alone', () => {
  const codes = (text: string) => reveal(text).flatMap(p => p.code ?? []);
  assert.deepEqual(codes('a\u200bb\u202ec\u00a0d\r\u{e0041}'), ['U+200B', 'U+202E', 'U+00A0', 'U+000D', 'U+E0041']);
  assert.deepEqual(codes('Caf\u00e9 \u2764\ufe0f \u{1f468}\u200d\u{1f469}\u200d\u{1f467} 1\ufe0f\u20e3\tend \u65e5\u672c \u05e9\u05dc\u05d5\u05dd'), []);
  assert.deepEqual(codes('a\u034fb\u180bc\u3164'), ['U+034F', 'U+180B', 'U+3164']);
  assert.equal(reveal('a\u200bb').map(p => p.text).join(''), 'a\u200bb');
});
