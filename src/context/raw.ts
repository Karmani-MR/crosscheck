import { digest } from '../agent-files/guard';
import type { Shelf } from './index';

/**
 * A print of the text of each note with its keys, as it was last read. Kept in memory only, and never shown or sent.
 * After a reading that failed or was refused it is a mark that equals nothing else. Undefined only means that nobody has read the note yet.
 */
export interface Raw { raw(path: string): string | undefined }

/** New whenever a path is, so that nobody has to go through all of them for every question. */
export interface Paths { version(): number }

/** The finder hides keys before anything else sees a text, so only the shelf below it can tell that a hidden one changed. */
export function withRaw(shelf: Shelf & Paths): Shelf & Paths & Raw {
  const known = new Map<string, { began: number; print: string; properties?: string }>();
  let begun = 0;
  // One by one, because a copy of an object made from a class has none of its methods.
  return {
    notes: () => shelf.notes(),
    folders: () => shelf.folders(),
    links: path => shelf.links(path),
    version: () => shelf.version(),
    async read(path, may) {
      const began = ++begun;
      let properties: string | undefined;
      // Of two readings at once the one that began last counts, whichever ends first.
      const keep = (print: string) => { if (began > (known.get(path)?.began ?? 0)) known.set(path, { began, print, properties }); };
      try {
        const text = await shelf.read(path, given => { properties = digest(JSON.stringify(given ?? String(given))); return may(given); });
        if (text !== null) keep(digest(text));
        // Somebody may only have looked at its properties. If they are as they were, that says nothing new about the text.
        else if (!properties || known.get(path)?.properties !== properties) keep(`refused ${began}`);
        return text;
      } catch (error) { keep(`failed ${began}`); throw error; }
    },
    raw: path => known.get(path)?.print,
  };
}
