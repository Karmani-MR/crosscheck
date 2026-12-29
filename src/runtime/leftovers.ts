import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exec, posix, signalTree } from './process';

export const RUN_FOLDER = 'crosscheck-run-';
export interface Entry { pid: number; started: string; folder?: string }
export interface Store { load(): Entry[]; save(entries: Entry[]): void }

/**
 * Remembers running processes so that a crash of the app does not leave them
 * behind. A process is only stopped if its start time still matches, because
 * process numbers are reused.
 */
export class Leftovers {
  constructor(private store: Store) {}

  async add(pid: number, folder?: string) {
    const started = await startedAt(pid);
    if (started) this.store.save([...this.store.load().filter(e => e.pid !== pid), { pid, started, folder }]);
  }

  async remove(pid: number) {
    this.store.save(this.store.load().filter(e => e.pid !== pid));
  }

  /** Call once at startup, before any run. Returns how many were stopped. */
  async clean(): Promise<number> {
    const entries = this.store.load();
    let stopped = 0;
    for (const { pid, started, folder } of entries) {
      if (Number.isInteger(pid) && pid > 1 && started && await startedAt(pid) === started) {
        signalTree(pid, 'SIGKILL');
        stopped++;
      }
      // Rebuilt from its last part, so a changed file cannot point this at another folder.
      const name = typeof folder === 'string' ? path.basename(folder) : '';
      if (name.startsWith(RUN_FOLDER)) try { rmSync(path.join(tmpdir(), name), { recursive: true, force: true }); } catch { /* best effort */ }
    }
    this.store.save([]);
    return stopped;
  }
}

export async function startedAt(pid: number): Promise<string> {
  if (!posix) return '';
  const { code, stdout } = await exec('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { LC_ALL: 'C', TZ: 'UTC' }, '/', 3000);
  return code === 0 ? stdout.trim() : '';
}
