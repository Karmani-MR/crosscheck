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

/** Which input began a press. Each keeps its own intent, so one can never clear the other's. */
export type Input = 'pointer' | 'key';

/**
 * Decides a press. A Stop of this chat's live recording always goes through at once.
 * When not listening, a press never starts if the current look, or any live intent, says Stop; it only redraws.
 * Starts are also held back on a double click, or within `gap` ms after a Stop press until that recording has ended.
 */
export function pressGate(gap = 300, keep = 1000) {
  type Intent = { look: Look; id: number; upAt?: number };
  const intent: Record<Input, Intent | undefined> = { pointer: undefined, key: undefined };
  let stopped = -Infinity;
  const live = (input: Input, now: number) => {
    const it = intent[input];
    // A pointer intent lasts a short while after release, for a touch click that comes late.
    if (it?.upAt !== undefined && now - it.upAt > keep) intent[input] = undefined;
    return intent[input]?.look;
  };
  return {
    /** The press began. `id` is the pointer id, or the key. */
    down(input: Input, look: Look, id = 0) { intent[input] = { look, id }; },
    /** The matching pointer was let go on the button: a click may still follow. */
    released(id: number, now: number) { const it = intent.pointer; if (it && it.id === id) it.upAt = now; },
    /** Only the same gesture can drop its own intent. */
    abandon(input: Input, id = 0) { if (intent[input]?.id === id) intent[input] = undefined; },
    ended() { stopped = -Infinity; },
    has(input: Input) { return intent[input] !== undefined; },
    /** `by` is the input that made this click; only its own intent is used up. Another input's press stays as it began. */
    decide(now: number, shown: Look, listening: boolean, clicks = 1, by?: Input): PressAction {
      const looks = [shown, live('pointer', now), live('key', now)];
      if (by) intent[by] = undefined;
      const stop = looks.includes('stop');
      if (listening && stop) { stopped = now; return 'finish'; }
      if (stop) { stopped = now; return 'redraw'; }
      if (listening) return 'redraw';
      if (clicks > 1 || now - stopped < gap) return 'ignore';
      return 'start';
    },
  };
}
