import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../agent-files/guard';
import type { Shelf } from './index';

/**
 * A print of the text of each note with its keys, as it was last read. Kept in memory only, and never shown or sent.
 * If the note may be another one by now, it is a mark that equals nothing else. Undefined only means that nobody has read the note yet.
 */
export interface Raw {
  /** Answers without waiting, and looks at the file but reads no text. */
  raw(path: string): string | undefined;
  /** Obsidian says that something happened to this note. What was read before counts no longer, whatever the file looks like. */
  changed(path: string): void;
  /** One more with every reading of this note that began and every event about it. So one can tell that a text and its print are from the same reading. */
  turns(path: string): number;
}

/** `version` is new whenever a path is, so that nobody has to go through all of them for every question. */
export interface Paths { version(): number }

/** `stamp` is new whenever the file of a note is. Undefined if that cannot be told, and then the note counts as changed. */
export interface Stamps { stamp(path: string): string | undefined }

/** The finder hides keys before anything else sees a text, so only the shelf below it can tell that a hidden one changed. */
export function withRaw(shelf: Shelf & Paths & Stamps): Shelf & Paths & Raw {
  const known = new Map<string, { began: number; print: string; properties?: string; stamp?: string; text?: true }>();
  const turns = new Map<string, number>(), turn = (path: string) => { turns.set(path, (turns.get(path) ?? 0) + 1); return ++begun; };
  let begun = 0;
  const stampOf = (path: string) => { try { return shelf.stamp(path); } catch { return; } };
  // One by one, because a copy of an object made from a class has none of its methods.
  return {
    notes: () => shelf.notes(),
    folders: () => shelf.folders(),
    gone: paths => shelf.gone(paths),
    links: path => shelf.links(path),
    version: () => shelf.version(),
    async read(path, may) {
      // Before the reading, so that a change while it goes on is noticed too.
      const began = turn(path), stamp = stampOf(path);
      let properties: string | undefined;
      // Of two readings at once the one that began last counts, whichever ends first.
      const keep = (print: string, text?: true) => { if (began > (known.get(path)?.began ?? 0)) known.set(path, { began, print, properties, stamp, text }); };
      try {
        const text = await shelf.read(path, given => { properties = digest(JSON.stringify(given ?? String(given))); return may(given); });
        if (text !== null) keep(digest(text), true);
        // Somebody may only have looked at its properties. If they are as they were, that says nothing new about the text.
        else if (!properties || known.get(path)?.properties !== properties) keep(`refused ${began}`);
        return text;
      } catch (error) { keep(`failed ${began}`); throw error; }
    },
    changed(path) { known.set(path, { began: turn(path), print: `changed ${begun}` }); },
    turns: path => turns.get(path) ?? 0,
    raw(path) {
      const last = known.get(path);
      if (!last?.text) return last?.print;
      return last.stamp !== undefined && stampOf(path) === last.stamp ? last.print : `other file ${++begun}`;
    },
  };
}

/** For files of one vault: size, times and file number. A changed text with the old time put back still has another `ctime`. The same rules as in `diskReader`, so that no link leads elsewhere. */
export function diskStamp(root: string) {
  return (path: string): string | undefined => {
    try {
      const parts = path.split('/');
      if (path.includes('\\') || parts.some(part => !part || part === '.' || part === '..')) return;
      const full = join(realpathSync.native(root), ...parts);
      if (realpathSync.native(full).normalize('NFC') !== full.normalize('NFC')) return;
      const file = lstatSync(full, { bigint: true });
      return file.isFile() && file.nlink === 1n ? [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join() : undefined;
    } catch { return; }
  };
}
