import { fold } from '../agent-files/guard';

/** Windows takes "Private " and "Private." for "Private", so such ends never count. */
const bare = (part: string) => part.replace(/[\s.]+$/, '').trimStart();
/** The parts of a path as they are compared. Folded first, because that can make a slash or a dot out of another character. */
const partsOf = (path: string) => fold(path).replace(/\\/g, '/').split('/').map(part => part.trim()).filter(Boolean);
export const keyOf = (path: string) => partsOf(path).map(bare).filter(Boolean).join('/');
const inside = (path: string, folder: string) => path.startsWith(`${folder}/`);

/** How an exclusion is read, for closing it and for looking whether it is there. "./X" means X. "X/" and "X/*" mean only the folder. */
export interface Entry { raw: string; key: string; folder: boolean }
/** Without a key if it cannot be read. A part that is gone or leads elsewhere would protect nothing. */
export function entryOf(raw: string): Entry {
  const parts = partsOf(raw.replace(/^\s*(?:\.[\\/]+\s*)+/, ''));
  while (/^\*{1,2}$/.test(parts.at(-1) ?? '')) parts.pop();
  return { raw, key: parts.every(bare) ? parts.map(bare).join('/') : '', folder: /[\\/][\s*\\/]*$/.test(fold(raw)) };
}
const names = ({ key, folder }: Entry, path: string) => !!key && (path === key || (!folder && path === `${key}.md`));
export const covers = (entry: Entry, path: string) => names(entry, path) || (!!entry.key && inside(path, entry.key));

const up = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
/** More notes than this in one folder are shown as that folder. */
const MANY = 10;

/** Where things went. One that only went along with a folder is not kept beside it. Thousands can come at once, so none is compared with all others. */
class Moves {
  private all = new Map<string, [from: string, to: string]>();
  /** Goes up with each change. */
  times = 0;
  /** Whether it is known, by itself or by a folder that it went along with. */
  private has(from: string, to: string) {
    while (from && to) {
      if (this.all.has(`${from}\0${to}`)) return true;
      if (from.slice(from.lastIndexOf('/') + 1) !== to.slice(to.lastIndexOf('/') + 1)) return false;
      from = up(from); to = up(to);
    }
    return false;
  }
  add(from: string, to: string) { if (keyOf(from) !== keyOf(to) && !this.has(from, to)) { this.times++; this.all.set(`${from}\0${to}`, [from, to]); } }
  /** The same things have another place now, or something leaves the place where they are. */
  renamed(from: string, to: string) {
    const found: [string, string, string][] = [];
    for (const [key, [old, at]] of this.all) {
      if (at === from || inside(at, from)) found.push([key, old, to + at.slice(from.length)]);
      else if (from.startsWith(at) && inside(from, at) && !inside(to, at)) found.push(['', old + from.slice(at.length), to]);
    }
    this.times += found.length;
    for (const [key] of found) this.all.delete(key);
    for (const [, old, at] of found) this.add(old, at);
  }
  /** The new paths, in order and in short. The folder he moved many notes to stands for all of them. The top of the vault is no folder, so there each note stands for itself. */
  places() {
    const out = new Set<string>(), notes = new Map<string, string[]>();
    for (const [from, to] of this.all.values()) {
      if (from.slice(from.lastIndexOf('/') + 1) === to.slice(to.lastIndexOf('/') + 1) && this.has(up(from), up(to))) continue;
      const folder = /\.md$/i.test(to) ? up(to) : '', list = notes.get(folder);
      if (!folder) out.add(to); else if (list) list.push(to); else notes.set(folder, [to]);
    }
    for (const [folder, list] of notes) for (const to of list.length > MANY ? [folder] : list) out.add(to);
    return [...out].sort();
  }
  print() { return [...this.all.keys()].sort(); }
}

/** What an exclusion named when it was last looked at, and the keys of the notes in it. */
export interface Named { folders: string[]; notes: string[]; under: Set<string>; /** The paths of all that is in it. */ inside: string[] }
interface Known extends Named {
  /** Where the things went that it stood for, while he has not answered. */
  open?: Moves;
}

/** What has to survive a restart: the questions that are open, and the exclusions he confirmed while they named nothing. */
export interface Saved { open: string[]; missing: string[] }

/** Only paths, only in memory, and gone when the finder closes. It outlives a change of the settings, so that such a change answers no question. */
export class Memory {
  private id = crypto.randomUUID();
  private entries = new Map<string, Entry>();
  private known = new Map<string, Known>();
  /** He confirmed that these name nothing. It ends as soon as they name something. */
  readonly missing = new Set<string>();
  /** Nothing was taken from the saved lists yet. */
  fresh = true;

  /** The exclusions as they are now. The saved lists count only the first time, and an open question more than a confirmation. */
  use(entries: Entry[], saved: Saved) {
    this.entries = new Map(entries.map(entry => [entry.raw, entry]));
    if (this.fresh) { for (const raw of saved.missing) this.missing.add(raw); for (const raw of saved.open) this.ask(raw, { folders: [], notes: [], under: new Set(), inside: [] }); }
    this.fresh = false;
    for (const list of [this.known, this.missing]) for (const raw of list.keys()) if (!this.entries.has(raw)) list.delete(raw);
  }

  lists(): Saved { return { open: [...this.entries.keys()].filter(raw => this.known.get(raw)?.open), missing: [...this.missing] }; }

  closes(path: string) { const key = keyOf(path); return [...this.entries.values()].some(entry => covers(entry, key)); }
  ask(raw: string, now: Named) { this.missing.delete(raw); this.known.set(raw, { ...now, open: new Moves() }); }
  /** He says that it is right as it is now. */
  answer(raw: string, now: Named) { this.keep(raw, now); if (!now.folders.length && !now.notes.length) this.missing.add(raw); }

  /** Whether he has to answer, because something that it stood for is no longer there. Only his answer ends that: the same names are no proof that it is the same thing. */
  waits(raw: string, now: Named) {
    const one = this.known.get(raw);
    if (one && !one.open && (now.folders.length < one.folders.length || now.notes.length < one.notes.length || [...one.under].some(key => !now.under.has(key)))) this.gone(raw);
    return !!one?.open;
  }

  gone(raw: string) { const one = this.known.get(raw); this.missing.delete(raw); if (one) one.open ??= new Moves(); }

  /** It is as he wants it. */
  keep(raw: string, now: Named) { this.known.set(raw, now); }

  /** Where the things went. */
  moved(raw: string) { return this.known.get(raw)?.open?.places() ?? []; }
  /** So that a question that changed while it was open, or one from before a restart, is not the same again. Once answered, it counts from the start. */
  count(raw: string) { return [this.id, this.known.get(raw)?.open?.times ?? 0]; }
  /** Changes with everything that he should have seen before he answers. */
  print(raw: string, now: Named) { return [now.folders, now.notes, [...now.under]].map(list => [...list].sort()).concat([this.known.get(raw)?.open?.print() ?? []]); }

  /** A folder or a note has a new path. Returns whether a question is open that was not. `there` gives all paths of now. */
  renamed(from: string, to: string, closed: (path: string) => boolean, there: () => string[]) {
    const old = keyOf(from), now = keyOf(to), after = (path: string) => path === from ? to : inside(path, from) ? to + path.slice(from.length) : path;
    for (const one of this.known.values()) one.open?.renamed(from, to);
    let opened = false;
    const lost = (entry: Entry, moves: [from: string, to: string][]) => {
      const one = this.known.get(entry.raw) ?? { folders: [], notes: [], under: new Set<string>(), inside: [] }, list = one.open ?? new Moves();
      if (!one.open) opened = true;
      this.missing.delete(entry.raw);
      for (const [from, to] of moves) list.add(from, to);
      this.known.set(entry.raw, { ...one, open: list });
    };
    for (const entry of this.entries.values()) {
      if (!entry.key) continue;
      if (names(entry, old)) { if (!covers(entry, now)) lost(entry, [[from, to]]); }
      else if (inside(entry.key, old)) {
        if (old === now) continue;
        const one = this.known.get(entry.raw), paths = [...one?.folders ?? [], ...one?.notes ?? []], exact = paths.filter(path => inside(path, from));
        if (exact.length) lost(entry, exact.map(path => [path, after(path)]));
        // It may have been made and moved since it was last looked at.
        else if (!one || paths.some(path => inside(keyOf(path), old)) || this.exists(there, now + entry.key.slice(old.length), entry)) lost(entry, [[from, to]]);
      } else if (inside(old, entry.key)) {
        if (!closed(to)) { lost(entry, [[from, to]]); continue; }
        // It is still excluded, here or by another exclusion. A folder's notes have events of their own.
        const under = this.known.get(entry.raw)?.under;
        if (under?.delete(old) && inside(now, entry.key)) under.add(now);
      }
    }
    return opened;
  }

  private exists(there: () => string[], key: string, entry: Entry) { try { return there().some(path => names({ ...entry, key }, keyOf(path))); } catch { return true; } }
}
