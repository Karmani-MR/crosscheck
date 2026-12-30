/**
 * Draws a line from a new challenge to the decision it questions, once, then removes it.
 * It shows where to look when the two are far apart. The amber state stays after it.
 * Returns the line, if there is one, so it can be taken away early.
 */
export function drawChallengeLine(frame: HTMLElement, from: HTMLElement, to: HTMLElement) {
  if (frame.win.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
  const box = frame.getBoundingClientRect(), a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
  if (!box.width || !a.width || !b.width) return undefined;
  const y1 = Math.round(a.top + Math.min(20, a.height / 2) - box.top), y2 = Math.round(b.top + Math.min(20, b.height / 2) - box.top);
  const x1 = Math.round(a.left - box.left);
  const beside = b.right <= a.left;
  // Side by side, it goes up or down in the gap next to the thread. Stacked, it runs up the left margin.
  const x2 = Math.round((beside ? b.right : b.left) - box.left);
  const turn = beside ? Math.max(Math.round((x1 + x2) / 2), x1 - 26) : Math.max(5, Math.min(x1, x2) - 9);
  const way = Math.sign(y2 - y1), round = Math.min(8, Math.abs(y2 - y1) / 2, Math.abs(x1 - turn), Math.abs(x2 - turn));
  const side = Math.sign(x2 - turn) || 1;
  const d = way === 0 ? `M${x1} ${y1}H${x2}`
    : `M${x1} ${y1}H${turn + round}Q${turn} ${y1} ${turn} ${y1 + way * round}V${y2 - way * round}Q${turn} ${y2} ${turn + side * round} ${y2}H${x2}`;

  const svg = frame.createSvg('svg', { cls: 'crosscheck-line', attr: { 'aria-hidden': 'true' } });
  svg.createSvg('path', { attr: { d, pathLength: '1' } });
  svg.createSvg('circle', { attr: { cx: x2, cy: y2, r: 3 } });
  svg.addEventListener('animationend', event => { if (event.target === svg) svg.remove(); });
  return svg;
}
