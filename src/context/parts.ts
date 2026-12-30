import { opening } from './gate';
import { stem, words } from './words';

export interface Part { heading: string; text: string }
const PIECE = 1500, GAP = '[…]';

/** Never cuts a character in two. */
function cut(text: string, size: number) {
  const end = /[\ud800-\udbff]/.test(text[size - 1] ?? '') ? size - 1 : size;
  return text.length <= size ? text : text.slice(0, end);
}

/** Where to cut inside a line, if there is no other way: after a sentence, or at least after a word. */
function inside(line: string, room: number) {
  const view = cut(line, room), least = room / 8;
  let end = 0;
  for (const m of view.matchAll(/[.!?…]["'”’)\]]{0,3}(?=\s)|[。！？]/g)) end = m.index + m[0].length;
  if (end > least) return end;
  const space = view.lastIndexOf(' ');
  return space > least ? space : view.length;
}

interface Heading { line: number; text: string }
/** Some lines of a note, from line `from` to line `to`. `head` and `tail` say that it starts or ends inside a line. `lead` is the space before it then. */
interface Piece { chain: Heading[]; text: string; from: number; to: number; head: boolean; tail: boolean; lead: string }
const breaks = (text: string) => text.split('\n').length - 1;

function pieces(text: string, first: number) {
  const out: Piece[] = [];
  let chain: Heading[] = [], body = '', from = first, fence = '';
  const close = () => {
    let rest = body.trimEnd(), line = from, head = false, lead = '';
    body = '';
    const skip = () => { const empty = /^(?:[ \t\r]*\n)+/.exec(rest)?.[0] ?? ''; line += breaks(empty); rest = rest.slice(empty.length); };
    skip();
    while (rest) {
      let end = rest.length;
      if (end > PIECE) { const block = rest.lastIndexOf('\n\n', PIECE), row = rest.lastIndexOf('\n', PIECE); end = block > 200 ? block : row > 0 ? row : inside(rest, PIECE); }
      const text = rest.slice(0, end).trimEnd() || rest.slice(0, end), to = line + breaks(text);
      rest = rest.slice(text.length);
      const space = /^[ \t\r]*/.exec(rest)![0], tail = !!rest && rest[space.length] !== '\n';
      out.push({ chain: [...chain], text, from: line, to, head, tail, lead });
      line = to; head = tail; lead = space;
      if (tail) rest = rest.slice(space.length); else skip();
    }
  };
  text.split('\n').forEach((line, i) => {
    const mark = /^\s{0,3}(```+|~~~+)/.exec(line)?.[1];
    if (mark) { if (!fence) fence = mark; else if (mark[0] === fence[0] && mark.length >= fence.length) fence = ''; }
    const level = fence ? 0 : /^(#{1,6})[ \t]+\S/.exec(line)?.[1]!.length ?? 0;
    if (!level) { body += `${line}\n`; return; }
    close();
    from = first + i + 1;
    const heading = line.trim();
    chain = [...chain.filter(({ text }) => /^#+/.exec(text)![0].length < level), { line: first + i, text: heading.length > 200 ? `${heading.slice(0, inside(heading, 196)).trimEnd()} ${GAP}` : heading }];
  });
  close();
  return out;
}

/** Cuts a piece to the room there is, at the end of a line if it has more than one. */
function shorten(piece: Piece, room: number): Piece {
  if (piece.text.length <= room) return piece;
  const row = piece.text.lastIndexOf('\n', room), text = piece.text.slice(0, row > 0 ? row : inside(piece.text, room)).trimEnd();
  return { ...piece, text, to: piece.from + breaks(text), tail: row <= 0 };
}

/**
 * The parts of a note that fit a question best, with the headings they stand under, in the order of the note.
 * Whole lines, with a mark on a line of its own where some are missing, and a mark in the line where a line was cut.
 */
export function chooseParts(text: string, limit: number, weights: Map<string, number>): { parts: Part[]; text: string; shortened: boolean } {
  if (text.length <= limit) return { parts: [{ heading: '', text }], text, shortened: false };
  const properties = opening(text), body = properties ? text.replace(/^\ufeff?---[^]*?\n---[ \t]*(?:\r?\n|$)/, '') : text;
  const all = pieces(body, breaks(text.slice(0, text.length - body.length))).map((piece, at) => {
    const there = new Map<string, number>();
    for (const word of words(piece.text)) { const term = stem(word); if (weights.has(term)) there.set(term, (there.get(term) ?? 0) + 1); }
    const heads = new Set(words(piece.chain.map(heading => heading.text).join(' ')).map(stem));
    let score = at ? 0 : 0.01;
    for (const [term, weight] of weights) { const n = there.get(term) ?? 0; score += weight * (n / (n + 1) * 2 + (heads.has(term) ? 1 : 0)); }
    return { ...piece, at, score };
  });
  const chosen: typeof all = [];
  // The headings and the marks for gaps count toward the limit too.
  const cost = (piece: typeof all[number]) => piece.text.length + piece.chain.reduce((sum, { text }) => sum + text.length + GAP.length + 2, 0) + GAP.length * 3 + 6;
  let left = limit - GAP.length - 2;
  for (const piece of [...all].sort((a, b) => b.score - a.score || a.at - b.at)) {
    // Without a word of the question in it, a part is only there for the start of a note that has none at all.
    if (!piece.score && chosen.some(other => other.score > 0.01)) break;
    if (cost(piece) <= left) { chosen.push(piece); left -= cost(piece); }
    else if (!chosen.length) { const room = left - (cost(piece) - piece.text.length); if (room > 0) chosen.push({ ...piece, ...shorten(piece, room) }); break; }
  }
  chosen.sort((a, b) => a.at - b.at);
  // How many lines with something in them stand before each line.
  const before = [0];
  for (const line of text.split('\n')) before.push(before.at(-1)! + (line.trim() ? 1 : 0));
  const parts: Part[] = [], out: string[] = [], shown = new Set<number>();
  let last = -1;
  chosen.forEach((piece, i) => {
    const missing = (line: number) => before[line]! > before[last + 1]!, end = piece.tail && chosen[i + 1]?.at !== piece.at + 1 ? ` ${GAP}` : '';
    if (piece.head && chosen[i - 1]?.at === piece.at - 1) {
      const more = `${piece.lead}${piece.text}${end}`;
      out[out.length - 1] += more;
      parts.at(-1)!.text += more;
    } else {
      const rows: string[] = [], heads = piece.chain.filter(heading => !shown.has(heading.line));
      if (missing(heads[0]?.line ?? piece.from)) out.push(GAP);
      heads.forEach((heading, n) => { if (n && missing(heading.line)) rows.push(GAP); rows.push(heading.text); shown.add(heading.line); last = heading.line; });
      if (heads.length && missing(piece.from)) rows.push(GAP);
      const own = `${piece.head ? `${GAP} ` : ''}${piece.text}${end}`;
      out.push([...rows, own].join('\n'));
      parts.push({ heading: piece.chain.map(heading => heading.text).join(' > ').replace(/#+[ \t]+/g, ''), text: own });
    }
    last = piece.to;
  });
  if (before.at(-1)! > before[last + 1]!) out.push(GAP);
  return { parts, text: out.join('\n\n'), shortened: true };
}
