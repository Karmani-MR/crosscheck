/** After new text appears, a double click or a second Enter must not approve it unread. */
export const READING = 700;

/** Whether each of these is wholly inside what the window shows of itself, with nothing of it scrolled away. */
export function inView(box: HTMLElement, parts: HTMLElement[]) {
  const outer = box.getBoundingClientRect(), top = Math.max(outer.top, 0), bottom = Math.min(outer.bottom, box.win.innerHeight);
  return parts.every(part => { const at = part.getBoundingClientRect(); return at.height > 0 && at.top >= top - 1 && at.bottom <= bottom + 1 && part.scrollHeight <= part.clientHeight + 1; });
}

/**
 * For a text that is read by scrolling: each call notes what of `part` the boxes show right now, and says whether every
 * part of it has been on screen. A jump past some of it leaves that unseen. A new size or shape starts over.
 */
export function coverage(boxes: HTMLElement[], part: HTMLElement) {
  let size = '', seen: [number, number][] = [];
  return () => {
    const at = part.getBoundingClientRect();
    let top = Math.max(at.top, 0), bottom = Math.min(at.bottom, part.win.innerHeight);
    for (const box of boxes) { const outer = box.getBoundingClientRect(); top = Math.max(top, outer.top); bottom = Math.min(bottom, outer.bottom); }
    const now = `${Math.round(at.width)} ${Math.round(at.height)}`;
    if (now !== size) { size = now; seen = []; }
    if (!at.height || part.scrollHeight > part.clientHeight + 1 || part.doc.visibilityState !== 'visible') return false;
    if (bottom > top) {
      let from = top - at.top, to = bottom - at.top;
      seen = seen.filter(([a, b]) => { if (b < from - 1 || a > to + 1) return true; from = Math.min(from, a); to = Math.max(to, b); return false; });
      seen.push([from, to]);
    }
    return seen.length === 1 && seen[0]![0] <= 1 && seen[0]![1] >= at.height - 1;
  };
}
