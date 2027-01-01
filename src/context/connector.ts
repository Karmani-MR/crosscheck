import { digest } from '../agent-files/guard';
import type { Checked, Connector, Kept, Packed, Refusal, Verdict, Watched, Who } from './contract';
import { Gate, judge, opening, type Bounds } from './gate';
import { LIMITS, asBlock, originOf, type Ask, type Finder, type Findings, type Found, type Shelf } from './index';
import { hideKeys, warnings } from './private';
import type { Paths, Raw } from './raw';
import { isContextLockedOff, setupModel, type AiInfo } from './locked';
import { wholeLines } from './whole-lines';
import { NO_LIST, NOT_SAVED, RESTART, WITH_NOTES, WITHOUT_NOTES, WITHOUT_NOTES_LOCKED } from './sentences';

/** What the user allowed on this computer. Asked again each time, so that a permission that is taken away counts at once. */
export interface Rules {
  /** Undefined until he has chosen. If he switched notes off: his exclusions, with `whole` false and no folders, so that the finder still notices what happens to them. Throws if it cannot be told what is excluded, and then nothing may be used. */
  bounds(): Bounds | undefined;
  /** Where the text of this AI goes, and whether it is a program he added. Undefined if there is no such AI, and then it gets nothing. */
  about(ai: string): (Pick<AiInfo, 'address' | 'program'> & { chatNotesConsent?: boolean; setupGrant?: boolean }) | undefined;
  /** Whether he allowed this AI to get notes. It cannot open one that is locked off. */
  allowed(ai: string): boolean;
  /** Notes he marked as always relevant, with the print of the text he saw. */
  always(): { path: string; print: string }[];
  /** New with every change of what is allowed, and of the address, program and model of an AI, so that one that was taken back in between is noticed too. A number, or nothing may be used. */
  version(): number;
  /** Whether `bounds` just failed because Crosscheck cannot read its own folder. */
  unread?(): boolean;
  /** For file-backed rules only. Synchronous, no note reads. */
  current?(): boolean;
}

/** Control characters, backslashes, and empty, `.` or `..` parts. */
const ODD = /[\\\p{Cc}]|(^|\/)\.{0,2}(\/|$)/u;
/** How often a search starts again when something changed in between. */
const SEARCHES = 30;
const NOT_READ = 'The list of notes could not be read, so nothing was sent.';
const UNSURE = 'An excluded folder or note changed, or could not be checked, so nothing was sent.';
const CHECKING = 'Your vault just changed, so nothing was sent. Please try again.';
const NOT_TOLD = 'It could not be told which notes are in the text, so nothing was sent.';
const nameOf = (path: string) => path.split('/').at(-1)!.replace(/\.md$/i, '');

/** The only way for a chat, an agent or a call to get text of notes for an AI. A thin layer around the finder, which alone reads. */
export class NotesConnector implements Connector {
  private gate?: Gate;
  private bounds?: Bounds;
  private used?: string;
  private followed?: string;
  private sure = true;
  private restart = false;

  /** Settings can hide stale questions without another disk check. */
  needsRestart() { return this.restart; }

  /** Check immediately before changing exclusions for an answer. After a settings save, settle checks again. */
  ensureQuestionsCurrent(): boolean { return !this.stale(); }

  /** Only on a request to use notes or answer a question, not when checking paths or following vault events. */
  private stale() {
    if (!this.restart && this.rules.current) this.restart = !this.guarded(() => this.rules.current!(), false);
    return this.restart;
  }
  /** One more with every change of what is allowed. Everything opened or shown before it no longer counts. */
  private age = 0;
  private ais = new Map<string, string>();
  /** Notes he opened for an AI since Obsidian started, by path and print. A note with personal details needs that, and to be in the list of the AI that gets it. */
  private opened = new Set<string>();
  /** What mayUse last said about each note, whoever asked: the print of the text, and one of it with its keys. Without `print` it said no. */
  private checked = new Map<string, { print?: string; personal?: boolean; raw?: string }>();
  /** What the list showed as included, by AI and model, path, print and text, and what he opened. Each with the print of the text with its keys. */
  private shown = new Map<string, string>();

  /** What openForUser showed him, by path and print. It counts for no AI. */
  private viewed = new Map<string, string>();

  constructor(private finder: Finder, private shelf: Pick<Shelf, 'notes' | 'folders' | 'gone'> & Paths & Raw, private rules: Rules, private parseYaml?: (text: string) => unknown) {
    // With two of them, what the finder reads would never show up in the prints that are compared here.
    if ((finder['shelf'] as unknown) !== shelf) throw new Error('The finder and the connector need the same shelf.');
  }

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
    // The two lists the finder has saved are no choice of his. They count once, at the first use after a start.
    try {
      const version = this.rules.version();
      if (!Number.isFinite(version)) throw new Error();
      bounds = structuredClone(this.rules.bounds());
      now = JSON.stringify([bounds ? { ...bounds, open: [], missing: [] } : null, version]);
    } catch { /* '' says that it cannot be told */ }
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

  /** For every rename Obsidian tells of, of a folder and of a note, not of other files, and also while no AI may get notes. It counts before anything else is answered. */
  renamed(from: string, to: string) {
    this.shelf.changed(from);
    this.shelf.changed(to);
    this.unlist();
    this.refresh();
    this.finder.renamed(from, to);
  }

  /** For every note Obsidian says is new, changed or gone, also while the finder is off. The mark comes first, because the finder reads the note only later. */
  changed(path: string) {
    this.shelf.changed(path);
    this.finder.changed(path);
  }

  /** Has the finder read again each note in these folders that is no longer as it was read, ahead of what Obsidian will tell. */
  recheck(folders: readonly string[]) {
    this.guarded(() => {
      for (const path of this.listed?.notes ?? this.shelf.notes()) if (folders.some(folder => path.startsWith(`${folder}/`)) && !this.shelf.unchanged(path)) this.changed(path);
    }, undefined);
  }

  confirm(entry: string, shown: string) { return this.settle('confirm', entry, shown); }
  corrected(entry: string, shown: string) { return this.settle('corrected', entry, shown); }
  drop(entry: string, shown: string) { return this.settle('drop', entry, shown); }

  private async settle(how: 'confirm' | 'corrected' | 'drop', entry: string, shown: string): Promise<boolean> {
    const restart = new Error(RESTART);
    const check = () => { if (this.stale()) throw restart; };
    check();
    // The finder answers by his exclusions of now.
    this.refresh();
    // What was opened or shown before the question must not count again after it.
    this.forget();
    try { return this.sure && await this.finder[how](entry, shown, check); } catch (error) {
      throw error === restart ? restart : new Error(NOT_SAVED);
    } finally {
      this.unlist();
      this.forget();
      // An exclusion that counted only for its question ends with it. The finder knows that already, but this gate was made before.
      this.used = undefined;
      this.guarded(() => this.refresh(), undefined);
    }
  }

  private forget() {
    this.age++;
    this.opened.clear();
    this.shown.clear();
    this.viewed.clear();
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
    if (this.restart) return 'restart';
    if (!this.sure) return this.used === '' && this.rules.unread?.() ? 'plugin-folder' : 'confirm';
    if (!this.gate?.chosen) return 'not-chosen';
    try {
      if (this.asks()) return 'confirm';
      this.known('');
    } catch {
      // Without the vault's own list nothing can be told about any path. It is asked for again next time.
      this.unlist();
      return 'unreadable';
    }
    if (!may) return 'ai';
    return;
  }

  checking(): boolean {
    // Asked first, because it can open a question. If the disk itself does not answer, that is an error and no moment to wait for.
    return this.guarded(() => !this.finder.safe() && !this.closed() && this.followed === this.used && Array.isArray(this.shelf.gone(this.bounds!.excluded)), false);
  }

  /** An error of the vault can hold a path or a text, so none gets out. Then the answer is no, and the list is asked for again. */
  private guarded<T>(answer: () => T, no: T): T {
    try { return answer(); } catch { this.unlist(); return no; }
  }

  private unlist() { this.listed = this.checkedAt = undefined; }

  private checkedAt?: { gate: Gate; version: number; asks: boolean };
  /** Whether an exclusion waits for his answer. The finder knows, and he answers there. Choices it does not follow yet are looked at here, so that they count at once. */
  private asks(): boolean {
    if (this.finder.doubts().length) return true;
    if (this.followed === this.used) return false;
    const gate = this.gate!, version = this.shelf.version();
    if (this.checkedAt?.gate !== gate || this.checkedAt.version !== version) this.checkedAt = { gate, version, asks: gate.unsure(this.shelf.folders(), this.shelf.notes()).length > 0 };
    return this.checkedAt.asks;
  }

  /** Whatever he allowed. Asked again each time, because the address of an added AI can change. */
  private locked({ ai, model, kind }: Who, eligibilityOnly = false) {
    let about: ReturnType<Rules['about']>;
    try { about = this.rules.about(ai); } catch { /* then nothing is known about it */ }
    return !about || (about.setupGrant && !setupModel(model)) || isContextLockedOff(ai, { ...about, model }, 'chat-notes',
      kind === 'chat' && (about.chatNotesConsent === true || (eligibilityOnly && about.chatNotesConsent === false)));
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
  private folder(folder: string, who?: Who): Refusal | undefined {
    const why = this.named(folder, who);
    if (why || (folder === '.' && who?.kind === 'agent' && who.whole === true)) return why;
    // A folder whose notes all opted out keeps its name to itself. So does one that was not read yet, or that the finder does not know with the choices of now.
    const chosen = who?.kind === 'agent' && who.folders?.includes(folder);
    return this.followed === this.used && (this.finder.holds(folder, who && only(who)) || (chosen && this.empty(folder))) ? undefined : 'unreadable';
  }

  /** All that `folder` asks except what is in it. */
  private named(folder: string, who?: Who): Refusal | undefined {
    // The top of the vault, which has no name that could go anywhere. Only for an agent that has the whole vault, and only while his note choice is the whole vault too.
    if (folder === '.' && who?.kind === 'agent' && who.whole === true) return this.bounds?.whole === true ? undefined : 'folder';
    const folders = who && only(who), inside = `${folder}/Note.md`;
    if (this.gate!.excluded(inside)) return 'excluded';
    if (!this.known(folder, 'folders')) return ODD.test(folder) ? 'unreadable' : 'missing';
    if (!this.gate!.allows(inside, folders)) return 'folder';
    // A name goes out as it is, so one with a key in it does not go out at all.
    return ODD.test(folder) || hideKeys(folder).keys ? 'unreadable' : undefined;
  }

  /**
   * For one more new note in a folder that `mayName` allowed while it was empty, before the finder has read the run's own first notes there.
   * `ours` are those notes as they are on the disk now. Any other note there, one that opted out, or anything that cannot be told, is a no.
   */
  mayFill(folder: string, ours: readonly { path: string; text: string }[], who: Who): boolean {
    return this.guarded(() => {
      if (who.kind !== 'agent' || !ours.length || this.stale() || this.closed(who) || this.named(folder, who) || this.followed !== this.used) return false;
      const own = new Set(ours.map(note => note.path));
      // `named` has just listed the vault.
      for (const path of this.listed!.notes) if (path.startsWith(`${folder}/`) && !own.has(path)) return false;
      return ours.every(({ path, text }) => !this.gate!.excluded(path) && this.gate!.allows(path, only(who)) && judge(opening(text), this.parseYaml) === 'note')
        && !this.shelf.gone([folder]).length && this.finder.safe()
        // Last the disk itself: Obsidian's list, and so everything above about what is there, can be behind it.
        && ours.every(note => note.path.startsWith(`${folder}/`)) && this.shelf.holdsOnly(folder, ours.map(note => note.path.slice(folder.length + 1)));
    }, false);
  }

  /** A new folder has no note that could let its name out or keep it. Any note in it or below, whatever it is, ends that. */
  private empty(folder: string) {
    for (const path of this.listed!.notes) if (path.startsWith(`${folder}/`)) return false;
    // The disk is asked for the name too, because one that ignores capitals has it under every spelling. Last whether the exclusions are still there: an excluded folder can be this one by now.
    return !this.shelf.gone([folder]).length && this.shelf.empty(folder) && this.finder.safe();
  }

  /** The finder's list can be behind the disk. So at least one note that lets the name of its folder out has to be there, as it was read. Its path being real makes the folder real too. */
  private carried(folder: string, folders?: string[]) {
    for (const path of this.listed?.notes ?? []) if (path.startsWith(`${folder}/`) && !this.path(path, folders) && this.finder.holds(path, folders) && this.shelf.unchanged(path)) return true;
    return false;
  }

  mayName(folder: string, who: Who): { use: 'yes' } | { use: 'no'; why: Refusal } {
    if (this.stale()) return { use: 'no', why: 'restart' };
    const why = this.guarded(() => this.closed(who) ?? this.folder(folder, who), 'unreadable');
    return why ? { use: 'no', why } : { use: 'yes' };
  }

  /**
   * Whether the name of this note, and nothing of its text, may go to this AI. The note must be one the finder has read and holds for it,
   * so one that opted out keeps its name too, and be on the disk as it was read. Nothing is read here.
   */
  mayNameNote(path: string, who: Who): boolean {
    if (this.stale()) return false;
    return this.guarded(() => !this.closed(who) && !this.path(path, only(who)) && this.followed === this.used && this.finder.holds(path, only(who))
      && this.shelf.unchanged(path) && !hideKeys(path).keys && !warnings(path, '').details.length && this.finder.safe(), false);
  }

  mayRead(path: string, who: Who): { use: 'yes' } | { use: 'no'; why: Refusal } {
    const why = this.guarded(() => this.closed(who) ?? this.path(path, only(who)), 'unreadable');
    return why ? { use: 'no', why } : { use: 'yes' };
  }

  mayUse(path: string, text: string, who: Who): Verdict {
    if (this.stale()) return { use: 'no', why: 'restart' };
    return this.guarded<Verdict>(() => this.judged(path, text, who), { use: 'no', why: 'unreadable' });
  }

  private judged(path: string, text: string, who: Who): Verdict {
    const may = this.mayRead(path, who);
    if (may.use === 'no') return may;
    // Whatever comes now, an older yes about this note no longer counts.
    this.checked.set(path, {});
    const kind = text.includes('\0') ? 'unreadable' : judge(opening(text), this.parseYaml);
    if (kind === 'unreadable') return { use: 'no', why: 'unreadable' };
    if (kind === 'excluded' || (kind === 'chat' && !this.gate!.chats)) return { use: 'no', why: 'excluded' };
    const name = hideKeys(nameOf(path)), body = hideKeys(text), hidden = name.keys + body.keys;
    const rest = { print: digest(body.text), text: body.text };
    // By the path too, because a folder called Passwords says as much as the text. A place where a key was hidden is also a sign.
    const { details } = warnings(path, body.text);
    this.checked.set(path, { print: rest.print, personal: details.length > 0, raw: digest(text) });
    if (details.length) return { use: 'left-out', why: 'personal', details, ...rest, hidden };
    return hidden ? { use: 'keys-hidden', ...rest, hidden } : { use: 'yes', ...rest, hidden: 0 };
  }

  async find(asked: Who, ask: Omit<Ask, 'agent'>): Promise<Findings & { refusal?: Refusal }> {
    // Any error of the vault could name a note, so none is passed on.
    try { return await this.search(structuredClone(asked), ask); } catch { this.unlist(); throw new Error(NO_LIST); }
  }

  /**
   * The only way to tie a text that he or an AI sees to what was read for it. The print comes from the readings that `work` itself caused, never from asking afterwards,
   * because something else can have read a newer text by then. If the note changed in between, there is no print, and `pack` refuses the note until it is shown again.
   */
  private async tying<T>(work: (tie: Tie) => Promise<T>): Promise<T> {
    const readings = this.shelf.follow();
    try {
      return await work((seen, as, path) => { const raw = readings.print(path); if (raw === undefined) seen.delete(as); else seen.set(as, raw); return raw !== undefined; });
    } finally { readings.end(); }
  }

  private search(who: Who, ask: Omit<Ask, 'agent'>, tries = 0) { return this.tying(tie => this.searched(who, ask, tie, tries)); }

  private async searched(who: Who, { me, ...rest }: Omit<Ask, 'agent'>, tie: Tie, tries: number): Promise<Findings & { refusal?: Refusal }> {
    // His name is for his own list only, and never for an agent.
    const ask = who.kind === 'chat' && me ? { ...rest, me } : rest;
    const none = (refusal: Refusal): Findings & { refusal: Refusal } => ({
      state: refusal === 'not-chosen' || refusal === 'plugin-folder' || refusal === 'restart' ? 'off' : refusal === 'confirm' || refusal === 'checking' ? refusal : 'ready', refusal,
      missing: [], unreadable: [], building: false, broad: false, notes: [], refused: [],
    });
    // The vault can go on changing while it is searched. Then he is told to try again.
    if (this.stale()) return none('restart');
    if (tries >= SEARCHES) return none('checking');
    const again = () => this.search(who, ask, tries + 1), before = this.closed(who);
    if (before === 'unreadable') throw new Error(NO_LIST);
    if (before && before !== 'confirm') return none(before);
    this.refresh();
    if (before) {
      // The finder says what it asks. If it asks nothing any more, everything starts again.
      const now = this.closed(who);
      if (now !== 'confirm') return again();
      if (!this.sure) return none('confirm');
    }
    const { age } = this, room = ask.room === undefined || Number.isFinite(ask.room) ? ask.room : 0;
    // For an agent the finder is told so also without folders (the whole vault): then no always relevant notes either.
    const folders = only(who), agent = who.kind === 'agent' || folders ? { folders } : undefined;
    const found = await this.finder.find({ ...ask, profileRecall: who.kind === 'chat', ...(room === undefined ? {} : { room }), ...(agent ? { agent } : {}) });
    // It can be taken away while the notes are read.
    const after = this.closed(who);
    // The finder has already tried for a while.
    if (found.state === 'checking') return none(after && after !== 'confirm' && after !== 'unreadable' ? after : 'checking');
    if (!after && this.age !== age) return again();
    if (after === 'unreadable') throw new Error(NO_LIST);
    if (after && after !== 'confirm') return none(after);
    // It may have looked at another time than the connector. Whoever has a question stops the search.
    if (found.state === 'confirm') return { ...found, refusal: 'confirm', notes: [], refused: [] };
    if (after) return again();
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
    if (last && last !== 'confirm') return none(last);
    if (last || this.age !== age || !this.finder.safe()) return again();
    if (this.stale()) return none('restart');
    for (const { path, print, text, state } of notes) if (state === 'included') tie(this.shown, key(...of(who), path, print, text), path);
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
    return this.tying(async tie => {
      const note = await this.show(path, only(who), who);
      if (!note) return;
      // If the note changed while it was opened, what he sees may not be what was read, so it does not count as opened.
      if (tie(this.shown, key(...of(who), path, note.print, note.text), path)) this.opened.add(key(path, note.print)).add(key(...of(who), path, note.print));
      return note;
    });
  }

  async openForUser(path: string) {
    if (this.standing(path) !== 'yes') return;
    return this.tying(async tie => {
      const note = await this.show(path);
      if (note) tie(this.viewed, key(path, note.print), path);
      return note;
    });
  }

  stillForUser(path: string, print: string) {
    const raw = this.viewed.get(key(path, print)), said = this.stands(undefined, [{ path, print }], this.age, () => raw !== undefined && this.shelf.raw(path) === raw);
    return said?.replace('nothing was sent', 'nothing was saved');
  }

  /** Whether a note at this place would be inside what he chose for notes, also if none is there yet. */
  readable(path: string): boolean { return this.guarded(() => !this.closed() && !this.gate!.excluded(path) && this.gate!.allows(path), false); }

  standing(path: string): 'yes' | Refusal { return this.guarded(() => this.closed() ?? this.path(path) ?? 'yes', 'unreadable'); }

  private async show(path: string, folders?: string[], who?: Who) {
    if (this.stale()) return;
    this.refresh();
    const { age } = this, note = await this.finder.open(path, folders).catch(() => undefined);
    // What was chosen may have changed while it was read, also in a way that names no path.
    return this.guarded(() => !note || this.closed(who) || this.path(path, folders) || this.age !== age || this.stale() ? undefined : note, undefined);
  }

  async pack(asked: Who, list: Kept[], room: number = LIMITS.all): Promise<Packed> {
    // Copies, because the caller's own can change while the notes are read.
    const who = structuredClone(asked), kept = structuredClone(list);
    try { return await this.packed(who, kept, room); } catch { this.unlist(); return { ok: false, changed: kept.map(({ path }) => ({ path, why: 'unreadable' })) }; }
  }

  private async packed(who: Who, kept: Kept[], room: number): Promise<Packed> {
    // Also for an AI without permission: it only learns that it got none, never that some were left out.
    if (!kept.length) return { ok: true, lead: this.locked(who, true) ? WITHOUT_NOTES_LOCKED : WITHOUT_NOTES, block: '', notes: [], still: () => undefined };
    const restart = (): Packed => ({ ok: false, changed: kept.map(({ path }) => ({ path, why: 'restart' })) });
    if (this.stale()) return restart();
    const changed: { path: string; why: Refusal | 'changed' }[] = [], notes: Pick<Found, 'name' | 'origin' | 'text' | 'shortened' | 'state'>[] = [];
    // What was read when he saw each text, taken once. What was last read has to be that one, now and later, because another part of Crosscheck can read a note again at any time.
    const raws = new Map(kept.map(it => [it, this.shown.get(key(...of(who), it.path, it.print, it.text))]));
    const same = (it: Kept) => { const raw = raws.get(it); return raw !== undefined && this.shelf.raw(it.path) === raw; };
    const paths = new Set<string>(), personal = new Set<string>(), marked = this.marked();
    const most = Number.isFinite(room) ? Math.max(0, Math.min(room, LIMITS.all)) : 0;
    this.closed(who);
    const { age } = this;
    let size = 0;
    for (const it of kept) {
      const { path, print, text } = it, may = this.mayRead(path, who);
      if (may.use === 'no') { changed.push({ path, why: may.why }); continue; }
      this.refresh();
      const note = await this.finder.open(path, only(who));
      if (!note) {
        const checking = this.checking(), now = this.mayRead(path, who);
        changed.push({ path, why: now.use === 'no' ? now.why : checking ? 'checking' : 'unreadable' });
        continue;
      }
      size += text.length;
      // Only what the list for this AI showed, or the whole text he opened for it, so that no other piece can go out under its name.
      const right = note.print === print && (text === note.text || wholeLines(note.text, text)) && same(it)
        && (!note.personal.length || this.seen({ path, print }, marked));
      if (!right || paths.has(path) || paths.size >= LIMITS.notes || size > most) { changed.push({ path, why: 'changed' }); continue; }
      paths.add(path);
      if (note.personal.length) personal.add(path);
      notes.push({ name: note.name, origin: originOf(note.text), text, shortened: text !== note.text, state: 'included' });
    }
    // Reading takes time. An early note can have changed while a later one was read.
    for (const it of kept) {
      const { path, print } = it;
      if (changed.some(it => it.path === path)) continue;
      this.refresh();
      const again = await this.finder.open(path, only(who));
      if (again?.print !== print || !same(it)) changed.push({ path, why: !again && this.checking() ? 'checking' : 'changed' });
    }
    // The last word on what may be used is the newest, and nothing is waited for after it.
    const open = () => { const marks = this.marked(); return kept.filter(it => !personal.has(it.path) || this.seen(it, marks)).map(it => it.path); };
    for (const it of kept) {
      const { path } = it, may = this.mayRead(path, who);
      if (changed.some(it => it.path === path)) continue;
      if (may.use === 'no') changed.push({ path, why: may.why }); else if (!same(it) || !open().includes(path)) changed.push({ path, why: 'changed' });
    }
    // Also a choice that names no path, such as the one about other chats.
    if (!changed.length && this.age !== age) changed.push(...kept.map(({ path }) => ({ path, why: 'changed' as const })));
    if (!changed.length && !this.finder.safe()) { const checking = this.checking(), why = this.closed(who) ?? (checking ? 'checking' : 'unreadable'); changed.push(...kept.map(({ path }) => ({ path, why }))); }
    if (this.stale()) return restart();
    if (changed.length) return { ok: false, changed };
    return {
      ok: true, lead: WITH_NOTES, block: asBlock(notes), notes: kept.map(({ path, print }) => ({ path, print })),
      still: () => this.stands(who, kept, age, it => same(it) && open().includes(it.path)),
    };
  }

  watch(asked: Who) {
    const who = structuredClone(asked);
    // Also takes note of what is known about this AI now.
    if (!this.closed(who)) this.refresh();
    const { age } = this;
    return (checked: Watched) => checked !== 'nothing' && !(Array.isArray(checked) && checked.length) ? NOT_TOLD : this.stands(who, checked === 'nothing' ? [] : checked, age, ({ path, print, added }) => {
      const it = this.checked.get(path), now = this.shelf.raw(path);
      if (!it?.print || it.print !== print) return false;
      // Left out until he added it to this run, with exactly this text opened for this AI or marked as always relevant.
      if (it.personal && !(added === true && (this.opened.has(key(...of(who), path, print)) || this.marked().has(key(path, print))))) return false;
      // Only the very text he let through. What the finder read last can be newer, or a mark.
      return now !== undefined && now === it.raw;
    });
  }

  /** The last question before a text leaves. It names no note, because what it says is kept with the run. */
  private stands<T extends Checked>(who: Who | undefined, checked: T[], since: number, same: (note: Exclude<T, { folder: string }>) => boolean): string | undefined {
    return this.guarded(() => this.stopped(who, checked, since, same), NOT_READ);
  }

  private stopped<T extends Checked>(who: Who | undefined, checked: T[], since: number, same: (note: Exclude<T, { folder: string }>) => boolean): string | undefined {
    const closed = this.closed(who), folders = who && only(who);
    if (checked.length && (closed === 'restart' || this.stale())) return RESTART;
    if (closed === 'unreadable' && checked.length) return NOT_READ;
    if (this.age !== since || (closed && checked.length)) return 'What you allowed for notes changed, so nothing was sent.';
    for (const it of checked) {
      if ('folder' in it) { if (this.folder(it.folder, who) || (this.finder.holds(it.folder, folders) && !this.carried(it.folder, folders))) return 'A folder changed or may no longer be used, so nothing was sent.'; } else if (this.path(it.path, folders) || !same(it as Exclude<T, { folder: string }>)) return 'A note changed, moved or may no longer be used, so nothing was sent.';
    }
    // Last, because only this asks the disk, and nothing is waited for between it and the send.
    if (checked.length && (this.followed !== this.used || !this.finder.safe())) return this.checking() ? CHECKING : this.closed(who) === 'unreadable' ? NOT_READ : UNSURE;
    if (checked.length && this.stale()) return RESTART;
    return;
  }
}

/** Whether it could be tied. */
type Tie = (seen: Map<string, string>, as: string, path: string) => boolean;

/** An agent that brings no folders gets nothing, instead of everything. One with the whole vault is narrowed by nothing but his note settings. */
const only = ({ kind, folders, whole }: Who) => kind === 'agent' ? whole === true ? undefined : folders ?? [] : folders;

/** The same AI with another model is another reader. */
const of = ({ kind, ai, model }: Who) => [kind, ai, model ?? ''];
const key = (...parts: string[]) => digest(JSON.stringify(parts));
