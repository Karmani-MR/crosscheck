import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Store } from '../runtime/leftovers';

/**
 * Process numbers are written to a temporary file straight away. Obsidian's
 * local storage reaches the disk seconds later, so a crash would lose them.
 * The file is outside the vault: it must not sync to another computer.
 */
export function crashFile(id: string, vault: string): Store {
  const file = path.join(tmpdir(), `${id}-${createHash('sha256').update(vault).digest('hex').slice(0, 16)}.json`);
  return {
    load() {
      try {
        const info = lstatSync(file);
        // On a shared temporary folder, only trust a plain file this user wrote.
        if (!info.isFile() || (process.getuid && info.uid !== process.getuid())) return [];
        const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
        return Array.isArray(saved) ? saved.filter(e => Number.isInteger(e?.pid) && typeof e?.started === 'string') : [];
      } catch { return []; }
    },
    save(entries) {
      try {
        if (!entries.length) { rmSync(file, { force: true }); return; }
        const next = `${file}.${process.pid}`;
        rmSync(next, { force: true });
        writeFileSync(next, JSON.stringify(entries), { mode: 0o600, flag: 'wx' });
        renameSync(next, file);
      } catch { /* cleanup after a crash is best effort */ }
    },
  };
}
