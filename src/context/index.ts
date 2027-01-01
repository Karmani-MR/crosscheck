import { digest } from '../agent-files/guard';
import { Gate, judge, opening, type Bounds, type Kind, type Question } from './gate';
import { formOf, Memory, type Named, type Saved } from './named';
import { chooseParts, type Part } from './parts';
import { cardOf, isBroadAboutMe, OTHER, whose, type Card, type Whose } from './broad';
import { originOf } from './origin';
import { hideKeys, unseen, warnings, type Detail, type Warnings } from './private';
import { SplitIndex } from './word-index';
import { asked, idle, stopped, words } from './words';

export type { Bounds, Question } from './gate';
export type { Saved } from './named';
export type { Part } from './parts';
export type { Detail } from './private';
export { diskLook, diskReader } from './disk';
export { originOf } from './origin';

/**
 * Finds the notes that fit a question. It works for chats and for agents, and draws nothing, saves nothing and sends nothing.
 * Every note counts as untrusted: its text can bring it into the list, and cannot do anything else.
 */
export interface Shelf {
  /** Paths of the Markdown files. */
  notes(): string[];
  folders(): string[];
  /** Which of these folders and notes are not on the disk now by exactly this name, also in capitals. Only asked for what exclusions name, and without waiting. Fails if that cannot be told. */
  gone(paths: string[]): string[];
  /** Where a note links to, and how often. Only asked for notes that may be used, and for the chat itself. */
  links(path: string): Record<string, number>;
  /** Reads the opening properties first, and the rest only if `may` agrees. Null if it does not. */
  read(path: string, may: (properties: string | null | undefined) => boolean): Promise<string | null>;
}

/** A note, and the print of the text of it that he had on screen. */
export interface Picked { path: string; print?: string }

export interface Ask {
  question: string;
  chat?: string;
  /** Set by the connector for a chat, never a draft, agent or other caller. */
  profileRecall?: boolean;
  /** Notes he marked as always relevant, with the text he saw then. */
  always: { path: string; print: string }[];
  last: Picked[];
  added: Picked[];
  removed: string[];
  /** Links that Crosscheck wrote into the chat because a note was sent, and how often. They do not count. */
  written: Record<string, number>;
  /** For an agent: only these folders, and no always relevant notes. No list means the whole vault, within his note settings. */
  agent?: { folders?: string[] };
  /** His name, as he typed it. Only to tell his notes from those about others: it is never kept, logged or part of an error. */
  me?: string[];
  /** Characters for all notes together, if something else needs some of the room. Never more than LIMITS.all. */
  room?: number;
}

export type From = 'always' | 'added' | 'last' | 'named' | 'linked' | 'words' | 'self';
export interface Found {
  /** For this computer only. */
  path: string;
  name: string;
  from: From;
  reason: string;
  state: 'included' | 'left-out';
  why?: 'personal' | 'changed' | 'unreadable' | 'no-room' | 'unsure' | 'other-person';
  personal: Detail[];
  /** The lines of the whole note, as `open` gives it, that may hold a password, and whether its name, folder or a property says so. For the screen only. */
  passwordLines?: Warnings['passwordLines'];
  passwordPlace?: true;
  parts: Part[];
  /** What would be sent, with the headings of its parts and marks where something is missing. */
  text: string;
  size: number;
  /** The size of the whole note. */
  whole: number;
  shortened: boolean;
  /** How many likely keys were replaced in the whole note. */
  hidden: number;
  /** Whether the note has characters that do not show. */
  unseen: boolean;
  origin: 'website' | 'ai' | 'unknown';
  /** The fingerprint of the whole note as he can see it, with its keys hidden. */
  print: string;
}

export interface Findings {
  /** Nothing chosen yet, an exclusion that no longer names what it did and has to be confirmed, or no answer because the disk and Obsidian's list kept differing: that says nothing about the notes, and he can try again. */
  state: 'off' | 'confirm' | 'checking' | 'ready';
  /** The exclusions to confirm or to correct. For the screen only, never for an AI. */
  missing: string[];
  /** Those of `missing` that he can only correct or remove. `confirm` refuses them. */
  unreadable: string[];
  /** With 'confirm': why each of `missing` waits, and where its things are now, if that is known. For the screen only. */
  questions?: Question[];
  building: boolean;
  /** A question about himself, and no note about him is marked. The notes are then only a guess at which ones could be about him. */
  broad: boolean;
  notes: Found[];
  /** For the screen only, never for an AI: of the paths the caller handed in, those that may not be used. Nothing else about excluded notes is ever told. */
  refused: string[];
}

export const LIMITS = { suggested: 5, always: 3, notes: 10, note: 6000, all: 24000 };
// How many notes have to link to one before it counts as central, and how many of such notes are shown.
const CENTRAL = 5, CENTRALS = 3, SOURCES = 100, OTHERS = 2;
const LEAST = 300, SLICE = 8, NO_LIST = 'The list of notes in the vault could not be read.';
const LINKED = 0.6, LINKING = 0.5, STEP = 0.2, HUB = 25;
const WEAK_SHARE = 0.34, WEAK_SCORE = 0.5;

/** A subject the user has tied directly to themselves, not every term in
 * a question that happens to contain "I". Prefer missing an ambiguous phrase
 * to using an adjective (such as "new" in "my new browser") as the topic. */
function profileTopics(ask: Ask) {
  const topics = new Set<string>();
  if (ask.profileRecall !== true || ask.agent || !ask.chat || ask.question.length > 1000) return topics;
  // Only a complete fact question qualifies, not an instruction, a fragment
  // between commas, or a word in another clause. Normal search is unchanged.
  for (const part of ask.question.split(/[?;!\n]+|,?\s+(?:and|und)\s+(?=what\b|which\b|where\b|wo\b|was\b)/iu)) {
    const clause = part.trim().replace(/[.]+$/, '');
    const topic = /^(?:where (?:do|did) i (?:keep|store|put|leave|park|save)|(?:where|what) (?:is|are|was|were)) my (.+)$/iu.exec(clause)?.[1]
      ?? /^(?:what|which) (.+) (?:do|did) i (?:like|prefer|own|use|keep)$/iu.exec(clause)?.[1]
      ?? /^(?:wo|was) (?:ist|sind) mein(?:e|en|em)? (.+)$/iu.exec(clause)?.[1];
    if (!topic || !/^[\p{L}\p{M}\p{N}]+(?:\s+[\p{L}\p{M}\p{N}]+){0,2}$/u.test(topic)) continue;
    const head = words(topic).at(-1);
    if (head) for (const term of asked(head).keys()) topics.add(term);
  }
  return topics;
}

const reasons = (path: string, text: string) => { const { details: personal, ...password } = warnings(path, text); return { personal, ...password }; };
interface Read { name: string; text: string; hidden: number; chat?: true }
const nameOf = (path: string) => path.split('/').at(-1)!.replace(/\.md$/i, '');

/** How long Obsidian's list may be behind the disk before that is a question, how often a search starts again, and the time between two looks. */
const PATIENCE = 2000, SEARCHES = 30, moment = () => new Promise<void>(done => setTimeout(done, 150));
/**
 * How long one note may take, and how often the index tries it, each time after all others. When the settings window closes, Obsidian can lose
 * the answer of the disk (electron/electron#52964), and that must not stop the others. After the last try the note stays out until it changes or the finder starts over.
 */
const LIMIT = 5000, TRIES = 5, LATE = new Error('This note took too long.');

export class Finder {
  private index = new SplitIndex();
  private cards = new Map<string, Card>();
  private gate?: Gate;
  /** The last one, also while the finder is off, and what it was made from. */
  private last?: Gate;
  private bounds?: Bounds;
  private memory = new Memory();
  private run = 0;
  private waiting = new Set<string>();
  private work?: Promise<void>;
  /** The note that is being read for the index, so that what the index has of it is from before. */
  private reading?: string;
  /** How often in a row reading a note for the index took too long. */
  private late = new Map<string, number>();
  /** Nothing was read yet, or all of it was forgotten. */
  private empty = true;
  /** Whether the exclusions were compared with the vault since the last change. */
  private checked = false;
  /** The vault's list could not be read. Then nothing is tried again until the next change or search. */
  private broken = false;
  /** Whether the disk was asked about them since the last change. */
  private looked = false;
  /** The vault's own list of notes at the last check. A path that is not exactly one of them is not read. */
  private there = new Set<string>();
  /** For `holds`: the folders with a note that may be used, for each choice of folders it was asked for since the last change. */
  private holding = new Map<string, Set<string>>();

  /** What `save` was last given, or nothing if that failed. */
  private saved?: string;
  /** The two lists from before an answer that is being saved. */
  private held?: string;
  /** Coalesce further moves in this turn only after the first question is already saved. */
  private burst?: string;
  private pending = false;
  /** The answer before the next one. */
  private answering?: Promise<void>;

  /** What the list still has inside an exclusion and the disk no longer has, and since when. While there is any, nothing is given out. */
  private behind = new Map<string, number>();
  /** Of that, for each exclusion by its form, what a question is about, and what he confirmed. That does not ask again, until it was back once. */
  private lost = new Map<string, string[]>();
  private accepted = new Map<string, Set<string>>();

  /**
   * `save` gets the two lists that `use` needs after a restart, at once whenever one of them changes, also while the finder is off.
   * What it was given last counts, so write in the order of the calls. If it throws or rejects, the next change or search tries again.
   * Its promise must always settle, best without waiting for anything, because the next answer waits for it.
   * `patience` and `limit` are only for tests.
   */
  constructor(private shelf: Shelf, private options: { parseYaml?: (text: string) => unknown; pause?: () => Promise<void>; save?: (lists: Saved) => unknown; patience?: number; limit?: number } = {}) {}

  /**
   * What may be used from now on. Without it, or if it cannot be read, the finder is off and forgets everything but the open questions.
   * To notice what happens to the exclusions while it is off, it needs them too, with `whole` false and no folders. First called once the vault's list is complete.
   */
  use(bounds?: Bounds) {
    // What an exclusion lost before now has to be noticed while it still counts, or a change of the settings could hide that.
    if (bounds && this.last) {
      this.gate = this.last;
      try { this.onDisk(); } catch { if (Array.isArray(bounds.excluded)) this.memory.leave(bounds.excluded); }
    }
    this.forget();
    this.gate = undefined;
    const { fresh } = this.memory;
    try { this.bounds = structuredClone(bounds); this.gate = this.bounds && new Gate(this.bounds, this.memory); } catch { return; }
    if (!this.gate) return;
    this.last = this.gate;
    const forms = new Set([...this.gate.names].map(formOf));
    for (const list of [this.lost, this.accepted]) for (const form of list.keys()) if (!forms.has(form)) list.delete(form);
    if (fresh) this.saved = this.state({ open: bounds!.open ?? [], missing: bounds!.missing });
    this.tell();
    // A search tries again, and says so if it still fails.
    try { this.check(); } catch { /* broken is set */ }
  }

  close() { this.tell(true); this.use(); this.last = undefined; this.memory = new Memory(); this.burst = undefined; this.pending = false; this.behind.clear(); this.lost.clear(); this.accepted.clear(); }

  /** Count only changes in this run. Restoring a question starts it at zero, not a new local move. */
  private state(lists: Saved) {
    const revisions = new Map(lists.open.map(raw => [raw, this.memory.count(raw)[1]]));
    // The lists themselves stay plain when copied or serialized.
    Object.defineProperty(lists, 'revisions', { value: revisions });
    return JSON.stringify([lists, [...revisions.values()]]);
  }

  /** The two lists, if they are not what was saved last. */
  private tell(flush = false) {
    const lists = this.memory.lists(), text = this.state(lists);
    // While an answer is being saved it waits for that, unless something else is different.
    if (this.memory.fresh || text === this.saved || text === this.held) return;
    const shape = JSON.stringify(lists);
    if (!flush && !this.answering && this.saved && this.burst === shape) { this.pending = true; return; }
    if (!flush && this.burst === undefined) {
      const { memory } = this;
      queueMicrotask(() => {
        if (memory !== this.memory) return;
        this.burst = undefined;
        if (this.pending) { this.pending = false; this.tell(true); }
      });
    }
    if (!flush) this.burst = shape;
    void this.hand(lists, text).catch(() => { /* Tried again later. */ });
  }

  private async hand(lists: Saved, text: string) {
    this.saved = text;
    try { await this.options.save?.(lists); } catch { if (this.saved === text) this.saved = undefined; throw new Error('This could not be saved.'); }
  }

  /**
   * He says that an exclusion is right as it is now. `shown` is the print of the question that he had on screen. True once that is saved.
   * False if that is not the question any more, now or once it is saved, so that he has to look again, or if he can only correct or remove it.
   * Also false if the settings do not have it any more, in this or another spelling, whatever else covers it: then only `corrected` or `drop` ends it. Fails if it could not be saved.
   */
  confirm(entry: string, shown: string, beforeAnswer?: () => void): Promise<boolean> {
    return this.settle(entry, shown, () => !this.gate!.unreadable.has(entry) && this.memory.stands(entry), beforeAnswer);
  }

  /**
   * He took the places in `now` over into the settings, and `use` has them. The same as `confirm` otherwise. False as well if the question is `unknown`,
   * if the settings do not cover every one of those places and all that it had, or if the exclusion is still there and can only be corrected or removed.
   */
  corrected(entry: string, shown: string, beforeAnswer?: () => void): Promise<boolean> {
    return this.settle(entry, shown, (_, { now }) => this.memory.corrected(entry) && this.memory.covered(now) && !(this.memory.has(entry) && this.gate!.unreadable.has(entry)), beforeAnswer);
  }

  /** He took the exclusion out of the settings, was told that all it covered may be found then, and gives it up. The same as `confirm` otherwise. False as well while the settings, as `use` last got them, still have it, in this or another spelling: then `confirm` is the answer. "X/" is no spelling of "X", because it means only the folder. */
  drop(entry: string, shown: string, beforeAnswer?: () => void): Promise<boolean> { return this.settle(entry, shown, () => !this.memory.stands(entry), beforeAnswer); }

  private async settle(entry: string, shown: string, may: (now: Named, question: Question) => boolean, beforeAnswer?: () => void): Promise<boolean> {
    const { memory } = this, same = () => {
      if (!this.gate || memory !== this.memory) return;
      this.check();
      const question = this.gate.questions.find(one => one.entry === entry && one.print === shown), now = this.gate.named.get(entry);
      return question && now && may(now, question) ? now : undefined;
    };
    let named = same(), done = false, free = () => {};
    if (!named) return false;
    const before = this.answering;
    this.answering = new Promise(next => { free = next; });
    try {
      await before;
      for (named = same(); named && !done;) {
        // As they are in this round, or `tell` would save them over the answer again and again.
        this.tell(true);
        this.held = this.state(memory.lists());
        const { open, missing } = memory.lists(), without = memory.without(entry, named);
        const lists = { open: open.filter(raw => raw !== entry), missing: [...missing, ...without] }, text = this.state(lists);
        // Waiting for another answer (or retrying this one) gave sync time to arrive.
        // Only an answer needs this check: tell must still protect new local questions.
        beforeAnswer?.();
        await this.hand(lists, text);
        named = same();
        // If something else was saved in between, this has to be saved again.
        if (named && this.saved === text) { const form = formOf(entry); memory.answer(entry, named); this.accepted.set(form, new Set([...this.accepted.get(form) ?? [], ...this.lost.get(form) ?? []])); this.lost.delete(form); done = true; }
      }
    } finally { this.held = undefined; free(); if (memory === this.memory) this.tell(); }
    // It counted only for its question, so it ends with that.
    if (done && !memory.has(entry)) { this.last = undefined; this.use(this.bounds); }
    else if (done) { this.checked = false; this.start(); }
    return done;
  }

  /**
   * A folder or a note has a new path, for each such event of Obsidian and also while the finder is off. Other files are not passed on.
   * Obsidian sends the folder first and its notes a moment later. They can also come in another order, or mixed with `changed`.
   * They tell where the things are now. Only `confirm`, `corrected` or `drop` closes a question, also if they are back. A change of the settings does not.
   * Known limit: if an excluded folder is renamed or swapped while Obsidian is closed, and something else then has its old name, nobody can notice. The same if only a part of it is taken out while Obsidian is closed, or if another program swaps two folders, or copies one and deletes the old one later.
   * The same if another program renames or swaps an excluded note and something else takes exactly its name.
   * If an exclusion has two names on the disk that are one for Obsidian, it asks again after every answer, until one of them is renamed.
   * What it cannot follow makes the question `unknown`, see there.
   * What he moves from one exclusion into another belongs to that one from then on, and only a question about that one can release it.
   * If another program renames an excluded folder, a note in it can get into the index before Obsidian says so. It is not given out, because the disk is asked again, and the index is emptied once the question opens.
   */
  renamed(from: string, to: string) {
    const { memory } = this, all = () => [...this.shelf.folders(), ...this.shelf.notes()];
    // If a question opens, a search that is under way ends too.
    if (memory.renamed(from, to, path => !!this.gate?.closes(path) || memory.closes(path), all)) this.forget();
    this.tell();
    if (this.gate) { this.checked = this.looked = this.broken = false; this.start(); }
  }

  /** A note is new, changed or gone. A renamed one is both gone and new, and so is each note of a renamed folder. */
  changed(path: string) {
    if (!this.gate) return;
    this.checked = this.looked = this.broken = false;
    if (!this.gate.chosen) return this.start();
    // The vault's list is from before this change. So `look` decides with a new one, by the path before anything of the note.
    if (!this.gate.allows(path)) this.unlist(path);
    this.waiting.add(path);
    this.late.delete(path);
    this.holding.clear();
    this.start();
  }

  /** Resolves when everything known so far is in the index. */
  async ready() { while (this.work) await this.work; }

  /** `ready`, but only while something is being read now. */
  busy(): Promise<void> | undefined { return this.work && this.ready(); }

  /** The whole text of one note as he may see it, for the moment before he adds or marks it. For an agent, only from its folders. */
  async open(path: string, only?: string[]): Promise<{ name: string; text: string; print: string; hidden: number; unseen: boolean; personal: Detail[]; passwordLines?: Warnings['passwordLines']; passwordPlace?: true } | undefined> {
    if (!this.safe()) return;
    const run = this.run, read = await this.look(path, only);
    if (typeof read === 'string' || !this.safe() || run !== this.run) return;
    const { name, text, hidden } = read;
    return { name, text, hidden, print: digest(text), unseen: unseen(name + text), ...reasons(path, text) };
  }

  /** Whether notes may be given out now. For the moment right before something is sent, with nothing awaited in between. */
  safe(): boolean { try { return !!this.gate?.chosen && this.onDisk(); } catch { return false; } }

  /** The open questions as of now, right after `renamed` too, also while the finder is off. It answers without waiting and reads no note. Fails if the vault's list cannot be read. */
  doubts(): Question[] {
    if (!this.gate) return [];
    // Another program can take what was followed to a new place, and Obsidian says so only later.
    if (!this.checked || this.gate.questions.some(one => !one.unknown)) this.check();
    return structuredClone(this.gate.questions);
  }

  /**
   * Whether at least one note in this folder may be used, as far as is known now, so that its name may go to an AI. It answers without waiting and reads nothing.
   * A note that is new, or changed since it was read, does not count until it was read again. It does not look at the disk, so `safe` still comes last.
   */
  holds(folder: string, only?: string[]): boolean {
    try {
      const { gate } = this, plain = (path: string) => path.normalize('NFC').replace(/^\/+|\/+$/g, ''), key = JSON.stringify(only ?? null);
      if (!gate?.chosen) return false;
      if (!this.checked) this.check();
      if (gate.questions.length) return false;
      let all = this.holding.get(key);
      if (!all) {
        this.holding.set(key, all = new Set());
        for (const path of this.index.paths) if (gate.allows(path, only) && this.there.has(path) && !this.waiting.has(path) && path !== this.reading) for (let at = plain(path); at && !all.has(at); at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) all.add(at);
      }
      return all.has(plain(folder));
    } catch { /* The vault's list could not be read. */ }
    return false;
  }

  /**
   * Whether all that the exclusions name, and all that the list has in it, is still on the disk, and no question is open. If another program renames a folder,
   * Obsidian lists the new one first and drops the old one later. Fails if the disk cannot be read.
   * What an exclusion names asks at once. Something inside it does not: if he renames a note there himself, the disk can be a moment ahead of the list. It asks once that has lasted too long.
   */
  private onDisk(): boolean {
    const { gate } = this;
    if (!gate) return false;
    if (!this.checked) this.check();
    if (gate.questions.length) return false;
    const all = [...gate.named];
    let gone: Set<string>;
    try { gone = this.gone(all.flatMap(([, now]) => [...now.folders, ...now.notes, ...now.inside])); } catch { throw new Error(NO_LIST); }
    for (const known of this.accepted.values()) for (const path of known) if (!gone.has(path)) known.delete(path);
    if (!gone.size) { this.behind.clear(); return true; }
    // Obsidian may know by now.
    this.check();
    if (gate.questions.length) return false;
    const now = performance.now(), before = this.behind, late = this.options.patience ?? PATIENCE;
    this.behind = new Map();
    let ask = false;
    for (const [raw, one] of gate.named) {
      const inner = one.inside.filter(path => gone.has(path) && !this.accepted.get(formOf(raw))?.has(path));
      for (const path of inner) this.behind.set(path, before.get(path) ?? now);
      if (![...one.folders, ...one.notes].some(path => gone.has(path)) && !inner.some(path => now - this.behind.get(path)! >= late)) continue;
      this.memory.gone(raw, [...one.folders, ...one.notes, ...one.inside].filter(path => gone.has(path)));
      this.lost.set(formOf(raw), inner);
      ask = true;
    }
    if (!ask) return !this.behind.size;
    this.behind.clear();
    this.forget();
    this.check();
    return !gate.questions.length;
  }

  private gone(paths: string[]): Set<string> {
    const list: unknown = this.shelf.gone(paths);
    // Anything but a list says nothing, and least of all that everything is there.
    if (!Array.isArray(list)) throw new Error(NO_LIST);
    return new Set(list);
  }

  /** The exclusions that name nothing. While there is one, nothing is known. Once there is none, everything is read again. */
  private check() {
    let folders: string[], there: Set<string>;
    // The error of the vault could name a note, so it is not passed on.
    try { there = new Set(this.shelf.notes()); folders = [...this.shelf.folders()]; } catch { this.broken = true; throw new Error(NO_LIST); }
    this.broken = false;
    this.holding.clear();
    this.there = there;
    this.gate!.listed = this.there;
    let missing = this.gate!.unsure(folders, this.there);
    // A new place is only known if it is there on the disk too.
    const followed = missing.length ? this.memory.followed() : [];
    if (followed.length) {
      let gone: (path: string) => boolean;
      try { const paths = this.gone(followed.flatMap(([, paths]) => paths)); gone = path => paths.has(path); } catch { gone = () => true; }
      for (const [raw, paths] of followed) this.memory.gone(raw, paths.filter(gone));
      missing = this.gate!.unsure(folders, this.there);
    }
    this.checked = true;
    this.tell();
    if (!this.gate!.chosen) return missing;
    if (missing.length) { if (!this.empty) this.forget(); this.waiting.clear(); this.checked = true; }
    else if (this.empty) {
      this.empty = false;
      for (const path of this.there) if (this.gate!.allows(path)) this.waiting.add(path);
      this.start();
    }
    return missing;
  }

  private unlist(path: string) { this.holding.clear(); this.index.drop(path); this.cards.delete(path); }

  private forget() {
    this.run++;
    this.index = new SplitIndex();
    this.cards.clear();
    this.waiting.clear();
    this.late.clear();
    this.reading = undefined;
    this.there.clear();
    this.holding.clear();
    this.empty = true;
    this.checked = this.looked = this.broken = false;
  }

  private start() {
    if (this.work || this.broken || !(this.waiting.size || (this.gate && !this.checked))) return;
    const work = this.fill().catch(() => { this.broken = true; }).finally(() => {
      if (this.work === work) this.work = undefined;
      this.start();
    });
    this.work = work;
  }

  /** One note after another, and never for long, so that typing stays smooth. */
  private async fill() {
    const pause = this.options.pause ?? (() => new Promise<void>(done => setTimeout(done)));
    await null; // Many notes can change at once, and one check is enough for all of them.
    let since = performance.now();
    for (let path = this.first(); path !== undefined || !this.checked; path = this.first()) {
      if (!this.gate) return;
      // What is waiting stays, if the list cannot be read. An exclusion that is gone clears it.
      if (!this.checked) { this.check(); continue; }
      // Before anything new is read. A folder with a new name could be an excluded one.
      if (!this.looked) { this.looked = true; try { this.onDisk(); } catch (error) { this.looked = false; throw error; } if (this.behind.size) { this.looked = false; await moment(); } continue; }
      if (path === undefined) return;
      this.waiting.delete(path);
      const run = this.run;
      this.reading = path;
      const read = await this.look(path);
      if (run === this.run) {
        const late = read === 'late' ? (this.late.get(path) ?? 0) + 1 : 0;
        if (late) this.late.set(path, late); else this.late.delete(path);
        if (typeof read !== 'string') { this.index.put(path, read.name, read.text, read.chat); this.cards.set(path, cardOf(path, read.text)); }
        else { this.unlist(path); if (late && late < TRIES) this.waiting.add(path); }
        this.reading = undefined;
        this.holding.clear();
      }
      if (performance.now() - since > SLICE) { await pause(); since = performance.now(); this.checked = false; }
    }
  }
  private first(): string | undefined { return this.waiting.values().next().value; }

  /** The only place where a note is read. Its path decides first, then its properties, and its keys are gone before anything else sees it. */
  private async look(path: string, only?: string[]): Promise<Read | 'excluded' | 'unreadable' | 'late'> {
    const gate = this.gate;
    try {
      if (!gate || (!this.checked && this.check().length) || !gate.allows(path, only)) return 'excluded';
      if (!this.there.has(path)) return 'unreadable';
      let kind: Kind = 'unreadable';
      const may = (properties: string | null | undefined) => { kind = judge(properties, this.options.parseYaml); return this.fits(kind, gate); };
      const text = await this.read(path, may);
      // Judged again by the text itself, in case the shelf looked at something else.
      if (text === null || !may(opening(text))) return (kind as Kind) === 'unreadable' ? 'unreadable' : 'excluded';
      const name = hideKeys(nameOf(path)), body = hideKeys(text);
      return { name: name.text, text: body.text, hidden: name.keys + body.keys, ...((kind as Kind) === 'chat' && { chat: true as const }) };
    } catch (error) { return error === LATE ? 'late' : 'unreadable'; }
  }

  /** Fails if it takes too long. An answer after that counts for nothing, and the rest of the note is not read any more. */
  private async read(path: string, may: (properties: string | null | undefined) => boolean): Promise<string | null> {
    let over = false, timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, fail) => { timer = setTimeout(() => { over = true; fail(LATE); }, this.options.limit ?? LIMIT); });
    try { return await Promise.race([this.shelf.read(path, properties => !over && may(properties)), late]); } finally { clearTimeout(timer); }
  }

  private fits(kind: Kind, gate: Gate) { return kind === 'note' || (kind === 'chat' && gate.chats); }

  /** What a note is now, by its properties alone. The rest of it is not read. */
  private async kind(path: string): Promise<Kind> {
    let kind: Kind = 'unreadable';
    if (!this.there.has(path)) return kind;
    try { await this.read(path, properties => { kind = judge(properties, this.options.parseYaml); return false; }); } catch { return 'unreadable'; }
    return kind;
  }

  /** Fails if the vault's list cannot be read, because an empty list would look as if nothing fitted. */
  find(ask: Ask): Promise<Findings> { return this.search(ask, 0); }

  private async search(ask: Ask, tries: number): Promise<Findings> {
    const none: Findings = { state: 'off', missing: [], unreadable: [], building: false, broad: false, notes: [], refused: [] };
    const gate = this.gate;
    this.tell();
    if (!gate?.chosen) return none;
    const missing = this.check();
    if (missing.length) return { ...none, state: 'confirm', missing, unreadable: missing.filter(raw => gate.unreadable.has(raw)), questions: gate.questions };

    this.start(); // After a failure something may still be waiting.
    if (tries >= SEARCHES) return { ...none, state: 'checking' };

    // The list is a moment behind. Mostly it becomes a question, but not if the disk says something else each time.
    const again = async () => { if (this.behind.size || tries) await moment(); return this.search(ask, tries + 1); };
    if (!this.onDisk()) return again();
    // The gate of this run, because the finder can be closed or changed at every wait below.
    const run = this.run, building = !!this.work, only = ask.agent?.folders, may = (path: string) => gate.allows(path, only);
    const terms = asked(ask.question), noSubject = idle(ask.question), weights = new Map([...terms.keys()].map(term => [term, this.index.weight(term)]));
    const subject = (term: string) => !noSubject(words(terms.get(term) ?? '')[0] ?? '');
    const removed = new Set(ask.removed), seen = new Set<string>(ask.chat ? [ask.chat] : []), notes: Found[] = [], refused: string[] = [];
    // Something that is no number leaves no room, rather than room without end.
    const room = ask.room ?? LIMITS.all;
    let left = room > 0 ? Math.min(room, LIMITS.all) : 0;

    const take = async (path: string, from: From, reason: string, saw?: string, shown?: (read: Read) => boolean, about?: (read: Read) => Whose | undefined): Promise<boolean> => {
      if (seen.has(path) || removed.has(path)) return false;
      seen.add(path);
      const read = await this.look(path, only), handed = from === 'always' || from === 'added' || from === 'last';
      if (run !== this.run) return false;
      if (typeof read === 'string') {
        // A note outside an agent's folders may still be used in chats.
        if (may(path) && this.index.has(path)) {
          this.unlist(path);
          // It may only have been in the middle of being saved.
          if (read !== 'excluded') { this.waiting.add(path); this.start(); }
        }
        if (!handed) return false;
        if (read === 'excluded') { refused.push(path); return false; }
        notes.push({ path, name: hideKeys(nameOf(path)).text, from, reason, state: 'left-out', why: 'unreadable', personal: [], parts: [], text: '', size: 0, whole: 0, shortened: false, hidden: 0, unseen: false, origin: 'unknown', print: '' });
        return true;
      }
      if (shown && !shown(read)) return false;
      // By what it says now, not by what it said when it was indexed.
      const him = about?.(read);
      if (about && !him) return false;
      if (him) reason = him.reason;
      const print = digest(read.text), { personal, ...password } = reasons(path, read.text), known = saw === print;
      const full = notes.length >= LIMITS.notes || left < Math.min(LEAST, read.text.length);
      let why = him?.why === 'other-person' ? him.why : from === 'always' && !known ? 'changed' as const : personal.length && !known ? 'personal' as const : him?.why ? him.why : full ? 'no-room' as const : undefined;
      let chosen = chooseParts(read.text, Math.min(LIMITS.note, why ? LIMITS.note : left), weights);
      // Nothing but marks for what is missing is no text.
      if (!why && chosen.shortened && !chosen.parts.some(part => part.text.replaceAll('[…]', '').trim())) { why = 'no-room'; chosen = chooseParts(read.text, LIMITS.note, weights); }
      if (!why) left -= chosen.text.length;
      notes.push({ path, name: read.name, from, reason, state: why ? 'left-out' : 'included', ...(why && { why }), personal, ...password, ...chosen, size: chosen.text.length, whole: read.text.length, hidden: read.hidden, unseen: unseen(read.name + read.text), origin: originOf(read.text), print });
      return true;
    };

    if (!ask.agent) for (const { path, print } of ask.always.slice(0, LIMITS.always)) await take(path, 'always', 'always included', print);
    const marked = notes.length > 0;
    for (const { path, print } of ask.added) await take(path, 'added', 'added by you', print);
    for (const { path, print } of ask.last) await take(path, 'last', 'sent with your last question', print);

    // A question about himself names no subject, so there is nothing to search for.
    const self = isBroadAboutMe(ask.question);
    if (self) {
      if (!marked && !ask.agent) {
        let taken = 0;
        for (const { path, about } of await this.likely(ask, may, gate)) {
          if (run !== this.run || taken >= LIMITS.suggested || notes.length >= LIMITS.notes) break;
          if (await take(path, 'self', '', undefined, undefined, about)) taken++;
        }
      }
    } else {
      const all = await this.candidates(ask, terms, subject, may, gate);
      const own = all.filter(one => !this.index.chats.has(one.path)), chats = all.filter(one => this.index.chats.has(one.path));
      let taken = 0;
      const fill = async (list: typeof all, most: number) => {
        while (list.length && run === this.run && taken < most && notes.length < LIMITS.notes) {
          const { path, from, reason, terms: found } = list.shift()!;
          // The note may have changed since it was indexed. Then its reason may no longer hold.
          const holds = ({ name, text }: Read) => {
            if (from !== 'words' && from !== 'self') return true;
            if (from === 'self' && (!whose(cardOf(path, text), ask.me)?.mine || originOf(text) !== 'unknown')) return false;
            const now = asked(from === 'self' ? text : `${name}\n${text}`);
            return found.some(term => subject(term) && now.has(term));
          };
          if (await take(path, from, reason, undefined, holds)) taken++;
        }
      };
      // Notes first. Saved chats get the places they leave, and one place in any case, so chats never push out more than that.
      await fill(own, LIMITS.suggested - (chats.length ? 1 : 0));
      await fill(chats, LIMITS.suggested);
      await fill(own, LIMITS.suggested);
    }
    // What may be used changed in the meantime, so nothing from before counts.
    if (run !== this.run || !this.onDisk() || run !== this.run) return again();
    if (this.broken) throw new Error(NO_LIST);
    return { state: 'ready', missing: [], unreadable: [], building, broad: self && !marked && !ask.agent, notes, refused };
  }

  /** Notes that could be about him: first those that look like his, then those that may be about someone else, then what many notes link to. */
  private async likely(ask: Ask, may: (path: string) => boolean, gate: Gate) {
    const run = this.run, usable = (path: string) => this.index.has(path) && may(path) && path !== ask.chat && !ask.removed.includes(path);
    const out: { path: string; about: (read: Read) => Whose | undefined; rank: number }[] = [], seen = new Set<string>();
    for (const [path, card] of this.cards) {
      const said = usable(path) && whose(card, ask.me);
      if (said) { out.push({ path, about: read => whose(cardOf(path, read.text), ask.me), rank: said.mine ? 0 : said.why === 'unsure' ? 1 : 2 }); seen.add(path); }
    }
    // A folder of other people's resumes must not fill the list.
    out.sort((a, b) => a.rank - b.rank || (a.path < b.path ? -1 : 1));
    out.splice(out.filter(one => one.rank < 2).length + OTHERS);
    // Notes before saved chats, so that chats only get the places notes leave.
    out.sort((a, b) => Number(this.index.chats.has(a.path)) - Number(this.index.chats.has(b.path)));
    if (out.length >= LIMITS.suggested) return out.slice(0, LIMITS.suggested * 2);
    // Only links from notes that may be used themselves.
    const from = new Map<string, string[]>();
    for (const path of this.index.paths) if (usable(path)) for (const to of Object.keys(this.shelf.links(path))) if (to !== path && !seen.has(to) && usable(to)) { const sources = from.get(to); if (sources) sources.push(path); else from.set(to, [path]); }
    let centrals = 0;
    for (const [path, sources] of [...from].filter(([, all]) => all.length >= CENTRAL).sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1)).slice(0, CENTRALS * 2)) {
      let links = 0;
      // Their properties can be newer than the index.
      for (const source of sources.slice(0, SOURCES)) { if (this.fits(await this.kind(source), gate)) links++; if (run !== this.run) return []; }
      if (links < CENTRAL) continue;
      const reason = `${links}${sources.length > SOURCES ? ' or more' : ''} notes link to it`;
      out.push({ path, about: read => cardOf(path, read.text).person ? { mine: false, why: 'other-person', reason: `${OTHER}, ${reason}` } : { mine: false, why: 'unsure', reason }, rank: 3 });
      if (++centrals >= CENTRALS) break;
    }
    return out;
  }

  private async candidates(ask: Ask, terms: Map<string, string>, subject: (term: string) => boolean, may: (path: string) => boolean, gate: Gate) {
    const found = new Map<string, { path: string; score: number; from: From; reasons: string[]; terms: string[] }>();
    const usable = (path: string) => this.index.has(path) && may(path);
    const add = (path: string, score: number, from: From, reason: string, matched: string[] = []) => {
      if (!usable(path) || path === ask.chat) return;
      const one = found.get(path);
      if (one) { one.score += score; one.reasons.push(reason); one.terms.push(...matched); if (from === 'named' || (from === 'linked' && one.from === 'words')) one.from = from; }
      else found.set(path, { path, score, from, reasons: [reason], terms: [...matched] });
    };

    // Only his own question can name a note, never an answer or an earlier turn.
    const spoken = ` ${words(ask.question).join(' ')} `, linked = new Set([...ask.question.matchAll(/\[\[([^\]|#\n]+)/g)].map(m => words(nameOf(m[1]!)).join(' ')));
    // A title of numbers and words for working with them is not named by a sum. A whole date is a name all the same.
    const noSubject = idle(ask.question);
    for (const path of this.index.paths) {
      const base = nameOf(path), name = words(base), title = name.join(' ');
      const dated = /^\d{4}-\d{2}-\d{2}$/.test(base) && new RegExp(`(?<![\\p{N}-])${base}(?![\\p{N}-])`, 'u').test(ask.question);
      if (name.length && (dated || linked.has(title) || (name.length > 1 && !name.every(word => stopped(word) || noSubject(word)) && spoken.includes(` ${title} `)))) add(path, 2, 'named', 'named in your question');
    }

    const near = await this.linked(ask, usable, gate);
    // A second topic may live only in memory. A clear personal question can
    // still match the user's own profile on its first topic. Leave ordinary
    // notes on the usual thresholds; recheck ownership and text in holds.
    const topics = profileTopics(ask);
    const run = this.run;
    // Notes and saved chats each have their own best match, so a chat that repeats the question cannot set the bar for notes.
    for (const index of [this.index.notes, this.index.chats]) {
      const matches = index.search(terms.keys(), may, subject);
      let best = matches[0]?.score ?? 1;
      // If the bar would leave something out, it has to come from a file that may be used now: properties can be newer than
      // the index. Otherwise nothing is read for it.
      if (matches.some(match => match.score < best * WEAK_SCORE)) {
        best = 1;
        for (const match of matches) {
          const fits = this.fits(await this.kind(match.path), gate);
          if (run !== this.run) return [];
          if (fits) { best = match.score; break; }
        }
      }
      for (const match of matches) {
        const link = near.get(match.path);
        if (match.share < WEAK_SHARE || (((match.passing && match.share < 1) || match.score < best * WEAK_SCORE) && !link)) {
          const card = topics.size && !found.has(match.path) && this.cards.get(match.path);
          if (card && whose(card, ask.me)?.mine) {
            const matched = match.terms.filter(term => topics.has(term));
            if (matched.some(subject)) add(match.path, match.score / best, 'self', `your profile mentions ${matched.map(term => terms.get(term)).join(', ')}`, matched);
          }
          continue;
        }
        add(match.path, match.score / best * Math.min(1, match.share + 0.3), 'words', `mentions ${match.terms.map(term => terms.get(term)).join(', ')}`, match.terms);
        if (link && link.score === STEP) add(match.path, STEP, 'words', link.reason);
      }
    }
    for (const [path, { score, reason }] of near) if (score > STEP) add(path, score, 'linked', reason);
    return [...found.values()].sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1)).map(({ reasons, ...rest }) => ({ ...rest, reason: reasons.join(', ') }));
  }

  /** Links to and from the chat, and one step further. A note that may not be used is never a step. Its properties are read again first, because they can be newer than the index. */
  private async linked(ask: Ask, usable: (path: string) => boolean, gate: Gate) {
    const near = new Map<string, { score: number; reason: string }>(), { chat } = ask;
    if (!chat || ask.agent || gate.excluded(chat)) return near;
    const run = this.run, own = await this.kind(chat);
    if (run !== this.run || own === 'excluded' || own === 'unreadable') return near;
    for (const [path, count] of Object.entries(this.shelf.links(chat))) if (path !== chat && usable(path) && count > (ask.written[path] ?? 0)) near.set(path, { score: LINKED, reason: 'linked from this chat' });
    for (const path of this.index.paths) if (path !== chat && !near.has(path) && usable(path) && this.shelf.links(path)[chat]) near.set(path, { score: LINKING, reason: 'links to this chat' });
    for (const path of [...near.keys()]) {
      const fits = this.fits(await this.kind(path), gate);
      if (run !== this.run) return new Map<string, { score: number; reason: string }>();
      if (!fits) { near.delete(path); continue; }
      const further = Object.keys(this.shelf.links(path));
      // A list of all notes says nothing about a subject.
      if (further.length <= HUB) for (const next of further) if (next !== chat && usable(next) && !near.has(next)) near.set(next, { score: STEP, reason: 'one link further from this chat' });
    }
    return near;
  }
}

/**
 * Puts notes into one block that their text cannot close, because its name depends on all of it.
 * Only names, origins and texts go in. The caller says outside the block what it is.
 * A note that is left out has its text for the screen, so it is refused here, whoever calls.
 */
export function asBlock(notes: Pick<Found, 'state' | 'name' | 'origin' | 'text' | 'shortened'>[]) {
  if (notes.some(note => note.state !== 'included')) throw new Error('A note that is left out cannot be sent.');
  const from = { ai: 'saved from another AI', website: 'saved from a website', unknown: 'origin not known' };
  const body = notes.map(({ name, origin, text, shortened }, i) => ({ head: `Note ${i + 1}: ${JSON.stringify(name)} (${from[origin]}${shortened ? ', only parts of it' : ''})`, text }));
  const tag = `notes-${digest(JSON.stringify(body)).slice(0, 16)}`;
  return `<${tag}>\n${body.map(({ head, text }, i) => `<${tag}-${i + 1}>\n${head}\n${text}\n</${tag}-${i + 1}>`).join('\n')}\n</${tag}>`;
}
