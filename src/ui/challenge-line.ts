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
  // Side by side, it crosses the gap. Stacked, it runs up the left margin.
  const x2 = Math.round((beside ? b.right : b.left) - box.left);
  const turn = beside ? Math.round((x1 + x2) / 2) : Math.max(5, Math.min(x1, x2) - 9);
  const way = Math.sign(y2 - y1), round = Math.min(8, Math.abs(y2 - y1) / 2, Math.abs(x1 - turn), Math.abs(x2 - turn));
  const side = Math.sign(x2 - turn) || 1;
  const d = way === 0 ? `M${x1} ${y1}H${x2}`
    : `M${x1} ${y1}H${turn + round}Q${turn} ${y1} ${turn} ${y1 + way * round}V${y2 - way * round}Q${turn} ${y2} ${turn + side * round} ${y2}H${x2}`;

  // The button for a decision out of sight sits at the top right. Go over the words beside it and land on its top edge.
  const over = !beside && x2 - x1 > 40;
  const high = Math.round(b.top - box.top) - 4;
  const path = over ? `M${x1} ${y1}H${turn + 8}Q${turn} ${y1} ${turn} ${y1 - 8}V${high + 4}Q${turn} ${high} ${turn + 4} ${high}H${x2 + 16}Q${x2 + 20} ${high} ${x2 + 20} ${high + 4}` : d;

  const svg = frame.createSvg('svg', { cls: 'crosscheck-line', attr: { 'aria-hidden': 'true' } });
  svg.createSvg('path', { attr: { d: path, pathLength: '1' } });
  svg.createSvg('circle', { attr: { cx: over ? x2 + 20 : x2, cy: over ? high + 4 : y2, r: 3 } });
  svg.addEventListener('animationend', event => { if (event.target === svg) svg.remove(); });
  return svg;
}
