import { fold } from '../agent-files/guard';

/** Windows takes "Private " and "Private." for "Private", so such ends never count. */
const bare = (part: string) => part.replace(/[\s.]+$/, '').trimStart();
/** The parts of a path as they are compared. Folded first, because that can make a slash or a dot out of another character. */
const partsOf = (path: string) => fold(path).replace(/\\/g, '/').split('/').map(part => part.trim()).filter(Boolean);
export const keyOf = (path: string) => partsOf(path).map(bare).filter(Boolean).join('/');
const inside = (path: string, folder: string) => path.startsWith(`${folder}/`);
const isNote = (path: string) => /\.md$/i.test(path);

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

/** What an exclusion named when it was last looked at, and the keys of the notes in it. */
export interface Named { folders: string[]; notes: string[]; under: Set<string> }
interface Known extends Named {
  /** Where the things went that it stood for, while he has not answered. */
  open?: { from: string; to: string }[];
  /** Whether it ever named something. If not, nobody can tell whether the same thing is back. */
  seen: boolean;
}

/** Only paths, only in memory, and gone when the finder closes. It outlives a change of the settings, so that such a change answers no question. */
export class Memory {
  private entries = new Map<string, Entry>();
  private known = new Map<string, Known>();
  private said = new Set<string>();
  private folders: ReadonlySet<string> = new Set();
  /** Notes that just left an excluded folder, by where they are now. They are refused until it is clear that he moved them by hand. */
  readonly held = new Map<string, string>();

  /** The choices as they are now. A confirmation that is new answers an open question, one from before does not. */
  use(entries: Entry[], missing: Set<string>, open: string[]) {
    this.entries = new Map(entries.map(entry => [entry.raw, entry]));
    const waiting = new Set(open.map(fold));
    for (const [raw, one] of this.known) if (!this.entries.has(raw) || (one.open && missing.has(fold(raw)) && !this.said.has(fold(raw)))) this.known.delete(raw);
    for (const raw of this.entries.keys()) if (!this.known.has(raw) && waiting.has(fold(raw)) && !missing.has(fold(raw))) this.ask(raw, { folders: [], notes: [], under: new Set() });
    this.said = missing;
  }

  closes(path: string) { const key = keyOf(path); return [...this.entries.values()].some(entry => covers(entry, key)); }
  get(raw: string) { return this.known.get(raw); }
  ask(raw: string, now: Named) { this.known.set(raw, { ...now, open: [], seen: false }); }

  /** Whether he has to answer because of what happened since it was last looked at. */
  waits(raw: string, now: Named) {
    const one = this.known.get(raw);
    if (!one) return false;
    const fewer = now.folders.length < one.folders.length || now.notes.length < one.notes.length;
    if (!one.open) { if (fewer) one.open = []; return fewer; }
    // The same notes are back where they were. Something else with the old name is no answer.
    if (one.open.length || !one.seen || fewer || [...one.under].some(key => !now.under.has(key))) return true;
    delete one.open;
    return false;
  }

  /** It is as he wants it. While notes are held, what it was before they left still counts. */
  keep(raw: string, now: Named) { if (!this.held.size || !this.known.has(raw)) this.known.set(raw, { ...now, seen: true }); }
  look(folders: ReadonlySet<string>) { this.folders = folders; }

  /** Where the things went, without what only went along with a folder. */
  moved(raw: string) {
    const all = this.known.get(raw)?.open ?? [];
    return [...new Set(all.filter(one => !all.some(up => inside(one.from, up.from) && one.to === up.to + one.from.slice(up.from.length))).map(one => one.to))].sort();
  }

  /** A folder or a note has a new path. Returns whether a question is open that was not. `there` gives all paths of now. */
  renamed(from: string, to: string, closed: (path: string) => boolean, there: () => string[]) {
    const old = keyOf(from), now = keyOf(to), after = (path: string) => path === from ? to : inside(path, from) ? to + path.slice(from.length) : path;
    // A folder can have many notes, and each sends its own event.
    for (const [path, first] of !isNote(from) || this.folders.has(from) ? [...this.held] : this.held.has(from) ? [[from, this.held.get(from)!] as const] : []) if (after(path) !== path) { this.held.delete(path); if (!closed(after(path))) this.held.set(after(path), first); }
    for (const one of this.known.values()) if (one.open) one.open = one.open.flatMap(move => { const at = after(move.to); return at === move.to ? [move] : keyOf(at) === keyOf(move.from) ? [] : [{ ...move, to: at }]; });
    let opened = false;
    const lost = (entry: Entry, moves: { from: string; to: string }[]) => {
      const one = this.known.get(entry.raw) ?? { folders: [], notes: [], under: new Set<string>(), seen: false }, list = one.open ?? [];
      if (!one.open) opened = true;
      for (const move of moves) if (!list.some(other => other.from === move.from && other.to === move.to)) list.push(move);
      this.known.set(entry.raw, { ...one, open: list });
    };
    for (const entry of this.entries.values()) {
      if (!entry.key) continue;
      if (names(entry, old)) { if (!covers(entry, now)) lost(entry, [{ from, to }]); }
      else if (inside(entry.key, old)) {
        if (old === now) continue;
        const one = this.known.get(entry.raw), paths = [...one?.folders ?? [], ...one?.notes ?? []], exact = paths.filter(path => inside(path, from));
        if (exact.length) lost(entry, exact.map(path => ({ from: path, to: after(path) })));
        // It may have been made and moved since it was last looked at.
        else if (!one || paths.some(path => inside(keyOf(path), old)) || this.exists(there, now + entry.key.slice(old.length), entry)) lost(entry, [{ from, to }]);
      } else if (inside(old, entry.key) && !closed(to)) {
        if (isNote(from) && !this.folders.has(from)) this.held.set(to, from); else lost(entry, [{ from, to }]);
      }
    }
    return opened;
  }

  private exists(there: () => string[], key: string, entry: Entry) { try { return there().some(path => names({ ...entry, key }, keyOf(path))); } catch { return true; } }

  /**
   * The turn is over in which these notes left. An event for a folder above them has opened a question by now.
   * Without one he moved them by hand, if their folder is still there as it was. If that cannot be told, he is asked.
   */
  settle(lists: () => { folders: Iterable<string>; notes: Iterable<string> }): { opened: boolean; free: string[] } {
    const left = [...this.held].map(([to, from]) => ({ from, to, key: keyOf(from) }));
    let opened = false, folders: Set<string> | undefined, notes: string[] = [];
    try { const now = lists(); folders = new Set([...now.folders].map(keyOf)); notes = [...now.notes].map(keyOf); } catch { /* Then nobody can tell. */ }
    for (const entry of this.entries.values()) {
      const one = this.known.get(entry.raw), asked = new Map<string, boolean>();
      if (!entry.key || one?.open) continue;
      const doubt = (folder: string) => {
        if (!folders?.has(folder)) return true;
        const here = notes.filter(key => inside(key, folder));
        return here.some(key => !one?.under.has(key)) || (!here.length && left.filter(({ key }) => inside(key, folder)).length > 1);
      };
      const moves = left.filter(({ key }) => {
        for (let up = key.slice(0, key.lastIndexOf('/')); up === entry.key || inside(up, entry.key); up = up.slice(0, up.lastIndexOf('/'))) {
          if (!asked.has(up)) asked.set(up, doubt(up));
          if (asked.get(up)) return true;
        }
        return false;
      }).map(({ from, to }) => ({ from, to }));
      if (moves.length) { opened = true; this.known.set(entry.raw, { ...one ?? { folders: [], notes: [], under: new Set<string>(), seen: false }, open: moves }); }
    }
    this.held.clear();
    return { opened, free: left.map(({ to }) => to) };
  }
}
