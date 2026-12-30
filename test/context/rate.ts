/** How often the right note is found, and how often another one is. Use: node_modules/.bin/tsx test/context/rate.ts [--misses] */
import { Finder, type Ask, type Bounds } from '../../src/context/index';
import { hideKeys, warnings } from '../../src/context/private';
import { EXCLUDED } from './notes';
import { LIFE } from './people';
import { ABOUT_ME, OTHER_WORDS, QUESTIONS, type Asked } from './questions';
import { bigVault, shelfOf } from './vault';

export const WHOLE: Bounds = { whole: true, folders: [], excluded: EXCLUDED, fixed: ['.obsidian'], missing: [], chats: false };
export const asking = (question: string, more: Partial<Ask> = {}): Ask => ({ question, always: [], last: [], added: [], removed: [], written: {}, ...more });

export async function rate(finder: Finder, list: Asked[]) {
  const misses: string[] = [];
  let withRight = 0, found = 0, first = 0, shown = 0, wrong = 0, empty = 0, withNone = 0, wrongIn = 0;
  for (const { question, right, fine = [] } of list) {
    const paths = (await finder.find(asking(question))).notes.map(n => n.path), other = paths.filter(p => !right.includes(p) && !fine.includes(p));
    shown += paths.length; wrong += other.length; if (other.length) wrongIn++;
    if (right.length) { withRight++; if (paths.includes(right[0]!)) found++; if (paths[0] === right[0]) first++; }
    else { withNone++; if (!paths.length) empty++; }
    if ((right.length && !paths.includes(right[0]!)) || other.length) misses.push(`${question}\n  shown: ${paths.join(' | ')}\n  right: ${right.join(' | ')}`);
  }
  return { questions: list.length, withRight, found, first, withNone, empty, shown, wrong, wrongIn, misses };
}

if (process.argv[1]?.endsWith('rate.ts')) {
  const finder = new Finder(shelfOf(bigVault()));
  finder.use(WHOLE);
  await finder.ready();
  for (const [name, list] of [['for tuning', QUESTIONS.filter(q => !q.aside)], ['kept aside', QUESTIONS.filter(q => q.aside)], ['in other words', OTHER_WORDS]] as const) {
    const { misses, ...numbers } = await rate(finder, list);
    console.log(name, JSON.stringify(numbers));
    if (process.argv.includes('--misses') && name !== 'kept aside') console.log(misses.join('\n'));
  }
  const kinds = new Map<string, number>();
  let lost = 0, caught = 0;
  const passwords: string[] = [];
  for (const { name, text, detail } of LIFE) {
    // Told apart, because a likely password is a reason of its own.
    const all = warnings(`${name}.md`, text).details, found = all.filter(kind => kind !== 'possible password');
    if (!detail && all.length > found.length) passwords.push(name);
    if (detail ? !found.length : found.length) console.log(detail ? 'missed' : 'left out for nothing', name, found.join(', '));
    if (detail && found.length) caught++;
    if (!detail && found.length) { lost++; for (const kind of found) kinds.set(kind, (kinds.get(kind) ?? 0) + 1); }
  }
  const useful = LIFE.filter(n => !n.detail).length;
  console.log('people, money and work', JSON.stringify({ useful, lost, byReason: Object.fromEntries(kinds), withDetail: LIFE.length - useful, caught }));
  const vault = Object.entries(bigVault()), odd = vault.filter(([path, text]) => warnings(path, hideKeys(text).text).details.includes('possible password')).map(([path]) => path);
  console.log('left out as a possible password', JSON.stringify({ useful, ofThem: passwords, vault: vault.length, inIt: odd }));
  const { notes, broad } = await finder.find(asking(ABOUT_ME));
  console.log('about me, nothing marked', JSON.stringify({ notes: notes.length, broad }));
}
