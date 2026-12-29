import { otherAddress, readText, type Tag } from './read-text';

const TAGS = { p: 'p', ul: 'ul', ol: 'ol', li: 'li', 'code-block': 'pre', code: 'code', strong: 'strong', em: 'em', both: 'strong', a: 'a', table: 'table', tr: 'tr', th: 'th', td: 'td', plain: 'div' } satisfies Record<Exclude<Tag, 'heading'>, string>;

/** Where each piece of text on screen starts in the original. */
const origins = new WeakMap<Node, number>();
const drawn = new WeakMap<HTMLElement, string>();

/** Follows every link to the web, unless its words are already the address. */
export function address(parent: Node, words: string, href: string) {
  const other = otherAddress(words, href);
  if (other) parent.createSpan({ cls: 'crosscheck-address', text: ` (${other})` });
}

/** Shows exact text from outside. It can only make the elements above, and everything in them is set as text. */
export function drawText(el: HTMLElement, text: string, openNote?: (target: string) => void) {
  if (drawn.get(el) === text) return;
  if (!drawn.has(el)) {
    el.addClass('crosscheck-prose');
    el.addEventListener('copy', event => copyExactly(event, el));
  }
  drawn.set(el, text);
  const all = createFragment();
  let at: Node = all, from = 0, to = 0;
  const wiki = /(!?)\[\[([^\[\]\r\n|]+)(?:\|[^\[\]\r\n]*)?\]\]/g;
  // Keep Markdown inside a note name or alias literal. The original offsets
  // still apply, so copying a selection preserves exactly what was written.
  const input = openNote ? text.replace(wiki, value => value.replace(/[^\[\]!]/g, 'x')) : text;
  let parts = readText(input, !!openNote);
  // A pair of brackets inside a URL or a code fence label is not a note link.
  if (input !== text && parts.some(p => 'open' in p && (p.name ?? p.href)?.includes('[['))) parts = readText(text, !!openNote);
  let links = 0;
  const write = (parent: Node, end: number) => {
    if (from === end) return;
    const node = el.doc.createTextNode(text.slice(from, end));
    origins.set(node, from);
    parent.appendChild(node);
    from = end;
  };
  /** Neighbouring pieces become one, because adding them one by one takes far too long in a huge text. */
  const flush = () => {
    if (from === to) return;
    if (openNote && links < 500 && at.nodeType === 1 && !(at as Element).closest('a, code, pre')) {
      const start = from;
      for (const match of text.slice(start, to).matchAll(wiki)) {
        if (match[1] || match[2]!.includes(':')) continue;
        write(at, start + match.index!);
        const link = at.createEl('a', { cls: 'internal-link', attr: { role: 'link', tabindex: '0' } });
        write(link, from + match[0].length);
        const target = match[2]!;
        link.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); openNote(target); });
        link.addEventListener('keydown', event => { if (event.key === 'Enter') link.click(); });
        if (++links === 500) break;
      }
    }
    write(at, to);
  };
  for (const part of parts) {
    if ('from' in part) {
      if (part.from !== to) { flush(); from = part.from; }
      to = part.to;
      continue;
    }
    flush();
    if ('open' in part) {
      if (part.name) at.createDiv({ cls: 'crosscheck-code-name', text: part.name });
      // The page has its own headings above these.
      const tag = part.open === 'heading' ? (['h3', 'h4', 'h5', 'h6'] as const)[Math.min(part.level!, 4) - 1]! : TAGS[part.open];
      const box = part.open === 'table' ? at.createDiv({ cls: 'crosscheck-table' }) : at;
      const made: HTMLElement = box.createEl(tag as keyof HTMLElementTagNameMap);
      if (part.open === 'both') made.addClass('crosscheck-both');
      if (part.marker) made.createSpan({ cls: 'crosscheck-marker', text: part.marker });
      if (part.href) made.setAttrs({ href: part.href, target: '_blank', rel: 'noopener noreferrer' });
      at = made;
    } else {
      const done = at as HTMLElement;
      at = (part.close === 'table' ? done.parentElement! : done).parentNode!;
      if (part.close === 'a') {
        // The browser normalizes paths. On the board the original spelling is sent.
        if (openNote && part.was) at.createSpan({ cls: 'crosscheck-address', text: ' ' + text.slice(part.was.from + 1, part.was.to) });
        else address(at, done.textContent!, done.getAttr('href')!);
      }
    }
  }
  el.replaceChildren(all);
}

/** What is selected, as it was written. Drawing leaves out the marks, and a copy should have them. */
function copyExactly(event: ClipboardEvent, el: HTMLElement) {
  const range = el.win.getSelection()?.rangeCount ? el.win.getSelection()!.getRangeAt(0) : undefined, text = drawn.get(el);
  // A selection that goes on outside this text is left to the browser.
  if (!range || text === undefined || !event.clipboardData || !el.contains(range.commonAncestorContainer)) return;
  const nodes: Node[] = [], walk = el.doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) if (origins.has(walk.currentNode)) nodes.push(walk.currentNode);
  const starts = (node: Node) => node === range.startContainer ? range.startOffset : 0;
  const ends = (node: Node) => node === range.endContainer ? range.endOffset : node.nodeValue!.length;
  const picked = nodes.filter(node => range.intersectsNode(node) && starts(node) < ends(node));
  const first = picked[0], last = picked.at(-1);
  if (!first || !last) return;

  let from = origins.get(first)! + starts(first), to = origins.get(last)! + ends(last);
  // Words out of one piece, such as a command in the middle of a sentence, are wanted without the marks around them.
  if (first !== last) {
    const before = nodes[nodes.indexOf(first) - 1], after = nodes[nodes.indexOf(last) + 1];
    // Marks next to something that is only partly selected belong to its neighbour.
    if (from === origins.get(first) && !first.previousSibling?.instanceOf(HTMLElement)) {
      from = before ? Math.max(text.lastIndexOf('\n', from - 1) + 1, origins.get(before)! + before.nodeValue!.length) : 0;
    }
    if (ends(last) === last.nodeValue!.length && (!after || !last.nextSibling)) {
      const line = text.indexOf('\n', to);
      to = !after ? text.length : Math.min(line < 0 ? text.length : line, origins.get(after)!);
    }
  }
  event.preventDefault();
  event.clipboardData.setData('text/plain', text.slice(from, to));
}
