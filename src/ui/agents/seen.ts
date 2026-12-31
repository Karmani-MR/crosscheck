import { onScreen } from '../dom';

/** Everything of the user's own comes after the fixed directions, from here on. */
const PRIVATE = '\n\nYour role: ';

/**
 * Which lines of the private part of an exact text have been on screen, as for the preview of a new agent: a line
 * counts once it has stood where it can be read, and a jump past it does not count. Another text starts over.
 */
export class Seen {
  private text = '';
  private width = 0;
  private lines = new Set<number>();
  private all = false;
  private off?: () => void;
  private size: ResizeObserver;
  private field?: HTMLElement;

  /** `changed` runs when whether all was seen turns. */
  constructor(private changed: () => void) {
    this.size = new ResizeObserver(() => this.look());
  }

  get done() { return this.all; }

  /** The box that holds the text now. */
  watch(field: HTMLElement) {
    if (this.field === field) return;
    this.stop();
    this.field = field;
    this.size.observe(field);
    const look = () => { this.look(); };
    let doc = field.doc;
    doc.addEventListener('scroll', look, true);
    const moved = field.onWindowMigrated(() => {
      doc.removeEventListener('scroll', look, true);
      doc = field.doc;
      doc.addEventListener('scroll', look, true);
    });
    this.off = () => { doc.removeEventListener('scroll', look, true); moved(); };
  }

  stop() {
    this.size.disconnect();
    this.off?.();
    this.off = this.field = undefined;
  }

  reset() {
    this.text = '';
    this.width = 0;
    this.lines.clear();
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
    // Another width wraps the lines elsewhere. What was read to the end stays read.
    if (!this.all && this.width !== field.clientWidth) {
      this.width = field.clientWidth;
      this.lines.clear();
    }
    if (this.all || !text) return undefined;
    const doc = field.doc, box = field.getBoundingClientRect(), style = field.win.getComputedStyle(field);
    // A text area gives no answer to where a line stands, so its text is laid out once more, out of sight.
    const copy = area && createDiv({ cls: 'crosscheck-measure', attr: { 'aria-hidden': 'true' } });
    let node = field.firstChild, dx = 0, dy = 0;
    if (area && copy) {
      const inner = copy.createDiv({ text });
      inner.setCssStyles({ width: `${area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)}px`, font: style.font, letterSpacing: style.letterSpacing, tabSize: style.tabSize });
      area.after(copy);
      const from = inner.getBoundingClientRect();
      dx = box.left + area.clientLeft + parseFloat(style.paddingLeft) - from.left;
      dy = box.top + area.clientTop + parseFloat(style.paddingTop) - area.scrollTop - from.top;
      node = inner.firstChild;
    }
    if (!node) { copy?.remove(); return undefined; }
    const range = doc.createRange(), start = text.indexOf(PRIVATE);
    range.setStart(node, start < 0 ? 0 : start + 2);
    range.setEnd(node, text.length);
    const rects = [...range.getClientRects()].filter(r => r.width >= 1);
    copy?.remove();
    const edge = box.left + field.clientLeft + field.clientWidth - 1;
    const on = (x: number, y: number) => { const at = doc.elementFromPoint(x, y); return !!at && field.contains(at); };
    let first: number | undefined;
    rects.forEach((r, i) => {
      // Spaces at the end of a wrapped line can stick out of the box.
      const left = r.left + dx, right = Math.min(r.right + dx, edge), top = r.top + dy, bottom = r.bottom + dy;
      if ([left + 1, (left + right) / 2, right - 1].every(x => on(x, top + 1) && on(x, bottom - 1))) this.lines.add(i);
      if (!this.lines.has(i)) first ??= top;
    });
    this.set(!!rects.length && first === undefined);
    return first;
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

  private set(all: boolean) {
    if (this.all === all) return;
    this.all = all;
    this.changed();
  }
}
