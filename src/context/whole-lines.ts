const GAP = '[…]';
const HEADING = /^#{1,6}[ \t]/;

/**
 * Whether a shortened text is honest: whole lines of the note in their order, and a gap mark wherever something is missing in between or at the end.
 * A line that was cut needs the mark in the line itself, so that "Do not send money." never becomes "send money.".
 * Headings may stand for what is under them, but only as whole lines too. Empty lines and indentation do not count.
 */
export function wholeLines(whole: string, part: string): boolean {
  const lines = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean), source = lines(whole);
  // Every place in the note where the text could be by now, because a line can stand in it twice.
  let at = [-1], joined = false, same = false, any = false;
  for (const line of lines(part)) {
    if (line === GAP) { joined = same = false; continue; }
    if (HEADING.test(line) && source.includes(line)) { joined = same = false; continue; }
    any = true;
    const before = line.startsWith(`${GAP} `), after = line.endsWith(` ${GAP}`), text = line.slice(before ? GAP.length + 1 : 0, after ? -GAP.length - 1 : undefined).trim();
    const fits = (it: string | undefined) => it !== undefined && !!text && (before ? after ? it.includes(text) : it.endsWith(text) : after ? it.startsWith(text) : it === text);
    const first = Math.min(...at) + (same && before ? 0 : 1);
    at = joined && !before ? at.map(place => place + 1).filter(place => fits(source[place])) : source.flatMap((it, place) => place >= first && fits(it) ? [place] : []);
    if (!at.length) return false;
    joined = !after;
    same = after;
  }
  return any && (!joined || at.includes(source.length - 1));
}
