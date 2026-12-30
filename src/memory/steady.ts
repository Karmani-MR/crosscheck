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

/**
 * Writes to one name, in order of asking. Whatever order they land in, the newest text ends on top:
 * when an older write lands after the newest one has settled (landed or failed), the newest text is written again.
 * Landing is the write's own answer, not the time limit, so a gap between the two can't hide it.
 */
class Writes {
  private last = new Map<string, { gen: number; text: string; settled: boolean; olderLanded?: boolean }>();
  private gen = 0;
  constructor(private write: (name: string, text: string) => Promise<void>, private ms: number) {}
  run(name: string, text: string): Promise<void> {
    const gen = ++this.gen; this.last.set(name, { gen, text, settled: false });
    const call = this.write(name, text);
    call.then(() => this.landed(name, gen), () => this.failed(name, gen));
    return limit(call, this.ms, `write ${name}`);
  }
  private failed(name: string, gen: number) {
    const l = this.last.get(name); if (l?.gen !== gen) return;
    l.settled = true;
    // The newest failed after an older one landed: the older text is on the disk, so try the newest once more.
    if (l.olderLanded) { l.olderLanded = false; void this.run(name, l.text).catch(() => {}); }
  }
  private landed(name: string, gen: number) {
    const l = this.last.get(name);
    if (!l) return;
    if (l.gen === gen) {
      l.settled = true;
      // An older write landed while this one was under way; which reached the disk last can't be told, so write the newest once more.
      if (l.olderLanded) { l.olderLanded = false; void this.run(name, l.text).catch(() => {}); }
      return;
    }
    // An older write landed after the newest was asked for. If the newest is still under way it lands later and stays on top; otherwise write it again.
    if (gen < l.gen) { if (l.settled) void this.run(name, l.text).catch(() => {}); else l.olderLanded = true; }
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
