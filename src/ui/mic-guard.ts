/** Keeps a failing microphone screen from leaving a stale state: one notice per failure, one bounded redraw, then a plain fallback. */
export interface Guarded {
  draw(): void;
  /** True while this chat's recording is starting or listening. */
  recording(): boolean;
  notice(text: string): void;
  /** Puts the button and line in a plain, usable state without the full drawing. */
  fallback(): void;
  later(run: () => void, ms: number): void;
}

export const RECORDING_OFF = 'Crosscheck turned the microphone off because this chat could not show it. Nothing was written down.';
export const SCREEN_FAILED = 'Crosscheck could not update this microphone button. Try it again.';
const RETRY_MS = 300;

export function guard(g: Guarded) {
  let failing = false, retried = false;
  /** Raised by every draw, so that an older retry never acts on a newer state. */
  let generation = 0;
  const settle = () => { try { g.fallback(); } catch { /* nothing more can be done here */ } };
  const tell = (text: string) => { try { g.notice(text); } catch { /* a notice that fails must not stop the recovery */ } };
  const run = () => {
    const mine = ++generation;
    try { g.draw(); failing = false; retried = false; return; } catch (error) {
      const recording = (() => { try { return g.recording(); } catch { return false; } })();
      if (!failing) { failing = true; tell(recording ? RECORDING_OFF : SCREEN_FAILED); }
      if (!retried) {
        retried = true;
        try {
          g.later(() => {
            if (mine !== generation) return; // a later draw already ran
            try { g.draw(); failing = false; retried = false; } catch { settle(); }
          }, RETRY_MS);
        } catch { settle(); }
      } else settle();
      // Voice cancels the recording when its owner's drawing throws.
      if (recording) throw error;
    }
  };
  return run;
}

/** What the button looked like when the press began. */
export type Look = 'stop' | 'talk';
export type PressAction = 'finish' | 'start' | 'redraw' | 'ignore';

/** Which input began a press. */
export type Input = 'pointer' | 'key';

/**
 * Decides a press on one rule.
 * 1. If this chat's recording is live, any press that began on Stop, or lands on Stop, stops it at once.
 * 2. A new recording starts only from a gesture whose own pointerdown or keydown came while the button showed Talk,
 *    after it last became Talk. A click with no matching down (assistive) starts only if the button shows Talk and has for `settle` ms.
 * Downs are kept per pointer id and per key, and dropped when that gesture completes. Nothing expires into a start.
 */
export function pressGate(settle = 300) {
  type Down = { look: Look; at: number };
  const downs = new Map<string, Down>();
  const name = (input: Input, id: number) => `${input}:${id}`;
  let talkSince = -Infinity, showsTalk = true;
  return {
    /** The button's look after each draw. Turning into Talk starts a new period. */
    drawn(look: Look, now: number) { if (look === 'talk' && !showsTalk) talkSince = now; showsTalk = look === 'talk'; },
    down(input: Input, look: Look, id: number, now: number) { downs.set(name(input, id), { look, at: now }); },
    /** That gesture is over, with no click from it. */
    abandon(input: Input, id: number) { downs.delete(name(input, id)); },
    has(input: Input, id: number) { return downs.has(name(input, id)); },
    decide(now: number, shown: Look, listening: boolean, clicks: number, by?: Input, id?: number): PressAction {
      const key = by && id !== undefined ? name(by, id) : undefined;
      const own = key ? downs.get(key) : undefined;
      if (key) downs.delete(key);
      if (listening) return shown === 'stop' || own?.look === 'stop' ? 'finish' : 'redraw';
      if (shown === 'stop' || own?.look === 'stop') return 'redraw';
      if (clicks > 1) return 'ignore';
      if (own) return own.look === 'talk' && own.at >= talkSince ? 'start' : 'ignore';
      // A pointer click with no down of its own never starts.
      if (by === 'pointer') return 'ignore';
      return showsTalk && now - talkSince >= settle ? 'start' : 'ignore';
    },
  };
}
