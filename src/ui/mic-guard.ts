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

/**
 * Decides a press. A Stop of this chat's live recording always goes through at once, whatever came before.
 * Starts are held back only when they are an accident: the second click of a double click, or a press that began on Stop.
 * A start within `gap` ms after a Stop press is held back too, unless the recording has ended since (Cancel, or the words came back).
 */
export function pressGate(gap = 300) {
  let down: Look | undefined, stopped = -Infinity;
  return {
    down(look: Look) { down = look; },
    /** A pointer that was let go elsewhere or cancelled leaves nothing behind. */
    abandon() { down = undefined; },
    /** The recording ended, so the next deliberate start is not delayed. */
    ended() { stopped = -Infinity; },
    decide(now: number, shown: Look, listening: boolean, clicks = 1): PressAction {
      const look = down ?? shown;
      down = undefined;
      if (listening && (look === 'stop' || shown === 'stop')) { stopped = now; return 'finish'; }
      // A stale Stop on either the down state or the current look never starts, even under a stale Talk down.
      if (look === 'stop' || shown === 'stop') { stopped = now; return 'redraw'; }
      if (listening) return 'redraw';
      if (clicks > 1 || now - stopped < gap) return 'ignore';
      return 'start';
    },
  };
}
