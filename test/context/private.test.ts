import assert from 'node:assert/strict';
import test from 'node:test';
import { judge, opening } from '../../src/context/gate';
import { chooseParts } from '../../src/context/parts';
import { hideKeys, personalDetails, unseen } from '../../src/context/private';
import { LIFE } from './people';

const gone = (text: string, ...secrets: string[]) => { const out = hideKeys(text).text; for (const secret of secrets) assert.ok(!out.includes(secret), `${secret} is still in: ${out}`); return out; };
// Put together here, so that nothing in this file looks like a real key to a scanner.
const make = (start: string, size = 32) => start + 'a1B2c3D4e5F6g7H8'.repeat(3).slice(0, size);

test('likely keys are hidden and the text around them stays', () => {
  for (const start of ['sk-', 'pplx-', 'ghp_', 'github_pat_', 'xoxb-', 'hf_', 'npm_', 'AIza']) assert.equal(gone(`Use ${make(start)} for the call.`, make(start)), 'Use [hidden] for the call.');
  assert.equal(gone(`AKIA${'ABCD1234EFGH5678'} rest`, 'ABCD1234'), '[hidden] rest');
  assert.equal(gone('Password: river otter 7\nNext line', 'river', 'otter'), 'Password: [hidden]\nNext line');
  assert.equal(gone('Das Passwort lautet Otter77 heute', 'Otter77').startsWith('Das Passwort lautet [hidden]'), true);
  gone('**Token:** `abc123def`', 'abc123def');
  gone('MY_API_KEY=abc123def', 'abc123def');
  gone('The wifi password is otter77. Restart it.', 'otter77');
  gone('postgres://shop:otter77@db.example.org/x', 'otter77');
  gone('| Site | Password |\n| --- | --- |\n| Shop | otter77 |\n| Bank | heron88 |', 'otter77', 'heron88');
  gone('PIN: 4821', '4821');
  gone('## Recovery codes\n\n- ab12-cd34\n- ef56-gh78\n- ij90-kl12', 'ab12', 'ef56', 'ij90');
  gone('Seed phrase\n\nriver otter heron maple stone cloud amber field north plain light grass', 'river', 'grass');
  gone('Password:\notter77', 'otter77');
  gone(`-----BEGIN PRIVATE KEY-----\n${make('', 40)}\n-----END PRIVATE KEY-----\nafter`, make('', 40));
  gone(`-----BEGIN PRIVATE KEY-----\n${make('', 40)}`, make('', 40));
  gone(`x ${make('', 40)} y`, make('', 40));
});

test('a key cannot be saved from the check by characters that do not show, or by wide letters', () => {
  const key = make('sk-'), broken = `${key.slice(0, 9)}\u200b${key.slice(9)}`;
  assert.equal(hideKeys(`a ${broken} b`).text, 'a [hidden] b');
  assert.equal(hideKeys(`a ${[...key].map(c => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join('')} b`).text, 'a [hidden] b');
  assert.equal(hideKeys('Pass\u00adword: otter77').text, 'Pass\u00adword: [hidden]');
});

test('ordinary text is not taken for a key', () => {
  for (const text of ['The password is stored in the manager.', 'Key ideas: rest and sleep.', 'The key is to start early.', 'Token: a small coin for the ferry', 'Secret of the soup: more fennel',
    'https://example.org/2026/A-Long-Title-About-Boats-2026', 'Tandem-Kayak-Seats-And-Straps-2026.md', '2026-10-02\n2026-10-03\n2026-10-04']) assert.equal(hideKeys(text).keys, 0, `${text} -> ${hideKeys(text).text}`);
});

test('personal details are found by their shape, and a name or an amount is not one', () => {
  for (const { name, text, detail } of LIFE) assert.equal(personalDetails(`${name}\n${text}`).length > 0, detail, name);
  assert.deepEqual(personalDetails('Card 4111 1111 1111 1111'), ['card number']);
  assert.deepEqual(personalDetails('Number 4111 1111 1111 1112'), []);
  assert.deepEqual(personalDetails('IBAN DE89 3704 0044 0532 0130 00 please'), ['bank details']);
  assert.deepEqual(personalDetails('DE88 3704 0044 0532 0130 00'), []);
  assert.deepEqual(personalDetails('ada@exam\u200bple.org'), ['email address']);
});

test('characters that do not show are noticed, emoji and scripts that need joiners are not', () => {
  for (const text of ['a\u200bb', 'a\u202eb', 'a\u{e0041}b', 'a\u00adb', 'a\u0007b']) assert.equal(unseen(text), true, JSON.stringify(text));
  for (const text of ['plain\ttext\r\nnext\u00a0line', '👩‍👩‍👧 ❤️ 1️⃣', 'می‌خواهم', 'क्‍ष']) assert.equal(unseen(text), false, JSON.stringify(text));
});

test('properties that opt out, or that cannot be read, keep a note out', () => {
  const kind = (text: string) => judge(opening(text));
  assert.equal(kind('# Plain'), 'note');
  assert.equal(kind('---\ntags: [a, b]\nlist:\n  - one\n- two\n"quoted key": "x"\n---\n'), 'note');
  assert.equal(kind('---\ncrosscheck-context: true\n---\n'), 'note');
  for (const value of ['false', 'False', '"false"', 'no', 'FALSE # why', '', '0']) assert.equal(kind(`---\ncrosscheck-context: ${value}\n---\n`), 'excluded', value);
  for (const row of ['"crosscheck-context": false', 'Crosscheck-Context: false', '  crosscheck-context: false', 'crosscheck-context : false']) assert.equal(kind(`---\na: 1\n${row}\n---\n`), 'excluded', row);
  assert.equal(kind('---\r\ncrosscheck-context: false\r\n---\r\n'), 'excluded');
  assert.equal(kind('\ufeff---\ncrosscheck-context: false\n---\n'), 'excluded');
  assert.equal(kind('---\ncrosscheck: 1\n---\n'), 'chat');
  for (const text of ['---\ntags: x\nno end', '---\ntags: [x\n---\n', '---\na: 1\na: 2\n---\n', '---\njust words\n---\n', '---\ntitle: "x\n---\n']) assert.equal(kind(text), 'unreadable', text);
  assert.equal(judge('a: 1', () => { throw new Error(); }), 'unreadable');
  assert.equal(judge('a: 1', () => ({ 'crosscheck-context': false })), 'excluded');
});

test('a long note is cut to its fitting parts, with their headings, within the limit', () => {
  const filler = (n: number) => `Words about nothing in particular, number ${n}. `.repeat(60);
  const text = `# Boats\n\n${filler(1)}\n\n## Pumps\n\n### Fuse\n\nThe pump needs a 5 amp fuse.\n\n\`\`\`\n# not a heading\n\`\`\`\n\n## Paint\n\n${filler(2)}\n\n${filler(3)}`;
  const { parts, text: out, shortened } = chooseParts(text, 500, new Map([['fuse', 5], ['pump', 4]]));
  assert.ok(shortened && out.length <= 500);
  assert.ok(out.includes('# Boats\n## Pumps\n### Fuse\nThe pump needs a 5 amp fuse.') && out.includes('[…]'), out);
  assert.equal(parts[0]!.heading, 'Boats > Pumps > Fuse');
  assert.ok(parts[0]!.text.includes('# not a heading'));
  assert.deepEqual(chooseParts('short', 2000, new Map()), { parts: [{ heading: '', text: 'short' }], text: 'short', shortened: false });
  for (const limit of [300, 301, 302, 303, 1000, 6000]) for (const long of ['😀'.repeat(9000), 'x'.repeat(9000), `# ${'h'.repeat(500)}\n${'word '.repeat(3000)}`]) {
    const cut = chooseParts(long, limit, new Map([['word', 1]]));
    assert.ok(cut.text.length <= limit && cut.parts.length > 0, `${cut.text.length} of ${limit}`);
    assert.ok(!/\p{Surrogate}/u.test(cut.text));
  }
});
