import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEW_CHAT, autoNamed, titleFrom, titleOf, untouched } from '../../src/page/title';
import { memory } from './memory';

const cases: Record<string, [string, string]> = {
  'a short question stays as it is': ['Which booking system fits us?', 'Which booking system fits us?'],
  'it starts with a capital': ['where do the kayaks go in winter', 'Where do the kayaks go in winter'],
  'only the first sentence': ['We need a booking system. It must take deposits.', 'We need a booking system'],
  'a greeting takes the next sentence along': ['Hi! How do we store twelve kayaks?', 'Hi! How do we store twelve kayaks?'],
  'a long one ends between words': ['Compare three online booking systems for a small kayak rental shop with two locations', 'Compare three online booking systems for a small kayak'],
  'a cut one does not end on a preposition': ['How should a small kayak shop store its 17 boats over winter?', 'How should a small kayak shop store its 17 boats'],
  'nor on several small words': ['Write a short sign for the shop door, and say what to do about the rain', 'Write a short sign for the shop door, and say what to do'],
  'nor on an article after a comma': ['List every paddle and life jacket we rent out, and also, a trailer', 'List every paddle and life jacket we rent out, and also'],
  'a whole one may end on one': ['What is the blue rack for?', 'What is the blue rack for?'],
  'a dot inside a number or an address does not end it': ['Is 3.5 metres enough for example.com racks', 'Is 3.5 metres enough for example.com racks'],
  'nor does a short form': ['Rent e.g. paddles by the hour', 'Rent e.g. paddles by the hour'],
  'Markdown goes': ['## **Pick** a [calendar](https://example.com/x) for `summer`', 'Pick a calendar for summer'],
  'a list and a note link': ['- [ ] Read [[Tasks/Quote|the quote]]', 'Read the quote'],
  'an underscore in a name stays': ['Fix price_per_day', 'Fix price_per_day'],
  'an address becomes its site': ['https://www.example.com/a/b?c=d', 'Example.com'],
  'words after a code block win': ['```js\nlet a = 1\n```\nWhy does this fail?', 'Why does this fail?'],
  'code alone still names it': ['```\nprint paddles\n```', 'Print paddles'],
  'empty lines are passed over': ['\n\n   \nLife jackets', 'Life jackets'],
  'nothing to read gives nothing': ['?!  ...', ''],
  'signs that turn text around go': ['Paddles\u202e and jackets', 'Paddles and jackets'],
};
for (const [name, [from, to]] of Object.entries(cases)) test('title: ' + name, () => assert.equal(titleFrom(from), to));

test('title: text without spaces is cut between characters', () => {
  const title = titleFrom('👩‍👩‍👧'.repeat(30) + '夏');
  assert.ok(title.length <= 60 && title.length > 40);
  assert.equal(title.length % '👩‍👩‍👧'.length, 0);
});
test('title: a long paste is quick', () => {
  const started = Date.now();
  for (const text of ['`'.repeat(1e6), '['.repeat(1e6), '* _'.repeat(3e5), 'a. '.repeat(3e5)]) assert.ok(titleFrom(text).length <= 60);
  assert.ok(Date.now() - started < 1000);
});
test('the name of a note made by New chat', () => {
  assert.deepEqual(['New chat', 'New chat 2', 'New chat about boats', 'My New chat'].map(autoNamed), [true, true, false, false]);
});

const engine = memory();
const fresh = () => engine.create({ title: NEW_CHAT, goal: '', date: '2026-12-29' });
const turn = { by: 'Codex', at: '2026-12-29 09:14', question: 'Where do kayaks go?' };
const run = { device: 'here', until: '2026-12-29 09:44' };
function asked(text = fresh()) { const begun = engine.begin(text, turn as never, run as never); assert.ok(begun.ok, begun.ok ? '' : begun.why); return begun; }
const read = (text: string) => { const parsed = engine.parse(text); assert.ok(parsed.ok); return parsed.page; };
function name(text: string, title: string) {
  const edit = engine.name(text, title);
  if (!edit.ok) return edit;
  if (edit.record) engine.files.set(edit.record.name, edit.record.body);
  return engine.apply(text, edit, edit.record);
}

test('a new chat is untouched until something is in it', () => {
  assert.ok(untouched(read(fresh())));
  assert.equal(titleOf(read(fresh()), 'New chat 2'), 'New chat 2');
  for (const text of [asked().text, fresh().replace('# New chat', '# Mine'), fresh().replace('## Goal\n', '## Goal\nKeep them dry.\n'), fresh().replace('## Open\n', '## Open\n- Who has the key?\n')]) assert.ok(!untouched(read(text)));
});
test('naming changes the title and nothing else, and the answer still arrives', () => {
  const begun = asked(), named = name(begun.text, 'Where do kayaks go?');
  assert.ok(named.ok);
  assert.equal(named.text, begun.text.replace('# New chat', '# Where do kayaks go?'));
  const done = engine.finish(named.text, begun.value, turn as never, { state: 'answered', answer: { reply: 'In the barn.', proposals: [], comments: [] } } as never, run as never);
  assert.ok(done.ok);
  assert.equal(read(done.text).turns[0]!.reply, 'In the barn.');
  assert.equal(read(done.text).title, 'Where do kayaks go?');
});
test('a title with unsafe signs is kept exactly', () => {
  const title = 'Is `$= 1` <b>safe</b> %%here%%?', named = name(asked().text, title);
  assert.ok(named.ok, named.ok ? '' : named.why);
  assert.ok(!named.text.includes('<b>') && !named.text.includes('`$='));
  assert.equal(read(named.text).title, title);
  // A goal written by hand afterwards is the user's own, and stays.
  assert.equal(read(named.text.replace('## Goal\n', '## Goal\nKeep them dry.\n')).goal, 'Keep them dry.');
});
test('only a chat with one turn and no title of its own is named', () => {
  const first = asked().text, begun = engine.begin(first, turn as never, run as never);
  const refused = [first.replace('# New chat', '# Mine'), first.replace('## Goal\n', '## Goal\nKeep them dry.\n'), first.replace('## Next\n', '## Next\n- Call the barn\n'), 'just a note'];
  if (begun.ok) refused.push(begun.text);
  for (const text of refused) assert.equal(name(text, 'Kayaks').ok, false);
});
