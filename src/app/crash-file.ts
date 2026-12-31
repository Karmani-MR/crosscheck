import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Store } from '../runtime/leftovers';

/**
 * Process numbers are written to a temporary file straight away. Obsidian's
 * local storage reaches the disk seconds later, so a crash would lose them.
 * The file is outside the vault: it must not sync to another computer.
 *
 * It also holds the only record of the temporary folders with questions in them.
 * So nothing here fails quietly: `load` and `save` throw, and a record that
 * cannot be read is never taken for an empty one, or written over.
 */
export function crashFile(id: string, vault: string): Store {
  const file = path.join(tmpdir(), `${id}-${createHash('sha256').update(vault).digest('hex').slice(0, 16)}.json`);
  return {
    name: path.basename(file),
    load() {
      let info;
      try { info = lstatSync(file); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
      // On a shared temporary folder, only trust a plain file this user wrote.
      if (!info.isFile() || (process.getuid && info.uid !== process.getuid())) throw new Error('Not our record.');
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!Array.isArray(saved) || !saved.every(e => Number.isInteger(e?.pid) && typeof e?.started === 'number')) throw new Error('Not a whole record.');
      return saved;
    },
    save(entries) {
      if (!entries.length) { rmSync(file, { force: true }); return; }
      const next = `${file}.${process.pid}`;
      rmSync(next, { force: true });
      // On the disk before it takes the old one's place.
      writeFileSync(next, JSON.stringify(entries), { mode: 0o600, flag: 'wx', flush: true });
      renameSync(next, file);
      // Windows cannot open a folder for this.
      if (process.platform !== 'win32') {
        const folder = openSync(path.dirname(file), 'r');
        try { fsyncSync(folder); } finally { closeSync(folder); }
      }
    },
  };
}
