import { existsSync, readdirSync, renameSync, readFileSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { digest } from '../agent-files/guard';
import { LIMITS } from '../context/index';
import { entryOf } from '../context/named';
import { saveFile } from './agent-log';

/** What the user chose about his notes. */
export interface Choice {
  /** Empty until he has chosen. Neither way to use notes is preselected. */
  scope: '' | 'off' | 'whole' | 'folders';
  folders: string[];
  excluded: string[];
  chats: boolean;
  /** Suggested notes start left out. */
  leftOut: boolean;
}
export interface Marked { path: string; print: string }
interface Saved extends Choice {
  /** The AI, with a print of where its text goes. If that changes, he has to allow it again. */
  ais: Record<string, string>;
  always: Marked[];
  /** Notes he took out of a chat, by the path of the chat. */
  removed: Record<string, string[]>;
  /** The name of the damaged file that he cleared, until he picks where notes come from. */
  cleared?: string;
}

const NONE: Saved = { scope: '', folders: [], excluded: [], chats: false, leftOut: false, ais: {}, always: [], removed: {} };
const formOf = (raw: string) => { const { key, folder } = entryOf(raw); return JSON.stringify(key ? [key, folder] : [raw]); };
/** Whether two exclusions mean the same, as the finder reads them: "private" and "./Private", but not "Private/", which is only the folder. */
export const sameForm = (a: string, b: string) => formOf(a) === formOf(b);

/** The last change could not be saved. Only Save again can restore access. */
export const UNSAVED = 'This could not be saved, so no AI gets notes. What you chose is still here: save it again.';
export const UNSAVED_BEFORE = 'Your last change here could not be saved before Obsidian closed, so no AI gets notes. Crosscheck loaded the last saved choices, not your failed change. Check the permissions and exclusions below before you press Save again.';
export const UNREADABLE = "Crosscheck can't read your choices for notes, so no notes are used.";
export const INACCESSIBLE = "Crosscheck can't open its private folder on this computer. No notes are used.";
export const MISSING = 'missing';
export const hasQuestions = (folder: string) => readdirSync(folder).some(name => /^note-questions-.*\.json$/i.test(name));

const KEPT = /^notes-damaged-.+\.json$/;

export interface RulesHost {
  /** The private folder on this computer, outside the vault. Empty if it was never made. Throws if there cannot be one. */
  folder(make: boolean): string;
  /** Where the text of an AI goes, or undefined if there is no such AI. */
  target(ai: string): string | undefined;
  /** After every change of what is allowed, also one that takes something away and could not be saved. */
  changed(): void;
  /** Remembers, in another place than the file, that the last change is not in the file. Without it a restart would bring back what he took away. */
  unsaved?: { get(): boolean; set(on: boolean): void };
  existed?: { get(): boolean; set(on: boolean): void };
  questionsExist?(): boolean;
  /** Throws before an exclusion edit, wider access or queued retry can change the list. */
  checkQuestions?(): void;
}

/**
 * Kept on this computer only, never in the vault, so that no note and no synced file can allow anything.
 * What allows more counts once it is on the disk. What takes something away counts before that.
 * If it cannot be saved, no AI gets anything until it can.
 */
export class NoteRules {
  /** What counts. */
  private saved?: Saved;
  /** What he chose, if that could not be saved. */
  private wanted?: Saved;
  get pendingSave() { return !!this.wanted; }
  /** Why nothing may be used, as a sentence for the screen. */
  problem = '';
  /** Whether a damaged list held more notes than may be marked. */
  cut = false;
  private count = 0;
  private listeners = new Set<() => void>();
  constructor(private host: RulesHost) {}

  /** Only ever goes up. A mark for always, a note taken out of a chat, or whether notes start left out allows nothing new, so those do not count here. */
  version() { return this.count; }
  /** For what is not kept here: another address, program or model of an AI, or another folder of Crosscheck. */
  touch() { this.count++; this.host.changed(); this.emit(); }

  load() {
    this.problem = '';
    this.cut = false;
    this.saved = this.wanted = undefined;
    try {
      const folder = this.host.folder(false), value = folder ? readChoices(folder) : undefined;
      if (value === undefined) {
        const kept = folder && lastKept(folder);
        this.saved = afresh(kept || (this.host.existed?.get() || this.host.questionsExist?.() ? MISSING : ''));
      }
      else if (!valid(value)) throw new Error(UNREADABLE);
      else { this.cut = value.always.length > LIMITS.always; this.saved = { ...value, always: value.always.slice(0, LIMITS.always) }; }
      if (value !== undefined || this.saved.cleared) this.host.existed?.set(true);
      if (this.host.unsaved?.get()) { this.wanted = this.saved; this.saved = closed(this.saved); this.problem = UNSAVED_BEFORE; }
    } catch (error) {
      this.saved = this.wanted = undefined;
      this.problem = error instanceof Error && error.message === UNREADABLE ? UNREADABLE : INACCESSIBLE;
    }
    this.touch();
  }

  /** Unlike initial startup, recovery must not replace the current choices after a sync. */
  retryLoad() {
    this.host.checkQuestions?.();
    this.load();
  }

  /** Only for choices that cannot be read. The damaged file stays, under another name. */
  startAgain() {
    // It may be readable by now, and then nothing is cleared.
    this.retryLoad();
    if (this.problem !== UNREADABLE) return;
    let folder: string;
    try { folder = this.host.folder(false); } catch { throw new Error(INACCESSIBLE); }
    const now = new Date(), two = (n: number) => String(n).padStart(2, '0');
    const name = `notes-damaged-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}.json`, kept = path.join(folder, name);
    try { if (existsSync(kept)) throw new Error(); renameSync(file(folder), kept); } catch { throw new Error("The old file couldn't be kept under another name, so nothing was changed."); }
    try { saveFile(file(folder), afresh(name)); } catch {
      let back = true;
      try { renameSync(kept, file(folder)); } catch { back = false; }
      this.load();
      throw new Error(back ? "Your new choices couldn't be saved, so nothing was changed." : `Your new choices couldn't be saved. The old file is now called "${name}".`);
    }
    this.host.unsaved?.set(false);
    this.load();
  }
  /** The name of the file that was cleared, or nothing. */
  get cleared() { return this.shown.cleared ?? ''; }

  subscribe(changed: () => void) { this.listeners.add(changed); return () => { this.listeners.delete(changed); }; }
  private emit() { for (const listener of [...this.listeners]) listener(); }

  private save(change: Partial<Saved>, retry = false) {
    const { saved, wanted } = this;
    if (!saved) throw new Error(this.problem || UNREADABLE);
    // A later, unrelated save also writes the pending exclusions. While pending,
    // access is already closed. Ordinary revocations need no finder to take effect.
    if (wanted || change.excluded !== undefined || widens(saved, change)) this.host.checkQuestions?.();
    const next = { ...wanted ?? saved, ...change }, counts = !!wanted || Object.keys(change).some(it => !UNCOUNTED.includes(it));
    this.saved = narrower(saved, next);
    try {
      this.host.existed?.set(true);
      saveFile(file(this.host.folder(true)), next);
      // Preserve edits (including renamed paths) without authorizing the stale permissions.
      if (wanted && !retry) {
        this.wanted = next;
        this.saved = closed(this.saved);
        return;
      }
      if (wanted) this.host.unsaved?.set(false);
      this.saved = next;
      this.wanted = undefined;
      this.problem = '';
    } catch {
      this.wanted = next;
      this.saved = closed(this.saved);
      this.problem = UNSAVED;
      this.host.unsaved?.set(true);
      // The real error could hold a path.
      throw new Error(UNSAVED);
    } finally {
      if (change.always) this.cut = false;
      if (counts || this.wanted) this.touch(); else this.emit();
    }
  }

  /** What he chose, also if it could not be saved and does not count. */
  private get shown() { return this.wanted ?? this.saved ?? NONE; }
  get choice(): Choice { const { scope, folders, excluded, chats, leftOut } = this.shown; return structuredClone({ scope, folders, excluded, chats, leftOut }); }
  saveAgain() { if (this.wanted) this.save({}, true); }
  acknowledgeNone() { if (this.cleared && !this.shown.excluded.length) this.save({ cleared: undefined }); }
  choose(change: Partial<Choice>) {
    if (this.cleared && !change.excluded?.length && (change.scope === 'whole' || change.scope === 'folders')) {
      throw new Error('Add your exclusions first, or confirm that you have none.');
    }
    this.save(change.excluded?.length ? { ...change, cleared: undefined } : change);
  }

  /** Nothing is open until an AI is allowed. Fails if what is excluded cannot be told. */
  bounds() {
    if (!this.saved) throw new Error(this.problem || UNREADABLE);
    const { folders, excluded, chats, ais } = this.saved, scope = Object.keys(ais).some(ai => this.allowed(ai)) ? this.saved.scope : 'off';
    return structuredClone({ whole: scope === 'whole', folders: scope === 'folders' ? folders : [], excluded, chats });
  }

  private matches(choices: Saved | undefined, ai: string) {
    const target = this.host.target(ai);
    return target !== undefined && !!choices && Object.hasOwn(choices.ais, ai) && choices.ais[ai] === digest(target);
  }
  allowed(ai: string) { return this.matches(this.saved, ai); }
  /** Settings preview only. Pending choices never authorize a read or send. */
  pendingChoice(ai: string) { return this.matches(this.wanted, ai); }

  allow(ai: string, on: boolean) {
    const ais = { ...this.shown.ais }, target = this.host.target(ai);
    delete ais[ai];
    if (on) { if (target === undefined) throw new Error('There is no such AI any more.'); ais[ai] = digest(target); }
    this.save({ ais });
  }

  always() { return structuredClone(this.shown.always); }
  mark(path: string, print: string) {
    const others = this.always().filter(note => note.path !== path);
    if (others.length >= LIMITS.always) throw new Error(`You can mark up to ${LIMITS.always} notes. Take one out in the settings first.`);
    this.save({ always: [...others, { path, print }] });
  }
  unmark(path: string) { this.save({ always: this.always().filter(note => note.path !== path) }); }

  removed(chat: string) { const { removed } = this.shown; return Object.hasOwn(removed, chat) ? [...removed[chat]!] : []; }
  setRemoved(chat: string, paths: string[]) {
    const removed = { ...this.shown.removed };
    const before = this.removed(chat);
    if (before.length === paths.length && before.every((path, i) => path === paths[i])) return;
    if (paths.length) removed[chat] = [...new Set(paths)]; else delete removed[chat];
    this.save({ removed });
  }
  /** A renamed chat keeps what was taken out of it, and a renamed note stays out. */
  renamed(before: string, after: string) {
    const all = Object.entries(this.shown.removed);
    if (!all.some(([chat, paths]) => chat === before || paths.includes(before))) return;
    this.save({ removed: Object.fromEntries(all.map(([chat, paths]) => [chat === before ? after : chat, paths.map(it => it === before ? after : it)])) });
  }
}

const file = (folder: string) => path.join(folder, 'notes.json');
function readChoices(folder: string): unknown {
  const name = file(folder);
  try { if (!lstatSync(name).isFile()) throw new Error(INACCESSIBLE); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  const text = readFileSync(name, 'utf8');
  try { return JSON.parse(text); } catch { throw new Error(UNREADABLE); }
}
/** If Crosscheck stopped between the two steps of starting again, only the damaged file is there. */
const lastKept = (folder: string) => readdirSync(folder).filter(name => KEPT.test(name)).sort().at(-1) ?? '';
/** After a damaged file it is 'off' and not empty, so that open questions are still asked. */
const afresh = (cleared: string): Saved => ({ ...structuredClone(NONE), ...cleared && { scope: 'off', cleared } });

/** These allow nothing new. */
const UNCOUNTED = ['always', 'removed', 'leftOut'];
/** Only what stays out still counts. */
const closed = (saved: Saved): Saved => ({ ...saved, scope: 'off', folders: [], chats: false, ais: {} });

function widens(saved: Saved, change: Partial<Saved>) {
  // Clearing the recovery lock enables a grant. A rename can lose a chat's
  // previous exclusions too. Adding more notes to leave out is a revocation.
  const { removed } = change;
  return Object.hasOwn(change, 'cleared')
    || (removed && Object.entries(saved.removed).some(([chat, paths]) =>
      !Object.hasOwn(removed, chat) || paths.some(path => !removed[chat]!.includes(path))))
    || (change.scope === 'whole' && saved.scope !== 'whole')
    || (change.scope === 'folders' && (!saved.scope || saved.scope === 'off'))
    || change.folders?.some(folder => !saved.folders.includes(folder))
    || (change.chats && !saved.chats) || (change.leftOut === false && saved.leftOut)
    || (change.ais && Object.entries(change.ais).some(([ai, target]) => saved.ais[ai] !== target))
    || change.always?.some(note => !saved.always.some(old => old.path === note.path && old.print === note.print));
}

/** Only what both allow. */
function narrower(a: Saved, b: Saved): Saved {
  const both = (one: string[], two: string[]) => one.filter(it => two.includes(it)), either = (one: string[], two: string[]) => [...new Set([...one, ...two])];
  const none = [a, b].find(it => it.scope === '' || it.scope === 'off'), picked = [a, b].filter(it => it.scope === 'folders');
  return {
    scope: none ? none.scope : picked.length ? 'folders' : 'whole',
    folders: picked.length === 1 ? picked[0]!.folders : both(a.folders, b.folders),
    excluded: either(a.excluded, b.excluded), chats: a.chats && b.chats, leftOut: a.leftOut || b.leftOut,
    ais: Object.fromEntries(Object.entries(a.ais).filter(([ai, print]) => Object.hasOwn(b.ais, ai) && b.ais[ai] === print)),
    always: a.always.filter(one => b.always.some(it => it.path === one.path && it.print === one.print)),
    removed: Object.fromEntries(either(Object.keys(a.removed), Object.keys(b.removed)).map(chat => [chat, either(a.removed[chat] ?? [], b.removed[chat] ?? [])])),
  };
}

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(it => typeof it === 'string');
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
/** Everything has to be right. Half a list of exclusions would be worse than none. */
function valid(value: unknown): value is Saved {
  if (!record(value)) return false;
  const { scope, folders, excluded, chats, leftOut, ais, always, removed, cleared } = value;
  return ['', 'off', 'whole', 'folders'].includes(scope as string) && [folders, excluded].every(strings) && typeof chats === 'boolean' && typeof leftOut === 'boolean' && ['undefined', 'string'].includes(typeof cleared)
    && record(ais) && strings(Object.values(ais)) && record(removed) && Object.values(removed).every(strings)
    && Array.isArray(always) && always.every(it => record(it) && typeof it.path === 'string' && typeof it.print === 'string');
}
