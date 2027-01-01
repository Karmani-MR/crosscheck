import { onScreen } from '../dom';

/** Everything of the user's own comes after the fixed directions, from here on. */
const PRIVATE = '\n\nYour role: ';

/**
 * How the lines of a text are drawn and where they break. Credit for line 5 holds only while this stays the same:
 * another font, size or width puts other words on it.
 */
export function layout(el: HTMLElement, width: number, rects: DOMRect[]) {
  const s = el.win.getComputedStyle(el), left = rects[0]?.left ?? 0;
  return JSON.stringify([width, s.fontFamily, s.fontSize, s.fontWeight, s.fontStyle, s.letterSpacing, s.wordSpacing, s.tabSize, s.textTransform,
    rects.map(r => [Math.round(r.left - left), Math.round(r.width), Math.round(r.height)])]);
}

/** The visual lines of the private part. */
function linesOf(node: ChildNode | null, text: string) {
  if (!node) return [];
  const range = node.doc.createRange(), start = text.indexOf(PRIVATE);
  range.setStart(node, start < 0 ? 0 : start + 2);
  range.setEnd(node, text.length);
  return [...range.getClientRects()].filter(r => r.width >= 1);
}

/**
 * Which lines of the private part of an exact text have been on screen, as for the preview of a new agent: a line
 * counts once it has stood where it can be read, and a jump past it does not count. Another text starts over.
 */
export class Seen {
  private text = '';
  private drawn = '';
  private cache?: { text: string; key: string; rects: DOMRect[] };
  private lines = new Set<number>();
  private all = false;
  private off?: () => void;
  private size: ResizeObserver;
  private field?: HTMLElement;

  /** `changed` runs when whether all was seen turns, or how much was not. */
  constructor(private changed: () => void) {
    this.size = new ResizeObserver(() => this.look());
  }

  get done() { return this.all; }
  /** Lines of the private part that have not been on screen, as far as was last looked. */
  unread = 0;

  /** The box that holds the text now. */
  watch(field: HTMLElement) {
    if (this.field === field) return;
    this.stop();
    this.field = field;
    this.size.observe(field);
    // Only scrolling the text, or something around it, can bring a line of it on screen.
    const scrolled = (event: Event) => { const at = event.target as Node; if (at === field || at.contains(field)) this.look(); };
    const fonts = () => { this.cache = undefined; this.look(); };
    let doc = field.doc;
    const listen = () => { doc.addEventListener('scroll', scrolled, true); doc.fonts?.addEventListener('loadingdone', fonts); };
    const leave = () => { doc.removeEventListener('scroll', scrolled, true); doc.fonts?.removeEventListener('loadingdone', fonts); };
    listen();
    const moved = field.onWindowMigrated(() => { leave(); doc = field.doc; this.cache = undefined; listen(); });
    this.off = () => { leave(); moved(); };
  }

  stop() {
    this.size.disconnect();
    this.off?.();
    this.off = this.field = undefined;
  }

  reset() {
    this.text = '';
    this.drawn = '';
    this.lines.clear();
    this.unread = 0;
    this.set(false);
  }

  /** Notes what is on screen now. Gives where the first line not seen yet stands, or nothing when all were. */
  look(): number | undefined {
    const { field } = this;
    if (!field || !onScreen(field) || !field.clientWidth) return undefined;
    const area = field.instanceOf(HTMLTextAreaElement) ? field : undefined;
    const text = area ? area.value : field.textContent ?? '';
    if (this.text !== text) {
      this.reset();
      this.text = text;
    }
    if (this.all || !text) return undefined;
    const doc = field.doc, box = field.getBoundingClientRect(), style = field.win.getComputedStyle(field);
    const { rects, dx, dy } = area ? this.laid(area, box, style) : { rects: linesOf(field.firstChild, text), dx: 0, dy: 0 };
    // Lines that break elsewhere now start over. What was read to the end stays read.
    const drawn = layout(field, field.clientWidth, rects);
    if (this.drawn !== drawn) {
      this.drawn = drawn;
      this.lines.clear();
    }
    const edge = box.left + field.clientLeft + field.clientWidth - 1;
    const on = (x: number, y: number) => { const at = doc.elementFromPoint(x, y); return !!at && field.contains(at); };
    let first: number | undefined;
    rects.forEach((r, i) => {
      // Spaces at the end of a wrapped line can stick out of the box.
      const left = r.left + dx, right = Math.min(r.right + dx, edge), top = r.top + dy, bottom = r.bottom + dy;
      // Only a line inside the box can be on screen, and asking about the others costs time on every scroll.
      if (!this.lines.has(i) && bottom > box.top && top < box.bottom
        && [left + 1, (left + right) / 2, right - 1].every(x => on(x, top + 1) && on(x, bottom - 1))) this.lines.add(i);
      if (!this.lines.has(i)) first ??= top;
    });
    const unread = rects.length - this.lines.size, moved = unread !== this.unread;
    this.unread = unread;
    this.set(!!rects.length && first === undefined, moved);
    return first;
  }

  /**
   * A text area gives no answer to where a line stands, so its text is laid out once more, out of sight. That is
   * slow for a long text, so it is done only when the text, the width or the letters have changed, not on every scroll.
   */
  private laid(area: HTMLTextAreaElement, box: DOMRect, style: CSSStyleDeclaration) {
    const width = area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const key = JSON.stringify([width, area.scrollHeight, style.fontFamily, style.fontSize, style.fontWeight, style.fontStyle, style.lineHeight,
      style.letterSpacing, style.wordSpacing, style.tabSize, style.textTransform]);
    if (this.cache?.text !== area.value || this.cache.key !== key) {
      const copy = createDiv({ cls: 'crosscheck-measure', attr: { 'aria-hidden': 'true' } }), inner = copy.createDiv({ text: area.value });
      inner.setCssStyles({ width: `${width}px`, font: style.font, letterSpacing: style.letterSpacing, wordSpacing: style.wordSpacing, textTransform: style.textTransform, tabSize: style.tabSize });
      area.after(copy);
      const from = inner.getBoundingClientRect();
      // Kept from the text's own corner, wherever that stands later.
      const rects = linesOf(inner.firstChild, area.value).map(r => new DOMRect(r.left - from.left, r.top - from.top, r.width, r.height));
      copy.remove();
      this.cache = { text: area.value, key, rects };
    }
    return { rects: this.cache.rects, dx: box.left + area.clientLeft + parseFloat(style.paddingLeft), dy: box.top + area.clientTop + parseFloat(style.paddingTop) - area.scrollTop };
  }

  /** Brings the first line not seen yet to the top of the box and of what scrolls around it. Nothing else moves. */
  next() {
    const { field } = this;
    let top = this.look();
    if (!field || top === undefined) return;
    const scroll = (el: Element, by: number) => {
      const was = el.scrollTop;
      el.scrollTop = was + by;
      top! -= el.scrollTop - was;
    };
    scroll(field, top - field.getBoundingClientRect().top - field.clientTop - 8);
    const around: Element[] = [];
    for (let el = field.parentElement; el; el = el.parentElement) if (['auto', 'scroll'].includes(field.win.getComputedStyle(el).overflowY)) around.push(el);
    for (const el of around) {
      const edge = el.getBoundingClientRect().top;
      if (top < edge + 8 || top > edge + el.clientHeight / 3) scroll(el, top - edge - 8);
    }
    // A header that stays at the top can lie over the line. The line then has to stand below it.
    for (let tries = 0; tries < 3; tries++) {
      let at = field.doc.elementFromPoint(field.getBoundingClientRect().left + 20, top + 4);
      if (!at || field.contains(at)) break;
      while (at && field.win.getComputedStyle(at).position !== 'sticky') at = at.parentElement;
      const below = at?.getBoundingClientRect().bottom;
      if (below === undefined || below <= top) break;
      for (const el of around) {
        const was: number = top;
        scroll(el, top - below - 8);
        if (top !== was) break;
      }
    }
  }

  private set(all: boolean, moved = false) {
    if (this.all === all && !moved) return;
    this.all = all;
    this.changed();
  }
}
