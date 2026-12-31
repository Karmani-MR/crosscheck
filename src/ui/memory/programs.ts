// The program each AI's memory was last allowed for, only on this computer (outside the vault, never synced), only to show him
// "was" and "now" after a change. It never grants anything: the fingerprint in the settings file and the live checks decide.
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { privateFolder } from '../../app/agent-log';

const NAME = 'memory-programs.json';
const inside = (dir: string, vault: string) => { const r = path.relative(vault, dir); return !r || (!r.startsWith('..') && !path.isAbsolute(r)); };

/** `vault`: the vault's base path. Any doubt (no folder, a link, not a file, unreadable, inside the vault): nothing known. */
export function memoryPrograms(vault: string) {
  const folder = (make: boolean) => { const f = privateFolder(vault, make); if (!f || !path.isAbsolute(f) || inside(f, path.resolve(vault))) return ''; return f; };
  const read = (): Record<string, string> => {
    try {
      const f = folder(false); if (!f) return {};
      const file = path.join(f, NAME), st = lstatSync(file);
      if (!st.isFile()) return {};
      const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown, out: Record<string, string> = {};
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') out[k] = v;
      return out;
    } catch { return {}; }
  };
  return {
    was: (ai: string): string | undefined => read()[ai],
    /** Best effort, whole or not at all: a failed write only means "was" is not known next time. */
    remember(ai: string, program: string) {
      try {
        const f = folder(true); if (!f) return;
        const file = path.join(f, NAME);
        try { if (!lstatSync(file).isFile()) return; } catch { /* not there yet */ }
        const next = path.join(f, `${NAME}.${randomUUID()}.new`), text = JSON.stringify({ ...read(), [ai]: program });
        const fd = openSync(next, 'wx', 0o600);
        try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
        try { renameSync(next, file); } catch { rmSync(next, { force: true }); }
      } catch { /* not known next time */ }
    },
  };
}
