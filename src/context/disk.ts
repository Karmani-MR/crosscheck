import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { begun, opening } from './gate';

const STEP = 4096, MOST = 1024 * 1024, PROPERTIES = 64 * 1024;
const refuse = (): never => { throw new Error('This note cannot be read.'); };

/**
 * Reads notes of one vault, and never a file outside it, wherever a link leads. It has no way to write.
 * It reads the opening properties first, and goes on only if `may` agrees.
 */
export function diskReader(root: string) {
  const read = async (path: string, may: (properties: string | null | undefined) => boolean): Promise<string | null> => {
    const parts = path.split('/');
    if (!isAbsolute(root) || /[\\\0]/.test(path) || parts.some(part => !part || part === '.' || part === '..')) refuse();
    const base = await realpath(root), full = join(base, ...parts);
    if ((await realpath(full)).normalize('NFC') !== full.normalize('NFC')) refuse();
    const file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat({ bigint: true }), there = await lstat(full, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(MOST) || stat.ino !== there.ino || stat.dev !== there.dev) refuse();
      const size = Number(stat.size), bytes = Buffer.alloc(size);
      let have = 0, clear = false, properties: string | null | undefined;
      const more = async (upTo: number) => { while (have < upTo) { const { bytesRead } = await file.read(bytes, have, upTo - have, have); if (!bytesRead) refuse(); have += bytesRead; } };
      do {
        await more(Math.min(size, have + STEP));
        const text = bytes.toString('utf8', 0, have);
        properties = opening(text, have === size || have >= PROPERTIES);
        // Empty lines may come first, however many, and a mark may be cut in two.
        clear = begun(text);
      } while ((properties === undefined || !clear) && have < size && have < PROPERTIES);
      if (!may(properties)) return null;
      await more(size);
      const text = bytes.toString('utf8'), after = await file.stat({ bigint: true });
      if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || text.includes('\0') || !Buffer.from(text).equals(bytes)) refuse();
      return text;
    } finally { await file.close(); }
  };
  // What the system says about a failure has the path in it.
  return async (...given: Parameters<typeof read>) => { try { return await read(...given); } catch { return refuse(); } };
}
