import { digest } from '../agent-files/guard';
import type { Shelf } from './index';

/** A print of the text of each note with its keys, as it was last read. Kept in memory only, and never shown or sent. */
export interface Raw { raw(path: string): string | undefined }

/** The finder hides keys before anything else sees a text, so only the shelf below it can tell that a hidden one changed. */
export function withRaw<T extends Pick<Shelf, 'read'>>(shelf: T): T & Raw {
  const prints = new Map<string, string>();
  return {
    ...shelf,
    async read(path: string, may: Parameters<Shelf['read']>[1]) {
      const text = await shelf.read(path, may);
      if (text === null) prints.delete(path); else prints.set(path, digest(text));
      return text;
    },
    raw: (path: string) => prints.get(path),
  };
}
