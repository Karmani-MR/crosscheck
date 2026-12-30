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
