import type { Ask, Detail, Findings, Found } from './index';

/**
 * The one way for a chat, an agent or a call to get notes. It can only narrow what the user allowed.
 * Types only, so that every part can be built against them at the same time.
 */

/**
 * Who asks, and the AI that would get the text. `folders` are an agent's own, and only ever narrow.
 * `model` is the one that would get it. An AI the user added gets nothing without it, because its model can be one of Perplexity's.
 */
/** An agent gets only its `folders`. `whole` (only ever `true`) is the one way to say that it has the whole vault, within his note settings. */
export interface Who { kind: 'chat' | 'agent' | 'call' | 'draft'; ai: string; model?: string; folders?: string[]; whole?: true }

/** 'not-chosen': nothing chosen yet. 'confirm': an exclusion no longer names what it did. 'checking': the vault just changed, and he can try again in a moment; no error. 'ai': this AI may not get notes.
 * 'plugin-folder': Crosscheck cannot read its own folder in the vault, so it cannot tell which questions are open. He has none to answer then, and each new try looks again.
 * 'restart': question files changed outside this session or could not be verified. Show RESTART from sentences.ts. */
export type Refusal = 'not-chosen' | 'confirm' | 'plugin-folder' | 'restart' | 'checking' | 'ai' | 'folder' | 'excluded' | 'missing' | 'unreadable';

/**
 * `print` is the fingerprint of the text with its keys hidden. It stays the same if only the policy or a hidden key changes,
 * so whoever compares has to compare the whole verdict and the raw text too.
 * With `hidden` above 0 or a changed text, a note may never be edited in that run. Go by `hidden > 0`, never by `use`:
 * a note that is 'left-out' can have hidden keys too.
 */
export type Verdict =
  | { use: 'yes'; print: string; text: string; hidden: 0 }
  | { use: 'keys-hidden'; print: string; text: string; hidden: number }
  /** Usable after the user has seen the text and added the note. An agent does not get it at all, unless he adds it for that run. */
  | { use: 'left-out'; why: 'personal'; details: Detail[]; print: string; text: string; hidden: number }
  | { use: 'no'; why: Refusal };

/** All answer at once, read no text and change nothing that is allowed. */
export interface Policy {
  /**
   * Before a note is read: its path, the folders and the AI. A yes only allows reading on this computer. It is never permission to send a note, show it to an AI or store anything from it.
   * It asks no disk. If another program moved a note out of an excluded folder, it can say yes until Obsidian has noticed. So everything that goes out needs `watch` or `still` right before, and everything that is stored needs `stillForUser`. All three look at the disk.
   */
  mayRead(path: string, who: Who): { use: 'yes' } | { use: 'no'; why: Refusal };
  /**
   * Before the name of a folder goes to an AI. Only a folder exactly as the vault lists it, and only if the finder has read a note in it that may be used. Until then, and whenever that cannot be told, the answer is no.
   * Only an agent may receive the name of an empty folder, and only if that exact folder was chosen for it. Choosing a parent does not count. Neither Obsidian nor the disk may have a note in it or below. The disk check stops at 1,000 names, and above that the answer is no.
   * A note that is excluded, opted out or cannot be read is a note, so its folder is not empty.
   */
  mayName(folder: string, who: Who): { use: 'yes' } | { use: 'no'; why: Refusal };
  /**
   * On the text that was just read. Asks `mayRead` too. For `watch` only the last answer about a note counts, whoever asked.
   * That a note may be about someone else ('other-person' and 'unsure' in `find`) only matters for a question about the user, so it changes nothing here.
   */
  mayUse(path: string, text: string, who: Who): Verdict;
}

/**
 * What an agent run is about to send: a note with the print `mayUse` gave, or the name of a folder.
 * `added` only if he added this note to this run himself. A note that is 'left-out' needs it, and has to be opened for this AI first.
 */
export type Checked = { path: string; print: string; added?: true } | { folder: string };

/**
 * All that a text holds from the vault, notes and names of folders. An empty list would be a yes without a look, so it is refused.
 * 'nothing' says that the text holds nothing from the vault, neither from a note nor the name of a folder. Whoever says it has to be sure of that.
 */
export type Watched = readonly [Checked, ...Checked[]] | 'nothing';

/** What the list showed for one note, or the whole text that was opened for this AI, exactly. */
export interface Kept { path: string; print: string; text: string }

export type Packed =
  /** `block` is the only text for the AI. `lead` is the sentence that stands outside it. */
  | { ok: true; lead: string; block: string; notes: { path: string; print: string }[]; /** To hand on as `stillAllowed`. The same check as in `watch`. */ still(): string | undefined }
  /** For the screen only. Nothing may be sent. */
  | { ok: false; changed: { path: string; why: Refusal | 'changed' }[] };

export interface Connector extends Policy {
  /** Only right before an agent writes one more new note into a folder where this same run made the first ones. `ours` are those notes as on the disk now. */
  mayFill(folder: string, ours: readonly { path: string; text: string }[], who: Who): boolean;
  /** The list for the screen. Reads nothing if this AI may not get notes. Fails with NO_LIST if the vault's list cannot be read, and everything else then says 'unreadable'. */
  find(who: Who, ask: Omit<Ask, 'agent'>): Promise<Findings & { refusal?: Refusal }>;
  /** For every rename Obsidian tells of, of a folder and of a note, not of other files, in the order they come and also while no AI may get notes. */
  renamed(from: string, to: string): void;
  /** For every note Obsidian says is new, changed or gone, and every folder that is new or gone, also while no AI may get notes. Nothing else tells the finder. After a renamed note come both of its paths. */
  changed(path: string): void;
  /**
   * He says that an exclusion is right as the question says. `shown` is the `print` of the question that was on the screen when he pressed, never of a new one.
   * True once it is saved. False if it can only be corrected or removed, or if the question is another one or closed by now. Fails with NOT_SAVED if it could not be saved, and then the question stays open.
   */
  confirm(entry: string, shown: string): Promise<boolean>;
  /**
   * He took the places in the question's `now` over into his exclusions. Call it once that is saved. True, false and NOT_SAVED as for `confirm`.
   * Also false if the question is `unknown`, or if his exclusions do not have every one of those places.
   */
  corrected(entry: string, shown: string): Promise<boolean>;
  /** He took the exclusion out of his list, was told that the notes it covered may be found then, and gives it up. Call it once that is saved. True, false and NOT_SAVED as for `confirm`. Also false while his list still has it, also written with other capitals or "./". "X/" is another exclusion than "X", because it means only the folder. */
  drop(entry: string, shown: string): Promise<boolean>;
  /** The whole text as the user may see it, before he adds or marks it. */
  open(who: Who, path: string): Promise<{ name: string; text: string; print: string; hidden: number; unseen: boolean; personal: Detail[] } & Pick<Found, 'passwordLines' | 'passwordPlace'> | undefined>;
  /** The same for the user alone: to mark a note in the settings, or to remember something from it. No AI is about to get it, so it never counts as opened for one. */
  openForUser(path: string): ReturnType<Connector['open']>;
  /**
   * The last step before anything from a note is stored. It answers at once and reads no text: undefined if the note may be used now and is exactly what `openForUser` showed with this print, otherwise a sentence that names no note.
   * It checks the same as `still` and ends with the same look at the disk, so wait for nothing after it. It counts for no AI. Any change of what is allowed, and any print that `openForUser` did not give, is a no.
   * It can also say no because something else read the note at the same moment. Then `openForUser` once more is enough.
   */
  stillForUser(path: string, print: string): string | undefined;
  /** Whether a note may be used now, as far as that can be told without reading it. No AI is asked about. */
  standing(path: string): 'yes' | Refusal;
  /**
   * Whether nothing is given out for a moment, because the disk is ahead of Obsidian's list inside an exclusion, for example right after a rename. It ends by itself or becomes a question.
   * For the screen, after `open` or `openForUser` gave nothing. It looks at the disk, so not for every note of a list. `pack` says 'checking' itself.
   */
  checking(): boolean;
  /** Checks everything again and gives the exact text to send. Without notes it gives the sentence that says so, and an empty block. That is a yes for this text only: one that was built before from notes may never go with it. `room` is as in `find`. */
  pack(who: Who, kept: Kept[], room?: number): Promise<Packed>;
  /**
   * For an agent run, called once before its first `mayRead`. What it returns is asked right before the text leaves, as `stillAllowed`:
   * with the notes `mayUse` and the folders `mayName` allowed, it says why they may not go, or undefined. It answers at once and reads no text. It asks the disk about each of these notes, and last whether the excluded folders are still there, so call it last, wait for nothing after it, and do not call it while he types.
   * Any choice that changed since `watch` stops it, also one that was taken back. With 'nothing' only that counts.
   * For a folder, at least one note in it that lets its name out has to be on the disk as it was read. An empty one explicitly chosen for this agent is looked at again: it has to be a real folder behind no link, still without any note in it or below.
   * Every note has to be what the finder read last, with its keys. If the finder is behind, the run is refused until it has read the note again.
   * It counts as changed from Obsidian's event on, or if its file has another size, time or number, also if the text is the same. So have the finder read each note (`openForUser`) right before `mayUse`.
   * An open question about an exclusion is in a file on this computer before anything from a note can go out. It can be lost in a power cut or a crash of the whole system in the moment of writing,
   * if it could not be written until Obsidian was closed, and either the older lists on the disk could not be renamed or emptied (no permission; a full disk is no problem) or his list has that exclusion no more by then,
   * or if another program deletes that file together with the ID in Obsidian's storage, or puts an older one back. If the older lists could only be emptied, a question in them about an exclusion that his list has no more is lost too. Then a folder that was renamed and replaced by another of the same name is not noticed.
   * The local ID is bound to a digest of the real plugin folder path and its file number. An old ID with no digest, a changed folder, or a failed check starts a new ID and asks about everything without sending those questions back.
   * If the folder stays unverifiable this repeats at each start. A clone with identical path and file number cannot be distinguished. Storage that keeps no ID uses a fallback based on the computer's name and folder when those can be read.
   * At startup, each unseen question from another computer is asked here for every overlapping exclusion, plus the original entry if still open. Equivalent spellings count once. Taking over a question does not send it back.
   * A new local move or loss renews the question even while it is open. Moves in one turn can share the last save. Losing this computer's file asks about every exclusion here and notifies other computers too.
   * An unreadable original must be renamed before replacement. If that fails, nothing is overwritten. An answer that fails verification is restored; if all disk operations then fail through shutdown, that restoration can be lost.
   * Later sync changes to question files stop use until restart. Only question-file names and disk metadata are checked, not their text. Missing, stale, overwritten or indistinguishable copies can still hide a change.
   * What stays unnoticed is a change in the moment between this last look and the send, or one the file system does not show in size, times or file number.
   */
  watch(who: Who): (checked: Watched) => string | undefined;
}

/** One part of what is sent beside the question. Notes are one; memory will be another. */
export interface ContextPart { name: 'notes' | 'memory'; block: string }
/** For `buildPacket`: the sentence first, then the parts, all outside the question. */
/** `pieces` are the names and texts in the parts, with the name the user knows each by. They are only used to tell him about characters that do not show. */
export interface SentContext { lead: string; parts: ContextPart[]; pieces?: { place: string; text: string }[] }

/** The list above Send. Each source of context gives one group, and the list draws them the same way. */
export interface ListRow {
  key: string;
  name: string;
  reason: string;
  size: number;
  state: 'included' | 'left-out';
  /** The one line below the name, in words for the screen. Without it, the reason stands there. */
  say?: string;
  open(): void;
  /** Only for an included row. */
  remove?(): void;
  /** Only for a row that is left out. Opens its text first if it was never seen. */
  add?(): void;
}
/** `say` is one sentence about the whole group. `actions` stay in reach when it has no rows. */
export interface ListGroup { id: 'notes' | 'memory'; label: string; rows: ListRow[]; say?: string; actions?: { label: string; run(): void }[] }
