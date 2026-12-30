import assert from 'node:assert/strict';
import test from 'node:test';
import { isBroadAboutMe } from '../../src/context/broad';
import { asBlock, Finder, type Ask } from '../../src/context/index';
import { asking, WHOLE } from './rate';
import { shelfOf } from './vault';

const ASK = 'Tell me everything you know about me', ME = ['Mira Sandoval'];
async function suggested(files: Record<string, string>, more: Partial<Ask> = {}, excluded: string[] = []) {
  const shelf = shelfOf({ ...files }), finder = new Finder(shelf);
  finder.use({ ...WHOLE, excluded });
  await finder.ready();
  const found = await finder.find(asking(ASK, more));
  return { ...found, shelf, finder, list: found.notes.map(n => [n.path, n.state, n.why, n.reason]) };
}
const included = (path: string, reason = 'looks like a note about you') => [path, 'included', undefined, reason];
const other = (path: string) => [path, 'left-out', 'other-person', 'May be about someone else'];
const unsure = (path: string, reason = 'looks like a profile, but nothing says whose') => [path, 'left-out', 'unsure', reason];
const links = (to: string, count: number, folder = 'Work') => Object.fromEntries(Array.from({ length: count }, (_, i) => [`${folder}/day ${i}.md`, `Call [[${to}]].`]));

test('only a question about himself without a subject is a broad one, in English and German', () => {
  for (const yes of ['Tell me everything you know about me', 'what do you know about me?', 'What do you remember about me', 'who am I?', 'Hey, who am i', 'describe me', 'Please describe me in three sentences.', 'Tell me about myself', 'summarise me', 'can you tell me what you know about me',
    'Everything you know about me, please', 'What do my notes say about me?', 'Wer bin ich?', 'Was weißt du über mich?', 'was weisst du ueber mich', 'Erzähl mir alles, was du über mich weißt', 'Beschreibe mich bitte', 'Sag mir alles was du von mir weißt']) assert.ok(isBroadAboutMe(yes), yes);
  for (const no of ['What do you know about me and the kayak shop?', 'who am I meeting on Friday?', 'describe me a heron', 'What did Anna say about me?', 'What do you know about metal?', 'Tell me about Mexico', 'Who am I to judge?', 'Was weißt du über Michael?', 'Wer bin ich für Anna?', 'What do you know about my work?',
    'What am I working on?', 'tell me', 'about me', '', `who am i ${'x'.repeat(300)}`]) assert.ok(!isBroadAboutMe(no), no);
  const start = performance.now();
  for (const bad of [' '.repeat(1e6), 'tell me '.repeat(2e5), `${'please '.repeat(27)}x`, `who am i${' '.repeat(180)}x`]) isBroadAboutMe(bad);
  assert.ok(performance.now() - start < 300);
});

test('with nothing marked, notes that say they are about him are suggested and start included', async () => {
  const { broad, list, notes } = await suggested({ 'About me.md': 'I like maps.', 'Work/My CV 2026.md': 'Boat builder.', 'Bio.md': '---\nabout: me\n---\nShort.', 'Text.md': '---\naliases: [Über mich]\n---\nKurz.', 'Heron.md': 'A bird.' });
  assert.equal(broad, true);
  assert.deepEqual(list, [included('About me.md'), included('Bio.md'), included('Text.md'), included('Work/My CV 2026.md')]);
  assert.ok(notes.every(n => n.from === 'self'));
  assert.ok(asBlock(notes).includes('I like maps.'));
});

test('with one note marked, only that one comes and the question is not broad any more', async () => {
  const files = { 'About me.md': 'I like maps.', 'Marked.md': 'I sail.' }, { finder } = await suggested(files), { print } = (await finder.open('Marked.md'))!;
  const found = await finder.find(asking(ASK, { always: [{ path: 'Marked.md', print }] }));
  assert.deepEqual([found.broad, found.notes.map(n => [n.path, n.from, n.state])], [false, [['Marked.md', 'always', 'included']]]);
});

test('without a fitting note the list is empty and the question stays broad', async () => {
  const { broad, list } = await suggested({ 'Heron.md': 'About me: I am a heron. My name is Mira Sandoval. This is my resume.', 'Resume work on the boat.md': 'Paint.', 'Company profile.md': 'Text.' }, { me: ME });
  assert.deepEqual([broad, list], [true, []]);
});

test('an excluded note about him is not read, named or suggested', async () => {
  const { broad, list, refused, shelf } = await suggested({ 'Private/About me.md': 'SECRETLY', 'About me too.md': '---\ncrosscheck-context: false\n---\nx', 'Mira Sandoval.md': '---\ncrosscheck-context: false\n---\nx' }, { me: ME }, ['Private']);
  assert.deepEqual([broad, list, refused, shelf.asked, shelf.linksOf], [true, [], [], [], []]);
});

test('a profile of someone else starts left out, whatever says so', async () => {
  const files = { 'Resume Anna Berg.md': 'x', 'People/About me.md': 'x', 'About me.md': '---\ntype: person\n---\nx', 'Profile.md': '---\naliases:\n  - Anna Berg\n---\nx', 'CV.md': '---\nname: Anna Berg\n---\nx', 'Bio.md': '---\ntags: [contact]\n---\nx' };
  for (const [path, text] of Object.entries(files)) assert.deepEqual((await suggested({ [path]: text }, { me: ME })).list, [other(path)], path);
  // A folder full of them does not push out what may be his.
  const many = Object.fromEntries('ABCDEFGH'.split('').map(x => [`Contacts/Resume ${x}nna Berg.md`, 'x']));
  assert.deepEqual((await suggested({ ...many, 'Zoo/About me.md': 'x' })).list.map(one => one[1]), ['included', 'left-out', 'left-out']);
});

test('a note about him that also names someone else starts left out', async () => {
  for (const path of ['About me and Anna Berg.md', 'Mira Sandoval and Anna Berg.md']) assert.deepEqual((await suggested({ [path]: 'x' }, { me: ME })).list, [other(path)], path);
});

test('a profile without a sign that it is his starts left out, and his own name is such a sign', async () => {
  const files = { 'Profile.md': 'x', 'Resume.md': 'x', 'CV Mira Sandoval.md': 'x', 'Mira Sandoval.md': 'x', 'Letter to Mira Sandoval.md': 'x' }, named = 'has your name in its title';
  assert.deepEqual((await suggested(files, { me: ME })).list, [included('CV Mira Sandoval.md', named), included('Mira Sandoval.md', named), unsure('Letter to Mira Sandoval.md', named), unsure('Profile.md'), unsure('Resume.md')]);
  // Accents and capitals do not count, and a name inside another word does.
  assert.deepEqual((await suggested({ 'JOSÉ ruiz.md': 'x', 'Jose Ruizo.md': 'x' }, { me: ['jose Ruiz'] })).list, [included('JOSÉ ruiz.md', named)]);
});

test('a property that only names him says nothing, unless the note is a profile', async () => {
  const him = ['owner: me', 'owner: Mira Sandoval', 'person: me', 'person: "[[Me]]"', 'person: Mira Sandoval', 'name: me', 'name: Mira Sandoval', 'tags: [me, work]', 'category: self', 'type: me', 'tags: [my-resume]'];
  for (const one of him) for (const path of ['Fix the shed.md', 'Meeting on Friday.md', 'Company profile.md']) assert.deepEqual((await suggested({ [path]: `---\n${one}\n---\nx` }, { me: ME })).list, [], `${path} ${one}`);
  for (const one of him) assert.deepEqual((await suggested({ 'Profile.md': `---\n${one}\n---\nx` }, { me: ME })).list, [included('Profile.md')], one);
  assert.deepEqual((await suggested({ 'Text.md': '---\ntype: profile\nowner: me\ntitle: Profile\n---\nx', 'More.md': '---\ntags: [cv]\naliases: [CV]\nowner: me\n---\nx' })).list.map(one => one[2]), ['other-person', 'other-person']);
  for (const me of [undefined, ME]) assert.deepEqual((await suggested({ 'Anna Lee.md': '---\nperson: true\n---\nx', 'Boiler.md': '---\nowner: me\n---\nx' }, { me })).list, []);
  // These say it alone, and a plain yes only for "self".
  for (const one of ['about: me', 'about: "[[Me]]"', 'self: true', 'self: me', 'tags: [about-me]', 'type: about me']) assert.deepEqual((await suggested({ 'Plain text.md': `---\n${one}\n---\nx` })).list, [included('Plain text.md')], one);
  for (const one of ['about: true', 'owner: true', 'person: true', 'name: true', 'self: false', 'about: boats']) assert.deepEqual((await suggested({ 'Plain text.md': `---\n${one}\n---\nx` })).list, [], one);
});

test('a note about him that was saved from the web starts left out', async () => {
  const web = '---\nsource: https://example.org/anna\n---\nx', reason = 'saved from the web, so it may not be about you';
  for (const path of ['About me.md', 'My CV.md', 'Mira Sandoval.md', 'CV Mira Sandoval.md']) assert.deepEqual((await suggested({ [path]: web }, { me: ME })).list, [unsure(path, reason)], path);
  // Whatever else its source says, also the name of an AI.
  for (const lines of ['author: Claude Dupont\nsource: https://example.org', 'source: https://example.org/claude-monet', 'source: https://chatgpt.com/share/1', 'url: www.example.org', 'via: example.org/anna', 'source:\n  - "https://example.org"', 'site: https://example.org', 'website: example.org', 'clipped-from: https://example.org', 'source-url: https://example.org', 'source_url: https://example.org'])
    assert.deepEqual((await suggested({ 'About me.md': `---\n${lines}\n---\nx` })).list, [unsure('About me.md', reason)], lines);
  for (const line of ['source: "[[Plan.md]]"', 'source: my diary', 'from: 2026-03-01', 'for: 2027']) assert.deepEqual((await suggested({ 'About me.md': `---\n${line}\n---\nx` })).list, [included('About me.md')], line);
  assert.deepEqual((await suggested({ 'About me.md': 'My page is https://example.org' })).list, [included('About me.md')]);
  assert.deepEqual((await suggested({ 'People/About me.md': web })).list, [other('People/About me.md')]);
});

test('a note that looks like his, but that someone else owns or wrote, starts left out', async () => {
  for (const who of ['owner: Anna Lee', 'author: Anna Lee', 'author: "[[Anna Lee]]"', 'authors: [Mira Sandoval, Anna Lee]', 'author:\n  - Anna Lee', 'from: Anna Lee', 'for: "[[Anna Lee]]"', 'candidate: Anna Lee']) for (const path of ['My CV.md', 'Mira Sandoval.md']) assert.deepEqual((await suggested({ [path]: `---\n${who}\n---\nx` }, { me: ME })).list, [other(path)], who);
  for (const who of ['owner: me', 'author: Mira Sandoval', 'author: "[[mira sandoval]]"', 'author:', 'from: me', 'candidate: Mira Sandoval']) assert.deepEqual((await suggested({ 'My CV.md': `---\n${who}\n---\nx` }, { me: ME })).list, [included('My CV.md')], who);
  // Nobody knows that this is him.
  assert.deepEqual((await suggested({ 'My CV.md': '---\nauthor: Mira Sandoval\n---\nx' })).list, [other('My CV.md')]);
  assert.deepEqual((await suggested({ 'Boiler.md': '---\nowner: Anna Lee\n---\nx' }, { me: ME })).list, []);
});

test('a note that thousands link to does not slow the question down', async () => {
  const files: Record<string, string> = { 'Hub.md': 'x' }, shelf = shelfOf(files);
  for (let i = 0; i < 5000; i++) files[`Work/${i}.md`] = 'x';
  shelf.links = (path): Record<string, number> => path === 'Hub.md' ? {} : { 'Hub.md': 1 };
  const finder = new Finder(shelf);
  finder.use({ ...WHOLE, excluded: [] });
  await finder.ready();
  const start = performance.now(), { notes } = await finder.find(asking(ASK));
  assert.deepEqual(notes.map(n => n.reason), ['100 or more notes link to it']);
  assert.ok(performance.now() - start < 1500);
});

test('an unclear note that he added stays included with the next question', async () => {
  const { finder, notes: [profile] } = await suggested({ 'Profile.md': 'I sail.' }), { path, print, state, why } = profile!;
  assert.deepEqual([state, why], ['left-out', 'unsure']);
  for (const more of [{ added: [{ path, print }] }, { last: [{ path, print }] }]) for (const question of [ASK, 'What about boats?']) {
    const { notes } = await finder.find(asking(question, more));
    assert.deepEqual(notes.map(n => [n.path, n.state, n.why]), [[path, 'included', undefined]]);
  }
});

test('without his name nobody guesses it', async () => {
  const files = { 'About me.md': 'x', 'CV Mira Sandoval.md': 'x', 'Mira Sandoval.md': 'I am Mira Sandoval.' };
  for (const me of [undefined, [], ['', ' ', 'M'], [undefined as unknown as string], 'Mira' as unknown as string[]]) assert.deepEqual((await suggested(files, { me })).list, [included('About me.md'), other('CV Mira Sandoval.md')]);
});

test('his name stays out of the result and is not kept', async () => {
  const { finder, notes } = await suggested({ 'About me.md': 'x', 'Profile.md': 'x' }, { me: ['Zebulon Quist'] });
  assert.ok(!/zebulon|quist/i.test(JSON.stringify(notes) + JSON.stringify(finder)));
});

test('personal details and possible passwords leave a note about him out, too', async () => {
  const { notes } = await suggested({ 'About me.md': 'Mail ada@example.org', 'My bio.md': 'Password heronlake' });
  assert.deepEqual(notes.map(n => [n.state, n.why, n.personal]), [['left-out', 'personal', ['email address']], ['left-out', 'personal', ['possible password']]]);
});

test('a central note starts left out with the number of notes that link to it', async () => {
  const { broad, list } = await suggested({ 'Heron Boats.md': 'Client.', 'Clients/Otter Ltd.md': 'x', 'Rare.md': 'x', ...links('Heron Boats', 7), ...links('Otter Ltd', 5, 'Other'), ...links('Rare', 4, 'Few') });
  assert.deepEqual([broad, list], [true, [unsure('Heron Boats.md', '7 notes link to it'), ['Clients/Otter Ltd.md', 'left-out', 'other-person', 'May be about someone else, 5 notes link to it']]]);
});

test('links from excluded notes do not count and lead nowhere', async () => {
  const files = { 'Heron Boats.md': 'x', ...links('Heron Boats', 4), ...links('Heron Boats', 9, 'Private'), 'No.md': '---\ncrosscheck-context: false\n---\n[[Heron Boats]]', 'Chat.md': '---\ncrosscheck: 1\n---\n[[Heron Boats]]' };
  const few = await suggested(files, {}, ['Private']);
  assert.deepEqual(few.list, []);
  assert.ok(!few.shelf.linksOf.some(path => /Private|No\.md|Chat/.test(path)));
  const { list, finder, shelf } = await suggested({ ...files, 'More.md': '[[Heron Boats]]' }, {}, ['Private']);
  assert.deepEqual(list, [unsure('Heron Boats.md', '5 notes link to it')]);
  // One of them says no since it was indexed.
  shelf.files['More.md'] = '---\ncrosscheck-context: false\n---\n[[Heron Boats]]';
  assert.deepEqual((await finder.find(asking(ASK))).notes, []);
});

test('what a note says now counts, not what it said when it was indexed', async () => {
  const { finder, shelf } = await suggested({ 'Text.md': '---\ntitle: About me\n---\nx' });
  shelf.files['Text.md'] = '---\ntitle: About me\ntype: person\n---\nx';
  assert.equal((await finder.find(asking(ASK))).notes[0]!.why, 'other-person');
  shelf.files['Text.md'] = 'x';
  assert.deepEqual((await finder.find(asking(ASK))).notes, []);
});

test('at most five are suggested, notes he added stay, and removed ones do not come back', async () => {
  const files = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`${i}/About me.md`, 'x']));
  assert.equal((await suggested(files)).notes.length, 5);
  const { list } = await suggested({ ...files, 'N.md': 'x' }, { added: [{ path: 'N.md' }], removed: ['0/About me.md'] });
  assert.deepEqual(list.map(one => one[0]), ['N.md', ...[1, 2, 3, 4, 5].map(i => `${i}/About me.md`)]);
});

test('a broken list of notes stops the work, fails the search, and is tried again later', async () => {
  const shelf = shelfOf({ 'A.md': 'heron' }), notes = shelf.notes;
  let asked = 0, works = true;
  shelf.notes = () => { asked++; if (!works) throw new Error('Private/x.md'); return notes(); };
  const finder = new Finder(shelf);
  finder.use({ ...WHOLE, excluded: [] });
  await finder.ready();
  works = false; asked = 0;
  shelf.files['B.md'] = 'heron';
  finder.changed('B.md');
  await finder.ready();
  await new Promise(done => setTimeout(done, 20));
  assert.equal(asked, 1);
  await assert.rejects(finder.find(asking('heron')), (error: Error) => !error.message.includes('Private') && !error.cause);
  assert.equal(await finder.open('A.md'), undefined);
  works = true;
  assert.equal((await finder.find(asking('heron'))).building, true);
  await finder.ready();
  assert.deepEqual((await finder.find(asking('heron'))).notes.map(n => n.path), ['A.md', 'B.md']);
  // Broken from the start, and a change brings it back.
  works = false;
  const late = new Finder(shelf);
  late.use({ ...WHOLE, excluded: [] });
  await late.ready();
  works = true;
  late.changed('A.md');
  await late.ready();
  assert.equal((await late.find(asking('heron'))).notes.length, 2);
});

test('a new note with a character that does not show in its path is found at once, and an excluded one is never opened', async () => {
  const shelf = shelfOf({ 'A.md': 'otter' }), finder = new Finder(shelf), touched: string[] = [], read = shelf.read;
  shelf.read = (path, may) => { touched.push(path); return read(path, may); };
  finder.use({ ...WHOLE, excluded: ['Private'], missing: ['Private'] });
  await finder.ready();
  touched.length = 0;
  const odd = 'He\u200bron.md', hidden = ['Private/x.md', 'Priv\u200bate/x.md', '.trash/x.md'];
  for (const path of [odd, ...hidden]) { shelf.files[path] = 'heron'; finder.changed(path); }
  await finder.ready();
  assert.deepEqual([(await finder.find(asking('heron'))).notes.map(n => n.path), [...new Set(touched)]], [[odd], [odd]]);
});
