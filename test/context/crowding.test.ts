import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Finder, type Ask } from '../../src/context/index';
import { shelfOf } from './vault';

// Saved chats repeat the question word for word. They must not silently push the note that answers it out of the list.
const QUESTIONS = ['Do we send boats out in a strong wind warning?', 'What happens with a cancelled morning?'];
const NOTES: Record<string, string> = {
  'Notes/Weather policy.md': '# Weather policy\n\nNo boats leave the harbor under a strong wind warning. A cancelled morning is rebooked or refunded.\n',
  'Notes/Prices.md': '# Prices\n\nA morning tour costs forty, and the boats are cleaned on Monday.\n',
  'Notes/Bread.md': '# Bread\n\nFlour, water, salt and yeast. Bake until brown.\n',
  'Notes/Garden.md': '# Garden\n\nWater the tomatoes early and prune the hedge in June.\n',
};
// The made-up vault the window tests use. Of the question below, only "time" and "open" are in the note that fits.
const HARBOR = Object.fromEntries(['Harbor', 'Notes', 'Tasks'].flatMap(folder => readdirSync(`test/obsidian/vault/${folder}`)
  .map(file => [`${folder}/${file}`, readFileSync(`test/obsidian/vault/${folder}/${file}`, 'utf8')])));
const chat = (question: string) => `---\ncrosscheck: 2\ncreated: 2027-01-01\n---\n# ${question}\n\n## Thread\n\n### You\n\n${question}\n\n### Codex\n\n${question} We do not send boats out on a cancelled morning in a strong wind warning.\n`;
const ask = (question: string): Ask => ({ question, always: [], last: [], added: [], removed: [], written: {} });

async function found(question: string, saved: number, chats: boolean, held: Record<string, string> = NOTES) {
  const files = { ...held };
  for (let i = 1; i <= saved; i++) files[`Crosscheck/Saved ${i}.md`] = chat(question);
  const finder = new Finder(shelfOf(files));
  finder.use({ whole: true, folders: [], excluded: [], fixed: [], missing: [], chats });
  await finder.ready();
  const { notes } = await finder.find(ask(question));
  finder.close();
  return notes.map(note => note.path);
}

for (const chats of [false, true]) {
  test(`saved chats do not push a note out of the list, with other chats ${chats ? 'on' : 'off'}`, async () => {
    for (const question of QUESTIONS) {
      const alone = await found(question, 0, chats);
      assert.equal(alone[0], 'Notes/Weather policy.md');
      for (const saved of [1, 4, 5, 10, 30]) {
        const paths = await found(question, saved, chats), notes = paths.filter(path => path.startsWith('Notes/'));
        assert.deepEqual(notes, alone.slice(0, notes.length), `${saved} saved chats`);
        // At most one place goes to a chat if notes would fill all five, and none of these do.
        assert.deepEqual(notes, alone, `${saved} saved chats`);
        assert.equal(paths.length, chats ? Math.min(5, alone.length + saved) : alone.length, `${saved} saved chats`);
      }
    }
  });
}

test('with more notes than places, chats take one place and no more', async () => {
  const question = QUESTIONS[0]!, files: Record<string, string> = {};
  for (let i = 1; i <= 8; i++) files[`Notes/Wind ${i}.md`] = `# Wind ${i}\n\nA strong wind warning keeps boats in.\n`;
  for (let i = 1; i <= 8; i++) files[`Crosscheck/Saved ${i}.md`] = chat(question);
  for (let i = 1; i <= 20; i++) files[`Other/${i}.md`] = '# Other\n\nSomething else entirely.\n';
  const finder = new Finder(shelfOf(files));
  finder.use({ whole: true, folders: [], excluded: [], fixed: [], missing: [], chats: true });
  await finder.ready();
  const paths = (await finder.find(ask(question))).notes.map(note => note.path);
  assert.equal(paths.length, 5);
  assert.equal(paths.filter(path => path.startsWith('Notes/')).length, 4);
  assert.match(paths[4]!, /^Crosscheck\//);
  finder.close();
});

test('a file that may not be used any more does not set the bar, even before it was read again', async () => {
  const question = QUESTIONS[0]!, files: Record<string, string> = { ...NOTES, 'Notes/Copy.md': `# ${question}\n\n${`${question} `.repeat(8)}\n` };
  const finder = new Finder(shelfOf(files));
  finder.use({ whole: true, folders: [], excluded: [], fixed: [], missing: [], chats: false });
  await finder.ready();
  // It became a saved chat, and nothing has said so yet.
  files['Notes/Copy.md'] = chat(question);
  const paths = (await finder.find(ask(question))).notes.map(note => note.path);
  assert.ok(paths.includes('Notes/Weather policy.md'), paths.join());
  assert.ok(!paths.includes('Notes/Copy.md'));
  finder.close();
});

// "harbor" and "Saturdays" are in no note here, so the note has a little over a third of the question. A number must not tip that.
test('a number that no note holds does not drop the note', async () => {
  for (const chats of [false, true]) {
    for (const extra of ['', ' (1)', ' (10)', ' (17)', ' 2027']) {
      const paths = await found(`What time does the harbor open on Saturdays?${extra}`, 0, chats, HARBOR);
      assert.deepEqual(paths, ['Notes/Weather policy.md'], `${extra} with other chats ${chats ? 'on' : 'off'}`);
    }
  }
});

// One task note says 12, so "(12)" is counted as it always was, and that drops the note.
test('a number that some note holds is counted as before', async () => {
  for (const chats of [false, true]) assert.deepEqual(await found('What time does the harbor open on Saturdays? (12)', 0, chats, HARBOR), []);
});

const SUMS = ['What is 12 + 13 + 14 + 15?', 'What is 12 plus 13?', 'Compare 2025 to 2026 and 2027', 'What is 12 plus 2027?', 'Where is 4417?'];
test('numbers alone select nothing in the window tests\' vault', async () => {
  for (const chats of [false, true]) for (const question of SUMS) assert.deepEqual(await found(question, 0, chats, HARBOR), [], question);
});

// Everything but a lone number that no note holds has to be counted exactly as before. BEFORE is what commit a7e6b01,
// without that rule, suggests for each of these questions from these made-up notes.
const note = (title: string, text: string) => `# ${title}\n\n${text}\n`;
const MADE_UP: Record<string, string> = {
  ...HARBOR,
  'Shop/Average salary.md': note('Average salary', 'Confidential pay estimates from the interview.'),
  'Shop/Call times.md': note('Call times', 'Booking schedule for next week.'),
  'Shop/Sandwiches.md': note('Sandwiches', 'Bread plus 12 sandwiches.'),
  'Shop/Rent.md': note('Rent', 'Compare rent for 2025.'),
  'Shop/Expenses.md': note('Expenses', 'Fuel in dollars, tolls in dollars.'),
  'Shop/Running.md': note('Running', 'An easy km, then a fast km.'),
  'Shop/Next appointment.md': note('Next appointment', 'Noon.'),
  'Shop/Mode settings.md': note('Mode settings', 'Leave the mode on automatic.'),
  'Shop/Range policy.md': note('Range policy', 'The range closes at dusk.'),
  'Shop/Locker A.md': note('Locker A', 'The locker 2210 is upstairs.'),
  'Shop/Locker B.md': note('Locker B', 'The locker 4417 is by the door.'),
  'Shop/Totals.md': note('Totals', '12 13 14 15 2025 2026 2027 4417 12 13'),
  'Shop/12 13.md': note('12 13', '12 13'),
  'Daily/2026-12-30.md': note('2026-12-30', 'Walked the dog.'),
  'Daily/2026-12-31.md': note('2026-12-31', 'Fixed the gate.'),
  'Daily/2026-12-28 Monday.md': note('2026-12-28 Monday', 'Painted the shed.'),
  'Daily/20261229.md': note('20261229', 'Ordered rope.'),
  'Daily/2026-12.md': note('2026-12', 'The month in short.'),
  'Daily/Week 32.md': note('Week 32', 'Summarize the week on Friday. Day 3 was wet.'),
};
const QUESTIONS_BEFORE = [...SUMS, 'What is the average of 12, 13, 14 and 15?', 'What is 12 times 13?', 'What is 12 dollars plus 13 dollars?', 'What is 12 km plus 13 km?',
  'What number comes next: 2, 4, 6?', 'What is the mode of 12, 12, 13 and 14?', 'What is the range of 12, 13 and 14?', 'What is 12 dollars and 13 dollars?', 'How far is 12 km and 13 km?',
  'What is 144 divided by 12?', 'What is 15 percent of 80?', 'What is the square root of 144?', 'What is the average of 144?', 'Double 25 dollars', 'What is 20 dollars + tax?',
  'How many days between 2025 and 2026?', 'What did I write on 2026-12-31?', 'Summarize 2026-12-31', 'What is in my 2026-12-30 note?', 'What is in 2026-12?', 'Summarize week 32',
  'What did we do on day 3?', 'What happened on 2026-12-28 Monday?', 'What is in 20261229?', 'Where is locker 4417?', 'Where is locker 2210?', 'Compare the rent for 2025',
  'What is the average salary?', 'When are the call times?'];
const BEFORE: Record<string, string[]> = {
  'What is 12 + 13 + 14 + 15?': ['Shop/12 13.md', 'Shop/Totals.md'],
  'What is 12 plus 13?': ['Shop/12 13.md', 'Shop/Sandwiches.md', 'Shop/Totals.md'],
  'Compare 2025 to 2026 and 2027': ['Shop/Totals.md', 'Shop/Rent.md'],
  'What is 12 plus 2027?': ['Shop/Sandwiches.md', 'Shop/Totals.md'],
  'Where is 4417?': ['Shop/Locker B.md', 'Shop/Totals.md'],
  'What is the average of 12, 13, 14 and 15?': ['Shop/12 13.md', 'Shop/Totals.md'],
  'What is 12 times 13?': ['Shop/12 13.md', 'Shop/Totals.md', 'Shop/Call times.md'],
  'What is 12 dollars plus 13 dollars?': ['Shop/12 13.md', 'Shop/Sandwiches.md', 'Shop/Totals.md'],
  'What is 12 km plus 13 km?': ['Shop/12 13.md', 'Shop/Sandwiches.md', 'Shop/Totals.md'],
  'What number comes next: 2, 4, 6?': [],
  'What is the mode of 12, 12, 13 and 14?': ['Shop/12 13.md', 'Shop/Totals.md'],
  'What is the range of 12, 13 and 14?': ['Shop/12 13.md', 'Shop/Totals.md'],
  'What is 12 dollars and 13 dollars?': ['Shop/12 13.md', 'Shop/Totals.md', 'Shop/Expenses.md'],
  'How far is 12 km and 13 km?': [],
  'What is 144 divided by 12?': [],
  'What is 15 percent of 80?': [],
  'What is the square root of 144?': [],
  'What is the average of 144?': ['Shop/Average salary.md'],
  'Double 25 dollars': [],
  'What is 20 dollars + tax?': [],
  'How many days between 2025 and 2026?': ['Shop/Totals.md', 'Daily/Week 32.md', 'Shop/Rent.md'],
  'What did I write on 2026-12-31?': ['Daily/2026-12-31.md', 'Daily/2026-12.md'],
  'Summarize 2026-12-31': ['Daily/2026-12-31.md', 'Daily/2026-12.md'],
  'What is in my 2026-12-30 note?': ['Daily/2026-12-30.md', 'Daily/2026-12.md'],
  'What is in 2026-12?': ['Daily/2026-12.md', 'Daily/2026-12-30.md', 'Daily/2026-12-31.md', 'Daily/2026-12-28 Monday.md', 'Shop/Totals.md'],
  'Summarize week 32': ['Daily/Week 32.md'],
  'What did we do on day 3?': ['Daily/Week 32.md'],
  'What happened on 2026-12-28 Monday?': ['Daily/2026-12-28 Monday.md', 'Daily/2026-12.md'],
  'What is in 20261229?': ['Daily/20261229.md'],
  'Where is locker 4417?': ['Shop/Locker B.md', 'Shop/Locker A.md'],
  'Where is locker 2210?': ['Shop/Locker A.md', 'Shop/Locker B.md'],
  'Compare the rent for 2025': ['Shop/Rent.md'],
  'What is the average salary?': ['Shop/Average salary.md'],
  'When are the call times?': ['Shop/Call times.md'],
};
test('with two numbers, a sum, or a number some note holds, the same notes are suggested as before', async () => {
  for (const chats of [false, true]) for (const question of QUESTIONS_BEFORE) assert.deepEqual(await found(question, 0, chats, MADE_UP), BEFORE[question], `${question} with other chats ${chats ? 'on' : 'off'}`);
});

test('a lone number does not help a note that has only one of the words, however often', async () => {
  for (const question of ['What is in the expenses for 99 zebra crossings?', 'Where do 99 zebra dollars go?']) assert.deepEqual(await found(question, 0, false, MADE_UP), [], question);
});
