import { opening } from './gate';
import { stem, words } from './words';

export interface Part { heading: string; text: string }
const PIECE = 1500, GAP = '[…]';

/** Never cuts a character in two. */
function cut(text: string, size: number) {
  const end = /[\ud800-\udbff]/.test(text[size - 1] ?? '') ? size - 1 : size;
  return text.length <= size ? text : text.slice(0, end);
}

function pieces(text: string) {
  const out: { chain: string[]; text: string }[] = [];
  let chain: string[] = [], body = '', fence = '';
  const close = () => {
    let rest = body.trim();
    body = '';
    while (rest) {
      let end = rest.length;
      if (end > PIECE) { const at = Math.max(rest.lastIndexOf('\n\n', PIECE), rest.lastIndexOf('\n', PIECE) > PIECE / 2 ? rest.lastIndexOf('\n', PIECE) : 0); end = at > 200 ? at : cut(rest, rest.lastIndexOf(' ', PIECE) > 200 ? rest.lastIndexOf(' ', PIECE) : PIECE).length; }
      out.push({ chain: [...chain], text: rest.slice(0, end).trimEnd() });
      rest = rest.slice(end).trimStart();
    }
  };
  for (const line of text.split('\n')) {
    const mark = /^\s{0,3}(```+|~~~+)/.exec(line)?.[1];
    if (mark) { if (!fence) fence = mark; else if (mark[0] === fence[0] && mark.length >= fence.length) fence = ''; }
    const level = fence ? 0 : /^(#{1,6})[ \t]+\S/.exec(line)?.[1]!.length ?? 0;
    if (!level) { body += `${line}\n`; continue; }
    close();
    chain = [...chain.filter(heading => /^#+/.exec(heading)![0].length < level), cut(line.trim(), 200)];
  }
  close();
  return out;
}

/** The parts of a note that fit a question best, with the headings they stand under, in the order of the note. */
export function chooseParts(text: string, limit: number, weights: Map<string, number>): { parts: Part[]; text: string; shortened: boolean } {
  if (text.length <= limit) return { parts: [{ heading: '', text }], text, shortened: false };
  const properties = opening(text), body = properties ? text.replace(/^\ufeff?---[^]*?\n---[ \t]*(?:\r?\n|$)/, '') : text;
  const all = pieces(body).map((piece, at) => {
    const there = new Map<string, number>();
    for (const word of words(piece.text)) { const term = stem(word); if (weights.has(term)) there.set(term, (there.get(term) ?? 0) + 1); }
    const heads = new Set(words(piece.chain.join(' ')).map(stem));
    let score = at ? 0 : 0.01;
    for (const [term, weight] of weights) { const n = there.get(term) ?? 0; score += weight * (n / (n + 1) * 2 + (heads.has(term) ? 1 : 0)); }
    return { ...piece, at, score };
  });
  const chosen: typeof all = [];
  // The headings and the marks for gaps count toward the limit too.
  const cost = (piece: typeof all[number]) => piece.text.length + piece.chain.join('\n').length + GAP.length + 6;
  let left = limit - GAP.length - 2;
  for (const piece of [...all].sort((a, b) => b.score - a.score || a.at - b.at)) {
    // Without a word of the question in it, a part is only there for the start of a note that has none at all.
    if (!piece.score && chosen.some(other => other.score > 0.01)) break;
    if (cost(piece) <= left) { chosen.push(piece); left -= cost(piece); }
    else if (!chosen.length) { const room = left - (cost(piece) - piece.text.length); if (room > 0) chosen.push({ ...piece, text: cut(piece.text, room) }); break; }
  }
  chosen.sort((a, b) => a.at - b.at);
  const parts: Part[] = [], out: string[] = [];
  let shown: string[] = [], last = -1;
  for (const piece of chosen) {
    if (piece.at !== last + 1) out.push(GAP);
    const heads = piece.chain.filter((heading, i) => shown[i] !== heading);
    out.push([...heads, piece.text].join('\n'));
    parts.push({ heading: piece.chain.join(' > ').replace(/#+[ \t]+/g, ''), text: piece.text });
    shown = piece.chain;
    last = piece.at;
  }
  if (last !== all.length - 1) out.push(GAP);
  return { parts, text: out.join('\n\n'), shortened: true };
}
