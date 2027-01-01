/** Part of a text field's text, by the place of its first character and the one after its last. */
export interface Part { from: number; to: number }
interface Lines { top: number; bottom: number }

/** Whether every line of a sentence is on screen, with nothing before it. A place that is cut off or covered belongs to something else. */
export function wholeInSight(el: HTMLElement) {
  const lines = [...el.getClientRects()];
  return !!lines.length && lines.every(({ left, right, top, bottom }) => [[left + 1, top + 1], [right - 1, top + 1], [left + 1, bottom - 1], [right - 1, bottom - 1], [(left + right) / 2, (top + bottom) / 2]]
    .every(([x, y]) => { const at = el.doc.elementFromPoint(x!, y!); return !!at && el.contains(at); }));
}

/** A text field gives no answer to where a word stands or whether it is on screen, so its text is laid out once more, out of sight. */
export class InSight {
  private box = createDiv({ cls: 'crosscheck-measure', attr: { 'aria-hidden': 'true' } });
  private copy = this.box.createDiv();
  private seen = new Map<string, Lines[]>();
  private width = 0;
  constructor(private field: HTMLTextAreaElement) {}

  forget(key: string) { this.seen.delete(key); }

  /** Scrolls only the field itself. */
  show(part: Part) {
    const { top } = this.lines(part);
    this.field.scrollTop = Math.max(0, top - 8);
  }

  /** Scrolls to the first line of this part that has not been on screen yet. */
  showUnseen(part: Part & { key: string }) {
    const { top } = this.lines(part);
    this.field.scrollTop = Math.max(0, top + this.reached(part.key) - 8);
  }

  private reached(key: string) {
    let reached = 0;
    for (const it of [...this.seen.get(key) ?? []].sort((a, b) => a.top - b.top)) if (it.top <= reached + 1) reached = Math.max(reached, it.bottom);
    return reached;
  }

  /** Notes what of these parts is on screen now. Gives the ones of which every line has been there by now, at once or one after the other. */
  look(parts: readonly (Part & { key: string })[]): string[] {
    const view = this.view();
    if (!view) return [];
    return parts.flatMap(part => {
      const { top, bottom } = this.lines(part);
      // In a field of another width the lines are others.
      if (this.width !== this.field.clientWidth) { this.seen.clear(); this.width = this.field.clientWidth; }
      const from = Math.max(top, view.top), to = Math.min(bottom, view.bottom), seen = this.seen.get(part.key) ?? [];
      // From the part's own start, because what stands above it can change.
      if (to > from) seen.push({ top: from - top, bottom: to - top });
      this.seen.set(part.key, seen);
      return this.reached(part.key) >= bottom - top - 1 ? [part.key] : [];
    });
  }

  /** The place of these lines, counted from the first line of the text. */
  private lines({ from, to }: Part): Lines {
    const { field, box, copy } = this, style = field.win.getComputedStyle(field);
    if (!box.isConnected) field.after(box);
    copy.setCssStyles({ width: `${field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)}px`, font: style.font, letterSpacing: style.letterSpacing, tabSize: style.tabSize });
    // A line break at the very end has no height of its own.
    const text = `${field.value} `;
    if (copy.textContent !== text) copy.setText(text);
    const start = copy.getBoundingClientRect().top, range = field.doc.createRange(), node = copy.firstChild!;
    range.setStart(node, from);
    range.setEnd(node, Math.max(from, to));
    const { top, bottom } = range.getBoundingClientRect();
    return { top: top - start, bottom: bottom - start };
  }

  /** What of the text can be seen, past everything around the field that cuts it off. */
  private view(): Lines | undefined {
    const { field } = this, { win } = field, at = field.getBoundingClientRect(), start = at.top + field.clientTop;
    let top = Math.max(0, start), bottom = Math.min(win.innerHeight, start + field.clientHeight);
    for (let el = field.parentElement; el; el = el.parentElement) {
      if (['visible', 'contents'].includes(win.getComputedStyle(el).overflowY) || !el.clientHeight) continue;
      const edge = el.getBoundingClientRect();
      top = Math.max(top, edge.top + el.clientTop);
      bottom = Math.min(bottom, edge.top + el.clientTop + el.clientHeight);
    }
    const first = start + parseFloat(win.getComputedStyle(field).paddingTop) - field.scrollTop;
    return bottom > top ? { top: top - first, bottom: bottom - first } : undefined;
  }
}
