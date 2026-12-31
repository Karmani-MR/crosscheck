import { lstatSync, opendirSync, realpathSync } from 'node:fs';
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
  /** Whether the last reading gave the text of this note, and its file is still that one, by this path and behind no link. It answers without waiting. */
  unchanged(path: string): boolean;
  /** Whether this folder is on the disk, behind no link, and no note is in it or below. It answers without waiting, and with no whenever that cannot be told. */
  empty(folder: string): boolean;
  /** Whether the disk has, at this moment, each of these notes right in this folder and no other note there or below, and no link. No whenever that cannot be told. */
  holdsOnly(folder: string, names: readonly string[]): boolean;
}

/** `print`: that of this note, if every reading of it that began since gave the same. Otherwise nobody can tell which of them a text is from, and there is none. */
export interface Readings { print(path: string): string | undefined; end(): void }

/** `version` is new whenever a path is, so that nobody has to go through all of them for every question. */
export interface Paths { version(): number }

/** `stamp` is new whenever the file of a note is. Undefined if that cannot be told, and then the note counts as changed. */
export interface Stamps {
  stamp(path: string): string | undefined;
  /** Without it no folder counts as empty. */
  empty?(folder: string): boolean;
  /** Without it no folder counts as holding only certain notes. */
  holdsOnly?(folder: string, names: readonly string[]): boolean;
}

/** The finder hides keys before anything else sees a text, so only the shelf below it can tell that a hidden one changed. */
export function withRaw(shelf: Shelf & Paths & Stamps): Shelf & Paths & Raw {
  const known = new Map<string, { began: number; print: string; properties?: string; stamp?: string; text?: true }>();
  const followed = new Set<{ from: number; prints: Map<string, Set<string>> }>();
  let begun = 0;
  const stampOf = (path: string) => { try { return shelf.stamp(path); } catch { return; } };
  const unchanged = (path: string) => { const last = known.get(path); return !!last?.text && last.stamp !== undefined && stampOf(path) === last.stamp; };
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
    unchanged,
    empty: folder => shelf.empty?.(folder) === true,
    holdsOnly: (folder, names) => shelf.holdsOnly?.(folder, names) === true,
    raw(path) {
      const last = known.get(path);
      if (!last?.text) return last?.print;
      return unchanged(path) ? last.print : `other file ${++begun}`;
    },
  };
}

/** Where a path of the vault is on the disk. Undefined if a link is on the way. The same rules as in `diskReader`, so that no link leads elsewhere. */
function placeOf(root: string, path: string) {
  const parts = path.split('/');
  if (path.includes('\\') || parts.some(part => !part || part === '.' || part === '..')) return;
  const full = join(realpathSync.native(root), ...parts);
  return realpathSync.native(full).normalize('NFC') === full.normalize('NFC') ? full : undefined;
}

/** For files of one vault: size, times and file number. A changed text with the old time put back still has another `ctime`. */
export function diskStamp(root: string) {
  return (path: string): string | undefined => {
    try {
      const full = placeOf(root, path);
      if (!full) return;
      const file = lstatSync(full, { bigint: true });
      return file.isFile() && file.nlink === 1n ? [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join() : undefined;
    } catch { return; }
  };
}

/** So many names it looks at, and so many milliseconds it takes, because nothing else can run meanwhile. */
const NAMES = 1000, TIME = 100;
/** A note, also one that iCloud has only in the cloud. */
const NOTE = /\.md(\.icloud)?$/i;

/** Says whether a folder of one vault holds no note, however deep. Other files may be in it. A link below it is a no, because a note can be behind it, and so is more than it can look at. */
export function diskEmpty(root: string) {
  return (folder: string): boolean => {
    try {
      const until = performance.now() + TIME, full = placeOf(root, folder);
      if (!full) return false;
      const rest = [full];
      for (let seen = 0; rest.length;) {
        const at = rest.pop()!, dir = opendirSync(at);
        try {
          for (let one = dir.readSync(); one; one = dir.readSync()) {
            if (++seen > NAMES || performance.now() > until || NOTE.test(one.name) || !(one.isFile() || one.isDirectory())) return false;
            if (one.isDirectory()) rest.push(join(at, one.name));
          }
        } finally { dir.closeSync(); }
      }
      return performance.now() <= until;
    } catch { return false; }
  };
}

/**
 * Like `diskEmpty`, but the folder may hold the named notes right in it, and has to: each of them must be seen.
 * Any other note there or below, also one that iCloud has only in the cloud, a link, or more than it can look at is a no.
 */
export function diskHoldsOnly(root: string) {
  return (folder: string, names: readonly string[]): boolean => {
    try {
      const until = performance.now() + TIME, full = placeOf(root, folder);
      if (!full) return false;
      const own = new Set(names.map(name => name.normalize('NFC')));
      // Two expected names that are one in this spelling could not be told apart.
      if (own.size !== names.length) return false;
      const missing = new Set(own), rest = [full];
      for (let seen = 0; rest.length;) {
        const at = rest.pop()!, dir = opendirSync(at);
        try {
          for (let one = dir.readSync(); one; one = dir.readSync()) {
            if (++seen > NAMES || performance.now() > until || !(one.isFile() || one.isDirectory())) return false;
            const name = one.name.normalize('NFC');
            // Each only once: a second entry that reads the same is another file.
            if (at === full && one.isFile() && own.has(name)) { if (!missing.delete(name)) return false; }
            else if (NOTE.test(one.name)) return false;
            else if (one.isDirectory()) rest.push(join(at, one.name));
          }
        } finally { dir.closeSync(); }
      }
      return !missing.size && performance.now() <= until;
    } catch { return false; }
  };
}
