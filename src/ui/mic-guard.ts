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
/** 'off' is a Talk button shown disabled, for example while the words are still being written. */
export type Look = 'stop' | 'talk' | 'off';
export type PressAction = 'finish' | 'start' | 'redraw' | 'ignore';

/** Which input began a press. */
export type Input = 'pointer' | 'key';

/**
 * Decides a press on one rule.
 * 1. If this chat's recording is live, any press that began on Stop, or lands on Stop, stops it at once.
 * 2. A new recording starts only from a gesture whose own pointerdown or keydown came while the button showed Talk,
 *    after it last became Talk (the same draw epoch). A click with no matching down (assistive) starts only once Talk has shown
 *    for `settle` ms since it last changed from Stop. Downs are kept per pointer id and per key, and dropped when that gesture completes. Nothing expires into a start.
 */
/** One per chat, shared by all its panes: when its last recording attempt ended, and whether one is going on. */
export interface ChatHold { endedAt: number; active: boolean }
export const newHold = (): ChatHold => ({ endedAt: -Infinity, active: false });
/** The chat's recording attempt began or ended. Safe to call more than once for the same change. */
export function holdBegan(hold: ChatHold) { hold.active = true; }
export function holdEnded(hold: ChatHold, now: number) { if (hold.active) { hold.active = false; hold.endedAt = now; } }

export function pressGate(settle = 300, clock: () => number = () => performance.timeOrigin + performance.now(), hold: ChatHold = newHold()) {
  // Validity of a down is a draw epoch, not a time, so windows with different clocks can't disagree.
  type Down = { look: Look; epoch: number };
  const downs = new Map<string, Down>();
  const name = (input: Input, id: number) => `${input}:${id}`;
  let epoch = 0, showsTalk = !hold.active;
  const end = () => { if (!showsTalk) epoch++; showsTalk = true; };
  return {
    /** The button's look after each draw. Turning into Talk starts a new epoch. */
    drawn(look: Look) { if (look === 'stop') showsTalk = false; else if (!showsTalk && !hold.active) end(); },
    /** A recording attempt began, whether or not the screen showed it. */
    began() { holdBegan(hold); showsTalk = false; },
    /** This pane saw the end; the chat's end time is stamped once by whoever sees it first, here or in the chat-wide tracker. */
    /** A recording attempt ended, by any means, even if Stop was never painted. Starts the hold once; idle repaints don't extend it. */
    /** Every pane sees the same end; only the first records its time, so the hold is never extended. */
    ended() { holdEnded(hold, clock()); end(); },
    down(input: Input, look: Look, id: number) { downs.set(name(input, id), { look, epoch }); },
    /** That gesture is over, with no click from it. */
    abandon(input: Input, id: number) { downs.delete(name(input, id)); },
    has(input: Input, id: number) { return downs.has(name(input, id)); },
    decide(shown: Look, listening: boolean, clicks: number, by?: Input, id?: number): PressAction {
      const key = by && id !== undefined ? name(by, id) : undefined;
      const own = key ? downs.get(key) : undefined;
      if (key) downs.delete(key);
      const stop = shown === 'stop' || own?.look === 'stop';
      if (listening) return stop ? 'finish' : 'redraw';
      if (stop) return 'redraw';
      if (clicks > 1) return 'ignore';
      // Only a down on an enabled Talk, in this Talk epoch, may start. A press that began disabled never starts.
      if (own) return own.look === 'talk' && own.epoch === epoch ? 'start' : 'ignore';
      // A pointer click with no down of its own never starts.
      if (by === 'pointer') return 'ignore';
      // A click with no down (assistive or programmatic) starts only once Talk has shown for `settle` ms since it last changed from Stop,
      // whatever the cause. An ignored click costs one more press; an unexpected live microphone costs much more.
      return showsTalk && !hold.active && clock() - hold.endedAt >= settle ? 'start' : 'ignore';
    },
  };
}
