import { hiddenCharacters, type HiddenKind } from '../hidden';

/** For example "36 invisible characters and 1 that changes the reading direction". Empty if there are none. */
export function hiddenWords(found: readonly { kind: HiddenKind; count: number }[]): string {
  const words: string[] = [];
  for (const kind of ['invisible', 'control', 'direction'] as const) {
    const count = found.reduce((sum, it) => sum + (it.kind === kind ? it.count : 0), 0), character = count === 1 ? 'character' : 'characters';
    if (!count) continue;
    if (kind !== 'direction') words.push(`${count} ${kind} ${character}`);
    else words.push(`${count}${words.length ? '' : ` ${character}`} that ${count === 1 ? 'changes' : 'change'} the reading direction`);
  }
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** Says how many there are and where, for a text that has not been opened. The first places are named, and the rest are counted. */
export function hiddenPlaces(found: readonly { place: string; kind: HiddenKind; count: number }[]): string {
  const places = [...new Set(found.map(it => it.place))], of = (some: string[]) => hiddenWords(found.filter(it => some.includes(it.place)));
  if (places.length > 3) return `${of(places)}, in ${places.length} parts of it`;
  return places.map(place => `${of([place])} in ${place}`).join('; ');
}

const AROUND = 32, MOST = 50;

/** Each place with a little of the text on both sides, up to the next one. Neighbors count as one place. */
export function hiddenSpots(text: string): { spots: { before: string; mark: string; after: string }[]; more: number } {
  const runs: { from: number; to: number; codes: string[] }[] = [];
  for (const { index, length, code } of hiddenCharacters(text)) {
    const last = runs.at(-1);
    if (last?.to === index) { last.to += length; last.codes.push(code); }
    else runs.push({ from: index, to: index + length, codes: [code] });
  }
  const spots = runs.slice(0, MOST).map(({ from, to, codes }, i) => {
    // By whole characters, so that none is cut in half.
    const left = [...text.slice(runs[i - 1]?.to ?? 0, from)], right = [...text.slice(to, runs[i + 1]?.from)];
    const start = left.length <= AROUND && !i, end = right.length <= AROUND && i === runs.length - 1;
    const tidy = (characters: string[]) => characters.join('').replace(/\s+/g, ' ');
    return {
      before: `${start ? '' : '…'}${tidy(left.slice(-AROUND))}`, after: `${tidy(right.slice(0, AROUND))}${end ? '' : '…'}`,
      mark: codes.length < 3 ? codes.join(' ') : `${codes[0]} and ${codes.length - 1} more`,
    };
  });
  return { spots, more: runs.length - spots.length };
}

/** For reading only. The marks stand here and never in the text that is sent. */
export function drawHidden(parent: HTMLElement, text: string) {
  const { spots, more } = hiddenSpots(text);
  const rows = parent.createEl('ul', { cls: 'crosscheck-hidden-spots', attr: { 'data-cc': 'hidden-spots', tabindex: '0', 'aria-label': 'Where they are' } });
  for (const { before, mark, after } of spots) {
    const row = rows.createEl('li', { attr: { dir: 'auto' } });
    row.appendText(before);
    row.createSpan({ cls: 'crosscheck-code-point', text: mark });
    row.appendText(after);
  }
  if (more) rows.createEl('li', { cls: 'crosscheck-faint', text: `And ${more} more places.` });
}
