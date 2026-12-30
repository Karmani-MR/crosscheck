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
/** Two exclusions with the same one cover the same, however they are written. */
export const formOf = (raw: string) => { const { key, folder } = entryOf(raw); return JSON.stringify(key ? [key, folder] : [raw]); };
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

/** The paths of what an exclusion named when it was last looked at, and of all that is in it. Always exact, because two notes can have one key. */
export interface Named { folders: string[]; notes: string[]; inside: string[] }
export const nothing = (): Named => ({ folders: [], notes: [], inside: [] });
/** Whether only the note "X.md" is there for "X". */
export const onlyNote = ({ key }: Entry, { folders, notes }: Named) => !folders.length && !!notes.length && !notes.some(path => keyOf(path) === key);
/** Stands in the list `missing` for "X" when he confirmed that only the note "X.md" is there for it. No exclusion has a line break in it. */
const noted = (raw: string) => `${raw}\n`;
interface Known extends Named {
  /** Where the things went that it stood for, while he has not answered. */
  open?: Moves;
  /** The paths of all that it ever covered since his last answer, wherever Obsidian said that they went. With one, the path that it may still have in the list for a moment, or nothing. */
  things: Map<string, string>;
  /** Those of them that the disk no longer has. It is only a moment ahead if Obsidian then says where they went. */
  away: Set<string>;
  /** Some of it is gone, and nobody said where. Only his answer ends that: something else can have its old name. */
  unknown?: boolean;
}
const known = (now: Named): Known => ({ ...now, things: new Map([...now.folders, ...now.notes, ...now.inside].map(path => [path, ''])), away: new Set() });

/** What has to survive a restart: the questions that are open, and the exclusions he confirmed while they named nothing. */
export interface Saved {
  open: string[];
  missing: string[];
  /** Local changes while a question is open. Passed straight to save, never copied into settings or onto disk. */
  readonly revisions?: ReadonlyMap<string, number>;
}

/** Only paths, only in memory, and gone when the finder closes. It outlives a change of the settings, so that such a change answers no question. */
export class Memory {
  private id = crypto.randomUUID();
  /** Those in the settings, and those that are no longer there and still have an open question, in their old form. */
  private entries = new Map<string, Entry>();
  /** Only those in the settings. */
  private set: Entry[] = [];
  private known = new Map<string, Known>();
  /** He confirmed that these name nothing. It ends as soon as they name something. */
  readonly missing = new Set<string>();
  /** Nothing was taken from the saved lists yet. */
  fresh = true;

  /**
   * The exclusions in the settings. The saved lists count only the first time, and an open question more than a confirmation.
   * Returns those that count: an exclusion with an open question stays as it was until he answers, also if the settings no longer have it, or have it in another form.
   */
  use(entries: Entry[], saved: Saved): Entry[] {
    this.set = entries;
    this.entries = new Map(entries.map(entry => [entry.raw, entry]));
    const open = this.fresh ? saved.open : [...this.known].filter(([, one]) => one.open).map(([raw]) => raw);
    const held = open.map(entryOf).filter(entry => !this.entries.has(entry.raw)), forms = new Set(held.map(entry => formOf(entry.raw)));
    // One question is enough for what is only written in another way, but one that has its own keeps it.
    for (const { raw } of entries) if (!open.includes(raw) && forms.has(formOf(raw))) this.entries.delete(raw);
    for (const entry of held) this.entries.set(entry.raw, entry);
    // A confirmation counts for the same form only, however it is written.
    const answers = [...this.fresh ? saved.missing : this.missing];
    this.missing.clear();
    for (const one of answers) { const raw = one.replace(/\n$/, ''), form = formOf(raw); for (const entry of this.entries.values()) if (formOf(entry.raw) === form) this.missing.add(entry.raw + one.slice(raw.length)); }
    if (this.fresh) for (const raw of open) if (this.entries.has(raw)) this.ask(raw, nothing());
    this.fresh = false;
    for (const raw of this.known.keys()) if (!this.entries.has(raw)) this.known.delete(raw);
    return [...this.entries.values()];
  }

  /** Whether the settings have it, exactly as it is written. */
  has(raw: string) { return this.set.some(entry => entry.raw === raw); }
  /** Whether the settings have it, however it is written. */
  stands(raw: string) { const form = formOf(raw); return this.set.some(entry => formOf(entry.raw) === form); }
  /** Whether the settings cover all of these paths. An empty list never counts, because it says nothing. */
  covered(paths: string[]) { return !!paths.length && paths.every(path => { const key = keyOf(path); return this.set.some(entry => covers(entry, key)); }); }
  /** Whether the settings cover all that it had, wherever that is by now. */
  corrected(raw: string) { const one = this.known.get(raw); return !!one?.open && !this.unknown(raw) && this.covered([...one.things.keys()]); }
  /** It could not be told whether something is gone, so what leaves the settings now has a question first. */
  leave(raws: string[]) { for (const raw of this.known.keys()) if (!raws.includes(raw)) this.gone(raw); }

  lists(): Saved { return { open: [...this.entries.keys()].filter(raw => this.known.get(raw)?.open), missing: [...this.missing] }; }

  closes(path: string) { const key = keyOf(path); return [...this.entries.values()].some(entry => covers(entry, key)); }
  /** Nobody knows what it stood for before, so some of it can be anywhere. */
  ask(raw: string, now: Named) { this.forgive(raw); this.known.set(raw, { ...known(now), open: new Moves(), unknown: true }); }
  /** He says that it is right as it is now. */
  answer(raw: string, now: Named) { this.keep(raw, now); for (const one of this.without(raw, now)) this.missing.add(one); }
  /** What the list `missing` needs after that answer, so that he is not asked again at the next start. Nothing for one that the settings have no more. */
  without(raw: string, now: Named) { return !this.stands(raw) ? [] : !now.folders.length && !now.notes.length ? [raw] : onlyNote(this.entries.get(raw) ?? entryOf(raw), now) ? [noted(raw)] : []; }
  /** Whether he confirmed that it is like this. It counts no longer once it is not. */
  confirmed(raw: string, now: Named) { const [still] = this.without(raw, now); for (const one of [raw, noted(raw)]) if (one !== still) this.missing.delete(one); return still !== undefined && this.missing.has(still); }
  private forgive(raw: string) { this.missing.delete(raw); this.missing.delete(noted(raw)); }

  /** Whether he has to answer, because something that it stood for is no longer there. Only his answer ends that: the same names are no proof that it is the same thing. */
  waits(raw: string, now: Named, listed: (path: string) => boolean) {
    const one = this.known.get(raw);
    if (!one) return false;
    if (!one.open && [...one.things].some(([path, before]) => !listed(path) && !(before && listed(before)))) this.gone(raw);
    if (!one.open) return false;
    for (const [path, before] of one.things) {
      if (listed(path)) { if (before) one.things.set(path, ''); continue; }
      if (before && listed(before)) continue;
      one.things.delete(path);
      one.away.delete(path);
      one.unknown = true;
      one.open.times++;
    }
    // What came into it while he is asked can be lost as well.
    for (const path of [...now.folders, ...now.notes, ...now.inside]) if (!one.things.has(path)) one.things.set(path, '');
    return true;
  }

  /** `away` are the paths that the disk no longer has. */
  gone(raw: string, away: string[] = []) {
    const one = this.known.get(raw);
    this.forgive(raw);
    if (!one) return;
    one.open ??= new Moves();
    for (const path of away) if (!one.away.has(path)) { one.away.add(path); one.open.times++; }
  }

  /** Whether some of what it covered is gone, and nobody said where. */
  unknown(raw: string) { const one = this.known.get(raw); return !!one?.open && (!!one.unknown || !!one.away.size); }

  /** For the questions where all of it was followed: where it is by now. */
  followed() { return [...this.known].filter(([raw, one]) => one.open && !this.unknown(raw)).map(([raw, one]) => [raw, [...one.things.keys()]] as const); }

  /** It is as he wants it. */
  keep(raw: string, now: Named) { this.known.set(raw, known(now)); }

  /** Where the things went. */
  moved(raw: string) { return this.known.get(raw)?.open?.places() ?? []; }
  /** So that a question that changed while it was open, or one from before a restart, is not the same again. Once answered, it counts from the start. */
  count(raw: string) { return [this.id, this.known.get(raw)?.open?.times ?? 0] as const; }
  /** Changes with everything that he should have seen before he answers. */
  print(raw: string, now: Named) { const one = this.known.get(raw); return [now.folders, now.notes, now.inside, [...one?.away ?? []]].map(list => [...list].sort()).concat([one?.open?.print() ?? []]); }

  /** A folder or a note has a new path. Returns whether a question is open that was not. `there` gives all paths of now. */
  renamed(from: string, to: string, closed: (path: string) => boolean, there: () => string[]) {
    const old = keyOf(from), now = keyOf(to), after = (path: string) => path === from ? to : inside(path, from) ? to + path.slice(from.length) : path;
    // Each note and folder has an event of its own, but that of its folder can come first, before or after the list has its new path.
    const folder = !/\.md$/i.test(from);
    for (const one of this.known.values()) {
      one.open?.renamed(from, to);
      if (folder) for (const [path, before] of [...one.things]) if (inside(path, from)) { one.things.delete(path); one.things.set(after(path), before || path); }
      if (one.things.delete(from) || one.things.get(to) === from) one.things.set(to, '');
      one.away.delete(from);
    }
    let opened = false;
    const lost = (entry: Entry, moves: [from: string, to: string][]) => {
      const one = this.known.get(entry.raw) ?? { ...known(nothing()), unknown: true }, list = one.open ?? new Moves();
      if (!one.open) opened = true;
      this.forgive(entry.raw);
      for (const [from, to] of moves) { list.add(from, to); one.things.set(to, one.things.get(to) ?? ''); }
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
        // Otherwise it is still excluded, here or by another exclusion.
        if (!closed(to)) lost(entry, [[from, to]]);
      }
    }
    return opened;
  }

  private exists(there: () => string[], key: string, entry: Entry) { try { return there().some(path => names({ ...entry, key }, keyOf(path))); } catch { return true; } }
}
