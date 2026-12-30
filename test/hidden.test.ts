import assert from 'node:assert/strict';
import test from 'node:test';
import { countHidden, hiddenCharacters, markedText } from '../src/hidden';

test('ordinary emoji, scripts and line breaks do not count', () => {
  for (const text of [
    'Plain text, café, 10 € – "yes".', 'A\n\tB\r\nC', '12\u00a0000 €', 'Prêt\u202f?', '全角\u3000空白',
    '❤️ ✈︎ 1️⃣ #️⃣ 👍🏽 👩🏽‍💻 👨‍👩‍👧 🏳️‍🌈 🏴‍☠️ ❤️‍🔥 🇫🇷 ⛹🏽‍♂️', '🏴󠁧󠁢󠁥󠁮󠁧󠁿 🏴󠁧󠁢󠁳󠁣󠁴󠁿 🏴󠁧󠁢󠁷󠁬󠁳󠁿',
    'می\u200cروم فردا', 'کتاب\u200cها', 'PDF\u200cها', 'ه\u200d.', 'क्\u200dष और क्\u200cष', 'ക്\u200d', 'ශ්\u200dරී', 'র\u200d্যাব',
    'ភាសា\u200bខ្មែរ', 'ภาษา\u200bไทย', 'ᠮᠣᠩᠭᠣᠯ\u180bᠠ', '葛\u{e0100}城市', 'هل أنت قادم؟', 'פגישה מחר ב-10', 'كَتَبَ', '\u0601١٢',
  ]) assert.deepEqual(hiddenCharacters(text), [], text);
});

test('what does not show, or turns text around, is found with its place, code and kind', () => {
  assert.deepEqual(hiddenCharacters('a\u202eb\u{e0041}c\u0007'), [
    { index: 1, length: 1, code: 'U+202E', kind: 'direction' }, { index: 3, length: 2, code: 'U+E0041', kind: 'invisible' }, { index: 6, length: 1, code: 'U+0007', kind: 'control' },
  ]);
  for (const [text, count] of [
    ['a\u200bb', 1], ['a\u200cb', 1], ['a\u200db', 1], ['\u2060', 1], ['\ufeff', 1], ['co\u00adop', 1], ['\u3164', 1], ['\u2800', 1], ['a\ufe0f', 1], ['a\rb', 1], ['\u2028', 1],
    ['\u200e\u200f\u061c', 3], ['\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069', 9],
    // In a row, or after a flag that is none, they are not writing but a message.
    ['می\u200c\u200c\u200cروم', 3], ['👍\ufe0f\ufe0f\ufe0f', 2], ['葛\u{e0100}\u{e0101}\u{e0102}', 2], ['🏴\u{e0067}\u{e0062}\u{e0041}\u{e007f}', 4], ['👩\u200d\u200d', 2],
  ] as const) assert.equal(hiddenCharacters(text).length, count, JSON.stringify(text));
});

test('a display copy names them, and only them', () => {
  assert.equal(markedText('Pay \u202eana\u202c 👩🏽‍💻'), 'Pay [U+202E]ana[U+202C] 👩🏽‍💻');
  assert.equal(markedText('می\u200cروم'), 'می\u200cروم');
});

test('counts are per place and kind', () => {
  assert.deepEqual(countHidden([[{ place: 'a' }, 'x'], [{ place: 'b' }, '\u200b\u202e\u200b']]), [{ place: 'b', kind: 'direction', count: 1 }, { place: 'b', kind: 'invisible', count: 2 }]);
});

test('a long text of them stays quick', () => {
  for (const text of ['\u200b'.repeat(300000), 'ا\u200c'.repeat(150000), '👩\u200d'.repeat(75000)]) {
    // Processor time, not the clock: a busy computer makes only the second one longer.
    const before = process.cpuUsage();
    hiddenCharacters(text);
    const { user, system } = process.cpuUsage(before), spent = (user + system) / 1000;
    assert.ok(spent < 750, `${spent} ms`);
  }
});
