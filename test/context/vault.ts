import type { Finder, Shelf } from '../../src/context/index';
import { opening } from '../../src/context/gate';
import { NOTES } from './notes';

/** The same numbers every time. */
export function chance(seed: number) {
  return () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

/** He sees the question as it is now and says yes to it. */
export const yes = (finder: Finder, entry: string) => finder.confirm(entry, finder.doubts().find(one => one.entry === entry)?.print ?? '');

const SUBJECTS: [string, string][] = [
  ['Reading', 'novel chapter author character plot essay library critic reader poem style narrator theme memory letter history myth translation edition margin'],
  ['Software', 'server function query deploy cache branch release bug editor script module package interface request response thread table index token test'],
  ['Kitchen', 'butter garlic oven recipe onion lemon pan simmer roast pepper rice noodle broth herbs salad dough sugar kettle spoon plate'],
  ['Fitness', 'run stretch pace interval muscle breath session warmup squat distance shoes sleep rest rhythm recovery plank route hill heart strength'],
  ['Meetings', 'agenda team decision deadline budget client proposal review action owner launch quarter roadmap risk scope feedback contract hire plan status'],
  ['Garden', 'soil compost seed tomato bed watering bulbs prune hedge slug sun shade mulch bloom harvest pot fence rain root leaf'],
  ['Music', 'chord melody tempo guitar practice scale song tune string record verse chorus rehearsal rhythm ear bass drum harmony key stage'],
  ['Cities', 'street museum train station map hotel bridge market river view ticket walk square cafe tower harbour district bus evening tour'],
  ['Philosophy', 'argument virtue reason freedom mind truth doubt meaning ethics duty knowledge self language justice nature logic claim belief world cause'],
  ['House', 'paint wall shelf drill screw pipe window heating floor lamp cable tile door hinge filter boiler carpet repair paintbrush ladder'],
];
const GLUE = 'the a of to and in is that for it with as on was at by this be from or an not we can more when which there their one if will about up out so what would time'.split(' ');

/**
 * About 730 notes and 3.1 million characters, with the notes about the kayak shop among them. Half are under
 * 2,200 characters and nine in ten under 12,000, so a little longer than the plan says about the real vault. The rest of the words are noise on
 * other subjects, some of it with words from the questions.
 */
export function bigVault(notes = 730, characters = 3_100_000) {
  const next = chance(7), pick = <T>(from: readonly T[]) => from[Math.floor(next() * from.length)]!, vault: Record<string, string> = { ...NOTES };
  const extra = notes - Object.keys(NOTES).length, sizes = Array.from({ length: extra }, () => { const p = next(); return p < 0.5 ? 200 + p * 3400 : p < 0.9 ? 1900 + (p - 0.5) * 15750 : 8200; });
  // The few long ones hold what is left.
  const long = sizes.map((size, i) => size === 8200 ? i : -1).filter(i => i >= 0), left = characters - sizes.reduce((a, b) => a + b, 0) - Object.values(NOTES).join('').length;
  const share = long.map(() => 0.3 + next()), all = share.reduce((a, b) => a + b, 0);
  long.forEach((i, n) => { sizes[i]! += Math.max(0, left * share[n]! / all); });
  const names: string[] = [];
  sizes.forEach((size, n) => {
    const [folder, list] = pick(SUBJECTS), words = list.split(' '), rare = `${pick(words)}${n}`;
    const sentence = () => { const out = Array.from({ length: 6 + Math.floor(next() * 10) }, () => next() < 0.45 ? pick(words) : next() < 0.06 ? rare : next() < 0.05 ? pick(pick(SUBJECTS)[1].split(' ')) : pick(GLUE)); return `${out[0]![0]!.toUpperCase()}${out.join(' ').slice(1)}. `; };
    let text = `# ${pick(words)} and ${pick(words)} ${n}\n\n`;
    if (names.length && next() < 0.3) text += `See [[${pick(names)}]].\n\n`;
    while (text.length < size) text += next() < 0.08 ? `\n\n## ${pick(words)} ${pick(words)}\n\n` : sentence();
    const name = `${pick(words)} ${pick(words)} ${n}`;
    names.push(name);
    vault[`${folder}/${name}.md`] = text;
  });
  return vault;
}

/** A vault in memory that writes down what it was asked, so a test can prove what was never read. */
/** What `diskStamp` says, for made-up files: anything new for a new text, and which folder it is for a folder. */
export const stampOf = (files: Record<string, string>) => (path: string) => files[path] ?? (Object.keys(files).some(file => file.startsWith(`${path}/`)) ? `folder ${path}` : undefined);

export function shelfOf(files: Record<string, string>) {
  const read: string[] = [], linked: string[] = [];
  const target = (name: string) => Object.keys(files).find(path => path === name || path === `${name}.md` || path.endsWith(`/${name}.md`));
  const shelf: Shelf & { files: typeof files; asked: string[]; linksOf: string[] } = {
    files, asked: read, linksOf: linked,
    notes: () => Object.keys(files),
    folders: () => [...new Set(Object.keys(files).flatMap(path => path.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'))))],
    gone(paths) { const there = new Set([...shelf.notes(), ...shelf.folders()]); return paths.filter(path => !there.has(path)); },
    links(path) {
      linked.push(path);
      const out: Record<string, number> = {};
      for (const [, name] of files[path]!.matchAll(/\[\[([^\]|#]+)/g)) { const to = target(name!); if (to) out[to] = (out[to] ?? 0) + 1; }
      return out;
    },
    async read(path, may) {
      const text = files[path];
      if (text === undefined) throw new Error('gone');
      if (!may(opening(text))) return null;
      read.push(path);
      return text;
    },
  };
  return shelf;
}
