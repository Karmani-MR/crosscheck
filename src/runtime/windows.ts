/** The numbers of Obsidian's open windows, also of the settings, or nothing if it doesn't tell. */
function openWindows(): number[] | undefined {
  if (typeof window === 'undefined') return [];
  try { return (require('electron') as { remote: { BrowserWindow: { getAllWindows(): { id: number }[] } } }).remote.BrowserWindow.getAllWindows().map(w => w.id); } catch { return; }
}

const wait = (ms: number) => new Promise(done => { setTimeout(done, ms); });

/** Closing any window can drop a piece of what is arriving (electron/electron#52964), and nothing says so.
 * Start it before asking, as a window that closed just before a reply can still do that. "Just" is two seconds, to be sure.
 * `arriving` says that the reply begins. `closed` ends the watch: true if a window closed around it, or if Obsidian doesn't tell. */
export function watchWindows(look = openWindows): { arriving(): void; closed(): Promise<boolean>; stop(): void } {
  let open: number[] = [], last = -Infinity, from = 0;
  const check = () => {
    const now = look();
    if (!now || open.some(id => !now.includes(id))) last = performance.now();
    open = now ?? [];
  };
  check();
  const timer = setInterval(check, 200), stop = () => clearInterval(timer);
  return {
    stop,
    arriving() { check(); from = performance.now() - 2000; },
    async closed() {
      // A window that is just closing can still be on the list.
      if (open.length > 1 && last < from) await wait(300);
      check();
      stop();
      return last >= from;
    },
  };
}
