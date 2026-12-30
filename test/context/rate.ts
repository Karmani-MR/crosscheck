/** How often the right note is found, and how often another one is. Use: node_modules/.bin/tsx test/context/rate.ts [--misses] */
import { Finder, type Ask, type Bounds } from '../../src/context/index';
import { EXCLUDED } from './notes';
import { ABOUT_ME, QUESTIONS } from './questions';
import { bigVault, shelfOf } from './vault';

export const WHOLE: Bounds = { whole: true, folders: [], excluded: EXCLUDED, fixed: ['.obsidian'], missing: [], chats: false };
export const asking = (question: string, more: Partial<Ask> = {}): Ask => ({ question, always: [], last: [], added: [], removed: [], written: {}, ...more });

export async function rate(finder: Finder, aside: boolean) {
  const list = QUESTIONS.filter(q => !!q.aside === aside), misses: string[] = [];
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
  for (const aside of [false, true]) {
    const { misses, ...numbers } = await rate(finder, aside);
    console.log(aside ? 'kept aside' : 'for tuning', JSON.stringify(numbers));
    if (process.argv.includes('--misses') && !aside) console.log(misses.join('\n'));
  }
  const { notes, broad } = await finder.find(asking(ABOUT_ME));
  console.log('about me, nothing marked', JSON.stringify({ notes: notes.length, broad }));
}
