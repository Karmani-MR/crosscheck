import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exec, posix, signalTree } from './process';

export const RUN_FOLDER = 'crosscheck-run-';
/** `started` is in ms. A `pid` of 0 is only about the folder: nothing runs in it yet or any more, or this is Windows. */
export interface Entry { pid: number; started: number; folder?: string }
/** Both throw when they cannot be sure. `name` is what the user can look for. */
export interface Store { load(): Entry[]; save(entries: Entry[]): void; name?: string }

const NEAR_MS = 3000;

/**
 * Remembers running processes so that a crash of the app does not leave them
 * behind. A process is only stopped if its start time still matches, because
 * process numbers are reused. The system reports that time in whole seconds.
 */
export class Leftovers {
  constructor(private store: Store) {}

  get record() { return this.store.name; }

  /**
   * Call before a run's folder is made, with 0, and right after its program started and ended. Nothing is waited for, so a crash cannot come in between.
   * False if it is not surely on record: then nothing private may be written into that folder.
   */
  add(pid: number, folder?: string): boolean {
    // Windows can't be asked when a process started, so nothing is stopped there.
    const entry = { pid: posix ? pid : 0, started: Date.now(), folder };
    if (!entry.pid && !folder) return true;
    const same = (e: Entry) => folder ? e.folder === folder : e.pid === pid;
    try {
      this.store.save([...this.store.load().filter(e => !same(e)), entry]);
      // Read back: only what is there counts at the next start.
      return this.store.load().some(e => same(e) && e.pid === entry.pid);
    } catch { return false; }
  }

  /** Call when the folder is gone. If that cannot be written down, it stays on record and the next start looks again. */
  remove(folder: string) {
    try { this.store.save(this.store.load().filter(e => e.folder !== folder)); } catch { /* see above */ }
  }

  /** Call once at startup, before any run. Returns how many were stopped. */
  async clean(): Promise<number> {
    let entries: Entry[];
    try { entries = this.store.load(); } catch { return 0; }
    // What is left of each entry that was dealt with. All others stay as they are.
    const handled = new Map<string, Entry[]>(), key = (e: Entry) => JSON.stringify([e.pid, e.started, e.folder]);
    let stopped = 0;
    for (const entry of entries) {
      const { pid, started, folder } = entry;
      const at = Number.isInteger(pid) && pid > 1 ? await startedAt(pid) : NaN;
      if (at === undefined) continue;
      handled.set(key(entry), []);
      if (Math.abs(at - started) <= NEAR_MS) {
        signalTree(pid, 'SIGKILL');
        stopped++;
      }
      // Rebuilt from its last part, so a changed file cannot point this at another folder.
      const name = typeof folder === 'string' ? path.basename(folder) : '';
      if (name.startsWith(RUN_FOLDER)) try { rmSync(path.join(tmpdir(), name), { recursive: true, force: true }); } catch { handled.set(key(entry), [{ ...entry, pid: 0 }]); }
    }
    // Read again: what came on record meanwhile must stay.
    try { this.store.save(this.store.load().flatMap(e => handled.get(key(e)) ?? [e])); } catch { /* the next start tries again */ }
    return stopped;
  }
}

/** NaN when there is no such process, and undefined when the system could not be asked, for example while closing. */
export async function startedAt(pid: number): Promise<number | undefined> {
  if (!posix) return NaN;
  const { code, stdout } = await exec('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { LC_ALL: 'C', TZ: 'UTC' }, '/', 3000);
  if (code === null) return undefined;
  return code === 0 ? Date.parse(`${stdout.trim()} UTC`) : NaN;
}
