import { digest } from '../agent-files/guard';
import type { Checked, Connector, Kept, Packed, Refusal, Verdict, Who } from './contract';
import { Gate, judge, opening, type Bounds } from './gate';
import { LIMITS, asBlock, originOf, type Ask, type Finder, type Findings, type Found, type Shelf } from './index';
import { hideKeys, warnings } from './private';
import type { Paths, Raw } from './raw';
import { isLockedOff, type AiInfo } from './locked';
import { wholeLines } from './whole-lines';
import { NO_LIST, WITH_NOTES, WITHOUT_NOTES, WITHOUT_NOTES_LOCKED } from './sentences';

/** What the user allowed on this computer. Asked again each time, so that a permission that is taken away counts at once. */
export interface Rules {
  /** Undefined until he has chosen. Throws if it cannot be told what is excluded, and then nothing may be used. */
  bounds(): Bounds | undefined;
  /** Where the text of this AI goes, and whether it is a program he added. Undefined if there is no such AI, and then it gets nothing. */
  about(ai: string): Pick<AiInfo, 'address' | 'program'> | undefined;
  /** Whether he allowed this AI to get notes. It cannot open one that is locked off. */
  allowed(ai: string): boolean;
  /** Notes he marked as always relevant, with the print of the text he saw. */
  always(): { path: string; print: string }[];
  /** New with every change of what is allowed, so that one that was taken back in between is noticed too. */
  version(): number;
}

/** Control characters, backslashes, and empty, `.` or `..` parts. */
const ODD = /[\\\p{Cc}]|(^|\/)\.{0,2}(\/|$)/u;
const nameOf = (path: string) => path.split('/').at(-1)!.replace(/\.md$/i, '');

/** The only way for a chat, an agent or a call to get text of notes for an AI. A thin layer around the finder, which alone reads. */
export class NotesConnector implements Connector {
  private gate?: Gate;
  private bounds?: Bounds;
  private used?: string;
  private followed?: string;
  private sure = true;
  /** One more with every change of what is allowed. Everything opened or shown before it no longer counts. */
  private age = 0;
  private ais = new Map<string, string>();
  /** Notes he opened for an AI since Obsidian started, by path and print. A note with personal details needs that, and to be in the list of the AI that gets it. */
  private opened = new Set<string>();
  /** What mayUse was asked about, by path and print: the print of the text with its keys, and what the finder had last read then. */
  private checked = new Map<string, { raw: string; read: string | undefined }>();
  /** What the list showed as included, by AI, path, print and text, and what he opened. Each with the print of the text with its keys. */
  private shown = new Map<string, string | undefined>();

  constructor(private finder: Finder, private shelf: Pick<Shelf, 'notes' | 'folders'> & Paths & Raw, private rules: Rules, private parseYaml?: (text: string) => unknown) {}

  /** Has the finder follow what is allowed now. Call it after a change, so that it forgets at once what may no longer be used. */
  refresh() {
    this.look();
    if (this.followed === this.used) return;
    this.followed = this.used;
    this.finder.use(this.bounds);
  }

  /** What is allowed now. It leaves the finder alone, because an answer from mayRead or mayUse may start no reading. */
  private look() {
    let bounds: Bounds | undefined, now = '';
    try { bounds = structuredClone(this.rules.bounds()); now = JSON.stringify([bounds ?? null, this.rules.version()]); } catch { /* '' says that it cannot be told */ }
    if (now === this.used) return;
    // What was allowed before ends here, even if the new choices turn out to make no sense.
    this.bounds = this.gate = undefined;
    this.sure = false;
    this.used = now;
    this.forget();
    if (!now) return;
    if (bounds) {
      const { folders, excluded, fixed, missing } = bounds;
      if (![folders, excluded, fixed, missing].every(list => Array.isArray(list) && list.every(it => typeof it === 'string'))) return;
      // Only a real yes opens anything.
      const clean = { ...bounds, whole: bounds.whole === true, chats: bounds.chats === true };
      try { this.gate = new Gate(clean); } catch { return; }
      this.bounds = clean;
    }
    this.sure = true;
  }

  private forget() {
    this.age++;
    this.opened.clear();
    this.shown.clear();
    this.checked.clear();
  }

  /** Whether this AI may get notes. Notices when the answer, or what is known about the AI, is not the last one. */
  private may(who: Who) {
    let about: ReturnType<Rules['about']>, allowed = false;
    try { about = this.rules.about(who.ai); allowed = this.rules.allowed(who.ai) === true; } catch { /* then it gets nothing */ }
    const now = JSON.stringify([about, allowed]), before = this.ais.get(who.ai);
    if (now !== before) this.ais.set(who.ai, now);
    if (before !== undefined && now !== before) this.forget();
    return allowed && !this.locked(who);
  }

  /** Why nothing at all may be used, whatever the note. */
  private closed(who?: Who): Refusal | undefined {
    this.look();
    // Asked first, so that a change is noticed whatever the answer is.
    const may = !who || this.may(who);
    if (!this.sure) return 'confirm';
    if (!this.gate?.chosen) return 'not-chosen';
    try {
      if (this.missing().length) return 'confirm';
      this.known('');
    } catch {
      // Without the vault's own list nothing can be told about any path. It is asked for again next time.
      this.unlist();
      return 'unreadable';
    }
    if (!may) return 'ai';
    return;
  }

  /** The exclusions to confirm, and those of them that he can only correct or remove. */
  private doubts(refusal: Refusal) {
    const missing = refusal === 'confirm' && this.sure ? this.missing() : [];
    return { missing, unreadable: missing.filter(raw => this.gate!.unreadable.has(raw)) };
  }

  private unlist() { this.listed = this.gone = undefined; }

  private gone?: { gate: Gate; version: number; missing: string[] };
  /** Goes through every path, so it is only done again when one has changed. */
  private missing(): string[] {
    const gate = this.gate!, version = this.shelf.version();
    if (this.gone?.gate === gate && this.gone.version === version) return this.gone.missing;
    const missing = gate.unsure([...this.shelf.folders(), ...this.shelf.notes()]);
    this.gone = { gate, version, missing };
    return missing;
  }

  /** Whatever he allowed. Asked again each time, because the address of an added AI can change. */
  private locked({ ai, model }: Who) {
    let about: ReturnType<Rules['about']>;
    try { about = this.rules.about(ai); } catch { /* then nothing is known about it */ }
    return !about || isLockedOff(ai, { ...about, model });
  }

  private listed?: { version: number; notes: Set<string>; folders: Set<string> };
  /** Only a path exactly as the vault itself lists it, so that another spelling of a folder cannot pass by an exclusion. */
  private known(path: string, kind: 'notes' | 'folders' = 'notes') {
    const version = this.shelf.version();
    if (this.listed?.version !== version) this.listed = { version, notes: new Set(this.shelf.notes()), folders: new Set(this.shelf.folders()) };
    // He may have a folder with a character that does not show. The gate takes such a name only from this list.
    if (this.gate) this.gate.listed = this.listed!.notes;
    return this.listed![kind].has(path);
  }

  private path(path: string, folders?: string[]): Refusal | undefined {
    const gate = this.gate!, listed = this.known(path);
    if (gate.excluded(path)) return 'excluded';
    // Never the path of a note, so it is not one that is gone either.
    if (!/\.md$/i.test(path) || ODD.test(path)) return 'unreadable';
    if (!listed) return 'missing';
    return gate.allows(path, folders) ? undefined : 'folder';
  }

  /** The gate answers for a note right in the folder, so that a folder and what is in it can never differ. */
  private folder(folder: string, folders?: string[]): Refusal | undefined {
    const inside = `${folder}/Note.md`;
    if (this.gate!.excluded(inside)) return 'excluded';
    if (!this.known(folder, 'folders')) return ODD.test(folder) ? 'unreadable' : 'missing';
    if (!this.gate!.allows(inside, folders)) return 'folder';
    // A name goes out as it is, so one with a key in it does not go out at all.
    return ODD.test(folder) || hideKeys(folder).keys ? 'unreadable' : undefined;
  }

  mayName(folder: string, who: Who): { use: 'yes' } | { use: 'no'; why: Refusal } {
    const why = this.closed(who) ?? this.folder(folder, only(who));
    return why ? { use: 'no', why } : { use: 'yes' };
  }

  mayRead(path: string, who: Who): { use: 'yes' } | { use: 'no'; why: Refusal } {
    const why = this.closed(who) ?? this.path(path, only(who));
    return why ? { use: 'no', why } : { use: 'yes' };
  }

  mayUse(path: string, text: string, who: Who): Verdict {
    const may = this.mayRead(path, who);
    if (may.use === 'no') return may;
    const kind = text.includes('\0') ? 'unreadable' : judge(opening(text), this.parseYaml);
    if (kind === 'unreadable') return { use: 'no', why: 'unreadable' };
    if (kind === 'excluded' || (kind === 'chat' && !this.gate!.chats)) return { use: 'no', why: 'excluded' };
    const name = hideKeys(nameOf(path)), body = hideKeys(text), hidden = name.keys + body.keys;
    const rest = { print: digest(body.text), text: body.text };
    this.checked.set(key(path, rest.print), { raw: digest(text), read: this.shelf.raw(path) });
    // By the path too, because a folder called Passwords says as much as the text. A place where a key was hidden is also a sign.
    const { details } = warnings(path, body.text);
    if (details.length) return { use: 'left-out', why: 'personal', details, ...rest, hidden };
    return hidden ? { use: 'keys-hidden', ...rest, hidden } : { use: 'yes', ...rest, hidden: 0 };
  }

  async find(asked: Who, ask: Omit<Ask, 'agent'>): Promise<Findings & { refusal?: Refusal }> {
    // Any error of the vault could name a note, so none is passed on.
    try { return await this.search(structuredClone(asked), ask); } catch { this.unlist(); throw new Error(NO_LIST); }
  }

  private async search(who: Who, { me, ...rest }: Omit<Ask, 'agent'>): Promise<Findings & { refusal?: Refusal }> {
    // His name is for his own list only, and never for an agent.
    const ask = who.kind === 'chat' && me ? { ...rest, me } : rest;
    const none = (refusal: Refusal): Findings & { refusal: Refusal } => ({
      state: refusal === 'not-chosen' ? 'off' : refusal === 'confirm' ? 'confirm' : 'ready', refusal,
      ...this.doubts(refusal),
      building: false, broad: false, notes: [], refused: [],
    });
    const before = this.closed(who);
    if (before === 'unreadable') throw new Error(NO_LIST);
    if (before) return none(before);
    this.refresh();
    const { age } = this, room = ask.room === undefined || Number.isFinite(ask.room) ? ask.room : 0;
    const folders = only(who), found = await this.finder.find({ ...ask, ...(room === undefined ? {} : { room }), ...(folders ? { agent: { folders } } : {}) });
    // It can be taken away while the notes are read.
    const after = this.closed(who);
    if (!after && this.age !== age) return this.search(who, ask);
    if (after === 'unreadable') throw new Error(NO_LIST);
    if (after) return none(after);
    const notes = found.notes.filter(note => !this.path(note.path, folders));
    for (const note of notes) {
      if (note.state !== 'included' || !note.shortened) continue;
      const whole = await this.finder.open(note.path, folders);
      // A line that was cut without a mark could say the opposite. Better no note than half a sentence.
      if (whole?.print !== note.print || !wholeLines(whole.text, note.text)) Object.assign(note, { state: 'left-out', why: 'no-room' });
    }
    // The same condition as in pack, or a note he once opened would be shown as included and then refused again and again.
    const marked = this.marked();
    for (const note of notes) if (note.state === 'included' && note.personal.length && !this.seen(note, marked)) Object.assign(note, { state: 'left-out', why: 'personal' });
    const last = this.closed(who);
    if (last === 'unreadable') throw new Error(NO_LIST);
    if (last || this.age !== age) return last ? none(last) : this.search(who, ask);
    for (const { path, print, text, state } of notes) if (state === 'included') this.shown.set(key(who.kind, who.ai, path, print, text), this.shelf.raw(path));
    return { ...found, notes };
  }

  private marked() {
    try { return new Set(this.rules.always().map(({ path, print }) => key(path, print))); } catch { return new Set<string>(); }
  }

  /** Whether he opened exactly this text for an AI, or marked it as always relevant. */
  private seen({ path, print }: { path: string; print: string }, marked: Set<string>) { return this.opened.has(key(path, print)) || marked.has(key(path, print)); }

  async open(asked: Who, path: string) {
    const who = structuredClone(asked);
    if (this.mayRead(path, who).use === 'no') return;
    const note = await this.show(path, only(who), who);
    if (!note) return;
    this.opened.add(key(path, note.print));
    this.shown.set(key(who.kind, who.ai, path, note.print, note.text), this.shelf.raw(path));
    return note;
  }

  async openForUser(path: string) { return this.standing(path) === 'yes' ? this.show(path) : undefined; }

  standing(path: string): 'yes' | Refusal { return this.closed() ?? this.path(path) ?? 'yes'; }

  private async show(path: string, folders?: string[], who?: Who) {
    this.refresh();
    const { age } = this, note = await this.finder.open(path, folders);
    // What was chosen may have changed while it was read, also in a way that names no path.
    return !note || this.closed(who) || this.path(path, folders) || this.age !== age ? undefined : note;
  }

  async pack(asked: Who, list: Kept[], room: number = LIMITS.all): Promise<Packed> {
    // Copies, because the caller's own can change while the notes are read.
    const who = structuredClone(asked), kept = structuredClone(list);
    // Also for an AI without permission: it only learns that it got none, never that some were left out.
    if (!kept.length) return { ok: true, lead: this.locked(who) ? WITHOUT_NOTES_LOCKED : WITHOUT_NOTES, block: '', notes: [], still: () => undefined };
    const changed: { path: string; why: Refusal | 'changed' }[] = [], notes: Pick<Found, 'name' | 'origin' | 'text' | 'shortened' | 'state'>[] = [];
    const paths = new Set<string>(), personal = new Set<string>(), marked = this.marked();
    const most = Number.isFinite(room) ? Math.max(0, Math.min(room, LIMITS.all)) : 0;
    this.closed(who);
    const { age } = this;
    let size = 0;
    for (const { path, print, text } of kept) {
      const may = this.mayRead(path, who);
      if (may.use === 'no') { changed.push({ path, why: may.why }); continue; }
      this.refresh();
      const note = await this.finder.open(path, only(who));
      if (!note) {
        const now = this.mayRead(path, who);
        changed.push({ path, why: now.use === 'no' ? now.why : 'unreadable' });
        continue;
      }
      size += text.length;
      // Only what the list for this AI showed, or the whole text he opened for it, so that no other piece can go out under its name.
      const at = key(who.kind, who.ai, path, print, text), right = note.print === print && (text === note.text || wholeLines(note.text, text)) && this.shown.has(at) && this.shown.get(at) === this.shelf.raw(path)
        && (!note.personal.length || this.seen({ path, print }, marked));
      if (!right || paths.has(path) || paths.size >= LIMITS.notes || size > most) { changed.push({ path, why: 'changed' }); continue; }
      paths.add(path);
      if (note.personal.length) personal.add(path);
      notes.push({ name: note.name, origin: originOf(note.text), text, shortened: text !== note.text, state: 'included' });
    }
    // Reading takes time. An early note can have changed while a later one was read.
    for (const { path, print, text } of kept) {
      if (changed.some(it => it.path === path)) continue;
      this.refresh();
      if ((await this.finder.open(path, only(who)))?.print !== print || this.shown.get(key(who.kind, who.ai, path, print, text)) !== this.shelf.raw(path)) changed.push({ path, why: 'changed' });
    }
    // The last word on what may be used is the newest, and nothing is waited for after it.
    const open = () => { const marks = this.marked(); return kept.filter(it => !personal.has(it.path) || this.seen(it, marks)).map(it => it.path); };
    for (const { path } of kept) {
      const may = this.mayRead(path, who);
      if (changed.some(it => it.path === path)) continue;
      if (may.use === 'no') changed.push({ path, why: may.why }); else if (!open().includes(path)) changed.push({ path, why: 'changed' });
    }
    // Also a choice that names no path, such as the one about other chats.
    if (!changed.length && this.age !== age) changed.push(...kept.map(({ path }) => ({ path, why: 'changed' as const })));
    if (changed.length) return { ok: false, changed };
    const raws = new Map(kept.map(({ path }) => [path, this.shelf.raw(path)]));
    return {
      ok: true, lead: WITH_NOTES, block: asBlock(notes), notes: kept.map(({ path, print }) => ({ path, print })),
      still: () => this.stands(who, kept, age, ({ path }) => this.shelf.raw(path) === raws.get(path) && open().includes(path)),
    };
  }

  watch(who: Who) {
    // Also takes note of what is known about this AI now.
    this.closed(who);
    const { age } = this, asked = structuredClone(who);
    return (checked: Checked[]) => this.stands(asked, checked, age, ({ path, print }) => {
      const it = this.checked.get(key(path, print)), now = this.shelf.raw(path);
      return !it || now === it.read || now === it.raw;
    });
  }

  /** The last question before a text leaves. It names no note, because what it says is kept with the run. */
  private stands<T extends Checked>(who: Who, checked: T[], since: number, same: (note: Exclude<T, { folder: string }>) => boolean): string | undefined {
    const closed = this.closed(who);
    if (closed === 'unreadable' && checked.length) return 'The list of notes could not be read, so nothing was sent.';
    if (this.age !== since || (closed && checked.length)) return 'What you allowed for notes changed, so nothing was sent.';
    for (const it of checked) {
      if ('folder' in it) { if (this.folder(it.folder, only(who))) return 'A folder changed or may no longer be used, so nothing was sent.'; } else if (this.path(it.path, only(who)) || !same(it as Exclude<T, { folder: string }>)) return 'A note changed, moved or may no longer be used, so nothing was sent.';
    }
    return;
  }
}

/** An agent that brings no folders gets nothing, instead of everything. */
const only = ({ kind, folders }: Who) => kind === 'agent' ? folders ?? [] : folders;

const key = (...parts: string[]) => digest(JSON.stringify(parts));
