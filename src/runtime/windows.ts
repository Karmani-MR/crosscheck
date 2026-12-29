/** The numbers of Obsidian's open windows, also of the settings, or nothing if it doesn't tell. */
function openWindows(): number[] | undefined {
  if (typeof window === 'undefined') return [];
  try { return (require('electron') as { remote: { BrowserWindow: { getAllWindows(): { id: number }[] } } }).remote.BrowserWindow.getAllWindows().map(w => w.id); } catch { return; }
}

const wait = (ms: number) => new Promise(done => { setTimeout(done, ms); });

/** Closing any window can drop a piece of what is arriving (electron/electron#52964), and nothing says so.
 * `closed` ends the watch: true if a window closed since the start, or if Obsidian doesn't tell. */
export function watchWindows(look = openWindows): { closed(): Promise<boolean>; stop(): void } {
  const seen = new Set<number>();
  let closed = false;
  const check = () => {
    const now = look();
    if (!now || [...seen].some(id => !now.includes(id))) closed = true;
    now?.forEach(id => seen.add(id));
  };
  check();
  const timer = setInterval(check, 200), stop = () => clearInterval(timer);
  return {
    stop,
    async closed() {
      // A window that is just closing can still be on the list.
      if (seen.size > 1 && !closed) await wait(300);
      check();
      stop();
      return closed;
    },
  };
}
