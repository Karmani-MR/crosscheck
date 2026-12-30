import { digest } from '../agent-files/guard';
import type { Shelf } from './index';

/** A print of the text of each note with its keys, as it was last read. Kept in memory only, and never shown or sent. */
export interface Raw { raw(path: string): string | undefined }

/** New whenever a path is, so that nobody has to go through all of them for every question. */
export interface Paths { version(): number }

/** The finder hides keys before anything else sees a text, so only the shelf below it can tell that a hidden one changed. */
export function withRaw(shelf: Shelf & Paths): Shelf & Paths & Raw {
  const prints = new Map<string, string>();
  // One by one, because a copy of an object made from a class has none of its methods.
  return {
    notes: () => shelf.notes(),
    folders: () => shelf.folders(),
    links: path => shelf.links(path),
    version: () => shelf.version(),
    async read(path, may) {
      const text = await shelf.read(path, may);
      if (text === null) prints.delete(path); else prints.set(path, digest(text));
      return text;
    },
    raw: path => prints.get(path),
  };
}
