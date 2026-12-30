import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, ftruncateSync, lstatSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { App } from 'obsidian';
import type { Saved } from '../context/index';
import { NOT_SAVED } from '../context/sentences';

const KEY = 'crosscheck-this-computer', NAME = /^note-questions-([0-9a-f-]{36})\.json$/, nameOf = (id: string) => `note-questions-${id}.json`;
const isList = (value: unknown): value is string[] => Array.isArray(value) && value.every(one => typeof one === 'string');
type Storage = Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>;

/** Nothing if it is there but cannot be read. */
function readLists(file: string): Saved | undefined {
  try {
    if (!lstatSync(file).isFile()) return;
    const { open, missing } = JSON.parse(readFileSync(file, 'utf8')) as Saved;
    return isList(open) && isList(missing) ? { open, missing } : undefined;
  } catch { return; }
}

/** Whole or not at all, and on the disk when it returns. Nothing is awaited: a window that closes, or a crash right after, loses nothing. */
function writeLists(file: string, lists: Saved) {
  const next = `${file}.new`, text = JSON.stringify(lists);
  // One that a crash left behind.
  rmSync(next, { force: true });
  try {
    const at = openSync(next, 'wx', 0o600);
    try { writeFileSync(at, text); fsyncSync(at); } finally { closeSync(at); }
    renameSync(next, file);
  } catch (error) {
    try { rmSync(next, { force: true }); } catch { /* The next save tries again. */ }
    throw error;
  }
  // Not every disk can do this for a folder. Without it only a power cut can still take the new name away.
  try { const at = openSync(path.dirname(file), 'r'); try { fsyncSync(at); } finally { closeSync(at); } } catch { /* The file itself is safe. */ }
  let back = '';
  try { back = readFileSync(file, 'utf8'); } catch { /* Not the same. */ }
  if (back !== text) throw new Error(NOT_SAVED);
}

/** For a save that failed. What is in the file is not the lists of now, and an empty one makes the next start ask about every exclusion. This also works on a full disk. */
function emptyLists(file: string) {
  try {
    // Never through a link, and no new file: an ID without one asks about every exclusion too.
    if (!lstatSync(file).isFile()) return;
    const at = openSync(file, 'r+');
    try { ftruncateSync(at, 0); fsyncSync(at); } finally { closeSync(at); }
  } catch { /* The limit in contract.ts. */ }
}

/**
 * The questions about exclusions that are open, and the exclusions he confirmed as missing. Only entries of the exclusion list, never a note's text.
 * They stand in a small file in the plugin's folder. Each computer has its own, because a synced vault must not let one answer for another. Which one is
 * this computer's stands in Obsidian's local storage, and that can be lost: after a crash in the first seconds, or in another copy of the vault.
 * So whatever is not certain can only make him answer again. An ID without its file says that there were lists once, so he is asked about every exclusion.
 * Only without an ID and without any file it is the first day: he is asked about each exclusion that names nothing, but a folder that was renamed and
 * replaced by another of the same name is not noticed then.
 */
export function noteLists(storage: Storage, folder: string) {
  const stored = (): string => { try { const id = storage.loadLocalStorage(KEY) as unknown; return typeof id === 'string' && NAME.test(nameOf(id)) ? id : ''; } catch { return ''; } };
  let id = stored(), unlisted = false, unread = false;
  /** `now` is what the file holds. `wanted` could not be written yet, and `first` is what the finder got at its first use, so that a later change of his list changes nothing in it. */
  let now: Saved | undefined, wanted: Saved | undefined, first: Saved | undefined;

  /** What the files say at the first use. Fails if the folder cannot be read, because a file nobody saw could hold a question. */
  const load = () => {
    let files: string[];
    try { files = readdirSync(folder).filter(name => NAME.test(name)); unread = false; } catch { unlisted = unread = true; throw new Error('The questions about exclusions could not be read.'); }
    if (id && files.includes(nameOf(id))) {
      const own = readLists(path.join(folder, nameOf(id)));
      if (own && !unlisted) now = own;
      return { all: true, asked: own?.open ?? [] };
    }
    const others = files.map(name => readLists(path.join(folder, name)));
    // Nobody knows what was in one that cannot be read, or in the one that this ID was made for. What was confirmed on another computer does not count here.
    return { all: !!id || unlisted || others.includes(undefined), asked: others.flatMap(one => one?.open ?? []) };
  };

  const write = (next: Saved) => {
    if (!id) {
      const made = randomUUID();
      storage.saveLocalStorage(KEY, made);
      if (stored() !== made) throw new Error(NOT_SAVED);
      id = made;
    }
    writeLists(path.join(folder, nameOf(id)), next);
    now = next;
    wanted = undefined;
  };
  const save = ({ open, missing }: Saved) => {
    const next = { open: [...open], missing: [...missing] }, before = wanted ?? now;
    try { write(next); } catch {
      // If it was his answer that failed, it does not count. So every question of before stays, and a new one is added.
      wanted = { open: [...new Set([...before?.open ?? [], ...open])], missing: missing.filter(one => before?.missing.includes(one)) };
      if (id) {
        // After an answer that failed, the old file still says all of that. It also knows the questions about exclusions that his list has no more, so only one that says too little is emptied.
        const file = path.join(folder, nameOf(id)), there = readLists(file), { open, missing } = wanted;
        if (!there || open.some(one => !there.open.includes(one)) || there.missing.some(one => !missing.includes(one))) emptyLists(file);
      }
      throw new Error(NOT_SAVED); // The real error could hold a path.
    }
  };
  return {
    /** `excluded`: his exclusions as they are now, because sometimes he has to be asked about each of them. Fails if the folder cannot be read, and then nothing may be used. */
    read(excluded: string[]): Saved {
      if (!first) {
        const { all, asked } = load();
        // Every question of another computer as it was written there, also if the list of now spells that entry otherwise or has it no more.
        first = now ?? { open: [...new Set([...all ? excluded : [], ...asked])], missing: [] };
        // They are this computer's own from here on, or an answer on the other one would close them here too.
        if (!now && first.open.length) wanted ??= first;
      }
      // Until that is saved the questions stay open, and each look tries again.
      if (wanted) try { write(wanted); } catch { /* The next look. */ }
      return structuredClone(now ?? first);
    },
    /** Fails if it is not there afterwards. */
    save,
    /** Whether the last look could not read the folder. Then no notes are used, and he has no question to answer, so the screen has to say why. */
    unread: () => unread,
  };
}
