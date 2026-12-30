/*!
MIT License

@lezer/markdown: Copyright (C) 2020 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
@lezer/common and @lezer/highlight: Copyright (C) 2018 by Marijn Haverbeke <marijn@haverbeke.berlin> and others

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
*/
import { GFM, parser } from '@lezer/markdown';
import type { Replacement } from './contract';

const markdown = parser.configure(GFM);
/** The one list of characters that do not show, for use inside the brackets of a pattern. */
export const UNSEEN = '\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}\\u2800';
const hidden = new RegExp(`[${UNSEEN}]|[^\\S ]`, 'u');
export function invisible(line: string) {
  return hidden.test(line.replace(/(?<=[0-9#*])\ufe0f(?=\u20e3)|(?<=\p{Extended_Pictographic})\ufe0f|(?<=\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?)\u200d(?=\p{Extended_Pictographic})/gu, ''));
}

type Resolve = (name: string) => boolean;
const url = /<https?:\/\/[a-z0-9][a-z0-9._~:/?#%+=-]*>/gi;
const local = /!\[\[([\p{L}\p{N}_ /'&.,-]+)(?:#[\p{L}\p{N}_ '-]+)?\]\]/gu;
const wiki = /\[\[([\p{L}\p{N}\p{M} /#._'()&,–—-]+)(?:\|([\p{L}\p{N}\p{M} _'()-]+))?\]\]/gu;
const link = /\[([^\[\]<>!\n]+)\]\((https?:\/\/[a-z0-9][a-z0-9._~:/?#%&+=,@-]*(?:\([a-z0-9_-]+\))?)\)/gi;
const noteLink = /\[([^\[\]<>!\n]+)\]\(([\p{L}\p{N}_'-]+\.md)\)/gu;
const prose = /^[\p{L}\p{N}\p{M}\p{Sc}\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d .,;:!?'"’‘“”()–—…/|_=+*#@%&>~·×÷±°→¿¡«»„、。，「」，،؟।✓✗•§≤≥≠-]*$/u;
const tokens = (s: string): string[] => s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
function visible(s: string) {
  return tokens(s.replace(/^\s*(?:>\s*)*(?:(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\])?)?/, '')
    .replace(wiki, (_, target, label) => label || target).replace(link, '$1').replace(noteLink, '$1').replace(/https?:\/\/\S+/gi, ''));
}

// A link can hide words from the old note even when its label is ordinary.
const commonWebWord = /^(?:the|and|for|in|on|a|an|of|or|to|at|by|is|it|with|from|www|com|net|org|html?|(?:19|20)\d\d)$/;
function concealed(line: string, old: Set<string>, resolve?: Resolve) {
  for (const [, target, label] of line.matchAll(wiki)) {
    if (!label) continue;
    const shown = new Set(tokens(label));
    const unseen = tokens(target!).filter(word => !shown.has(word));
    if (unseen.some(word => old.has(word)) || (unseen.length && (target!.includes('#') || !resolve?.(target!)))) return true;
  }
  for (const [, label, address] of line.matchAll(link)) {
    const shown = new Set(tokens(label!));
    const dest = decodeURIComponent(address!.replace(/^https?:\/\//i, ''))
      .replace(/(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/gu, ' ');
    if (tokens(dest).some(word => !commonWebWord.test(word) && old.has(word) && !shown.has(word))) return true;
  }
  for (const [, label, note] of line.matchAll(noteLink)) {
    const shown = new Set(tokens(label!));
    if (tokens(note!.slice(0, -3)).some(word => old.has(word) && !shown.has(word))) return true;
  }
  return false;
}

// Only complete, single-line spellings from this small language qualify.
export function plain(line: string, resolve?: Resolve) {
  line = line.replace(/^[ \t]+(?=(?:[-+*]|\d+[.)]) )/, '')
    .replace(/^([^$]*\d) \$$/, '$1 dollars').replace(/(\d)\^(?=\d)/g, '$1 power ');
  if (invisible(line) || /::|%%|~{2}|\\|\x60|\$(?!\d)|&(?:#|[a-z0-9]+;)|(?:^|\s)crosscheck\s*:/i.test(line)) return false;
  let rest = line.replace(local, (raw, path: string) => !path.startsWith('/') && !path.includes('..') && resolve?.(path) ? 'note' : raw);
  if (rest.includes('![')) return false;
  rest = rest.replace(url, 'link').replace(/<(?= |\d|$)/g, 'comparison')
    .replace(wiki, 'note').replace(link, 'link')
    .replace(noteLink, (raw, _label, name) => resolve?.(name) ? 'note' : raw)
    .replace(/^(\s*(?:>\s*)*(?:[-+*]|\d+[.)]) +)\[[ xX]\](?= |$)/, '$1task');
  return prose.test(rest);
}

// What in a word may be an address. This does not say what a valid address looks like: lists of that failed twice.
// Signs that close a sentence, a quotation or bold text, as in **Owner:**.
const closing = '*_~=\\x60\'"’”)\\]}|.,;:!?>';
const signs: readonly RegExp[] = [
  // www. and www2., whatever follows, and // with or without a scheme.
  /www\d*\./i, /\/\//,
  // An @ with something on both sides, or with a point after it. @ana stays free.
  /[^]@[^]|^@[^]*\./,
  // A colon followed by anything but a digit, or closing signs at the end of the word. :: is judged at its last colon.
  new RegExp(`:(?!:|\\d|[${closing}]{0,4}$)`),
  // Digits too, after a word: skype:10 is a link and 10:15 is not. A date with a time is left alone.
  /(?<![a-z0-9+.-])(?!\d{4}-\d\d-\d\dt\d\d:\d)(?=[0-9+.-]*[a-z])[a-z0-9+.-]+:\d/i,
  // A link or a reference.
  /\]\(|\]\[/,
  // A site with a path, after any sign, and one with a query or a part.
  /(?<![\p{L}\p{N}.-])[\p{L}\p{N}.-]+\.\p{L}{2,63}(?::\d+)?\/[^]/u,
  /(?<![\p{L}\p{N}@/.-])[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){0,8}\.\p{L}{2,63}(?::\d+)?[?#][^]/u,
];
const unseen = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** A word without the characters that do not show, as written and with full-width and other forms made plain. */
function forms(word: string) {
  const shown = word.replace(unseen, '');
  return [shown, shown.normalize('NFKC')];
}
const suspect = (word: string) => forms(word).some(form => signs.some(sign => sign.test(form)));
// In a property Obsidian links a whole value that starts like a scheme, even one that ends at its colon. 14:30 is not one.
const colon = (word: string) => forms(word).some(form => /:(?!\d)/.test(form));

// Only a normal space, a tab or a line end closes a word. A no-break space or another special space does not.
const words = (text: string) => text.matchAll(/[^ \t\r\n]+/g);

/**
 * Each property: its key line and every line that continues it, split as note() in prose.ts does. A line that is neither
 * leaves it unclear where a property ends, and then all of them are one piece.
 */
function properties(text: string) {
  const spans: [number, number][] = [];
  let at = 0, open = false, unclear = false;
  for (const row of text.split('\n')) {
    const from = at, to = at + row.length;
    at = to + 1;
    const fence = /^---[ \t\r]*$/.test(row);
    if (!from) { if (!fence) break; continue; }
    if (fence) return unclear && spans.length ? [[spans[0]![0], spans.at(-1)![1]] as [number, number]] : spans;
    if (/^(?:[ \t]|- |#|\r?$)/.test(row)) {
      if (open) spans.at(-1)![1] = to;
      else spans.push([from, to]);
    } else {
      unclear ||= !/^[^:\r]+:(?:[ \t\r]|$)/.test(row);
      spans.push([from, to]);
    }
    open = true;
  }
  // No closing line: these are not properties.
  return [];
}

// Only what closes a word comes off a piece. trim() would also take a no-break space or a byte order mark.
function bare(piece: string) {
  let from = 0, to = piece.length;
  while (from < to && ' \t\r\n'.includes(piece[from]!)) from++;
  while (to > from && ' \t\r\n'.includes(piece[to - 1]!)) to--;
  return piece.slice(from, to);
}

// A byte order mark at the start of a note is no part of its first word, and hides no properties.
const unmarked = (note: string) => note.startsWith('\ufeff') ? note.slice(1) : note;

/** Links, references, HTML tags and properties, which may hold spaces: what stands in one is compared as a whole. */
function constructs(text: string) {
  const spans: [number, number][] = [];
  // Where the paragraph around a place ends. Nothing here reaches further.
  let blank = -1;
  const limit = (at: number) => {
    if (blank < at) {
      const gap = /\n[ \t\r]*\n/g;
      gap.lastIndex = at;
      blank = gap.exec(text)?.index ?? text.length;
    }
    return blank;
  };
  let done = 0;
  for (const { index } of text.matchAll(/\]\(/g)) {
    if (index < done) continue;
    let at = index + 2, depth = 0;
    const last = limit(index);
    while (at < last && /[ \t\r\n]/.test(text[at]!)) at++;
    if (text[at] === '<') while (at < last && text[at] !== '>') at++;
    for (; at < last; at++) {
      if (text[at] === '\\') at++;
      else if (text[at] === '(') depth++;
      else if (text[at] === ')' && --depth < 0) break;
    }
    done = at + 1;
    spans.push([index, done]);
  }
  blank = -1, done = 0;
  for (const { index } of text.matchAll(/<(?=[\p{L}\p{N}/?])/gu)) {
    if (index < done) continue;
    const last = limit(index);
    let at = index + 1;
    while (at < last && text[at] !== '>') at++;
    done = at;
    if (at < last) spans.push([index, at + 1]);
  }
  // A reference definition: the whole line, and the next one if the address stands there.
  for (const found of text.matchAll(/^[ \t]{0,3}(?:(?:>|[-*+] )[ \t]*){0,8}\[(?!\^)(?:\\.|[^\]\\\n])*\]:(?:[ \t\r]*\n)?.*/gm)) {
    spans.push([found.index, found.index + found[0].length]);
  }
  // A property with a word that may be an address is one piece: a value may run over several lines, which Obsidian joins.
  for (const [from, to] of properties(text)) {
    const property = text.slice(from, to), value = property.replace(/^[^:\n]+:(?=[ \t\r\n]|$)/, '');
    if ([...words(property)].some(([word]) => suspect(word)) || [...words(value)].some(([word]) => colon(word))) spans.push([from, to]);
  }
  return spans;
}

/**
 * Every word that may hold a web address, exactly as it stands there: all from one normal space, tab or line end to the
 * next. A link, a reference, an HTML tag or a property that holds spaces comes out as one piece. Finding too much only
 * means that a change waits. Nothing is trimmed, since a sign that Obsidian opens with an address would hide behind the
 * same address without it.
 */
export function addresses(note: string) {
  const text = unmarked(note);
  const found = new Set<string>(), spans = constructs(text).sort((a, b) => a[0] - b[0]);
  const inWord = (at: number) => !' \t\r\n'.includes(text[at]!);
  // The pieces that links and the like cover, widened to whole words and joined where they meet.
  const pieces: [number, number][] = [];
  for (let [from, to] of spans) {
    const before = pieces.at(-1);
    if (before && from <= before[1]) {
      if (to <= before[1]) continue;
      from = before[0];
      pieces.pop();
    } else while (from > 0 && inWord(from - 1)) from--;
    while (to < text.length && inWord(to)) to++;
    pieces.push([from, to]);
  }
  let piece = 0;
  for (const { index, 0: word } of words(text)) {
    while (piece < pieces.length && pieces[piece]![1] <= index) piece++;
    if (piece < pieces.length && pieces[piece]![0] <= index) continue;
    if (suspect(word)) found.add(word);
  }
  for (const [from, to] of pieces) found.add(bare(text.slice(from, to)));
  return found;
}

/** What may hold an address and does not already stand in the note in exactly these words. */
export function newAddresses(before: string, after: string) {
  const known = addresses(before);
  for (const [word] of words(unmarked(before))) known.add(word);
  return [...addresses(after)].filter(address => !known.has(address));
}

const rows = (s: string) => (s.match(/[^\n]*\n|[^\n]+$/g) ?? []).map(raw => {
  const text = raw.replace(/\r?\n$/, '');
  return { text, end: raw.slice(text.length), blocks: '', other: '', changed: false };
});
type Row = ReturnType<typeof rows>[number];

// Longest common subsequence of visible words, never layout or URL text.
// A large comparison is review work, not a reason to block the editor.
function overlap(a: string[], b: string[]) {
  if (a.length * b.length > 65536) throw new Error('Long comparison');
  const counts = new Uint16Array(b.length + 1);
  for (const word of a) {
    let diagonal = 0;
    for (let j = 1; j <= b.length; j++) {
      const prior = counts[j]!;
      counts[j] = word === b[j - 1] ? diagonal + 1 : Math.max(prior, counts[j - 1]!);
      diagonal = prior;
    }
  }
  return counts[b.length]!;
}

function align(old: Row[], next: Row[], replacements: Replacement[], checkTime: () => void) {
  const positions = new Map<string, number[]>();
  for (let i = next.length - 1; i >= 0; i--) {
    const key = next[i]!.text;
    if (!positions.has(key)) positions.set(key, []);
    positions.get(key)!.push(i);
  }
  const original = new Set(old.map(r => r.text));
  const wordsByLine = old.map(r => visible(r.text));
  const matches: Row[] = [], weak: number[] = [];
  let j = 0;
  for (const [i, row] of old.entries()) {
    const last = next.length - old.length + i;
    if (j > last) return;
    const options = positions.get(row.text);
    while (options?.length && options.at(-1)! < j) options.pop();
    let index = options?.at(-1) ?? Infinity;
    if (index > last) {
      const words = wordsByLine[i]!;
      if (!words.length) return;
      let score = 0, plausible = 0;
      index = -1;
      for (let k = j; k <= last; k++) {
        checkTime();
        const candidate = next[k]!.text;
        if (original.has(candidate)) break;
        const shared = overlap(words, visible(candidate));
        if (shared > 1 && shared * 2 >= words.length && ++plausible > 1) return;
        if (shared > score) { score = shared; index = k; }
        else if (shared === score) index = -1;
      }
      if (index < 0 || !score || (words.length > 3 && score * 2 < words.length)) return;
      // Repeated list templates can make a deleted row look like an edit.
      // Compare ordered word overlap relative to both lines' lengths.
      const chosen = visible(next[index]!.text);
      for (const [other, alternative] of wordsByLine.entries()) {
        if (other === i || !alternative.length) continue;
        checkTime();
        if (overlap(alternative, chosen) * (words.length + chosen.length) >=
            score * (alternative.length + chosen.length)) return;
      }
      if (score === 1) weak.push(index);
    }
    while (j < index) next[j++]!.changed = true;
    const target = next[j++]!;
    if (row.end && row.end !== target.end) return;
    if (row.text !== target.text) {
      if (/:\s*$/.test(target.text) && !/:\s*$/.test(row.text)) return;
      row.changed = target.changed = true;
      replacements.push({ before: row.text, after: target.text, beforeLine: i + 1, afterLine: j });
    }
    matches.push(target);
  }
  while (j < next.length) next[j++]!.changed = true;
  if (weak.some(k => next[k - 1]?.changed || next[k + 1]?.changed)) return;
  return matches;
}

// Don't infer column boundaries from escaped pipes or list prefixes.
function simpleTables(lines: Row[]) {
  for (let i = 0; i < lines.length;) {
    if (!lines[i]!.text.includes('|')) { i++; continue; }
    let changed = false, ambiguous = false, separator = false;
    while (i < lines.length && lines[i]!.text.includes('|')) {
      const row = lines[i++]!;
      changed ||= row.changed;
      separator ||= /^\s*\|? *:?-+:? *\|/.test(row.text);
      ambiguous ||= /^\s*(?:[-*+]|\d+[.)])\s|\\\||\x60|\[[^\]]*\|/.test(row.text);
    }
    if (changed && separator && ambiguous) return false;
  }
  return true;
}

// Obsidian comments and templates aren't CommonMark. A changed row must
// be outside these regions even if a parser reports an ordinary paragraph.
function ordinary(lines: Row[], old: Set<string>, resolve?: Resolve) {
  let fence = '', prefix = '', ticks = '', comment = false, template = false, html = false, math = false, tag = false;
  let footnote = false, callout = false, separated = false;
  if (!simpleTables(lines)) return false;
  for (const row of lines) {
    const line = row.text;
    if (!line.trim()) { footnote = false; separated = true; }
    else if (separated && !/^[\s>]/.test(line)) callout = false;
    if (line.trim()) separated = false;
    if (line.includes('%%') && (fence || ticks || /\x60|\\%%|%%%|^ {4}|^\t|https?:\/\/\S*%%/i.test(line))) return false;
    if (row.changed) {
      if (fence || ticks || comment || template || html || math || tag || footnote || (callout && line.trim()) ||
          !plain(line, resolve) || concealed(line, old, resolve)) return false;
      continue;
    }
    if (fence) {
      if (line.startsWith(prefix + fence) && !line.slice(prefix.length + fence.length).trim()) fence = '';
      continue;
    }
    if (/\[\^[^\]]+\]:/.test(line)) footnote = true;
    if (/>\s*\[![^\]]+\]/.test(line)) callout = true;
    const open = /(\x60{3,}|~{3,})/.exec(line);
    if (open) {
      prefix = line.slice(0, open.index).replace(/[-+*]|\d+[.)]/g, s => ' '.repeat(s.length));
      fence = open[1]!;
      continue;
    }
    if (line.includes('>')) tag = false;
    if (/<(?! |\d|$)[^<>]+$/.test(line)) tag = true;
    for (const m of line.matchAll(/\x60+|%{2,}|<%|%>|<!--|-->|\$\$/g)) {
      const marker = m[0];
      if (marker.startsWith('\x60')) {
        if (!ticks || ticks === marker) ticks = ticks ? '' : marker;
      }
      else if (ticks || (m.index && line[m.index - 1] === '\\')) continue;
      else if (marker === '%%') comment = !comment;
      else if (marker === '<%' || marker === '%>') template = marker === '<%';
      else if (marker === '<!--' || marker === '-->') html = marker === '<!--';
      else if (marker === '$$') math = !math;
    }
  }
  return !comment;
}

const block = /^(?:Blockquote|BulletList|OrderedList|ListItem|Paragraph|Task|ATXHeading[1-6]|Table|TableRow|TableHeader|TableCell)$/;
const inline = /^(?:Document|ListMark|TaskMarker|QuoteMark|HeaderMark|TableDelimiter|Link|LinkMark|URL|Autolink|StrongEmphasis|Emphasis|EmphasisMark|HardBreak|HorizontalRule)$/;

// Parsing can veto a change, never authorize one. Compare the full block
// ancestry of each old row, plus any pre-existing non-ordinary constructs.
function structure(lines: Row[], checkTime: () => void) {
  const source = lines.map(row => row.text).join('\n');
  const indices = new Uint32Array(source.length + 1);
  let offset = 0;
  for (const [i, row] of lines.entries()) {
    indices.fill(i, offset, offset + row.text.length + 1);
    offset += row.text.length + 1;
  }
  let valid = true, budget = 500000;
  const partial = markdown.startParse(source);
  let tree;
  do { checkTime(); tree = partial.advance(); } while (!tree);
  checkTime();
  if (tree.length !== source.length) return false;
  tree.iterate({ enter(node) {
    const { name, from, to } = node;
    if (node.type.isError) valid = false;
    if (!valid || inline.test(name)) return valid;
    const known = block.test(name);
    if (name === 'Table') {
      const cells = (row: Row) => row.text.trim().replace(/^\||\|$/g, '').split('|');
      const start = indices[from]!, count = cells(lines[start + 1]!).length;
      for (let i = start; i <= indices[to - 1]!; i++) {
        if (!lines[i]!.changed) continue;
        const parts = cells(lines[i]!);
        if (lines[start]!.blocks.includes('/ListItem') || parts.length !== count ||
            parts.some(value => !value.trim())) { valid = false; return false; }
      }
    }
    const localNote = name === 'Image' && /^!\[\[[^\[\]]+\]\]$/.test(source.slice(from, to));
    const last = indices[Math.max(from, to - 1)]!;
    for (let i = indices[from]!; i <= last; i++) {
      const row = lines[i]!;
      if (--budget < 0 || (!known && !localNote && row.changed)) { valid = false; return false; }
      if (known) row.blocks += '/' + name;
      else row.other += '/' + name + ':' + (to - from);
    }
  } });
  return valid;
}

export function bodyChanges(before: string, after: string, reasons: Set<string>, replacements: Replacement[], resolve?: Resolve) {
  if (before === after) return;
  const deadline = performance.now() + 300;
  const limit = 'Check long or complex Markdown.';
  const checkTime = () => { if (performance.now() > deadline) throw new Error(limit); };
  try {
    if ((before.match(/%%/g)?.length ?? 0) % 2 || (after.match(/%%/g)?.length ?? 0) % 2) {
      reasons.add('Check unmatched note comments.');
      return;
    }
    // Lezer can process a whole paragraph in a single synchronous advance.
    // Bound that input before giving it any work, including unchanged lines.
    const old = rows(before), next = rows(after);
    for (const lines of [old, next]) {
      let span = 0;
      for (const row of lines) {
        // A list item or complete pipe row starts a new bounded unit.
        if (!row.text.trim() || /^\s*(?:(?:[-*+]|\d+[.)])\s+|\|.*\| *$)/.test(row.text)) span = 0;
        span += row.text.length;
        if (span > 8192 || row.text.length > 4096) throw new Error(limit);
      }
    }
    const matches = align(old, next, replacements, checkTime);
    if (!matches) {
      reasons.add('Check unmatched, empty or reordered lines.');
      return;
    }
    const vocabulary = new Set(old.flatMap(row => visible(row.text)));
    checkTime();
    if (ordinary(old, vocabulary, resolve) && ordinary(next, vocabulary, resolve) &&
        structure(old, checkTime) && structure(next, checkTime) &&
        old.every((row, i) => row.blocks === matches[i]!.blocks && row.other === matches[i]!.other)) {
      checkTime();
      return;
    }
  } catch (error) {
    if (error instanceof Error && error.message === limit) { reasons.add(limit); return; }
  }
  reasons.add('Check markup, hidden text or a change in structure.');
}
