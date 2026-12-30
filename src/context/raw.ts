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
  /** From now until `end`, takes down what every reading gives. The only way to say which print belongs to a text that was just read. */
  follow(): Readings;
  /** Whether this is a real folder of the vault on the disk now, by this name and behind no link. It answers without waiting. */
  isFolder(path: string): boolean;
}

/** `print`: that of this note, if every reading of it that began since gave the same. Otherwise nobody can tell which of them a text is from, and there is none. */
export interface Readings { print(path: string): string | undefined; end(): void }

/** `version` is new whenever a path is, so that nobody has to go through all of them for every question. */
export interface Paths { version(): number }

/** `stamp` is new whenever the file of a note is. Undefined if that cannot be told, and then the note counts as changed. */
export interface Stamps { stamp(path: string): string | undefined }

/** The finder hides keys before anything else sees a text, so only the shelf below it can tell that a hidden one changed. */
export function withRaw(shelf: Shelf & Paths & Stamps): Shelf & Paths & Raw {
  const known = new Map<string, { began: number; print: string; properties?: string; stamp?: string; text?: true }>();
  const followed = new Set<{ from: number; prints: Map<string, Set<string>> }>();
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
      const began = ++begun, stamp = stampOf(path);
      let properties: string | undefined;
      // Of two readings at once the one that began last counts, whichever ends first.
      const keep = (print: string, text?: true) => {
        for (const { from, prints } of followed) if (began > from) prints.set(path, (prints.get(path) ?? new Set()).add(print));
        if (began > (known.get(path)?.began ?? 0)) known.set(path, { began, print, properties, stamp, text });
      };
      try {
        const text = await shelf.read(path, given => { properties = digest(JSON.stringify(given ?? String(given))); return may(given); });
        if (text !== null) keep(digest(text), true);
        // Somebody may only have looked at its properties. If they are as they were, that says nothing new about the text.
        else if (!properties || known.get(path)?.properties !== properties) keep(`refused ${began}`);
        return text;
      } catch (error) { keep(`failed ${began}`); throw error; }
    },
    changed(path) { known.set(path, { began: ++begun, print: `changed ${begun}` }); },
    follow() {
      const one = { from: begun, prints: new Map<string, Set<string>>() };
      followed.add(one);
      return { print: path => { const all = one.prints.get(path); return all?.size === 1 ? [...all][0] : undefined; }, end: () => { followed.delete(one); } };
    },
    isFolder: path => stampOf(path)?.startsWith(FOLDER) === true,
    raw(path) {
      const last = known.get(path);
      if (!last?.text) return last?.print;
      return last.stamp !== undefined && stampOf(path) === last.stamp ? last.print : `other file ${++begun}`;
    },
  };
}

const FOLDER = 'folder ';

/** For files of one vault: size, times and file number. A changed text with the old time put back still has another `ctime`. The same rules as in `diskReader`, so that no link leads elsewhere. For a folder only which one it is. */
export function diskStamp(root: string) {
  return (path: string): string | undefined => {
    try {
      const parts = path.split('/');
      if (path.includes('\\') || parts.some(part => !part || part === '.' || part === '..')) return;
      const full = join(realpathSync.native(root), ...parts);
      if (realpathSync.native(full).normalize('NFC') !== full.normalize('NFC')) return;
      const file = lstatSync(full, { bigint: true });
      if (file.isDirectory()) return `${FOLDER}${file.dev},${file.ino}`;
      return file.isFile() && file.nlink === 1n ? [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join() : undefined;
    } catch { return; }
  };
}
