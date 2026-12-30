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

test('a password is hidden however it is written down', () => {
  for (const [text, ...secrets] of [
    ['Password Blue-Horse-77', 'Blue', 'Horse'], ['pw: Blue-Horse-77', 'Blue', 'Horse'], ['DB_PASS=Bluehorse77', 'Bluehorse'],
    ['pw: hunter22', 'hunter'], ['pass: hunter2', 'hunter'], ['Password hunter2', 'hunter'], ['login ada, password hunter2.', 'hunter'], ['pin 4821', '4821'], ['my pin is 4821', '4821'], ['pin: 48 21', '48 21'],
    ['pin for the shed 4821', '4821'], ['door code: 4821#', '4821'], ['export PGPASSWORD=hunter2', 'hunter'], ['DB_PASS=hunter2', 'hunter'], ['DB_PASSWORD_PROD=hunter2', 'hunter'], ['dbPassword: "hunter2"', 'hunter'],
    ['tool --password hunter2 --all', 'hunter'], ['tool --password=hunter2', 'hunter'], ['tool --db-pass "river otter"', 'river'], ['tool --token hunter', 'hunter'], ['curl -u name:hunter2 https://example.org', 'hunter'], ['curl -s --user name:hunter https://example.org', 'hunter'],
    ['sshpass -p hunter2 ssh box', 'hunter'], ['mysql -u root -phunter2', 'hunter'], ['<password>hunter2</password>', 'hunter'], ['{"password": "hunter2"}', 'hunter'],
    [`https://hooks.slack.com/${'services'}/T00000000/B00000000/abcdefghijkl`, 'T00000000', 'abcdefghijkl'], [`https://discord.com/api/${'webhooks'}/123/abcdefghijkl`, 'abcdefghijkl'],
    ['Password for the router: hunter', 'hunter'], ["The router password's hunter2", 'hunter'], ['The password is not hunter2 any more', 'hunter'], ['The password is not set, the new password: hunter', 'hunter'],
    ['Token: none, api key: hunter2', 'hunter'], ['postgres://shop:hun/ter@2@db.example.org/x', 'hun', 'ter@2'], ['redis://:hunter@box', 'hunter'], ['password: hun|ter', 'ter'], ['Pass:\nhunter2', 'hunter'],
    ['Mnemonic: river otter heron maple stone cloud amber field north plain light grass', 'river', 'grass'], ['Mnemonic\nriver otter heron maple stone cloud amber field north plain light grass', 'river', 'grass'],
    ['PW hunter22 for the shop', 'hunter'], ['The password was hunter2.', 'hunter'], ['pass hunter2', 'hunter'], ['pin blue42', 'blue'], ['pin: blue42', 'blue'], ['cvv 123', '123'], ['curl -u "name:my hunter" x', 'my', 'hunter'], ['https://example.org/x?token=abc123&y=1', 'abc123'],
    ['| Site | User | Pass |\n| --- | --- | --- |\n| Shop | ada | hunter |', 'hunter'], ['Password:\r\nhunter2\r\n', 'hunter'], ['ab12-cd34\r\nef56-gh78\r\nij90-kl12\r\n', 'ab12', 'ef56', 'ij90'],
    ['password\u00a0hunter2', 'hunter'], ['password:\u3000hunter', 'hunter'], ['Password:\rhunter', 'hunter'], ['**Password** hunter2', 'hunter'], ['The password I use is hunter2', 'hunter'], [`aws key ${'aB3/'.repeat(10)}`, 'aB3/'],
    // What shared memory hides.
    ['passwd is hunter', 'hunter'], ['api key hunter-2', 'hunter'], ['token hunter_2', 'hunter'], ['token: ab12', 'ab12'], ['contraseña: hunter', 'hunter'], ['mot de passe = hunter', 'hunter'], ['network key: hunter', 'hunter'], ['wlan key is hunter', 'hunter'],
    ['secret key: hunter', 'hunter'], ['access key = hunter', 'hunter'], ['backup code: hunter', 'hunter'], ['mnemonic is hunter_2', 'hunter'], ['STRIPE_KEY_LIVE: hunter2', 'hunter'], ['password river-otter', 'river'],
    [`bearer ${'abcdefghijkl'}`, 'abcdefghijkl'], [`x ${'a1b2c3d4e5'.repeat(4)}zq== y`, 'a1b2'], [`x ${'g7h8_i9+k0'.repeat(4)} y`, 'g7h8'],
  ] as const) gone(text!, ...secrets);
  assert.equal(gone('Password hunter2. Then restart.', 'hunter'), 'Password [hidden]. Then restart.');
});

test('a note written to slow the check down does not', () => {
  const size = 200_000, parts = ['a', 'A', '-', '_', '=', ' ', '\t', '"', '1', 'a1', 'aB3', '.', '. ', 'token:', 'token: ', 'token: x, ', 'tokens ', 'password ', 'password is in ', 'password for a ', 'password:', 'pass: x y ', 'pass ', 'pin ', 'pin for a ', 'pin: 1 ',
    'api_', 'key_', 'KEY', 'secret-', '-eyJ', 'eyJ.', '--pass', '--a', '-u a', '-u a:', 'curl ', 'curl -u ', 'mysql ', 'mysql -p ', '://', 'a://', 'a://b:', 'a://b:c', 'basic ', 'basic a', 'Bearer ', '<token>', '?sig=', '-----BEGIN PRIVATE KEY', '-----BEGIN PRIVATE KEY-----', '-----END ',
    'seed ', 'mnemonic: ', 'seed: river ', 'recovery', 'recovery codes ', '| password ', '|', '\n', 'password\n', 'password\r\n', 'a_', '1 mg ', 'a_1.', 'key\n', 'ab12-', 'ab12 cd34\n', 'hooks.slack.com/', '12345678:', 'mot de passe ', '\u200b', '\uff50', "pass's ", 'key('];
  for (const part of parts) {
    const text = part.repeat(Math.ceil(size / part.length)), start = performance.now();
    hideKeys(text);
    const time = performance.now() - start;
    assert.ok(time < 1500, `${JSON.stringify(part)} took ${time.toFixed(0)} ms`);
  }
});

test('ordinary text is not taken for a key', () => {
  for (const text of ['The password is stored in the manager.', 'Key ideas: rest and sleep.', 'The key is to start early.', 'Token: a small coin for the ferry', 'Secret of the soup: more fennel',
    'Please pass the salt.', 'Pin the poster from 2026 on the wall.', 'We pass 1,200 boats a year.', 'Linseed: 20 g', 'Tests pass. Then deploy.', 'The key is under the mat.', 'The password reset page is slow.', 'pin 3 notes to the board', 'Pin 2026 goals to the top', 'Passwords are hard. Password manager, password policy.', 'The mountain pass: closed in winter', 'We pass 2 bridges.',
    'Mnemonic is ROYGBIV for colours', 'Mnemonic: every good boy does fine', 'Seeds: tomato, basil and mint', 'Turkey: Istanbul', 'Hockey: Tuesday', 'Compass: bring it', 'A key-value-database is enough.', 'Basic understanding of boats', 'max_tokens: 128000', 'The password is required.', 'docker run -u 1000:1000 box',
    '| Test | Pass | Fail |\n| --- | --- | --- |\n| Pump | 12 | 0 |', 'a_long_title_about_boats_on_the_river_in_2026_md', 'The token economy grew.', 'The first pass is done.',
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
