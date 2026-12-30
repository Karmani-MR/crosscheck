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

/** What an exclusion named when it was last looked at, and the keys of the notes in it. */
export interface Named { folders: string[]; notes: string[]; under: Set<string> }
interface Known extends Named {
  /** Where the things went that it stood for, while he has not answered. */
  open?: { from: string; to: string }[];
}

/** What has to survive a restart: the questions that are open, and the exclusions he confirmed while they named nothing. */
export interface Saved { open: string[]; missing: string[] }

/** Only paths, only in memory, and gone when the finder closes. It outlives a change of the settings, so that such a change answers no question. */
export class Memory {
  private entries = new Map<string, Entry>();
  private known = new Map<string, Known>();
  /** He confirmed that these name nothing. It ends as soon as they name something. */
  readonly missing = new Set<string>();
  /** Nothing was taken from the saved lists yet. */
  fresh = true;

  /** The exclusions as they are now. The saved lists count only the first time, and an open question more than a confirmation. */
  use(entries: Entry[], saved: Saved) {
    this.entries = new Map(entries.map(entry => [entry.raw, entry]));
    if (this.fresh) { for (const raw of saved.missing) this.missing.add(raw); for (const raw of saved.open) this.ask(raw, { folders: [], notes: [], under: new Set() }); }
    this.fresh = false;
    for (const list of [this.known, this.missing]) for (const raw of list.keys()) if (!this.entries.has(raw)) list.delete(raw);
  }

  lists(): Saved { return { open: [...this.entries.keys()].filter(raw => this.known.get(raw)?.open), missing: [...this.missing] }; }

  closes(path: string) { const key = keyOf(path); return [...this.entries.values()].some(entry => covers(entry, key)); }
  ask(raw: string, now: Named) { this.missing.delete(raw); this.known.set(raw, { ...now, open: [] }); }
  /** He says that it is right as it is now. */
  answer(raw: string, now: Named) { this.keep(raw, now); if (!now.folders.length && !now.notes.length) this.missing.add(raw); }

  /** Whether he has to answer, because something that it stood for is no longer there. Only his answer ends that: the same names are no proof that it is the same thing. */
  waits(raw: string, now: Named) {
    const one = this.known.get(raw);
    if (one && !one.open && (now.folders.length < one.folders.length || now.notes.length < one.notes.length || [...one.under].some(key => !now.under.has(key)))) this.gone(raw);
    return !!one?.open;
  }

  gone(raw: string) { const one = this.known.get(raw); this.missing.delete(raw); if (one) one.open ??= []; }

  /** It is as he wants it. */
  keep(raw: string, now: Named) { this.known.set(raw, now); }

  /** What to exclude instead: where the things went, without what only went along with a folder. If they only left it, it is still needed itself. */
  moved({ raw, key }: Entry) {
    const all = this.known.get(raw)?.open ?? [], left = all.length > 0 && all.every(one => inside(keyOf(one.from), key));
    return [...left ? [raw] : [], ...new Set(all.filter(one => !all.some(up => inside(one.from, up.from) && one.to === up.to + one.from.slice(up.from.length))).map(one => one.to))].sort();
  }

  /** A folder or a note has a new path. Returns whether a question is open that was not. `there` gives all paths of now. */
  renamed(from: string, to: string, closed: (path: string) => boolean, there: () => string[]) {
    const old = keyOf(from), now = keyOf(to), after = (path: string) => path === from ? to : inside(path, from) ? to + path.slice(from.length) : path;
    for (const one of this.known.values()) if (one.open) one.open = one.open.flatMap(move => {
      const at = after(move.to), out = [{ from: move.from, to: at }];
      // Something leaves the place that a question already points to.
      if (inside(from, move.to) && !inside(to, move.to)) out.push({ from: move.from + from.slice(move.to.length), to });
      return out.filter(each => keyOf(each.to) !== keyOf(each.from));
    });
    let opened = false;
    const lost = (entry: Entry, moves: { from: string; to: string }[]) => {
      const one = this.known.get(entry.raw) ?? { folders: [], notes: [], under: new Set<string>() }, list = one.open ?? [];
      if (!one.open) opened = true;
      this.missing.delete(entry.raw);
      for (const move of moves) if (!list.some(up => move.from === up.from ? move.to === up.to : inside(move.from, up.from) && move.to === up.to + move.from.slice(up.from.length))) list.push(move);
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
      } else if (inside(old, entry.key)) {
        if (!closed(to)) { lost(entry, [{ from, to }]); continue; }
        // It is still excluded, here or by another exclusion. A folder's notes have events of their own.
        const under = this.known.get(entry.raw)?.under;
        if (under?.delete(old) && inside(now, entry.key)) under.add(now);
      }
    }
    return opened;
  }

  private exists(there: () => string[], key: string, entry: Entry) { try { return there().some(path => names({ ...entry, key }, keyOf(path))); } catch { return true; } }
}
