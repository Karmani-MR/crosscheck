const GAP = '[…]';

/**
 * Whether a shortened text is honest: whole lines of the note in their order, and a gap mark wherever one is missing, also at the start, at the end and under a heading.
 * A line that was cut needs the mark in the line itself, so that "Do not send money." never becomes "send money.".
 * Properties and headings are lines like any other, because they can say that the rest does not hold. Empty lines and indentation do not count.
 */
export function wholeLines(whole: string, part: string): boolean {
  const lines = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean), source = lines(whole);
  // Every place in the note where the text could be by now, because a line can stand in it twice.
  let at = [-1], joined = true, same = false, any = false;
  for (const line of lines(part)) {
    if (line === GAP) { joined = same = false; continue; }
    any = true;
    const before = line.startsWith(`${GAP} `), after = line.endsWith(` ${GAP}`), text = line.slice(before ? GAP.length + 1 : 0, after ? -GAP.length - 1 : undefined).trim();
    const fits = (it: string) => !!text && (before ? after ? it.includes(text) : it.endsWith(text) : after ? it.startsWith(text) : it === text);
    const first = Math.min(...at) + (same && before ? 0 : 1);
    at = joined && !before ? at.map(place => place + 1).filter(place => place < source.length && fits(source[place]!)) : source.flatMap((it, place) => place >= first && fits(it) ? [place] : []);
    if (!at.length) return false;
    joined = !after;
    same = after;
  }
  return any && (!joined || at.includes(source.length - 1));
}
