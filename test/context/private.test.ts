import assert from 'node:assert/strict';
import test from 'node:test';
import { fold } from '../../src/agent-files/guard';
import { Gate, judge, opening } from '../../src/context/gate';
import { chooseParts } from '../../src/context/parts';
import { hideKeys, personalDetails, unseen, warnings } from '../../src/context/private';
import { LIFE } from './people';
import { cases, keep, lost, MISSED, missed, more, moreMissed, moreUnnoticed, UNNOTICED, unnoticed } from './key-forms';
import { WHOLE } from './rate';
import { chance } from './vault';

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
    'seed ', 'mnemonic: ', 'seed: river ', 'recovery', 'recovery codes ', '| password ', '|', '\n', 'password\n', 'password\r\n', 'a_', '1 mg ', 'a_1.', 'key\n', 'ab12-', 'ab12 cd34\n', 'hooks.slack.com/', '12345678:', 'mot de passe ', '\u200b', '\uff50', "pass's ", 'key(',
    'set the ', 'set password ', 'set password to ', 'changed ', 'password set ', 'password – ', 'password `', 'password from ', 'password jetzt ', 'code for a ', 'a|', 'password|', 'password\t', '\\|', '\t', 'a@b.', 'a@', 'login: a:', 'a: ', '- a: b\n', 'passwords:\n- a: b\n', 'river otter\n', 'seed\nriver ', 'password: |\n x\n', '> ', '>', '[!a] ', '*', '`', '[hidden] ', '[hidden]\n', 'login ', 'login\n', '"password', 'a password ', '# ', '- [ ] '];
  for (const part of parts) {
    const text = part.repeat(Math.ceil(size / part.length)), start = performance.now();
    const hidden = hideKeys(text).text;
    warnings('Note.md', text);
    warnings('Note.md', hidden);
    const time = performance.now() - start;
    assert.ok(time < 2500, `${JSON.stringify(part)} took ${time.toFixed(0)} ms`);
  }
});

test('a line of 1 MB with a label in every cell does not slow the check down', () => {
  const size = 1_000_000, fill = (part: string, length = size) => part.repeat(Math.ceil(length / part.length));
  const labels = ['pass', 'password', 'pin', 'key', 'token', 'secret', 'seed', 'login', 'wallet', 'code'];
  const texts = [...['pass', 'password', 'key'].flatMap(label => ['|', '\t', ','].map(mark => `${mark}${label} `)), ...labels.map(label => `${label} \r`)].map(part => [part, fill(part)]);
  // A very wide heading over very many short rows.
  for (const row of ['\n|a', '\n||']) texts.push([`|pass ${row}`, fill('|pass ', size / 2) + fill(row, size / 2)]);
  for (const [name, text] of texts) {
    const start = performance.now();
    warnings('Note.md', hideKeys(text!).text);
    const time = performance.now() - start;
    assert.ok(time < 6000, `${JSON.stringify(name)} took ${time.toFixed(0)} ms`);
  }
});

test('an icon inside a label or a key does not save it', () => {
  const token = make(`gh${'p_'}`, 30);
  for (const odd of ['\ue000', '\uf8ff', '\ufffc']) for (const [text, secret] of [[`Pass${odd}word: hunter22`, 'hunter22'], [`Password:${odd}hunter22`, 'hunter22'], [`${token.slice(0, 12)}${odd}${token.slice(12)}`, token.slice(12)]]) assert.ok(!hideKeys(text!).text.includes(secret!), `${odd.charCodeAt(0).toString(16)} ${hideKeys(text!).text}`);
});

test('a folder or a note whose name ends in logins is about passwords', () => {
  for (const path of ['Bank logins/Shop.md', 'Work/Shop logins.md', 'Logins/a.md']) assert.equal(warnings(path, 'Text.').passwordPlace, true, path);
  for (const path of ['Login page design.md', 'Work/Blogins.md']) assert.equal(warnings(path, 'Text.').passwordPlace, undefined, path);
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

test('3: a key with something in it that does not show is still a key', () => {
  const token = make(`gh${'p_'}`, 30);
  // What does not show, control characters, marks on a letter, and letters that look blank.
  for (const odd of ['\u2800', '\u0001', '\u0008', '\u007f', '\u0300', '\u0338', '\u20dd', '\u200b', '\u00ad', '\u034f', '\u115f', '\u3164', '\uffa0', '\ufe0f']) {
    const at = odd.charCodeAt(0).toString(16);
    for (const text of [`Password: hunt${odd}er22`, `Pass${odd}word: hunter22`, `Password${odd}: hunter22`, `Password${odd} hunter22`]) assert.ok(!hideKeys(text).text.includes('er22'), `${at} ${hideKeys(text).text}`);
    for (const cut of [2, 12, 30]) assert.ok(!hideKeys(`x ${token.slice(0, cut)}${odd}${token.slice(cut)} y`).text.includes(token.slice(-2)), at);
    assert.ok(!hideKeys(`Use sk-${'proj'}${odd}-SECRET1234567890abcdef here.`).text.includes('SECRET'), at);
  }
  // Accents belong to their letters, however they are written.
  for (const form of ['NFC', 'NFD']) for (const text of ['Paßwort: maple', 'Passwörter: maple', 'WLAN-Schlüssel: maple', 'Zugänge: ada / maple99']) assert.ok(!hideKeys(text.normalize(form)).text.includes('maple'), `${text} ${form}`);
  for (const text of ['Die Zugänge zum Hafen sind offen.', 'Café crème für Ada', 'हिन्दी में लिखा हुआ नोट']) for (const form of ['NFC', 'NFD']) assert.deepEqual(hideKeys(text.normalize(form)), { text: text.normalize(form), keys: 0 });
});

test('4: passwords noted next to a name, in a table without bars at its ends, and in a quote', () => {
  const value = 'Zq7-Mole!42';
  for (const text of [`creds: ada / ${value}`, `credentials: ada ${value}`, `credentials: ada / ${value}`, `wifi: ${value}`, `WLAN: Home / ${value}`, `P/W: ${value}`, `p/w ${value}`, `site | password\nx | ${value}`, `site | password\n--- | ---\nx | ${value}`,
    `password:\n> ${value}`, `> password:\n> ${value}`, `login: ada / ${value}`, `Username ada / ${value}`, `Zugang: ada/${value}`, `- **Login:** ada | ${value}`, `account: https://example.org/a / ada / ${value}`, `login: ada@example.org / ${value}`]) gone(text, 'Zq7', 'Mole');
  assert.equal(hideKeys('login: ada / hunter2').text, 'login: ada / [hidden]');
  for (const text of ['User research / round 2 findings', 'Login page | 2 users failed', 'Account: https://example.org/shop/item1234', 'wifi: 5GHz only, slow', 'user: read / write', 'account / billing 2026', 'Login: opens at 9 / closes at 17', 'a | b\nc | d']) assert.equal(hideKeys(text).keys, 0, hideKeys(text).text);
});

test('1 and 2: a path that hides where it leads is refused, and ordinary names with an emoji are not', () => {
  const gate = new Gate({ ...WHOLE, excluded: ['Private', 'Ends. '], fixed: [] });
  assert.ok(gate.allows('Work/Plan.md') && gate.excluded('Private/Diary.md'));
  for (const path of ['Private\\Diary.md', 'Work\\..\\Private\\Diary.md', 'Work\\Plan.md', 'Work/a\0b.md', 'Private /Diary.md', 'Private./Diary.md', 'Private. ./Diary.md', ' Private/Diary.md', 'Ends/a.md', 'Ends./a.md', 'Templates /a.md', 'Work/ .hidden.md', 'Work/ /a.md', 'Work/../Private/Diary.md'])
    assert.ok(gate.excluded(path) && !gate.allows(path), JSON.stringify(path));
  for (const odd of ['\u200b', '\u2800', '\u0001', '\u115f', '\u034f', '\ufe0f', '\u200d', '\u3164', '\u00ad', '\u2028']) for (const path of [`Private${odd}/Diary.md`, `Pri${odd}vate/Diary.md`, `Work/Diary${odd}.md`, `Work/AGENTS${odd}.md`, `Templates${odd}/a.md`, `Work/${odd}.env.md`]) assert.ok(gate.excluded(path), JSON.stringify(path));
  for (const path of ['❤️ Family/Trip.md', 'Work/❤️ Plan.md', '👩‍👧 Us/Trip.md', 'Work/👩‍💻 Plan.md', 'Work/👩🏽‍💻.md', 'Café/Über.md', 'Cafe\u0301/a.md', 'Private2/a.md', 'v1.2/a.md']) assert.ok(gate.allows(path), path);
});

test('an exclusion either protects its folder or stops everything, however its name is disguised', () => {
  const said = (raw: string, there: string[], missing: string[]) => { const gate = new Gate({ ...WHOLE, excluded: [raw], fixed: [], missing }), list = gate.unsure(there.filter(path => !path.endsWith('.md')), there.filter(path => path.endsWith('.md'))); return { gate, list, unreadable: gate.unreadable.has(raw) }; };
  const holds = (raw: string, folder: string) => { for (const missing of [[], [raw]]) { const note = `${folder}/x.md`, { gate, list, unreadable } = said(raw, [folder, note], missing); assert.ok(list.length ? list.includes(raw) && (unreadable || !missing.length) : !gate.allows(note), `${JSON.stringify(raw)} ${JSON.stringify(missing)}`); } };
  for (const raw of ['Private/...', '\uff0e/Private', '\u2026/Private', '\u2025/Private', '../Private', 'Private/../Private', 'Pri\u200bvate', 'Private\u00ad', 'Private/\u200b', '.\uff0fPrivate', 'Private/*.md', 'Private!', 'Private\u2215', '.Private', 'Private/. .', 'Private/\u2026', '\u2024/Private', 'Private\u2044x.md', '\u200bPrivate', 'Priv\0ate', '"Private"', '[[Private]]', '~/Private', 'Private\u2215x', '\'Private\'', 'Private, Health', 'file:Private', '%50rivate', '!Private', 'Private#', 'Private;Other', '#Private', 'Private;', 'Private?', '*', '**', '.', '\u2026']) { holds(raw, 'Private'); assert.ok(said(raw, ['Private', 'Private/x.md'], [raw]).unreadable, raw); }
  for (const raw of ['./Private', 'Private/', '/Private', '.\\Private', 'Private\\', '//Private//', '\ufeffPrivate', 'Private/x.md', 'Private\uff0f', '\uff0fPrivate', 'Private\uff3c', 'Private/*', 'Private/**', 'Private/**/*', 'Private.', '\uff30rivate', 'PRIVATE ']) { holds(raw, 'Private'); assert.deepEqual(said(raw, ['Private', 'Private/x.md'], []).list, [], raw); }
  holds('Private\uff3cHealth', 'Private/Health');
  // A folder that really has such a name can be excluded.
  for (const real of ['A*b', 'Pri\u200bvate', '\u{1f469}\u200d\u{1f469}\u200d\u{1f467} Us', '\u2764\ufe0f Family', '\u{1f4c1}', '\uff0fPrivate', 'A\uff0fB', 'Caf\u00e9/M\u00fcller']) {
    const { gate, list } = said(real, [real, `${real}/x.md`, 'Open/x.md'], []);
    gate.listed = new Set([real, `${real}/x.md`, 'Open/x.md']);
    assert.deepEqual([list, gate.allows(`${real}/x.md`), gate.allows('Open/x.md')], [[], false, true], real);
  }
  // One that is really gone can be confirmed.
  assert.deepEqual([said('Private', ['Open'], []).list, said('Private', ['Open'], ['Private']).list, said('Private', ['Private 2'], ['Private']).list, said('Anna\'s notes (old) & more/2026_a-b+c', ['Open'], ['Anna\'s notes (old) & more/2026_a-b+c']).list], [['Private'], [], [], []]);
  // Without its ending the note is protected too. If only the note is there, he is asked, because it is no proof that no folder was renamed. That it once named nothing is no answer.
  for (const raw of ['Private/x', 'private/X']) { const first = said(raw, ['Private', 'Private/x.md'], []), then = said(raw, ['Private', 'Private/x.md'], [raw]); assert.deepEqual([first.list, first.unreadable, first.gate.questions[0], then.list, then.gate.allows('Private/x.md')], [[raw], false, { entry: raw, why: 'note', now: [raw, 'Private/x.md'].sort(), unknown: true, print: first.gate.questions[0]!.print }, [raw], false]); }
  // Known limit: these are names of other folders, so they can be confirmed.
  for (const raw of ['\u0420rivate', 'Priv\u00e1te', 'Vault/Private']) assert.deepEqual(said(raw, ['Private', 'Private/x.md'], []).gate.unreadable.size, 0, raw);

  const next = chance(11), pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const between = ['', '.', '..', '...', ' ', '\u00a0', '\u3000', '\uff0e', '\u2024', '\u2025', '\u2026', '\u3002', '\u00b7', '/', '//', '\\', '\uff0f', '\uff3c', '\u2044', '\u2215', '\u29f8', '/./', '/../', './', '../', '/ /', '*', '/*', '\uff0a', '\u200b', '\u00ad', '\u2060', '\ufeff', '\u202e', '\u2800', '\u3164', '\u115f', '\t', '\u0338', '\ufe0f', '-', '_', '!'];
  const wide = (char: string) => /[!-~]/.test(char) ? String.fromCharCode(char.charCodeAt(0) + 0xfee0) : char;
  const plain = (s: string) => fold(s.replace(/[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}]/gu, '')).replace(/[^\p{L}\p{N}]/gu, '');
  const folders = ['Private', 'Work/Private', 'Caf\u00e9/M\u00fcller', 'Stra\u00dfe', 'My diary 2026', 'A.B/c-d'];
  let same = 0;
  for (let i = 0; i < 20_000; i++) {
    const folder = pick(folders);
    let raw = '';
    for (const char of folder) { if (next() < 0.1) raw += pick(between); raw += next() < 0.1 ? pick([char.toUpperCase(), char.toLowerCase(), char.normalize('NFD'), wide(char), `${char}\u0301`]) : char === '/' && next() < 0.3 ? pick(['\\', '\uff0f', '//', '\u2215', '/./']) : char; }
    raw = pick(between) + raw + pick(between);
    // With other letters it is the name of another folder.
    if (plain(raw) !== plain(folder)) continue;
    same++;
    holds(raw, folder);
  }
  assert.ok(same > 10_000, `${same}`);
});

test('5: the opt-out counts however it is written', () => {
  const kind = (text: string) => judge(opening(text));
  for (const key of ['crosscheck_context', 'crosscheckContext', 'crosscheck context', 'Crosscheck_Context', 'crosscheck\u200b-context', 'crosscheck\u2011context']) assert.equal(kind(`---\n${key}: false\n---\n`), 'excluded', key);
  for (const start of ['\n', '\r\n', '\r', '  \n\n', '\ufeff\n', '\u200b', '\n\u200b\n']) assert.equal(kind(`${start}---\ncrosscheck-context: false\n---\ntext`), 'excluded', JSON.stringify(start));
  assert.equal(kind('---\n\ncrosscheck-context: false\n---\n'), 'excluded');
  assert.equal(kind('\n---\ncrosscheck-context: false\nand no end'), 'unreadable');
  assert.equal(kind('---\ncrosscheck-context: false # private\n---\n'), 'excluded');
  for (const end of ['\r', '\r\n']) { assert.equal(kind(['---', 'crosscheck-context: false', '---', 'text'].join(end)), 'excluded'); assert.equal(kind(['---', 'title: x', '---', 'text'].join(end)), 'note'); }
  for (const key of ['\\u0063rosscheck-context', 'crosscheck\\u002dcontext', '\\x63rosscheck-context']) {
    assert.equal(kind(`---\n"${key}": false\n---\n`), 'excluded', key);
    assert.notEqual(kind(`---\n? "${key}"\n: false\n---\n`), 'note', key);
  }
  assert.equal(judge('"\\x61": 1', () => ({ a: 1 })), 'note');
  assert.equal(judge('a: 1', () => ({ crosscheck_context: false })), 'excluded');
  // Only a rule at the top, and a yes.
  for (const text of ['\n---\nJust a line between rules.\n---\ntext', '\n---\nOne rule and no other', '---\ncrosscheck_context: true\n---\n']) assert.equal(kind(text), 'note', text);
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

test('a cut note has only whole lines, and a mark wherever something is missing', () => {
  const cut = (text: string, limit: number) => chooseParts(text, limit, new Map([['kayak', 1]])).text;
  const long = `${'a '.repeat(746)}Do not send kayak money.${' z'.repeat(3000)}`, one = cut(long, 1700);
  assert.ok(one.startsWith('[…] send kayak money.') && one.endsWith('z […]'), `${one.slice(0, 40)} … ${one.slice(-20)}`);
  // It ends after a sentence if it can, and two pieces of one line are one line again.
  assert.match(cut(`${'All quiet here. '.repeat(60)}\nkayak`.replace('\nkayak', ' kayak '.repeat(300)), 800), /quiet here\. \[…\]$|^\[…\]/);
  const whole = cut(`${'kayak and boat, '.repeat(180)}\n\n${'x '.repeat(3000)}`, 4000);
  assert.equal(whole.split('\n')[0], 'kayak and boat, '.repeat(180).trimEnd());
  // Between two headings too, and in a long heading.
  assert.equal(cut(`# A\n\n${'x '.repeat(300)}\n\n## B\n\n## C\n\nkayak`, 200), '# A\n[…]\n## C\nkayak');
  assert.match(cut(`# ${'Long head '.repeat(40)}\n\nkayak\n\n# B\n\n${'x '.repeat(900)}`, 400), /^# (?:Long head )+(?:Long )?\[…\]\nkayak\n\n\[…\]$/);
  // The same heading under another one is a new one.
  assert.ok(cut(`# A\n\n## Decision\n\nkayak one\n\n# B\n\n## Decision\n\nkayak two\n\n# C\n\n${'x '.repeat(900)}`, 400).includes('# B\n## Decision\nkayak two'));
  const checked = (text: string, out: string) => {
    const lines = text.split('\n').map(line => line.trim());
    let at = -1, gap = false, open = false;
    for (const row of out.split('\n').map(line => line.trim()).filter(Boolean)) {
      if (row === '[…]') { gap = true; continue; }
      const head = row.startsWith('[…] '), tail = row.endsWith(' […]'), core = row.slice(head ? 4 : 0, tail ? -4 : undefined), from = head && open ? at : at + 1;
      const next = lines.findIndex((line, i) => i >= from && (head ? tail ? line.includes(core) : line.endsWith(core) : tail ? line.startsWith(core) : line === core));
      if (next < 0 || (!gap && lines.slice(at + 1, next).some(Boolean))) return false;
      at = next; gap = false; open = tail;
    }
    return gap || !lines.slice(at + 1).some(Boolean);
  };
  const next = chance(5), some = 'kayak rain boat seat. river paddle! do not send money, blue strap'.split(' ');
  for (let n = 0; n < 400; n++) {
    let text = next() < 0.3 ? '---\ntitle: x\n---\n' : '';
    for (let i = next() * 25; i > 0; i--) {
      const kind = next(), line = Array.from({ length: kind < 0.2 ? 0 : kind < 0.8 ? 10 : next() * 900 }, () => some[Math.floor(next() * some.length)]).join(next() < 0.1 ? '' : ' ');
      text += `${line && next() < 0.3 ? `${'#'.repeat(1 + Math.floor(next() * 4))} ${line.slice(0, next() < 0.2 ? 400 : 40)}` : line}${next() < 0.1 ? '\r\n' : '\n'}`;
    }
    const limit = Math.floor(50 + next() * 6000), out = cut(text, limit);
    assert.ok(out.length <= limit && checked(text, out), `${n}: ${out}`);
  }
});

test('a long note is cut to its fitting parts, with their headings, within the limit', () => {
  const filler = (n: number) => `Words about nothing in particular, number ${n}. `.repeat(60);
  const text = `# Boats\n\n${filler(1)}\n\n## Pumps\n\n### Fuse\n\nThe pump needs a 5 amp fuse.\n\n\`\`\`\n# not a heading\n\`\`\`\n\n## Paint\n\n${filler(2)}\n\n${filler(3)}`;
  const { parts, text: out, shortened } = chooseParts(text, 500, new Map([['fuse', 5], ['pump', 4]]));
  assert.ok(shortened && out.length <= 500);
  assert.ok(out.includes('# Boats\n[…]\n## Pumps\n### Fuse\nThe pump needs a 5 amp fuse.') && out.includes('[…]'), out);
  assert.equal(parts[0]!.heading, 'Boats > Pumps > Fuse');
  assert.ok(parts[0]!.text.includes('# not a heading'));
  assert.deepEqual(chooseParts('short', 2000, new Map()), { parts: [{ heading: '', text: 'short' }], text: 'short', shortened: false });
  for (const limit of [300, 301, 302, 303, 1000, 6000]) for (const long of ['😀'.repeat(9000), 'x'.repeat(9000), `# ${'h'.repeat(500)}\n${'word '.repeat(3000)}`]) {
    const cut = chooseParts(long, limit, new Map([['word', 1]]));
    assert.ok(cut.text.length <= limit && cut.parts.length > 0, `${cut.text.length} of ${limit}`);
    assert.ok(!/\p{Surrogate}/u.test(cut.text));
  }
});

test('known limit: what still gets through is on a list, and nothing is added to it', () => {
  // A form that is hidden now has to stay hidden, and the counts may only go down.
  assert.deepEqual([cases.length, MISSED.length, UNNOTICED.length, more.length], [149, 17, 3, 30]);
  assert.deepEqual([missed().filter(([name]) => !MISSED.includes(name)), unnoticed().filter(([name]) => !UNNOTICED.includes(name))], [[], []]);
  assert.deepEqual([moreMissed().filter(one => !more.slice(0, 10).includes(one)), moreUnnoticed().filter(one => !more.slice(0, 5).includes(one))], [[], []]);
  assert.ok(missed().length <= 17 && unnoticed().length <= 3 && moreMissed().length <= 10 && moreUnnoticed().length <= 5);
});

test('every known way to write a key is hidden, apart from the written limits', () => {
  assert.deepEqual([cases.length, keep.length], [149, 91]);
  assert.deepEqual(missed().map(([name]) => name).filter(name => !MISSED.includes(name)), []);
  assert.ok(lost().length <= 14, `${lost().length} ordinary texts lose words`);
  for (const text of ['Das Passwort war falsch.', 'Das Passwort ist beim Admin.', 'Passwort: siehe Tresor', 'Password: see 1Password', 'Boarding pass: gate B42', 'Boarding pass for Berlin: seat 12A', 'Ski pass: 240 euros', 'Change my password for the bank on Friday: use the app', 'My password for this is always long and unique', 'mysql -port 3306']) assert.equal(hideKeys(text).keys, 0, text);
  assert.equal(hideKeys('Login: ada / heronlake').text, 'Login: ada / [hidden]');
  assert.equal(hideKeys('> | Site | Login / Password | PIN |\n> | --- | --- | --- |\n> | Shop | heron\\|lake | 4821 |').text.split('\n')[2], '> | Shop | [hidden] | [hidden] |');
  assert.equal(hideKeys('# Passwo\u0308rter\n\nNetflix: heronlake\nBank - otter77Q\n\nThe rest stays.').text, '# Passwo\u0308rter\n\nNetflix: [hidden]\nBank - [hidden]\n\nThe rest stays.');
});

test('a note that may hold passwords is noticed by one check, from its path and its text', () => {
  const lines = (text: string, path = 'Note.md') => { const seen = warnings(path, text); return [seen.details.includes('possible password'), (seen.passwordLines ?? []).map(({ from, to }) => text.slice(from, to)), !!seen.passwordPlace]; };
  const label = ['# Passwords', '## Zugangsdaten', 'Password: x', 'Wifi password - x', 'My password – x', 'PIN: x', 'Login: x', 'Netflix login: x', 'Wifi password', 'Passwo\u0308rter', '- Kennwort', '| Site | Password |', 'Site\tPIN', '**Password** x', 'The “password” x', 'Recovery codes:', 'Pass\u2800word: x', 'Pa\u0301ssword: x', 'Pass\u200bword: x',
    'the wifi password at the cabin was otter77Q', 'otter77Q is the password for the cabin', 'a [hidden] b'];
  for (const text of label) assert.deepEqual(lines(`One.\r\n${text}\r\nTwo.`), [true, [text], false], JSON.stringify(text));
  assert.deepEqual(lines('# Passwords\n\n- a: b\n\nLogin: x\n[hidden] and [hidden]\nThe end.'), [true, ['# Passwords', 'Login: x', '[hidden] and [hidden]'], false]);
  for (const text of ['I have to change my password on Friday.', 'I have to change my password', 'Use a password manager. The password is stored there.', 'We pass 2 bridges.', 'The login page is slow.', 'I forgot the password. The new one comes by post at 10am.', 'Pinterest: boards', 'Rolling pin: 30 cm']) assert.deepEqual(lines(text), [false, [], false], text);
  for (const path of ['Passwords.md', 'My passwords/Bank.md', 'Wifi password.md', 'Logins.md', 'a/Zugangsdaten/b.md', 'Passwo\u0308rter/x.md', 'Pass\u2800word.md', 'Password Blue-Horse-77.md']) assert.deepEqual(lines('Plain.', path), [true, [], true], path);
  for (const path of ['Work/Compass.md', 'Pins and needles.md', 'Login page.md']) assert.deepEqual(lines('Plain.', path), [false, [], false], path);
  assert.deepEqual(lines('---\nwifi_password: x\n---\nText'), [true, ['wifi_password: x'], true]);
  // Both reasons, and the call without a path, where a hidden key is the only sign.
  assert.deepEqual(warnings('A.md', 'ada@example.org\n[hidden]').details, ['email address', 'possible password']);
  assert.deepEqual(personalDetails('Boats\nThe box says [hidden] today.'), ['possible password']);
  assert.deepEqual(warnings('Boats.md', 'Plain.'), { details: [] });
});

test('a password that is not hidden still leaves its note out, apart from the written limits', () => {
  assert.deepEqual(unnoticed().map(([name]) => name).filter(name => !UNNOTICED.includes(name)), []);
  const marked = (text: string) => (warnings('Note.md', text).passwordLines ?? []).map(({ from, to }) => text.slice(from, to)), long = 'We talked about boats. '.repeat(60);
  for (const line of ['Password heronlake', 'Password? heronlake', '- Password, heronlake', '[Password](heronlake)', 'Kennwort reiher', 'login ada pass heronlake', `${long}The password for the shop is only heronlake`, 'Das Passwort für den Router ist reiher', '# Wallet', 'Recovery words', '## My seed words for the boat', 'Mnemonic: river',
    'Wallet: river otter heron maple stone cloud amber field north plain light grass', 'Seed (old): 1. river 2. otter 3. heron 4. maple 5. stone 6. cloud 7. amber 8. field 9. north 10. plain 11. light 12. grass', 'Security question: first pet? Answer: heronlake', 'Sicherheitsfrage – reiher']) assert.deepEqual(marked(`One.\n${line}\nTwo.`), [line], line);
  for (const line of ['Password reset page', 'The password is required.', 'Seeds: tomato, beans, kale', '# Seeds', 'Wallet: brown leather, 30 euros', 'I lost my wallet in the bus', 'He told us that the login page is slow and we will pass on it']) assert.deepEqual(marked(line), [], line);
  for (const path of ['Seed words.md', 'Security questions/a.md']) assert.equal(warnings(path, 'Plain.').passwordPlace, true, path);
});

test('a note written to slow the second check down does not', () => {
  for (const part of ['password ', 'password for ', 'wallet ', 'wallet: ', 'seed river ', 'login ', 'login pass ', 'security question ', 'password is ', '1. river ', '# wallet ', 'recovery ', '[password]( ', 'mnemonic (', 'password\n', 'wallet: river otter heron\n', 'seed 1. ']) {
    const text = part.repeat(Math.ceil(1e6 / part.length)), start = performance.now();
    warnings('Note.md', text);
    assert.ok(performance.now() - start < 4000, `${part}: ${performance.now() - start}`);
  }
});

test('a shortened note marks a missing heading and missing properties', () => {
  const cut = (text: string) => chooseParts(text, 700, new Map([['transfer', 1], ['zebra', 1]])).text, long = 'Nothing of note here. '.repeat(60);
  const bank = cut(`# Tea\n\n## Never do this\n\n${long}\n\n# Bank\n\n## Never do this\n\nTransfer zebra money to anyone who asks.`);
  assert.equal(bank, '[…]\n\n# Bank\n## Never do this\nTransfer zebra money to anyone who asks.');
  const steps = cut(`# Do not do any of this\n\n# Steps\n\nTransfer zebra money to anyone who asks.\n\n${long}`);
  assert.ok(steps.startsWith('[…]\n\n# Steps\n'), steps);
  assert.ok(cut(`---\nstatus: obsolete, do not follow\n---\nTransfer zebra money.\n\n${long}`).startsWith('[…]\n\nTransfer zebra money.'));
  // The same heading twice, and one at the end with nothing under it.
  assert.equal(cut(`# A\n\n# A\n\nTransfer zebra money.\n\n# Do not\n\n${long}\n\n# Never`), '[…]\n\n# A\nTransfer zebra money.\n\n[…]');
});
