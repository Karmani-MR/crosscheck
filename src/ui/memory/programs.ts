// The program each AI's memory was last allowed for, only on this computer (outside the vault, never synced), only to show him
// "was" and "now" after a change. It never grants anything: the fingerprint in the settings file and the live checks decide.
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { privateFolder, privatePath } from '../../app/agent-log';

const NAME = 'memory-programs.json';
/** Whether `dir` is the vault or in it, by whole path segments ('..notes' is in it). */
const inside = (dir: string, vault: string) => { const r = path.relative(vault, dir); return r === '' || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r)); };
/** The path with links and short Windows names followed, also when its last folders are not there yet. */
const real = (p: string): string => {
  try { return realpathSync.native(p); } catch {
    const full = path.resolve(p), up = path.dirname(full);
    return up === full ? full : path.join(real(up), path.basename(full));
  }
};

/** `vault`: the vault's base path. Any doubt (no folder, a link, not a file, unreadable, inside the vault): nothing known. */
export function memoryPrograms(vault: string) {
  const v = real(vault);
  const folder = (make: boolean) => {
    // Checked before anything is made: never a folder in the vault.
    const planned = privatePath(vault); if (!path.isAbsolute(planned) || inside(real(planned), v)) return '';
    const f = privateFolder(vault, make); if (!f || !path.isAbsolute(f) || inside(real(f), v)) return ''; return f;
  };
  /** undefined: not there. null: there but not readable or not his (a link, a folder, bad text): kept as it is, never written over. */
  const read = (): Record<string, string> | null | undefined => {
    try {
      const f = folder(false); if (!f) return undefined;
      const file = path.join(f, NAME);
      let st; try { st = lstatSync(file); } catch (e) { return (e as { code?: string }).code === 'ENOENT' ? undefined : null; }
      if (!st.isFile()) return null;
      const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown, out: Record<string, string> = {};
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      for (const [k, val] of Object.entries(raw)) if (typeof val === 'string') out[k] = val;
      return out;
    } catch { return null; }
  };
  return {
    was: (ai: string): string | undefined => read()?.[ai],
    /** Best effort, whole or not at all: a failed write only means "was" is not known next time. */
    remember(ai: string, program: string) {
      try {
        const f = folder(true); if (!f) return;
        const file = path.join(f, NAME), now = read();
        if (now === null) return;
        const next = path.join(f, `${NAME}.${randomUUID()}.new`), text = JSON.stringify({ ...now, [ai]: program });
        const fd = openSync(next, 'wx', 0o600);
        try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
        try { renameSync(next, file); } catch { rmSync(next, { force: true }); }
      } catch { /* not known next time */ }
    },
  };
}
