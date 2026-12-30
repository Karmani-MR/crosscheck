// Electron can lose the answer to a file call when a window closes (electron/electron#52964), and that promise never ends.
// Every memory file call gets a time limit. Reads try once more. Writes don't, and a late write never stays over a newer one.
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

/** Writes to one name, in order of asking. If an older write lands after a newer one, the newest text is written again. */
class Writes {
  private last = new Map<string, { gen: number; text: string; done: boolean }>();
  private gen = 0;
  constructor(private write: (name: string, text: string) => Promise<void>, private ms: number) {}
  run(name: string, text: string): Promise<void> {
    const gen = ++this.gen; this.last.set(name, { gen, text, done: false });
    const call = this.write(name, text);
    call.then(() => this.landed(name, gen), () => this.landed(name, gen));
    return limit(call, this.ms, `write ${name}`).then(() => { const l = this.last.get(name); if (l?.gen === gen) l.done = true; });
  }
  private landed(name: string, gen: number) {
    const l = this.last.get(name);
    if (!l || l.gen === gen) return;
    // A newer write was asked for after this one; whatever order they landed in, write the newest again so it ends on top.
    if (l.done) { l.done = false; void this.run(name, l.text).catch(() => {}); }
  }
}

export function steadyVault(v: VaultIO, ms = FILE_LIMIT_MS): VaultIO {
  const w = new Writes((p, t) => v.write(p, t), ms);
  const out: VaultIO = {
    read: p => twice(() => v.read(p), ms, `read ${p}`),
    write: (p, t) => w.run(p, t),
    // Not tried again: a lost answer may mean it was moved. Forget checks the note afterwards.
    trash: (p, where) => limit(v.trash(p, where), ms, `trash ${p}`),
    list: f => twice(() => v.list(f), ms, `list ${f}`),
  };
  if (v.exists) { const ex = v.exists.bind(v); out.exists = p => twice(() => ex(p), ms, `exists ${p}`); }
  return out;
}
export function steadyPrivate(io: PrivateIO, ms = FILE_LIMIT_MS): PrivateIO {
  const w = new Writes((n, t) => io.write(n, t), ms);
  return { read: n => twice(() => io.read(n), ms, `read ${n}`), write: (n, t) => w.run(n, t) };
}
