/**
 * Reads the Markdown that AI tools write, for showing it. It knows a few constructs, and everything else stays text as written.
 * The result is a flat list, so no depth of nesting can overflow the stack, and every step looks at each character a fixed number of times.
 */
export type Tag = 'p' | 'heading' | 'ul' | 'ol' | 'li' | 'code-block' | 'code' | 'strong' | 'em' | 'both' | 'a' | 'table' | 'tr' | 'th' | 'td' | 'plain';
export type Part =
  | { open: Tag; level?: number; start?: number; name?: string; href?: string; was?: Span }
  | { close: Tag; was?: Span }
  /** A slice of the original. */
  | Span;
interface Span { from: number; to: number }

/** Past this many elements and escaped characters the rest is shown as plain text, so a huge answer cannot freeze the view. */
const MOST = 4000;
const DEEPEST = 8;
/** How many marks may wait for their end. Older ones stay text. */
const WAITING = 200;
const LONGEST_URL = 2000;

interface Line { from: number; to: number; indent: number; text: number }
/** `written` is the number on the last item, `shown` the one it has on screen. */
interface Level { tag: 'ul' | 'ol'; indent: number; content: number; written?: number; shown?: number }

export function readText(text: string): Part[] {
  const parts: Part[] = [], levels: Level[] = [];
  let made = 0, at = 0;
  const open = (part: Extract<Part, { open: Tag }>) => { parts.push(part); made++; };
  const close = (tag: Tag) => { parts.push({ close: tag }); };

  /** The line that starts at `from`. A tab counts as four spaces. */
  const lineAt = (from: number): Line => {
    let to = text.indexOf('\n', from), i = from, indent = 0;
    if (to < 0) to = text.length;
    for (; i < to && (text[i] === ' ' || text[i] === '\t'); i++) indent += text[i] === '\t' ? 4 - indent % 4 : 1;
    return { from, to: to > from && text[to - 1] === '\r' ? to - 1 : to, indent, text: Math.min(i, to) };
  };
  const after = (line: Line) => line.to + (text[line.to] === '\r' ? 2 : 1);
  const blank = (line: Line) => line.text >= line.to;
  const body = (line: Line) => text.slice(line.text, line.to);

  const closeLevels = (keep: number) => { while (levels.length > keep) { close('li'); close(levels.pop()!.tag); } };

  /** Text over one or more lines, without the indentation that belongs to the list around it. */
  const words = (from: number, to: number, dent: number) => {
    const inline = readInline(text, from, to, MOST - made);
    made += inline.made;
    for (const part of inline.parts) if ('from' in part) lines(part.from, part.to, dent); else parts.push(part);
  };
  // Pieces come in order, so the next line break is only looked for once it is passed. A long line has many pieces.
  let lineBreak = -1;
  const lines = (from: number, to: number, dent: number) => {
    for (let start = from; start < to;) {
      if (lineBreak < start) { lineBreak = text.indexOf('\n', start); if (lineBreak < 0) lineBreak = text.length; }
      const end = Math.min(lineBreak + 1, to);
      parts.push({ from: start, to: end });
      start = end;
      for (let spare = dent; start < to && spare > 0 && (text[start] === ' ' || text[start] === '\t'); start++) spare -= text[start] === '\t' ? 4 : 1;
    }
  };

  while (at < text.length) {
    if (made >= MOST) {
      closeLevels(0);
      open({ open: 'plain' });
      parts.push({ from: at, to: text.length });
      close('plain');
      return parts;
    }
    const line = lineAt(at);
    if (blank(line)) { at = after(line); continue; }

    const item = itemAt(text, line);
    if (item) {
      let keep = levels.length;
      while (keep && line.indent < levels[keep - 1]!.indent) keep--;
      const top = levels[keep - 1];
      const inside = !!top && line.indent >= Math.min(top.content, top.indent + 4) && keep < DEEPEST;
      if (top && !inside) {
        closeLevels(keep);
        if (top.tag === item.tag) close('li'); else closeLevels(keep - 1);
      }
      const fresh = !top || inside || top.tag !== item.tag;
      if (fresh) { open({ open: item.tag, start: item.start === 1 ? undefined : item.start }); levels.push({ tag: item.tag, indent: line.indent, content: 0 }); }
      const level = levels.at(-1)!, next = (level.shown ?? 0) + 1;
      // Many people write 1, 1, 1 and mean 1, 2, 3. Any other number is meant as it is.
      const shown = fresh || item.start !== level.written ? item.start : next;
      Object.assign(level, { indent: line.indent, content: line.indent + item.width, written: item.start, shown });
      open({ open: 'li', start: fresh || shown === next ? undefined : shown });
      if (item.at >= line.to) { at = after(line); continue; }
      // The rest of the line is read as a line of its own, so an item can hold a heading or a code block.
      at = item.at;
      const rest = { from: at, to: line.to, indent: line.indent + item.width, text: at };
      at = block(rest);
      continue;
    }

    let keep = levels.length;
    while (keep && line.indent < Math.min(levels[keep - 1]!.content, levels[keep - 1]!.indent + 2)) keep--;
    closeLevels(keep);
    at = block(line);
  }
  closeLevels(0);
  return parts;

  /** One block that is not a list. Returns where the next line starts. */
  function block(line: Line): number {
    const first = body(line), dent = levels.at(-1)?.content ?? 0, next = after(line);

    const fence = fenceIn(first);
    if (fence) {
      let from = next, end = next, stop = text.length;
      for (let i = next; i < text.length;) {
        const now = lineAt(i);
        i = after(now);
        end = now.from;
        if (closes(body(now), fence)) { stop = i; break; }
        end = Math.min(i, text.length);
      }
      const tail = Math.max(from, end);
      open({ open: 'code-block', name: fence.name || undefined });
      lines(from + skip(from, tail, line.indent), tail, line.indent);
      close('code-block');
      return stop;
    }

    if (!levels.length && line.indent >= 4) {
      let end = line.to, i = next;
      while (i < text.length) {
        const now = lineAt(i);
        if (!blank(now) && now.indent < 4) break;
        if (!blank(now)) end = now.to;
        i = after(now);
      }
      open({ open: 'code-block' });
      lines(line.from + skip(line.from, end, 4), end, 4);
      close('code-block');
      return end + (text[end] === '\r' ? 2 : 1);
    }

    const level = headingIn(first);
    if (level) {
      let to = line.to;
      while (to > line.text && isSpace(text[to - 1])) to--;
      let hashes = to;
      while (hashes > line.text && text[hashes - 1] === '#') hashes--;
      if (hashes < to && isSpace(text[hashes - 1])) to = hashes;
      while (to > line.text && isSpace(text[to - 1])) to--;
      let from = line.text + level;
      while (from < to && isSpace(text[from])) from++;
      open({ open: 'heading', level });
      if (from < to) words(from, to, 0);
      close('heading');
      return next;
    }

    const columns = next < text.length ? tableAt(line, lineAt(next)) : 0;
    if (columns) {
      open({ open: 'table' });
      row(line, columns, 'th');
      let i = after(lineAt(next));
      while (i < text.length && made < MOST) {
        const now = lineAt(i);
        if (blank(now) || !body(now).includes('|')) break;
        row(now, columns, 'td');
        i = after(now);
      }
      close('table');
      return i;
    }

    // A paragraph goes on until something else starts.
    let end = line.to, i = next;
    while (i < text.length) {
      const now = lineAt(i);
      if (blank(now)) break;
      const start = body(now), other = itemAt(text, now);
      // "1986. A good year" in the middle of a paragraph is not a list, unless there is one already.
      if (fenceIn(start) || headingIn(start) || (other && (levels.length || other.tag === 'ul' || other.start === 1))) break;
      if (start.includes('|') && after(now) < text.length && tableAt(now, lineAt(after(now)))) break;
      end = now.to;
      i = after(now);
    }
    open({ open: 'p' });
    words(line.text, end, Math.max(dent, line.indent));
    close('p');
    return i;
  }

  function skip(from: number, to: number, spare: number) {
    let i = from;
    for (; i < to && spare > 0 && (text[i] === ' ' || text[i] === '\t'); i++) spare -= text[i] === '\t' ? 4 : 1;
    return i - from;
  }

  function tableAt(head: Line, rule: Line): number {
    if (!text.slice(head.text, head.to).includes('|')) return 0;
    const under = body(rule);
    // Most lines stop here, before anything is split.
    if (!/^[|:-]/.test(under) || !under.includes('-') || /[^|:\- \t]/.test(under)) return 0;
    const marks = cells(text, rule);
    if (!marks.every(({ from, to }) => /^:?-+:?$/.test(text.slice(from, to)))) return 0;
    return cells(text, head).length === marks.length ? marks.length : 0;
  }

  function row(line: Line, columns: number, tag: 'th' | 'td') {
    open({ open: 'tr' });
    const found = cells(text, line);
    for (let i = 0; i < columns; i++) {
      const cell = found[i];
      open({ open: tag });
      // Whatever is left over goes into the last cell, so nothing is dropped.
      if (cell) words(cell.from, i === columns - 1 ? found.at(-1)!.to : cell.to, 0);
      close(tag);
    }
    close('tr');
  }
}

const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const PUNCTUATION = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;

function itemAt(text: string, line: Line) {
  const start = text.slice(line.text, line.text + 12), found = /^([-*+]|(\d{1,9})[.)])(?=[ \t]|$)/.exec(start);
  if (!found || line.text + found[0].length > line.to) return undefined;
  // "* * *" and "- - -" are rules. They stay text.
  if (!found[2] && /^[-*+ \t]+$/.test(text.slice(line.text, line.to)) && line.to - line.text > 2) return undefined;
  let at = line.text + found[0].length, gap = 0;
  while (at < line.to && gap < 4 && isSpace(text[at])) { at++; gap++; }
  return { tag: found[2] ? 'ol' as const : 'ul' as const, start: found[2] ? Number(found[2]) : undefined, at, width: found[0].length + Math.max(1, gap) };
}

const headingIn = (body: string) => /^(#{1,6})(?=[ \t]|$)/.exec(body)?.[1]!.length ?? 0;

function fenceIn(body: string) {
  const found = /^(`{3,}|~{3,})/.exec(body);
  if (!found) return undefined;
  const name = body.slice(found[0].length).trim();
  return found[0][0] === '`' && name.includes('`') ? undefined : { mark: found[0], name };
}
function closes(body: string, { mark }: { mark: string }) {
  const end = body.trimEnd();
  return end.length >= mark.length && end[0] === mark[0] && end === mark[0]!.repeat(end.length);
}

/** Splits a table row at each `|` that has no backslash before it. */
function cells(text: string, line: Line) {
  let { text: from, to } = line;
  while (to > from && isSpace(text[to - 1])) to--;
  if (text[from] === '|') from++;
  if (to > from && text[to - 1] === '|' && text[to - 2] !== '\\') to--;
  const found: { from: number; to: number }[] = [];
  for (let i = from, start = from; i <= to; i++) {
    if (i + 1 < to && text[i] === '\\') { i++; continue; }
    if (i < to && text[i] !== '|') continue;
    let a = start, b = i;
    while (a < b && isSpace(text[a])) a++;
    while (b > a && isSpace(text[b - 1])) b--;
    found.push({ from: a, to: b });
    start = i + 1;
  }
  return found;
}

/** Only ordinary web addresses. One with a name before an @ can pass for another site. */
export function webAddress(value: string): URL | undefined {
  if (value.length > LONGEST_URL || !/^https?:\/\//i.test(value)) return undefined;
  try {
    const url = new URL(value);
    return url.username || url.password ? undefined : url;
  } catch { return undefined; }
}

/**
 * The address to show beside a link, or nothing when its words already are that address, give or take `https://` and a last slash.
 * `href` comes from `URL`, so it is all plain ASCII: words with letters that look alike, or with characters that are invisible or turn text around, never match it.
 */
export function otherAddress(words: string, href: string): string | undefined {
  const short = (it: string) => it.replace(/^https:\/\//i, '').replace(/\/$/, '').replace(/^(http:\/\/)?[^/?#]*/i, start => start.toLowerCase());
  return short(words) === short(href) ? undefined : href;
}

/** An opening mark that may still find its end. Until then it is the text it was written as. */
interface Waiting { mark: string; part: number; at: number; end: number }

function readInline(text: string, from: number, to: number, spare: number): { parts: Part[]; made: number } {
  const parts: Part[] = [], waiting: Waiting[] = [], counts = new Map<string, number>();
  let made = 0, plain = from, i = from;
  const room = () => made < spare;
  const flush = (end: number) => { if (plain < end) parts.push({ from: plain, to: end }); };
  const count = (mark: string, by: number) => counts.set(mark, (counts.get(mark) ?? 0) + by);
  const wait = (mark: string, end: number) => {
    if (!room()) { i = end; return; }
    flush(i);
    waiting.push({ mark, part: parts.length, at: i, end });
    count(mark, 1);
    parts.push({ from: i, to: end });
    if (waiting.length > WAITING) count(waiting.shift()!.mark, -1);
    i = plain = end;
  };
  /** The latest one still open. Everything opened after it can no longer end, so each is looked at once. */
  const match = (mark: string) => {
    if (!counts.get(mark)) return undefined;
    for (;;) { const last = waiting.pop()!; count(last.mark, -1); if (last.mark === mark) return last; }
  };
  /** Which of these marks was opened last. */
  const latest = (...marks: string[]) => { for (let k = waiting.length - 1; k >= 0; k--) if (marks.includes(waiting[k]!.mark)) return waiting[k]!.mark; return undefined; };

  // Where each length of backtick run occurs, so looking for the end of a code span never scans twice.
  const ticks = new Map<number, number[]>();
  for (let j = from; j < to;) {
    if (text[j] !== '`') { j++; continue; }
    let end = j;
    while (end < to && text[end] === '`') end++;
    const list = ticks.get(end - j);
    if (list) list.push(j); else ticks.set(end - j, [j]);
    j = end;
  }
  const used = new Map<number, number>();

  while (i < to) {
    const c = text[i]!;
    if (c === '\\' && i + 1 < to && PUNCTUATION.test(text[i + 1]!) && room()) { flush(i); plain = i + 1; i += 2; made++; continue; }

    if (c === '`') {
      let end = i;
      while (end < to && text[end] === '`') end++;
      const size = end - i, list = ticks.get(size) ?? [];
      let k = used.get(size) ?? 0;
      while (k < list.length && list[k]! < end) k++;
      used.set(size, k);
      const stop = list[k];
      if (stop === undefined || !room()) { i = end; continue; }
      flush(i);
      let a = end, b = stop;
      if (b - a > 2 && text[a] === ' ' && text[b - 1] === ' ') { a++; b--; }
      parts.push({ open: 'code' }, { from: a, to: b }, { close: 'code' });
      made++;
      i = plain = stop + size;
      continue;
    }

    if ((c === 'h' || c === 'H' || c === '<') && room()) {
      const angle = c === '<', start = angle ? i + 1 : i;
      if (/^https?:\/\//i.test(text.slice(start, start + 8)) && (angle || start === from || !WORD.test(text[start - 1]!))) {
        let end = start;
        while (end < to && end - start <= LONGEST_URL && !(angle ? /[\s<>"`]/ : /[\s<>"`[\]]/).test(text[end]!)) end++;
        const whole = !angle || text[end] === '>';
        if (!angle) end = trimmed(text, start, end);
        const raw = text.slice(start, end), url = whole ? webAddress(raw) : undefined;
        // As the words of a link it is only text, and the link shows where it goes.
        if (url && !(counts.get('[') && text.startsWith('](', end))) {
          while (counts.get('[')) match('[');
          flush(i);
          parts.push({ open: 'a', href: url.href }, { from: start, to: end }, { close: 'a' });
          made++;
          i = plain = angle ? end + 1 : end;
          continue;
        }
        i = Math.max(end, i + 1);
        continue;
      }
    }

    // An image is never drawn, so it stays as it was written.
    if (c === '!' && text[i + 1] === '[' && i + 1 < to) { wait('![', i + 2); continue; }
    if (c === '[') { wait('[', i + 1); continue; }
    if (c === ']') {
      const open = counts.get('[') || counts.get('![') ? latest('[', '![') : undefined;
      const target = open === '[' && text[i + 1] === '(' ? targetAt(text, i + 2, to) : undefined;
      const start = open && match(open);
      if (start && target && room()) {
        flush(i);
        const { url, end } = target;
        parts[start.part] = { open: 'a', href: url.href, was: { from: start.at, to: start.end } };
        parts.push({ close: 'a', was: { from: i, to: end } });
        made++;
        i = plain = end;
        // A link cannot hold another one.
        while (counts.get('[')) match('[');
        continue;
      }
      i++;
      continue;
    }

    if (c === '*' || c === '_') {
      let end = i;
      while (end < to && text[end] === c) end++;
      const size = end - i, before = i > from ? text[i - 1]! : ' ', next = end < to ? text[end]! : ' ';
      const left = !isSpace(next) && (!PUNCTUATION.test(next) || isSpace(before) || PUNCTUATION.test(before));
      const right = !isSpace(before) && (!PUNCTUATION.test(before) || isSpace(next) || PUNCTUATION.test(next));
      const opens = left && (c === '*' || !WORD.test(before)), ends = right && (c === '*' || !WORD.test(next));
      if (size > 3 || (!opens && !ends)) { i = end; continue; }
      if (ends && room()) {
        // "***" ends one that began as "***", or first the inner and then the outer of two.
        const whole = c.repeat(size), inner = size === 3 && !counts.get(whole) ? latest(c, c + c) : undefined;
        const sizes = inner ? [inner.length, 3 - inner.length] : [size];
        if (counts.get(whole) || (inner && counts.get(c.repeat(3 - inner.length)))) {
          flush(i);
          let done = i;
          for (const n of sizes) {
            const start = match(c.repeat(n)), tag = (['em', 'strong', 'both'] as const)[n - 1]!, was = { from: done, to: done += n };
            if (!start) { parts.push(was); continue; }
            parts[start.part] = { open: tag, was: { from: start.at, to: start.end } };
            parts.push({ close: tag, was });
            made++;
          }
          i = plain = end;
          continue;
        }
      }
      if (opens) { wait(c.repeat(size), end); continue; }
      i = end;
      continue;
    }
    i++;
  }
  flush(to);
  // Very deep nesting is only ever an attack or an accident. Past the limit the marks are text again.
  const deep: boolean[] = [];
  return { made, parts: parts.map(part => {
    if ('open' in part && part.was) { deep.push(deep.length >= DEEPEST); return deep.at(-1) ? part.was : part; }
    return 'close' in part && part.was && deep.pop() ? part.was : part;
  }) };
}

/** Marks at the end of an address usually belong to the sentence. */
function trimmed(text: string, start: number, end: number) {
  let open = 0;
  for (let i = start; i < end; i++) if (text[i] === '(') open++; else if (text[i] === ')') open--;
  for (;;) {
    const last = text[end - 1]!;
    if (last === ')' && open < 0) { open++; end--; } else if (/[.,;:!?'*_~\]|]/.test(last)) end--; else return end;
  }
}

/** The address of a link, from just after its `(`. */
function targetAt(text: string, from: number, to: number) {
  const limit = Math.min(to, from + LONGEST_URL + 200);
  let i = from, open = 0;
  while (i < limit && isSpace(text[i])) i++;
  const angle = text[i] === '<', start = angle ? ++i : i;
  if (!/^https?:\/\//i.test(text.slice(start, start + 8))) return undefined;
  for (; i < limit; i++) {
    const c = text[i]!;
    if (angle ? c === '>' : isSpace(c) || (c === ')' && !open)) break;
    if (c === '(') open++; else if (c === ')') open--;
  }
  const url = webAddress(text.slice(start, i));
  if (angle) i++;
  while (i < limit && isSpace(text[i])) i++;
  // A title could say anything. With one, it all stays text.
  return url && text[i] === ')' ? { url, end: i + 1 } : undefined;
}
