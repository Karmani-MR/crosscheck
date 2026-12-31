import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, ftruncateSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import type { App } from 'obsidian';
import type { Saved } from '../context/index';
import { covers, entryOf, formOf } from '../context/named';
import { NOT_SAVED } from '../context/sentences';

const KEY = 'crosscheck-this-computer', NAME = /^note-questions-([0-9a-f-]{36})\.json$/, nameOf = (id: string) => `note-questions-${id}.json`;
/** Also what a sync program makes of two versions of one file: "... (conflict).json", "... 2.json". They are only read. */
const ANY = /^note-questions-.*\.json$/i;
const isList = (value: unknown): value is string[] => Array.isArray(value) && value.every(one => typeof one === 'string');
const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
type Storage = Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>;

/**
 * What is in a file. `asked`: for each exclusion that this computer ever opened a question about itself, once for each form, a random mark. It is new with each such question and stays after the answer,
 * so that a computer that was off meanwhile still asks. A local move or loss renews the mark, even while open. Taking over a question never does.
 * `seen`: for each other file the marks that were taken over from it.
 */
interface Lists extends Saved { asked: Map<string, string>; seen: Map<string, string[]> }
const none = (): Lists => ({ open: [], missing: [], asked: new Map(), seen: new Map() });
const textOf = ({ open, missing, asked, seen }: Lists) => JSON.stringify({ open, missing, asked: [...asked], seen: [...seen] });
const isPairs = <T>(value: unknown, is: (one: unknown) => one is T): value is [string, T][] => Array.isArray(value) && value.every(one => Array.isArray(one) && one.length === 2 && typeof one[0] === 'string' && is(one[1]));
const isText = (value: unknown): value is string => typeof value === 'string';

/** Nothing if it is there but cannot be read. One from before there were marks gets them from what it says. */
function readLists(file: string): Lists | undefined {
  try {
    if (!lstatSync(file).isFile()) return;
    const text = readFileSync(file, 'utf8'), { open, missing, asked, seen = [] } = JSON.parse(text) as Record<string, unknown>;
    if (!isList(open) || !isList(missing) || !isPairs(seen, isList)) return;
    const marks = asked === undefined ? open.map((entry): [string, string] => [entry, digest(path.basename(file), text, entry)]) : asked;
    return isPairs(marks, isText) ? { open, missing, asked: new Map(marks), seen: new Map(seen) } : undefined;
  } catch { return; }
}

/** One mark for what a file that cannot be read is like now, so that he is asked once about it. An empty one always looks the same, so its time counts. Nothing if it cannot be opened, and then it asks at each start. */
function markOf(file: string) { try { const at = lstatSync(file, { bigint: true }); return at.isFile() ? digest(readFileSync(file, 'base64') || String(at.mtimeNs)) : undefined; } catch { return; } }

/** Whether one of them has something to do with the other, in either direction. Nobody can tell for one that cannot be read. */
function overlap(one: string, other: string) { const [a, b] = [entryOf(one), entryOf(other)]; return !a.key || !b.key || covers(a, b.key) || covers(b, a.key); }

/** Not every disk can do this for a folder. Without it only a power cut can still take a new name away. */
function flushNames(file: string) { try { const at = openSync(path.dirname(file), 'r'); try { fsyncSync(at); } finally { closeSync(at); } } catch { /* The file itself is safe. */ } }

/** No file contents at send time. Rename changes ctime, so a just-installed file is identified first by its temporary file's other attributes. */
function stamp(file: string) {
  const at = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return at && { key: [at.dev, at.ino, at.mode, at.size, at.mtimeNs].join(':'), changed: at.ctimeNs };
}
type Stamp = { key: string; changed?: bigint };

/** Remember only what was loaded and our own changes. Never absorb a sync arrival just because a local save happened afterwards. */
function track(folder: string) {
  const known = new Map<string, Stamp>();
  let changed = false;
  const names = () => readdirSync(folder).filter(name => ANY.test(name));
  const record = (file: string) => {
    const now = stamp(file);
    if (now) known.set(file, now); else known.delete(file);
  };
  const same = (file: string) => {
    try {
      const old = known.get(file), now = stamp(file);
      if (old?.key !== now?.key || (old?.changed !== undefined && old.changed !== now?.changed)) { changed = true; return false; }
      if (now && old?.changed === undefined) known.set(file, now);
      return true;
    } catch { return false; }
  };
  // Even with notes off, the first grant must compare against startup, not the first read.
  // A missing folder is empty only for this snapshot. A check still requires a readable folder.
  let unknown = false, listed = false;
  try {
    const files = names();
    listed = true;
    for (const name of files) record(path.join(folder, name));
    unknown = known.size !== files.length;
  } catch (error) { unknown = listed || (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
  const verify = () => {
    const files = names();
    if (files.length !== known.size || !files.every(name => same(path.join(folder, name)))) changed = true;
    return files;
  };
  return {
    // No later read can establish what was present at startup. Do not write either.
    unknown,
    load() {
      if (unknown) throw new Error(NOT_SAVED);
      const files = verify();
      if (changed) throw new Error(NOT_SAVED);
      return files;
    },
    current() {
      if (unknown || changed) return false;
      try { verify(); return !changed; } catch { return false; }
    },
    same, record,
    installed(file: string, version: Stamp) { known.set(file, { key: version.key }); },
    removed(file: string) { known.delete(file); },
  };
}

/** Whole or not at all, and on the disk when it returns. Nothing is awaited: a window that closes, or a crash right after, loses nothing. */
function writeLists(file: string, lists: Lists, tracked: ReturnType<typeof track> | undefined, installed: () => void) {
  const next = `${file}.new`, text = textOf(lists);
  // One that a crash left behind.
  rmSync(next, { force: true });
  try {
    const at = openSync(next, 'wx', 0o600);
    try { writeFileSync(at, text); fsyncSync(at); } finally { closeSync(at); }
    const version = stamp(next);
    if (!version || (tracked && !tracked.same(file))) throw new Error(NOT_SAVED);
    renameSync(next, file);
    installed();
    tracked?.installed(file, version);
  } catch (error) {
    try { rmSync(next, { force: true }); } catch { /* The next save tries again. */ }
    throw error;
  }
  flushNames(file);
  let back = '';
  try { back = readFileSync(file, 'utf8'); } catch { /* Not the same. */ }
  if (back !== text || (tracked && !tracked.same(file))) throw new Error(NOT_SAVED);
}

/** For a save that failed. What is in the file is not the lists of now, and an empty one makes the next start ask about every exclusion. This also works on a full disk. */
function emptyLists(file: string) {
  try {
    // No new file: an ID without one asks about every exclusion too.
    const at = openSync(file, 'r+');
    try { ftruncateSync(at, 0); fsyncSync(at); } finally { closeSync(at); }
  } catch { /* The limit in contract.ts. */ }
}

/**
 * For a save that failed. The old file gets a new name, because it can hold a question about an exclusion that his list has no more. Gives that name.
 * An empty one takes its place, or a computer without a file of its own would take the renamed one for all there is. This works on a full disk too, and without it this ID has no file, which asks about every exclusion as well.
 */
function setAside(file: string, readable: boolean): string | undefined {
  // Not there, emptied by a save before this one, or a link, and what a link leads to is not touched.
  try { const there = lstatSync(file); if (!there.isFile() || !there.size) return; } catch { return; }
  const to = path.join(path.dirname(file), nameOf(randomUUID()));
  try { renameSync(file, to); } catch { if (readable) emptyLists(file); return; }
  try { closeSync(openSync(file, 'wx', 0o600)); } catch { /* Then there is none. */ }
  flushNames(file);
  return to;
}

/**
 * An ID for a computer whose Obsidian storage keeps none. It is the same at every start, so that there is one file and an answer in it counts.
 * The number of the folder is in it, so that two computers with the same name and the same synced vault at the same place still have one each.
 */
function identity(folder: string) {
  try {
    const real = realpathSync.native(folder), ino = statSync(real, { bigint: true }).ino;
    if (ino) return {
      digest: digest(real, String(ino)),
      spare: digest(hostname(), real, String(ino)).replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'),
    };
  } catch { /* No previous ID can be trusted. */ }
  return { digest: '', spare: '' };
}

function stored(storage: Storage) {
  try {
    const raw: unknown = storage.loadLocalStorage(KEY);
    const value = typeof raw === 'string' ? { id: raw } : raw as { id?: unknown; digest?: unknown } | null;
    if (typeof value?.id === 'string' && NAME.test(nameOf(value.id))) return { id: value.id, digest: value.digest };
  } catch { /* It keeps none. */ }
  return;
}

/**
 * The questions about exclusions that are open, and the exclusions he confirmed as missing. Only entries of the exclusion list, never a note's text.
 * They stand in a small file in the plugin's folder. Each computer has its own, because a synced vault must not let one answer for another. At each start it reads those of the others too
 * and asks each of their questions once: an open one always, an answered one for each exclusion of the list here that has to do with it. What he answered or confirmed there does not count here.
 * Obsidian's local storage holds the ID and a digest of this plugin folder in one record. A copied or older ID without a matching digest belongs to another computer.
 * If storage keeps no ID at all, the file has the spare ID from the computer's name and folder.
 * So whatever is not certain can only make him answer again. An ID without its file says that there were lists once, so he is asked about every exclusion, and so he is about a file that cannot be read.
 * Only without an ID and without any file it is the first day: he is asked about each exclusion that names nothing, but a folder that was renamed and
 * replaced by another of the same name is not noticed then.
 */
export function noteLists(storage: Storage, folder: string) {
  /** `aside`: the files that this computer renamed since Obsidian started. */
  const here = identity(folder), previous = stored(storage), aside = new Set<string>(), fileOf = (id: string) => path.join(folder, nameOf(id));
  const rotate = !!previous && (!here.digest || previous.digest !== here.digest);
  let id = rotate ? '' : previous?.id ?? '', unlisted = false, unread = false, begun = false;
  /** `now` is what the file holds. `wanted` could not be written yet. */
  let now: Lists | undefined, wanted: Lists | undefined;
  let preserve = false;
  const counts = new Map<string, number>();
  const tracked = track(folder);

  /** What the files say at the first use, with what is not written here yet in `wanted`. Fails if the folder cannot be read, because a file nobody saw could hold a question. */
  const load = (excluded: string[]) => {
    let files: string[];
    try { files = tracked.load(); unread = false; } catch { unlisted = unread = true; throw new Error('The questions about exclusions could not be read.'); }
    if (!id && !rotate && here.spare && files.includes(nameOf(here.spare))) id = here.spare;
    const own = wanted ?? now ?? (files.includes(nameOf(id)) ? readLists(fileOf(id)) : undefined), all = own ? structuredClone(own) : none(), open = new Set(all.open);
    // Its own marks can come back in a renamed file, or in a copy that a sync program made.
    const known = new Set([...all.asked.values(), ...[...all.seen.values()].flat()]), seen = new Map<string, string[]>();
    // Lists that were there once, and nobody knows what was in them. After a look that failed he is asked about everything too.
    if (unlisted || (!own && (id || rotate))) for (const entry of excluded) open.add(entry);
    if (!own && id) {
      preserve = files.includes(nameOf(id));
      const forms = new Set<string>();
      for (const entry of excluded) {
        const form = formOf(entry);
        if (!forms.has(form)) all.asked.set(entry, randomUUID());
        forms.add(form);
      }
    }
    // Keep the spelling from the open question, plus every different form here that it touches.
    const foreign = new Set<string>();
    const take = (there: string[], here: string[]) => {
      for (const entry of there) {
        const form = formOf(entry);
        if (foreign.has(form)) continue;
        foreign.add(form);
        for (const one of open) if (one !== entry && formOf(one) === form) open.delete(one);
        open.add(entry);
      }
      for (const entry of here) if (![...open].some(one => formOf(one) === formOf(entry))) open.add(entry);
    };
    let whole = true;
    for (const name of files) {
      if (name === nameOf(id)) continue;
      const file = path.join(folder, name), other = readLists(file), marks: string[] = [];
      seen.set(name, marks);
      if (!other) {
        whole = false;
        const mark = markOf(file);
        if (mark) marks.push(mark);
        if (!mark || !known.has(mark)) take([], excluded);
        continue;
      }
      // Without lists of its own nothing tells whose questions these were, so all count.
      if (!own) take(other.open, excluded.filter(entry => other.open.some(asked => overlap(entry, asked))));
      for (const [asked, mark] of other.asked) {
        // As it is written there, also if the list of now spells it otherwise or has it no more. After the answer it is about what the list here has.
        const there = other.open.filter(entry => formOf(entry) === formOf(asked)), here = excluded.filter(entry => overlap(entry, asked));
        if (!known.has(mark)) take(there, here);
        // One that has to do with nothing here is asked once it has.
        if (known.has(mark) || there.length || here.length) marks.push(mark);
      }
    }
    // A file that cannot be read may still have what another one lacks.
    if (!whole) for (const [name, marks] of all.seen) seen.set(name, [...new Set([...marks, ...seen.get(name) ?? []])]);
    const more = open.size !== all.open.length || all.open.some(entry => !open.has(entry)) || (!own && (!!id || rotate));
    now = { ...all, open: [...open], seen };
    // In one write, so that nothing counts as seen before its question is saved.
    if (more) wanted = now;
    begun = true;
  };

  const write = (next: Lists, installed: () => void) => {
    if (!id) {
      const made = randomUUID();
      try { storage.saveLocalStorage(KEY, { id: made, digest: here.digest }); } catch { /* It keeps none. */ }
      const back = stored(storage);
      id = back?.id === made && back.digest === here.digest ? made : here.spare === previous?.id ? '' : here.spare;
      if (!id) throw new Error(NOT_SAVED);
    }
    if (preserve) {
      // It may be the only copy of a question. Don't replace it unless the original bytes have a safe name.
      const name = nameOf(randomUUID()), saved = path.join(folder, name);
      if (!tracked.same(fileOf(id))) throw new Error(NOT_SAVED);
      renameSync(fileOf(id), saved);
      preserve = false;
      tracked.removed(fileOf(id));
      tracked.record(saved);
      flushNames(saved);
      const mark = markOf(saved);
      if (mark) next.seen.set(name, [mark]);
    }
    writeLists(fileOf(id), next, begun ? tracked : undefined, installed);
    if (!begun) tracked.record(fileOf(id));
    now = next;
    wanted = undefined;
    const forms = new Set([...next.asked.keys()].map(formOf));
    for (const file of aside) {
      const there = readLists(file);
      // One that cannot be read could say anything, so it stays.
      if (there && [...there.asked.keys()].every(entry => forms.has(formOf(entry))) && (!begun || tracked.same(file))) try { rmSync(file, { force: true }); aside.delete(file); tracked.removed(file); } catch { /* The next save. */ }
    }
  };
  /** Tries it, and otherwise leaves nothing behind that says too little at the next start. */
  const tryTo = (next: Lists, failed: Lists) => {
    let installed = false;
    try { write(next, () => { installed = true; }); return true; } catch {
      wanted = failed;
      if (id && !preserve) {
        // A failed check after rename must not leave a supposedly unsaved answer on disk.
        if (installed) {
          let restored = false;
          try { writeLists(fileOf(id), failed, begun ? tracked : undefined, () => { restored = true; }); } catch { /* Verification can fail again. */ }
          if (restored) {
            if (!begun) tracked.record(fileOf(id));
            return false;
          }
        }
        const file = fileOf(id), there = readLists(file), { open, missing } = failed;
        // After an answer that failed, the old file still says all of that.
        if (!there || open.some(one => !there.open.includes(one)) || there.missing.some(one => !missing.includes(one)) || [...failed.asked].some(([entry, mark]) => there.asked.get(entry) !== mark)) {
          if (begun && !tracked.same(file)) return false;
          const to = setAside(file, !!there);
          if (to) aside.add(to);
          try { tracked.record(file); if (to) tracked.record(to); } catch { /* Uncertain: the final check stops use. */ }
        }
      }
      return false;
    }
  };
  const save = ({ open, missing, revisions }: Saved) => {
    if (tracked.unknown) throw new Error(NOT_SAVED);
    const before = wanted ?? now ?? none(), news = open.filter(entry => !before.open.includes(entry) || (revisions?.get(entry) ?? 0) !== (counts.get(entry) ?? 0)), forms = new Set(news.map(formOf));
    // After failure the mark is in wanted. A retry with the same count must not make another one.
    if (revisions) for (const [entry, count] of revisions) counts.set(entry, count);
    const asked = new Map([...before.asked].filter(([entry]) => !forms.has(formOf(entry))));
    for (const entry of news) if (forms.delete(formOf(entry))) asked.set(entry, randomUUID());
    // If it was his answer that failed, it does not count. So every question of before stays, and a new one is added, with the mark that it has now.
    const failed = { ...before, asked, open: [...new Set([...before.open, ...open])], missing: missing.filter(one => before.missing.includes(one)) };
    if (!tryTo({ ...before, asked, open: [...open], missing: [...missing] }, failed)) throw new Error(NOT_SAVED); // The real error could hold a path.
  };
  return {
    /** `excluded`: his exclusions as they are now, because sometimes he has to be asked about each of them. Fails if the folder cannot be read, and then nothing may be used. */
    read(excluded: string[]): Saved {
      if (!begun) load(excluded);
      // Until that is saved the questions stay open, and each look tries again.
      if (wanted) tryTo(wanted, wanted);
      const { open, missing } = wanted ?? now ?? none();
      return structuredClone({ open, missing });
    },
    /** Fails if it is not there afterwards. */
    save,
    /** False after another writer changes any question file. Restart to read the new state. */
    current: tracked.current,
    /** Whether the last look could not read the folder. Then no notes are used, and he has no question to answer, so the screen has to say why. */
    unread: () => unread,
  };
}
