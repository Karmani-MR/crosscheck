// Electron can lose the answer to a file call when a window closes (electron/electron#52964), and that promise never ends.
// Every memory file call gets a time limit. Reads try once more. Writes and trash don't, and one that timed out blocks the file until it settles.
import type { VaultIO } from './lifecycle';
import type { PrivateIO } from './records';

export const FILE_LIMIT_MS = 8000;
export class TimedOut extends Error { constructor(what: string) { super(`timed-out: ${what}`); } }

export function limit<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new TimedOut(what)), ms); })]).finally(() => clearTimeout(t));
}
async function twice<T>(call: () => Promise<T>, ms: number, what: string): Promise<T> {
  try { return await limit(call(), ms, what); }
  catch (e) { if (!(e instanceof TimedOut)) throw e; return limit(call(), ms, what); }
}

/** Plain words for a file that is still being written or moved since a call to it timed out. */
export const IN_FLIGHT = 'Crosscheck is still waiting for an earlier save to finish, so it changed nothing. Try again in a moment, or restart Obsidian.';
export class InFlight extends Error { constructor() { super(IN_FLIGHT); } }

/**
 * A write or trash whose answer timed out is still in flight: until it settles, every later write or trash of the same file is refused.
 * So nothing late can land over a newer change or bring back a trashed note, and no rewrite tricks are needed.
 */
class Changes {
  private busy = new Map<string, Promise<unknown>>();
  constructor(private ms: number) {}
  /** Resolves once nothing for this file is still under way. */
  async settled(name: string) { while (this.busy.has(name)) await this.busy.get(name)!.catch(() => {}); }
  run(name: string, what: string, call: () => Promise<void>): Promise<void> {
    if (this.busy.has(name)) return Promise.reject(new InFlight());
    const p = call();
    return limit(p, this.ms, `${what} ${name}`).catch(e => {
      if (e instanceof TimedOut) { const done = () => { this.busy.delete(name); }; this.busy.set(name, p.then(done, done)); }
      throw e;
    });
  }
}

export function steadyVault(v: VaultIO, ms = FILE_LIMIT_MS): VaultIO {
  const c = new Changes(ms);
  const out: VaultIO = {
    read: p => twice(() => v.read(p), ms, `read ${p}`),
    write: (p, t, mine) => c.run(p, 'write', () => v.write(p, t, mine)),
    // Not tried again: a lost answer may mean it was moved. Forget checks the note afterwards.
    trash: (p, where, mine) => c.run(p, 'trash', () => v.trash(p, where, mine)),
    list: f => twice(() => v.list(f), ms, `list ${f}`),
    settled: p => c.settled(p),
  };
  if (v.exists) { const ex = v.exists.bind(v); out.exists = p => twice(() => ex(p), ms, `exists ${p}`); }
  return out;
}
export function steadyPrivate(io: PrivateIO, ms = FILE_LIMIT_MS): PrivateIO {
  const c = new Changes(ms);
  return { read: n => twice(() => io.read(n), ms, `read ${n}`), write: (n, t) => c.run(n, 'write', () => io.write(n, t)) };
}
