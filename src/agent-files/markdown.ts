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
const hidden = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|[^\S ]/u;
export function invisible(line: string) {
  return hidden.test(line.replace(/(?<=\p{Extended_Pictographic})\ufe0f|(?<=\p{Extended_Pictographic}\ufe0f?)\u200d(?=\p{Extended_Pictographic})/gu, ''));
}

type Resolve = (name: string) => boolean;
const url = /<https?:\/\/[a-z0-9][a-z0-9._~:/?#%+=-]*>/gi;
const local = /!\[\[([\p{L}\p{N}_ /'-]+(?:\.md)?)(?:#[\p{L}\p{N}_ '-]+)?\]\]/gu;
const wiki = /\[\[[\p{L}\p{N}\p{M} /#._'()-]+(?:\|[\p{L}\p{N}\p{M} _'()-]+)?\]\]/gu;
const link = /\[[^\[\]<>!\n]+\]\(https?:\/\/[a-z0-9][a-z0-9._~:/?#%&+=-]*\)/gi;
const prose = /^[\p{L}\p{N}\p{M}\p{Sc}\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d .,;:!?'"’‘“”()–—…/|_=+*#@%&>~·×÷±°→-]*$/u;

// Only complete, single-line spellings from this small language qualify.
// In particular, don't try to decode or decide what an image might load.
export function plain(line: string, resolve?: Resolve) {
  if (invisible(line) || /::|%%|~{2}|\\|\x60|\$(?!\d)|&(?:#|[a-z0-9]+;)|(?:^|\s)crosscheck\s*:/i.test(line)) return false;
  let rest = line.replace(local, (raw, path: string) => resolve?.(path) ? 'note' : raw);
  if (rest.includes('![')) return false;
  rest = rest.replace(url, 'link').replace(/<(?= |\d|$)/g, 'comparison')
    .replace(wiki, 'note').replace(link, 'link')
    .replace(/^(\s*(?:>\s*)*(?:[-+*]|\d+[.)]) +)\[[ xX]\](?= |$)/, '$1task');
  return prose.test(rest);
}

const rows = (s: string) => (s.match(/[^\n]*\n|[^\n]+$/g) ?? []).map(raw => {
  const text = raw.replace(/\r?\n$/, '');
  return { text, end: raw.slice(text.length), blocks: '', other: '', changed: false };
});
type Row = ReturnType<typeof rows>[number];

// Match identical lines in order first. An existing line cannot turn into
// a blank or a list marker, or be silently counted again after a move.
function align(old: Row[], next: Row[], replacements: Replacement[]) {
  const positions = new Map<string, number[]>();
  for (let i = next.length - 1; i >= 0; i--) {
    const key = next[i]!.text;
    if (!positions.has(key)) positions.set(key, []);
    positions.get(key)!.push(i);
  }
  const original = new Set(old.map(r => r.text));
  const matches: Row[] = [];
  let j = 0;
  for (const [i, row] of old.entries()) {
    const options = positions.get(row.text);
    while (options?.length && options.at(-1)! < j) options.pop();
    const anchor = options?.at(-1) ?? j;
    const index = anchor + old.length - i <= next.length ? anchor : j;
    if (index + old.length - i > next.length) return;
    while (j < index) next[j++]!.changed = true;
    const target = next[j++]!;
    if (row.end && row.end !== target.end) return;
    if (row.text !== target.text) {
      // A replacement must not put previously visible words behind a label.
      const visible = target.text.replace(/\[\[[^\[\]]+\|([^\[\]]+)\]\]/g, '$1')
        .replace(/\[([^\[\]]+)\]\(https?:\/\/[^()]+\)/gi, '$1');
      if (!visible.includes(row.text) && target.text.includes(row.text)) return;
      if (original.has(target.text) || !row.text.trim() ||
          !/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(target.text
            .replace(/^\s*(?:>\s*)*(?:(?:[-+*]|\d+[.)])\s*(?:\[[ xX]\])?)?/, ''))) return;
      row.changed = target.changed = true;
      replacements.push({ before: row.text, after: target.text, beforeLine: i + 1, afterLine: j });
    }
    matches.push(target);
  }
  while (j < next.length) next[j++]!.changed = true;
  return matches;
}

// Obsidian comments and templates aren't CommonMark. A changed row must
// be outside these regions even if a parser reports an ordinary paragraph.
function ordinary(lines: Row[], resolve?: Resolve) {
  let fence = '', ticks = '', comment = false, template = false, html = false, math = false, tag = false;
  for (const row of lines) {
    const line = row.text;
    if (row.changed) {
      if (fence || ticks || comment || template || html || math || tag || !plain(line, resolve)) return false;
      continue;
    }
    if (fence) {
      if (line.startsWith(fence) && !line.slice(fence.length).trim()) fence = '';
      continue;
    }
    const open = /(\x60{3,}|~{3,})/.exec(line);
    if (open) { fence = open[1]!; continue; }
    if (line.includes('>')) tag = false;
    if (/<(?! |\d|$)[^<>]+$/.test(line)) tag = true;
    for (const m of line.matchAll(/\x60+|%%|<%|%>|<!--|-->|\$\$/g)) {
      const marker = m[0];
      if (marker === '%%') comment = !comment;
      else if (marker === '<%' || marker === '%>') template = marker === '<%';
      else if (marker === '<!--' || marker === '-->') html = marker === '<!--';
      else if (marker === '$$') math = !math;
      else if (!ticks || ticks === marker) ticks = ticks ? '' : marker;
    }
  }
  return true;
}

const block = /^(?:Blockquote|BulletList|OrderedList|ListItem|Paragraph|Task|ATXHeading[1-6]|Table|TableRow|TableHeader|TableCell)$/;
const inline = /^(?:Document|ListMark|TaskMarker|QuoteMark|HeaderMark|TableDelimiter|Link|LinkMark|URL|Autolink|StrongEmphasis|Emphasis|EmphasisMark|HardBreak)$/;

// Parsing can veto a change, never authorize one. Compare the full block
// ancestry of each old row, plus any pre-existing non-ordinary constructs.
function structure(lines: Row[]) {
  const source = lines.map(row => row.text).join('\n');
  const indices = new Uint32Array(source.length + 1);
  let offset = 0;
  for (const [i, row] of lines.entries()) {
    indices.fill(i, offset, offset + row.text.length + 1);
    offset += row.text.length + 1;
  }
  let valid = true, budget = 500000;
  const tree = markdown.parse(source);
  if (tree.length !== source.length) return false;
  tree.iterate({ enter(node) {
    const { name, from, to } = node;
    if (node.type.isError) valid = false;
    if (!valid || inline.test(name)) return valid;
    const known = block.test(name);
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
  const old = rows(before), next = rows(after);
  const matches = align(old, next, replacements);
  if (!matches) {
    reasons.add('Check removed, empty or reordered lines.');
    return;
  }
  try {
    if (ordinary(old, resolve) && ordinary(next, resolve) && structure(old) && structure(next) &&
        old.every((row, i) => row.blocks === matches[i]!.blocks && row.other === matches[i]!.other)) return;
  } catch { /* A parser or local lookup failure always requires review. */ }
  reasons.add('Check markup, hidden text or a change in structure.');
}
