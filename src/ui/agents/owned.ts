/**
 * The chat boxes of closed tabs. All new agents share one pile, so each form is known by `own`, which stays with it while it is closed.
 * Never the last one that happens to lie on top: dictated words that arrive late must not turn up in another form.
 */
export interface Owned {
  own: object;
  text: string;
  /** Puts dictated words into the form as it is now. Set by whatever shows it, or showed it last. */
  hear?: (words: string) => void;
}

/** The box of the form `own`. A form that left no fields behind has no `own` yet, and takes the latest box. */
export function takeOwn<T extends Owned>(waiting: T[], own: object | undefined, fresh: (own: object) => T): T {
  const at = own ? waiting.findIndex(one => one.own === own) : waiting.length - 1;
  return at < 0 ? fresh(own ?? {}) : waiting.splice(at, 1)[0]!;
}

/** Words for a form whose tab, the one that records them, is closed. False when the form is open again and got them there. */
export function keepWords<T extends Owned>(waiting: T[], box: T, closed: (words: string) => void, words: string): boolean {
  if (box.hear && box.hear !== closed) { box.hear(words); return false; }
  if (!waiting.includes(box)) waiting.push(box);
  box.text = [box.text.trimEnd(), words].filter(Boolean).join(' ');
  return true;
}
