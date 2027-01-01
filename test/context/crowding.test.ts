import assert from 'node:assert/strict';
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
const chat = (question: string) => `---\ncrosscheck: 2\ncreated: 2027-01-01\n---\n# ${question}\n\n## Thread\n\n### You\n\n${question}\n\n### Codex\n\n${question} We do not send boats out on a cancelled morning in a strong wind warning.\n`;
const ask = (question: string): Ask => ({ question, always: [], last: [], added: [], removed: [], written: {} });

async function found(question: string, saved: number, chats: boolean) {
  const files = { ...NOTES };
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
