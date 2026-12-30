/**
 * For a view that shows what may go to an AI. Right after a note was written the finder has not read it yet, and a folder whose only note
 * that is looks as if it were not shared. So what was worked out while the finder was reading is worked out once more when it is done.
 */
export function caughtUp(reading: () => Promise<void> | undefined, again: () => void) {
  let waiting = false, stopped = false;
  return {
    /** Call after working it out. Waits only once, however often it is called. */
    check() {
      const work = !waiting && !stopped && reading();
      if (!work) return;
      waiting = true;
      void work.then(() => { waiting = false; if (!stopped) again(); });
    },
    stop() { stopped = true; },
  };
}
