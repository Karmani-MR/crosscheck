/** After new text appears, a double click or a second Enter must not approve it unread. */
export const READING = 700;

/** Whether each of these is wholly inside what the window shows of itself, with nothing of it scrolled away. */
export function inView(box: HTMLElement, parts: HTMLElement[]) {
  const outer = box.getBoundingClientRect(), top = Math.max(outer.top, 0), bottom = Math.min(outer.bottom, box.win.innerHeight);
  return parts.every(part => { const at = part.getBoundingClientRect(); return at.height > 0 && at.top >= top - 1 && at.bottom <= bottom + 1 && part.scrollHeight <= part.clientHeight + 1; });
}
