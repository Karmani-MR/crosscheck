/** One line of a note, and what happened to it. `mark` is the part that differs from the line it replaced. */
export interface Line { kind: 'same' | 'added' | 'removed'; text: string; end: string; mark?: [number, number] }

/** Above this many pairs, comparing takes too long. Then the changed part is shown as all removed and all added, so nothing is left out. */
const MOST = 4_000_000;

const split = (text: string): Line[] => (text.match(/[^\n]*\n|[^\n]+$/g) ?? []).map(line => {
  const end = /\r?\n$/.exec(line)?.[0] ?? '';
  return { kind: 'same', text: line.slice(0, line.length - end.length), end };
});
// Only a last line has no line break. That it gets one is said once for the whole note.
const equal = (a: Line, b: Line) => a.text === b.text && (a.end === b.end || !a.end || !b.end);

/** Every line of both texts, in order. Nothing is ever dropped or shortened here. */
export function compare(before: string | null, after: string | null): Line[] {
  const old = split(before ?? ''), now = split(after ?? '');
  let from = 0, till = 0;
  while (from < old.length && from < now.length && equal(old[from]!, now[from]!)) from++;
  while (till < old.length - from && till < now.length - from && equal(old[old.length - 1 - till]!, now[now.length - 1 - till]!)) till++;
  const a = old.slice(from, old.length - till), b = now.slice(from, now.length - till), wide = b.length + 1;
  const as = (kind: Line['kind']) => (line: Line): Line => ({ ...line, kind });
  const middle: Line[] = [];
  if (a.length * b.length > MOST) middle.push(...a.map(as('removed')), ...b.map(as('added')));
  else {
    // The longest run of lines both have, counted from the end.
    const best = new Uint32Array((a.length + 1) * wide);
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
      best[i * wide + j] = equal(a[i]!, b[j]!) ? best[(i + 1) * wide + j + 1]! + 1 : Math.max(best[(i + 1) * wide + j]!, best[i * wide + j + 1]!);
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && equal(a[i]!, b[j]!)) { middle.push(b[j]!); i++; j++; }
      else if (i < a.length && (j === b.length || best[(i + 1) * wide + j]! >= best[i * wide + j + 1]!)) middle.push(as('removed')(a[i++]!));
      else middle.push(as('added')(b[j++]!));
    }
  }
  return pair([...now.slice(0, from), ...middle, ...now.slice(now.length - till)]);
}

/** Marks what differs between a removed line and the one that took its place, in whole words. */
function pair(lines: Line[]) {
  for (let i = 0; i < lines.length;) {
    const next = (kind: Line['kind'], at: number) => { while (lines[at]?.kind === kind) at++; return at; };
    const added = next('removed', i), end = next('added', added);
    for (let k = 0; i + k < added && added + k < end; k++) mark(lines[i + k]!, lines[added + k]!);
    i = Math.max(end, i + 1);
  }
  return lines;
}

function mark(a: Line, b: Line) {
  const old = a.text.split(/(\s+)/), now = b.text.split(/(\s+)/), least = Math.min(old.length, now.length);
  let from = 0, till = 0;
  while (from < least && old[from] === now[from]) from++;
  while (till < least - from && old[old.length - 1 - till] === now[now.length - 1 - till]) till++;
  const size = (words: string[]) => words.join('').length;
  const start = size(old.slice(0, from)), rest = size(old.slice(old.length - till));
  // Two lines with little in common are simply two lines.
  if ((start + rest) * 3 < Math.min(a.text.length, b.text.length)) return;
  // Nothing to mark where only words were put in, or only the line break changed.
  for (const line of [a, b]) if (line.text.length - rest > start) line.mark = [start, line.text.length - rest];
}

/** Unchanged lines away from any change are put together, for a button that shows them. */
export function gather(lines: Line[], around = 2): (Line | Line[])[] {
  const near = new Uint8Array(lines.length);
  lines.forEach((line, i) => { if (line.kind !== 'same') near.fill(1, Math.max(0, i - around), i + around + 1); });
  const out: (Line | Line[])[] = [];
  for (let i = 0; i < lines.length;) {
    let end = i;
    while (end < lines.length && !near[end]) end++;
    // A button in place of one line saves nothing.
    if (end - i > 1) out.push(lines.slice(i, end)); else out.push(...lines.slice(i, end));
    if (end < lines.length) out.push(lines[end++]!);
    i = end;
  }
  return out;
}

const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Zl}\p{Zp}\p{Zs}\u115f\u1160\u2800\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/u;
/** Cuts a text where it has a character that does not show, or that turns text around, so it can be named. An emoji may need some of them. */
export function reveal(text: string): { text: string; code?: string }[] {
  const out: { text: string; code?: string }[] = [], all = [...text], picture = (s = '') => /[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f]/u.test(s);
  let plain = '';
  all.forEach((char, i) => {
    const fine = char === ' ' || char === '\t' || !UNSEEN.test(char)
      || (char === '\u200d' && picture(all[i - 1]) && picture(all[i + 1])) || (/[\ufe0e\ufe0f]/.test(char) && /[\p{Extended_Pictographic}\d#*]/u.test(all[i - 1] ?? ''));
    if (fine) { plain += char; return; }
    if (plain) out.push({ text: plain });
    plain = '';
    out.push({ text: char, code: `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}` });
  });
  if (plain) out.push({ text: plain });
  return out;
}
