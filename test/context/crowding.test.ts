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
    for (const extra of ['', ' (1)', ' (10)', ' (12)', ' (17)', ' 2027']) {
      const paths = await found(`What time does the harbor open on Saturdays?${extra}`, 0, chats, HARBOR);
      assert.deepEqual(paths, ['Notes/Weather policy.md'], `${extra} with other chats ${chats ? 'on' : 'off'}`);
    }
  }
});

const SUMS = ['What is 12 + 13 + 14 + 15?', 'What is 12 plus 13?', 'Compare 2025 to 2026 and 2027', 'What is 12 plus 2027?', 'Where is 4417?'];
/** Notes and titles full of the numbers asked about, and passing mentions of the words beside them. */
const NUMBERS: Record<string, string> = {
  'Notes/Calls.md': '# Calls\n\nCall back by 12. Room 13, desk 14, shelf 15.\n',
  'Notes/Totals.md': '# Totals\n\n12 13 14 15 2025 2026 2027 4417 12 13\n',
  'Notes/12 13.md': '# 12 13\n\n12 13\n',
  'Notes/2025 to 2026.md': '# 2025 to 2026\n\n2025 2026\n',
};

for (const chats of [false, true]) {
  test(`numbers alone select nothing, with other chats ${chats ? 'on' : 'off'}`, async () => {
    for (const question of SUMS) {
      assert.deepEqual(await found(question, 0, chats, HARBOR), [], question);
      // Also with chats titled by numbers alone, which hold nothing else.
      const titled = { ...NUMBERS, 'Crosscheck/12 13.md': '---\ncrosscheck: 2\n---\n# 12 13\n', 'Crosscheck/2025 2026 2027.md': '---\ncrosscheck: 2\n---\n# 2025 2026 2027\n' };
      const paths = await found(question, 0, chats, { ...HARBOR, ...titled });
      assert.deepEqual(paths, [], question);
    }
  });
}

test('a number no note holds does not let a single passing word in', async () => {
  const files = { ...HARBOR, 'Notes/Picnic.md': '# Picnic\n\nBread, and plus a blanket. Compare nothing.\n' };
  for (const question of SUMS) assert.deepEqual(await found(question, 0, false, files), [], question);
});

test('a number helps a note that matches on words, and tells two of them apart', async () => {
  const files = {
    ...HARBOR,
    'Notes/Locker A.md': '# Locker A\n\nThe locker 2210 is upstairs.\n',
    'Notes/Locker B.md': '# Locker B\n\nThe locker 4417 is by the door.\n',
  };
  assert.equal((await found('Where is locker 4417?', 0, false, files))[0], 'Notes/Locker B.md');
  assert.equal((await found('Where is locker 2210?', 0, false, files))[0], 'Notes/Locker A.md');
  assert.deepEqual(await found('Where is 4417?', 0, false, files), []);
});

// Numbers with words for working with them have no subject, however often a note or a title says those words.
const MATHS = [...SUMS, 'What is the average of 12, 13, 14 and 15?', 'What is 12 times 13?', 'What is 12 minus 5?', 'What is 144 divided by 12?', 'Does 12 plus 13 equal 25?',
  'What is the sum of 12 and 13?', 'Total of 12, 13 and 14', 'What is 15 percent of 80?', 'What is the difference between 2025 and 2019?', 'How many days between 2025 and 2026?',
  'How many weeks are in 3 years?', 'Multiply 12 by 13', 'Subtract 5 from 12', 'What is the square root of 144?', 'What is the median of 3, 5 and 9?', 'Calculate 12 * 13',
  'Add 12 and 13', 'What is the product of 6 and 7?', 'What number comes next: 2, 4, 6?', 'Round 12.5', '12x + 13 = 25', 'What is 12 versus 13?', 'Was ist 12 mal 13?', 'What is 2026-12-31 minus 30 days?'];
const WORDY: Record<string, string> = {
  'Shop/Average salary.md': '# Average salary\n\nConfidential pay estimates from the interview.\n',
  'Shop/Call times.md': '# Call times\n\nBooking schedule for next week.\n',
  'Shop/Sandwiches.md': '# Sandwiches\n\nBread plus 12 sandwiches.\n',
  'Shop/Rent.md': '# Rent\n\nCompare rent for 2025.\n',
  'Shop/Sums.md': '# Sum total\n\nAverage times: plus, minus, divided, percent, difference, product, median, square root, days, weeks, years, number, round. 12 13 14 15 2025 2026 5 144 80.\n',
  'Shop/12 times 13.md': '# 12 times 13\n\nTimes table.\n',
  'Shop/Percent of 80.md': '# Percent of 80\n\nPercent.\n',
};

for (const chats of [false, true]) {
  test(`numbers beside words for working with them select nothing, with other chats ${chats ? 'on' : 'off'}`, async () => {
    const files = { ...HARBOR, ...WORDY, 'Crosscheck/Average times.md': '---\ncrosscheck: 2\n---\n# Average times\n\nplus plus 12 times times 13\n' };
    for (const question of MATHS) assert.deepEqual(await found(question, 0, chats, files), [], question);
  });
}

test('those words still find a note when no number is beside them, or when something else names the subject', async () => {
  const files = { ...HARBOR, ...WORDY };
  assert.equal((await found('What is the average salary?', 0, false, files))[0], 'Shop/Average salary.md');
  assert.equal((await found('When are the call times?', 0, false, files))[0], 'Shop/Call times.md');
  assert.equal((await found('Compare the rent for 2025', 0, false, files))[0], 'Shop/Rent.md');
  assert.ok((await found('How many sandwiches are 12 plus 13?', 0, false, files)).includes('Shop/Sandwiches.md'));
  assert.equal((await found('What is in [[Call times]] for 12 times 13?', 0, false, files))[0], 'Shop/Call times.md');
});

test('a note named by its whole date is found by that date', async () => {
  const day = (date: string) => `# ${date}\n\nWalked the dog and fixed the gate.\n`;
  const files = { ...HARBOR, ...WORDY, 'Daily/2026-12-30.md': day('2026-12-30'), 'Daily/2026-12-31.md': day('2026-12-31') };
  for (const [question, date] of [['What did I write on 2026-12-31?', '31'], ['Summarize 2026-12-31', '31'], ['What is in my 2026-12-30 note?', '30'], ['2026-12-30', '30']] as const)
    assert.deepEqual(await found(question, 0, false, files), [`Daily/2026-12-${date}.md`], question);
  // The same numbers in another order, or inside a longer run, are no name.
  for (const question of [...MATHS.slice(0, -1), 'What is 31 12 2026?', 'What is 2026 12 31?', 'Where is 12026-12-31?', 'Where is 2026-12-310?'])
    assert.deepEqual(await found(question, 0, false, files), [], question);
});
