// Memory notes read at the last check, without waiting: the same rules as vault context's own disk reader (src/context/disk.ts),
// which only reads asynchronously. No symbolic link anywhere on the way, no hard link, a plain file inside the vault, unchanged while read.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync as readFd, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const MOST = 1024 * 1024;
const refuse = (): never => { throw new Error('This memory note cannot be read safely.'); };

/** Reads a vault file, or null if it is not there. Throws for anything that is not plainly that file. */
export function memoryReader(root: string) {
  return (path: string): string | null => {
    const parts = path.split('/');
    if (!isAbsolute(root) || /[\\\0]/.test(path) || parts.some(part => !part || part === '.' || part === '..')) refuse();
    let base: string;
    try { base = realpathSync(root); } catch { return refuse(); }
    const full = join(base, ...parts);
    try { lstatSync(full); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return refuse();
      // Not there: but only "not there" if no folder on the way is a link elsewhere; otherwise it can't be told.
      for (let i = parts.length - 1; i > 0; i--) {
        const up = join(base, ...parts.slice(0, i));
        try { if (lstatSync(up).isSymbolicLink() || realpathSync(up).normalize('NFC') !== up.normalize('NFC')) return refuse(); break; }
        catch (e2) { if ((e2 as NodeJS.ErrnoException).code !== 'ENOENT') return refuse(); }
      }
      return null;
    }
    try {
      if (realpathSync(full).normalize('NFC') !== full.normalize('NFC')) refuse();
      const fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = fstatSync(fd, { bigint: true }), there = lstatSync(full, { bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(MOST) || stat.ino !== there.ino || stat.dev !== there.dev) refuse();
        const bytes = Buffer.alloc(Number(stat.size)); let have = 0;
        while (have < bytes.length) { const n = readFd(fd, bytes, have, bytes.length - have, have); if (!n) refuse(); have += n; }
        const after = fstatSync(fd, { bigint: true }), text = bytes.toString('utf8');
        if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || text.includes('\0') || !Buffer.from(text).equals(bytes)) refuse();
        return text;
      } finally { closeSync(fd); }
    } catch { return refuse(); }
  };
}
