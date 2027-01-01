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
