import type { HiddenKind } from '../hidden';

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
