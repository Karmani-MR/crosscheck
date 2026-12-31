import { existsSync, readdirSync, renameSync, readFileSync, lstatSync, openSync, closeSync, fsyncSync, writeFileSync, linkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest } from '../agent-files/guard';
import { LIMITS } from '../context/index';
import { covers, entryOf, keyOf } from '../context/named';
import { saveFile } from './agent-log';
import { DEFAULT_RECIPIENTS } from './note-defaults';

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
export const UNSAVED_BEFORE = 'Your last change here could not be saved before Obsidian closed, so no AI gets notes. What you tried to take away stays taken away. Nothing you tried to add was kept. Check the permissions and exclusions below before you press Save again.';
export const UNREADABLE = "Crosscheck can't read your choices for notes, so no notes are used.";
export const INACCESSIBLE = "Crosscheck can't open its private folder on this computer. No notes are used.";
export const MISSING = 'missing';
const DROPPED = 'An AI changed or its permission could not be verified. Its switch was turned off. Select it again only if you still want to allow it.';
const NOT_RECORDED = 'Crosscheck could not record what you took away, so notes are off. After saving again, choose where notes come from and which AIs get them, and check your exclusions and what you left out.';
const MARKER_FAILED = 'Crosscheck could not verify the recovery lock. All permissions were turned off. Save again before closing Obsidian or older permissions may return after restart.';
export const NOT_KEPT = 'Crosscheck could not save what you took away anywhere. It counts only while Obsidian stays open. After a restart your earlier permissions may be back, so check your notes settings then.';
const LOST = 'Crosscheck lost track of a rename or of something you took away, so notes are off. Before you turn them on again, check your permissions, your exclusions and what you left out in each chat.';
export const LOST_PROBLEM = 'Crosscheck could not keep track of what you took away, so no AI gets notes and nothing from before is offered. Save again, then choose from the start and check your exclusions.';
/** In the recovery lock, in place of what may be offered again: the record is not to be trusted. */
const LOST_MARK = '0'.repeat(64);
/** A rename that may not be in the file yet: the old path and the new one. */
export type Move = [from: string, to: string];
/** What a change takes away. It can only narrow what is in the file. */
export interface Taken {
  scope?: 'off' | 'folders'; folders?: string[]; excluded?: string[]; removed?: Record<string, string[]>;
  chats?: false; leftOut?: true; off?: string[]; unmark?: string[];
  /** After a lost record: no AI but these. */
  only?: string[];
  /** Paths he put back, which an earlier rename would otherwise take away again. */
  lifted?: Paths;
}
/** What the user gave back, to be taken out of the record once it is saved. */
interface Lift extends Paths { scope?: 'folders' | 'whole'; folders: string[]; chats?: true; leftOut?: false; ais: string[]; marks: string[] }
interface Paths { excluded?: string[]; removed?: Record<string, string[]> }
export type Kept = Move | Taken;
const STALE = 'Your saved choices or recovery lock changed. No AI gets notes here. Restart Obsidian and check your choices before saving again.';

/** Never store an address, name or credential in the local failure marker.
 * A legacy, unreadable or malformed marker still locks access, but verifies no choices. */
export function recoveryMarker(read: () => unknown, write: (value: string[] | null | true) => void) {
  return {
    version() { return digest(JSON.stringify(read() ?? null)); },
    get() {
      try {
        const value = read();
        if (value == null || value === false) return false;
        if (Array.isArray(value) && value.every(it => typeof it === 'string' && /^[a-f0-9]{64}$/.test(it))) return value as string[];
      } catch { /* Treat an unreadable marker as a lock. */ }
      return [] as string[];
    },
    set(on: boolean, pins: string[] = []) {
      try {
        write(on ? pins : null);
        const actual = read();
        if (on ? JSON.stringify(actual) === JSON.stringify(pins) : actual === null || actual === undefined || actual === false) return;
      } catch { /* Try a smaller lock, but do not report a successful write. */ }
      try { write(true); } catch { /* The caller warns that this lock may not survive a restart. */ }
      throw new Error(MARKER_FAILED);
    },
  };
}
export const hasQuestions = (folder: string) => readdirSync(folder).some(name => /^note-questions-.*\.json$/i.test(name));

const KEPT = /^notes-damaged-.+\.json$/;
const CHAT = 'perplexity';
const SETUP_FAILED = 'Whole-vault setup was not applied. Restart Obsidian and check your note settings.';
const setupPrint = (ai: string) => digest(JSON.stringify(['whole-vault-setup-v1', ai]));
const NOT_GRANTED = 'Perplexity was not allowed. Check your notes settings and review the warning again.';

export interface RulesHost {
  /** The private folder on this computer, outside the vault. Empty if it was never made. Throws if there cannot be one. */
  folder(make: boolean): string;
  /** First launch check only. Preserve a saved binding, never authorize it. */
  checkingChat?(): boolean;
  /** Where the text of an AI goes, or undefined if there is no such AI. */
  target(ai: string): string | undefined;
  /** Local to this vault and device. A legacy provider switch has no matching confirmation. */
  chatConsent?: { read(): unknown; write(value: string | null): void };
  /** Additional binding for recovery only. Undefined for a missing or locked switch. */
  pendingIdentity?(ai: string): string | undefined;
  /** Only verified, unmodified built-ins can opt in through initial setup. */
  defaultRecipient?(ai: string, reviewing: boolean): string | undefined;
  /** After every change of what is allowed, also one that takes something away and could not be saved. */
  changed(): void;
  /** Remembers, in another place than the file, that the last change is not in the file. Without it a restart would bring back what he took away. */
  unsaved?: { get(): boolean | string[]; set(on: boolean, pins?: string[]): void; version?(): string };
  existed?: { get(): boolean; set(on: boolean): void };
  /** Renames and take-aways that the file may not hold, in another place than the file. 'lost' if one could not be written. */
  moves?: { read(): unknown; write(value: Kept[] | 'lost' | null): void };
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
  /** Only while recovery is pending. Keep the disk choices too: a failed revoke
   * leaves the old file on disk, not the requested change. */
  private pins = new Map<string, string>();
  /** An observed mismatch can only be undone by a new grant. Reading a
   * permission never writes a file or calls back into the UI. */
  private denied = new Set<string>();
  private written?: string;
  private expectedMarker?: string;
  /** The record could not be written or read. Nothing from before is offered, and only a full save starts a new one. */
  private lost = false;
  /** What could not be written to the record. It still counts in this window. */
  private unrecorded: Kept[] = [];
  /** What he gave back in a change that is not saved yet. */
  private lifting?: Lift;
  /** The record as this window knows it. What another window adds to it makes this one stale. */
  private keptSeen = '';
  recoveryWarning = '';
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
    this.pins.clear();
    this.expectedMarker = undefined;
    this.recoveryWarning = '';
    this.lost = false;
    this.unrecorded = [];
    this.lifting = undefined;
    try {
      const folder = this.host.folder(false), value = folder ? readChoices(folder) : undefined;
      this.written = value === undefined ? undefined : digest(JSON.stringify(value));
      if (value === undefined) {
        const kept = folder && lastKept(folder);
        this.saved = afresh(kept || (this.host.existed?.get() || this.host.questionsExist?.() ? MISSING : ''));
      }
      else if (!valid(value)) throw new Error(UNREADABLE);
      else { this.cut = value.always.length > LIMITS.always; this.saved = { ...value, always: value.always.slice(0, LIMITS.always) }; }
      if (value !== undefined || this.saved.cleared) this.host.existed?.set(true);
      this.keptSeen = this.keptNow();
      const kept = this.readKept();
      const marker = this.host.unsaved?.get();
      this.lost = kept === 'lost' || (Array.isArray(marker) && marker.includes(LOST_MARK));
      if (marker) {
        this.wanted = this.saved;
        this.saved = closed(this.saved);
        this.problem = UNSAVED_BEFORE;
        this.pin(this.wanted, Array.isArray(marker) ? marker : []);
        this.filterPending(this.wanted);
        try {
          this.expectedMarker = this.markerVersion();
          if (Array.isArray(marker) && marker.length !== this.pins.size) this.rememberPending();
        } catch { this.pins.clear(); this.wanted.ais = {}; this.recoveryWarning = MARKER_FAILED; }
      }
      if (this.lost) this.lose(LOST);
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
    this.reconcileProviders();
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
  /**
   * The one rule: what counts is what the file holds, less everything in the record. Every decision
   * about access reads it from here. Only a saved change that gives an item back takes it out.
   */
  private less(choices: Saved, lifting?: Lift): Saved {
    let kept = this.readKept();
    const lost = this.lost || kept === 'lost';
    if (kept === 'lost') kept = [];
    else if (lifting && !lost) kept = lift(kept, lifting);
    let next = lost ? { ...closed(choices), leftOut: true, always: [] } : choices;
    for (const it of [...kept, ...this.unrecorded]) next = apply(next, it, choices);
    return next;
  }
  private get live() { return this.saved && this.less(this.saved); }
  /** Lock without offering anything from before: he chooses again, starting from off. */
  private lose(warning: string) {
    this.lost = true;
    this.recoveryWarning = warning;
    // Also where this window cannot read the choices at all: the lock is what the next start sees.
    if (!this.saved) { this.rememberPending(); return; }
    this.wanted = closed(this.wanted ?? this.saved);
    this.saved = closed(this.saved);
    this.pins.clear();
    this.lifting = undefined;
    if (this.problem !== STALE) this.problem = LOST_PROBLEM;
    this.rememberPending();
  }

  /** The name of the file that was cleared, or nothing. */
  get cleared() { return this.shown.cleared ?? ''; }

  subscribe(changed: () => void) { this.listeners.add(changed); return () => { this.listeners.delete(changed); }; }
  private emit() { for (const listener of [...this.listeners]) listener(); }

  private identity(ai: string) {
    const target = this.host.target(ai), binding = this.host.pendingIdentity?.(ai);
    return target === undefined || binding === undefined ? undefined : digest(JSON.stringify([ai, target, binding]));
  }
  private pin(choices: Saved, expected?: string[]) {
    for (const ai of Object.keys(choices.ais)) {
      // A recovery button cannot substitute for a warning or initial setup.
      if (ai === CHAT || choices.ais[ai] === setupPrint(ai)) continue;
      const pin = this.identity(ai);
      if (pin && !this.denied.has(ai) && this.matches(choices, ai) && (!expected || expected.includes(pin))) this.pins.set(ai, pin);
    }
  }
  private markerVersion() {
    const marker = this.host.unsaved;
    return marker?.version ? marker.version() : JSON.stringify(marker?.get());
  }
  /** A different window may have recovered already. Never put our stale copy back. */
  private currentRecovery() {
    if (this.problem === STALE) return false;
    try {
      const folder = this.host.folder(false), value = folder ? readChoices(folder) : undefined;
      if ((value === undefined ? undefined : digest(JSON.stringify(value))) === this.written &&
        this.markerVersion() === this.expectedMarker && this.keptNow() === this.keptSeen) return true;
    } catch { /* Cannot verify the original file. */ }
    this.pins.clear();
    if (this.wanted) this.wanted.ais = {};
    this.problem = STALE;
    this.emit();
    return false;
  }
  private rememberPending(retrying = false) {
    // Before the final write, leave an empty lock. Even a crash or a failure
    // clearing it cannot revive a grant from the newly written file.
    const pins = this.lost ? [LOST_MARK] : retrying ? [] : [...this.pins.values()];
    try {
      this.host.unsaved?.set(true, pins);
      this.expectedMarker = this.markerVersion();
    }
    catch {
      try { this.expectedMarker = this.markerVersion(); } catch { this.expectedMarker = undefined; }
      this.pins.clear();
      if (this.wanted) this.wanted.ais = {};
      this.recoveryWarning = !this.lost ? MARKER_FAILED : this.shut() ? NOT_RECORDED : NOT_KEPT;
      return false;
    }
    return true;
  }
  /** Where the record or the lock cannot hold it, the file itself is closed, so that what was taken
   * away holds also where nothing but the file can be written. */
  private shut() {
    try {
      const folder = this.host.folder(true), value = readChoices(folder);
      // A damaged file stays as it is. It gives nothing as long as it is damaged.
      if (value !== undefined && !valid(value)) return false;
      const mine = this.less(this.wanted ?? this.saved ?? NONE);
      // From the file as it is now, so that nothing another window left out is written over.
      const next: Saved = value === undefined ? mine : { ...narrower(this.less(value), mine), cleared: value.cleared };
      saveFile(file(folder), next);
      this.written = digest(JSON.stringify(next));
      return true;
    } catch { return false; }
  }
  private filterPending(choices: Saved) {
    const before = Object.keys(choices.ais).length;
    choices.ais = Object.fromEntries(Object.entries(choices.ais).filter(([ai]) =>
      this.pins.has(ai) && this.pins.get(ai) === this.identity(ai) && this.matches(choices, ai)));
    if (before !== Object.keys(choices.ais).length && !this.recoveryWarning) this.recoveryWarning = DROPPED;
  }
  /** Called synchronously after validation and before a provider change is written.
   * A pending grant is stricter than a normal, provider-wide grant. */
  beforeProvider(ai: string, revoke: boolean) {
    if (this.wanted) {
      if (!this.currentRecovery()) return false;
      if (this.pins.delete(ai)) this.filterPending(this.wanted);
      if (!this.rememberPending()) { this.emit(); return false; }
    } else if (revoke && this.saved && Object.hasOwn(this.saved.ais, ai)) {
      this.denied.add(ai);
      try { this.allow(ai, false); } catch { return false; }
    }
    return true;
  }
  /** Only once provider configuration has been fully loaded. */
  reconcileProviders() {
    if (!this.saved || this.wanted) return;
    const { ais } = this.live!;
    if (Object.keys(ais).filter(ai => !(ai === CHAT && this.host.checkingChat?.()) && !this.allowed(ai)).length) this.save({ ais: { ...ais } });
  }
  checkPending(persist = true) {
    if (!this.wanted) return;
    const size = this.pins.size;
    for (const [ai, pin] of this.pins) if (pin !== this.identity(ai)) this.pins.delete(ai);
    if (this.pins.size !== size) {
      this.filterPending(this.wanted);
      if (persist && this.currentRecovery()) this.rememberPending();
    }
  }

  /** `protects`: the change only keeps an exclusion in force, like following a renamed note. */
  private save(change: Partial<Saved>, retry?: readonly string[], granting?: string, protects = false, taken?: Taken, unmoved?: string[]) {
    // Written down first: however this is refused or fails, it must still hold after a restart.
    // A window that is out of date cannot tell what there is to take from, so it records as if there were everything.
    const current = () => !!this.saved && !this.saved.cleared && !this.shown.cleared && (this.wanted ? this.currentRecovery() : this.currentDisk());
    const before = this.saved ? this.shown : NONE;
    const takes = protects ? undefined : taken ?? takenBy(current() ? before : WIDEST, change);
    if (takes && !taken) this.record(takes);
    // A followed rename and a change of where an AI's text goes are not his words, so they give nothing back.
    const given = protects ? undefined : givenBy(before, change);
    const { wanted } = this, saved = this.live;
    if (!saved) throw new Error(this.problem || UNREADABLE);
    // A later, unrelated save also writes the pending exclusions. While pending,
    // access is already closed. Ordinary revocations need no finder to take effect.
    const narrows = protects || takesAway(saved, change);
    if (wanted || change.excluded !== undefined || widens(saved, change)) {
      try { this.host.checkQuestions?.(); }
      catch (error) {
        if (!wanted && (protects || !this.currentDisk())) this.refused(narrows);
        throw error;
      }
    }
    if (wanted && !this.currentRecovery()) throw new Error(STALE);
    if (!wanted && !this.currentDisk()) throw this.refused(narrows);
    this.checkPending(false);
    if (granting) this.denied.delete(granting);
    const lifting = given ? joined(this.lifting, given) : this.lifting;
    const next = { ...wanted ? this.less(wanted, lifting) : saved, ...change }, counts = !!wanted || Object.keys(change).some(it => !UNCOUNTED.includes(it));
    // A rename that saves cleanly does not add to his list of exclusions: the finder asks him.
    if (unmoved) next.excluded = unmoved;
    // A stale window can save an unrelated choice without ever asking allowed().
    // Never copy its old grant back over a revocation in the other window.
    if (granting !== CHAT && Object.hasOwn(next.ais, CHAT) && !this.host.checkingChat?.() && !this.matches(next, CHAT)) this.denied.add(CHAT);
    // From here it is part of what will be written, now or with Save again.
    this.lifting = lifting;
    if (this.denied.size) next.ais = Object.fromEntries(Object.entries(next.ais).filter(([ai]) => !this.denied.has(ai)));
    if (wanted) {
      if (change.ais) this.pin(next);
      this.filterPending(next);
      if (retry && (retry.length !== Object.keys(next.ais).length || !retry.every(ai => Object.hasOwn(next.ais, ai)))) {
        this.emit();
        throw new Error('The AI choices changed. Check them before saving again.');
      }
      if (!this.rememberPending(!!retry)) { this.touch(); throw new Error(UNSAVED); }
    }
    this.saved = narrower(saved, next);
    const stale = new Error(STALE);
    try {
      this.host.existed?.set(true);
      const folder = this.host.folder(true);
      // Preparing the folder or recovery marker must not give a stale copy
      // permission to overwrite another window's newer exclusions.
      if (wanted ? !this.currentRecovery() : !this.currentDisk()) throw stale;
      saveFile(file(folder), next);
      this.written = digest(JSON.stringify(next));
      // Preserve edits (including renamed paths) without authorizing the stale permissions.
      if (wanted && !retry) {
        this.wanted = next;
        this.saved = closed(this.saved);
        return;
      }
      if (wanted) {
        // A new record has to be there before the lock goes.
        if (this.lost) this.restart();
        try { this.host.unsaved?.set(false); }
        catch {
          this.pins.clear();
          next.ais = {};
          this.recoveryWarning = MARKER_FAILED;
          throw new Error(UNSAVED);
        }
      }
      this.saved = next;
      this.wanted = undefined;
      this.settle();
      this.pins.clear();
      this.recoveryWarning = '';
      this.problem = '';
    } catch (error) {
      // This is not a failed save to queue. Keep the other window's marker.
      if (error === stale) throw wanted ? stale : this.refused(narrows);
      if (!wanted) {
        this.pin(saved);
        this.pin(next);
        this.filterPending(next);
      }
      this.wanted = next;
      this.saved = closed(this.saved);
      this.problem = UNSAVED;
      this.rememberPending();
      // The real error could hold a path.
      throw new Error(UNSAVED);
    } finally {
      if (change.always) this.cut = false;
      if (counts || this.wanted) this.touch(); else this.emit();
    }
  }

  /** What he chose, also if it could not be saved and does not count. */
  private get shown() { return this.less(this.wanted ?? this.saved ?? NONE, this.lifting); }
  get choice(): Choice { const { scope, folders, excluded, chats, leftOut } = this.shown; return structuredClone({ scope, folders, excluded, chats, leftOut }); }
  saveAgain(shown?: readonly string[]) {
    if (this.wanted) this.save({}, shown ?? Object.keys(this.shown.ais));
  }
  acknowledgeNone() { if (this.cleared && !this.shown.excluded.length) this.save({ cleared: undefined }); }
  /** The same question, where exclusions were kept from before: they stay, and nothing else changes. */
  keepExclusions() { if (this.cleared && this.shown.excluded.length) this.save({ cleared: undefined }); }
  /** Throws where an answer to a question about exclusions cannot be accepted at all. Asked before anything of it counts. */
  checkAnswer() { this.host.checkQuestions?.(); }

  choose(change: Partial<Choice>) {
    if (this.cleared && !change.excluded?.length && (change.scope === 'whole' || change.scope === 'folders')) {
      throw new Error('Add your exclusions first, or confirm that you have none.');
    }
    this.save(change.excluded?.length ? { ...change, cleared: undefined } : change);
  }

  setupGrant(ai: string) { return this.live?.ais[ai] === setupPrint(ai); }

  /** Empty switches alone do not establish freshness: an explicit "off"
   * also leaves no entry. Never offer to fill in an existing file. */
  unconfigured() {
    try {
      if (!this.saved || this.keptNow() !== 'null' || this.written !== undefined || this.denied.size || this.saved.cleared || this.saved.scope
        || !this.host.unsaved || !this.host.existed || !this.host.checkQuestions || !this.host.questionsExist
        || this.host.existed.get() !== false || this.host.questionsExist() !== false || !this.currentDisk()) return false;
      const folder = this.host.folder(false);
      return !folder || !lastKept(folder);
    } catch { return false; }
  }

  /** One publication, not a series of switch changes. A failed setup is never
   * queued for Save again. The existed flag is deliberately conservative if
   * publication fails: a restart then requires checking exclusions manually. */
  enableWholeVault() {
    try {
      if (!this.unconfigured()) throw new Error();
      this.host.checkQuestions!();
      const folder = this.host.folder(true);
      if (!folder || !this.unconfigured()) throw new Error();
      const ais = Object.fromEntries(DEFAULT_RECIPIENTS.map(ai => {
        if (this.host.target(ai) !== ai || !this.host.defaultRecipient?.(ai, true) || !this.identity(ai)) throw new Error();
        return [ai, setupPrint(ai)];
      }));
      const next: Saved = { ...this.saved!, scope: 'whole', ais };
      const text = JSON.stringify(next), print = digest(text);
      this.host.existed!.set(true);
      if (this.host.existed!.get() !== true || !this.currentDisk() || this.host.questionsExist!()) throw new Error();
      publishFirst(file(folder), text);
      this.written = print;
      this.saved = next;
    } catch { throw new Error(SETUP_FAILED); }
    this.touch();
  }

  /** Nothing is open until an AI is allowed. Fails if what is excluded cannot be told. */
  bounds() {
    const saved = this.live;
    if (!saved) throw new Error(this.problem || UNREADABLE);
    if (!this.wanted && !this.currentDisk()) return { whole: false, folders: [], excluded: [...saved.excluded], chats: false };
    const { folders, excluded, chats, ais } = saved, scope = Object.keys(ais).some(ai => this.allowed(ai)) ? saved.scope : 'off';
    return structuredClone({ whole: scope === 'whole', folders: scope === 'folders' ? folders : [], excluded, chats });
  }

  /** Check the actual file, not this window's copy. Either half of a revoke
   * must suffice even if the other store silently ignored the change. */
  currentDisk() {
    if (this.problem || !this.saved || this.wanted) return false;
    try {
      const folder = this.host.folder(false), value = folder ? readChoices(folder) : undefined;
      if ((value === undefined ? undefined : digest(JSON.stringify(value))) === this.written && !this.host.unsaved?.get() && this.keptNow() === this.keptSeen) return true;
    } catch { /* An unreadable file or marker cannot authorize access. */ }
    // Latch even if an old file is later put back. Permission checks never
    // write or call listeners; invalidate outstanding previews synchronously.
    this.problem = STALE;
    this.count++;
    return false;
  }

  /** A change that only takes away must not be undone by a restart, so a refused one
   * leaves the recovery lock. Except where another window's marker is there to keep, or
   * the file holds different, valid choices. A missing or damaged file is neither. */
  private refused(takesAway: boolean) {
    if (takesAway) {
      let marked = false;
      try {
        // get() reports an unreadable marker as a lock that is there. version() throws instead.
        this.host.unsaved?.version?.();
        marked = !!this.host.unsaved?.get();
      } catch { /* It may not be there, so write it. */ }
      try { if (!marked && !this.changedOnDisk()) this.host.unsaved?.set(true); }
      catch { this.recoveryWarning = MARKER_FAILED; }
    }
    return new Error(STALE);
  }
  private changedOnDisk() {
    try {
      const folder = this.host.folder(false), value = folder ? readChoices(folder) : undefined;
      return valid(value) && digest(JSON.stringify(value)) !== this.written;
    } catch { return false; }
  }

  private matches(choices: Saved | undefined, ai: string) {
    const target = this.host.target(ai);
    if (target === undefined || !choices || !Object.hasOwn(choices.ais, ai)) return false;
    if (ai !== CHAT) {
      if (choices.ais[ai] === digest(target)) return true;
      return choices.ais[ai] === setupPrint(ai) && target === ai && !!this.host.defaultRecipient?.(ai, false) && this.currentDisk();
    }
    try {
      const nonce = this.host.chatConsent?.read();
      return typeof nonce === 'string' && !!this.identity(ai)
        && choices.ais[ai] === digest(JSON.stringify(['chat-notes-v1', target, nonce]))
        && this.currentDisk();
    } catch { return false; }
  }
  allowed(ai: string) {
    const saved = this.live;
    if (!saved || !Object.hasOwn(saved.ais, ai) || !this.currentDisk()) return false;
    if (ai === CHAT && this.host.checkingChat?.()) return false;
    if (!this.matches(saved, ai) || (this.host.pendingIdentity && !this.identity(ai))) this.denied.add(ai);
    return !this.denied.has(ai);
  }
  /** Settings preview only. Pending choices never authorize a read or send. */
  pendingChoice(ai: string) { if (this.pins.has(ai)) this.checkPending(false); return !!this.wanted && this.matches(this.shown, ai); }

  allow(ai: string, on: boolean) {
    // Also when this copy does not know of the permission: another window may have given it.
    const taken: Taken | undefined = on ? undefined : { off: [ai] };
    if (taken) this.record(taken);
    if (this.saved && !this.wanted && !this.currentDisk()) throw this.refused(!on);
    if (ai === CHAT) {
      if (on) throw new Error(NOT_GRANTED);
      this.denied.add(ai);
      // Revocation in either store invalidates the pair, even if the other write fails.
      try { this.host.chatConsent?.write(null); } catch { /* Still revoke in notes.json. */ }
    }
    this.checkPending();
    const ais = { ...this.shown.ais }, target = this.host.target(ai);
    delete ais[ai];
    if (on) {
      if (target === undefined) throw new Error('There is no such AI any more.');
      if (this.host.pendingIdentity && !this.identity(ai)) throw new Error('This AI cannot get notes.');
      ais[ai] = digest(target);
    }
    this.save({ ais }, undefined, on ? ai : undefined, false, taken);
  }

  /** Only after explicit confirmation. A fresh random binding prevents a stale
   * window or restored notes.json from reviving a previous permission. */
  confirmPerplexityNotes() {
    const { chatConsent } = this.host, target = this.host.target(CHAT);
    if (!chatConsent || this.problem || !this.saved || this.wanted || target === undefined || !this.identity(CHAT)) throw new Error(NOT_GRANTED);
    const nonce = randomUUID();
    try {
      if (!this.currentDisk()) throw new Error();
      chatConsent.write(nonce);
      if (chatConsent.read() !== nonce) throw new Error();
    } catch { throw new Error(NOT_GRANTED); }
    const print = digest(JSON.stringify(['chat-notes-v1', target, nonce]));
    try { this.save({ ais: { ...this.live!.ais, [CHAT]: print } }, undefined, CHAT); }
    catch (error) {
      this.denied.add(CHAT);
      try { if (chatConsent.read() === nonce) chatConsent.write(null); } catch { /* No matching grant. */ }
      throw error;
    }
  }

  always() { return structuredClone(this.shown.always); }
  mark(path: string, print: string) {
    const others = this.always().filter(note => note.path !== path);
    if (others.length >= LIMITS.always) throw new Error(`You can mark up to ${LIMITS.always} notes. Take one out in the settings first.`);
    this.save({ always: [...others, { path, print }] });
  }
  unmark(path: string) {
    // Also when this copy does not know of the mark: another window may have set it.
    const taken: Taken = { unmark: [path] };
    this.record(taken);
    this.save({ always: this.always().filter(note => note.path !== path) }, undefined, undefined, false, taken);
  }

  removed(chat: string) { const { removed } = this.shown; return Object.hasOwn(removed, chat) ? [...removed[chat]!] : []; }
  setRemoved(chat: string, paths: string[]) {
    const removed = { ...this.shown.removed };
    const before = this.removed(chat);
    if (before.length === paths.length && before.every((path, i) => path === paths[i])) return;
    if (paths.length) removed[chat] = [...new Set(paths)]; else delete removed[chat];
    this.save({ removed });
  }
  private readKept(): Kept[] | 'lost' {
    try {
      const value = this.host.moves?.read();
      if (value === undefined || value === null) return [];
      if (Array.isArray(value) && value.every(isKept)) return value;
    } catch { /* What cannot be read is lost. */ }
    return 'lost';
  }
  private keptNow() {
    try { return JSON.stringify(this.host.moves?.read() ?? null); } catch { return 'unreadable'; }
  }
  private writeKept(value: Kept[] | 'lost' | null) {
    const { moves } = this.host;
    if (!moves) return;
    const seen = this.keptNow() === this.keptSeen;
    try {
      moves.write(value);
      if (JSON.stringify(moves.read() ?? null) !== JSON.stringify(value)) throw new Error();
    } finally { if (seen) this.keptSeen = this.keptNow(); }
  }
  /** Written before anything can refuse the change. If it cannot be, or cannot be checked, everything locks. */
  private record(it: Kept) {
    // Taking something away again also ends an unsaved wish to have it back.
    if (!Array.isArray(it) && this.lifting) this.lifting = without(this.lifting, it);
    try {
      this.update(all => { if (all === 'lost') throw new Error(); return [...all, it]; });
      return true;
    } catch {
      this.unrecorded.push(it);
      try { this.writeKept('lost'); } catch { /* The lock still says so. */ }
      this.lose(NOT_RECORDED);
      // Also with a lock that works: only the file can still hold what the record could not.
      this.shut();
      return false;
    }
  }
  /** Read just before writing, so that no entry of another window is written over. */
  private update(change: (all: Kept[] | 'lost') => Kept[]) {
    const all = this.readKept(), next = change(all);
    if (JSON.stringify(next) !== JSON.stringify(all)) this.writeKept(next.length ? next : null);
  }
  /** In place of a lost record: everything off until he gives it back. */
  private restart() {
    this.update(all => [{ scope: 'off', chats: false, only: [] }, ...all === 'lost' ? [] : all, ...this.unrecorded]);
    this.unrecorded = [];
    this.lost = false;
  }
  /** After a full save: only what he gave back leaves the record. A failure here leaves it taken away. */
  private settle() {
    const { lifting } = this;
    this.lifting = undefined;
    if (!lifting) return;
    try { this.update(all => { if (all === 'lost') throw new Error(); return lift(all, lifting); }); } catch { /* Kept. */ }
  }

  private holdOnly(move: Move, removed: Record<string, string[]>) {
    try {
      this.update(all => {
        if (all === 'lost') throw new Error();
        const at = all.map(it => JSON.stringify(it)).lastIndexOf(JSON.stringify(move));
        return at < 0 ? all : [...all.slice(0, at), ...Object.keys(removed).length ? [{ removed }] : [], ...all.slice(at + 1)];
      });
    } catch { /* The rename stays in the record, which only takes more away. */ }
  }

  /** A renamed chat keeps what was taken out of it, and a renamed note or folder stays out. Also
   * after a failed or refused save and a restart: until the file holds the new paths, the rename is
   * recorded, and recovery leaves out both the old path and the new one. */
  renamed(before: string, after: string) {
    const move: Move = [before, after], to = (path: string) => movedPath(path, move);
    const all = Object.entries(this.shown.removed);
    const listed = all.some(([chat, paths]) => to(chat) !== undefined || paths.some(path => to(path) !== undefined));
    // Choices started in place of a lost or damaged file cannot tell what that file named.
    const healthy = !!this.saved && !this.wanted && !this.saved.cleared && this.currentDisk();
    // Judged by what counts, not by the file: an older file may be there now.
    const excludes = healthy && this.shown.excluded.some(raw => followMove({ ...NONE, excluded: [raw] }, move).excluded.length > 1);
    // Choices that cannot be told may name it. Without any choices ever, there is nothing to keep.
    if (healthy ? !listed && !excludes : this.host.existed?.get() === false) return;
    const removed: Record<string, string[]> = {};
    for (const [chat, paths] of all) removed[to(chat) ?? chat] = [...new Set([...removed[to(chat) ?? chat] ?? [], ...paths.map(path => to(path) ?? path)])];
    const { excluded } = this.shown;
    const recorded = this.record(move);
    if (!listed && !healthy) { this.touch(); return; }
    try {
      this.save(listed ? { removed } : {}, undefined, undefined, true, undefined, healthy && recorded ? excluded : undefined);
      // Saved: only the notes left out need holding, not what else the rename would carry over.
      if (healthy && recorded) this.holdOnly(move, perChat(removed, Object.fromEntries(all), minus));
    } catch (error) {
      // A warning that it may not hold at all is the stronger one.
      if (!recorded && this.recoveryWarning !== NOT_KEPT) this.recoveryWarning = `Crosscheck could not record that "${before}" is now "${after}". Check that it is still left out or excluded before you turn notes on again.`;
      this.touch();
      throw error;
    }
  }
}

/** Where a path is after a rename of it or of a folder above it, if it moved. */
const movedPath = (path: string, [from, to]: Move) => path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : undefined;

function takeAway(choices: Saved, { scope, folders, excluded = [], removed = {}, chats, leftOut, off = [], unmark = [], only }: Taken): Saved {
  const next = { ...choices };
  if (scope === 'off' && next.scope) next.scope = 'off';
  if (scope === 'folders' && next.scope === 'whole') { next.scope = 'folders'; next.folders = folders ?? []; }
  else if (folders) next.folders = next.folders.filter(folder => folders.includes(folder));
  next.excluded = [...new Set([...next.excluded, ...excluded])];
  next.removed = { ...next.removed };
  for (const [chat, paths] of Object.entries(removed)) next.removed[chat] = [...new Set([...next.removed[chat] ?? [], ...paths])];
  if (chats === false) next.chats = false;
  if (leftOut) next.leftOut = true;
  next.ais = Object.fromEntries(Object.entries(next.ais).filter(([ai]) => !off.includes(ai) && (only?.includes(ai) ?? true)));
  next.always = next.always.filter(note => !unmark.includes(note.path));
  return next;
}

/** Takes back what a rename or an entry took away, never what the file itself says. */
function putBack(choices: Saved, { excluded = [], removed = {} }: Paths, file: Saved): Saved {
  return { ...choices,
    excluded: choices.excluded.filter(it => file.excluded.includes(it) || !excluded.includes(it)),
    removed: Object.fromEntries(Object.entries(choices.removed).map(([chat, paths]) =>
      [chat, paths.filter(path => file.removed[chat]?.includes(path) || !removed[chat]?.includes(path))])) };
}

const NOTHING: Lift = { folders: [], excluded: [], removed: {}, ais: [], marks: [] };
const union = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])];
const minus = (a: string[] = [], b: string[] = []) => a.filter(it => !b.includes(it));
const perChat = (a: Record<string, string[]> = {}, b: Record<string, string[]> = {}, join: (a?: string[], b?: string[]) => string[]) =>
  Object.fromEntries(union(Object.keys(a), Object.keys(b)).map(chat => [chat, join(a[chat], b[chat])]).filter(([, paths]) => paths!.length));

/** The part of a change that gives him something back, as he saw it. */
function givenBy(now: Saved, change: Partial<Saved>): Lift | undefined {
  const { scope, folders, excluded, removed, chats, leftOut, ais, always } = change;
  const given: Lift = {
    scope: scope && RANK[scope] > RANK[now.scope] ? scope as 'folders' | 'whole' : undefined,
    folders: minus(folders, now.folders),
    excluded: excluded ? minus(now.excluded, excluded) : [],
    removed: removed ? perChat(now.removed, removed, minus) : {},
    chats: chats && !now.chats ? true : undefined,
    leftOut: leftOut === false && now.leftOut ? false : undefined,
    ais: Object.entries(ais ?? {}).filter(([ai, print]) => now.ais[ai] !== print).map(([ai]) => ai),
    marks: minus(always?.map(note => note.path), now.always.map(note => note.path)),
  };
  return given.scope || given.chats || given.leftOut === false || Object.keys(given.removed!).length
    || [given.folders, given.excluded!, given.ais, given.marks].some(list => list.length) ? given : undefined;
}
const joined = (a = NOTHING, b: Lift): Lift => ({
  scope: b.scope ?? a.scope, chats: a.chats ?? b.chats, leftOut: a.leftOut ?? b.leftOut,
  folders: union(a.folders, b.folders), excluded: union(a.excluded, b.excluded), removed: perChat(a.removed, b.removed, union),
  ais: union(a.ais, b.ais), marks: union(a.marks, b.marks),
});
const without = (a: Lift, t: Taken): Lift => ({
  scope: t.scope ? undefined : a.scope, chats: t.chats === false ? undefined : a.chats, leftOut: t.leftOut ? undefined : a.leftOut,
  folders: t.folders ? a.folders.filter(it => t.folders!.includes(it)) : a.folders,
  excluded: minus(a.excluded, t.excluded), removed: perChat(a.removed, t.removed, minus),
  ais: minus(a.ais, t.off), marks: minus(a.marks, t.unmark),
});

const apply = (choices: Saved, it: Kept, file: Saved) =>
  Array.isArray(it) ? followMove(choices, it) : it.lifted ? putBack(choices, it.lifted, file) : takeAway(choices, it);

/** What each rename carried over gets an entry of its own behind it, so that giving back where it
 * came from does not give it back too. */
function carried(kept: Kept[]): Kept[] {
  let held = NONE;
  return kept.flatMap((it, i): Kept[] => {
    const before = held;
    held = apply(held, it, NONE);
    if (!Array.isArray(it)) return [it];
    const own: Taken = { excluded: minus(held.excluded, before.excluded), removed: perChat(held.removed, before.removed, minus) };
    const none = !own.excluded!.length && !Object.keys(own.removed!).length;
    return none || JSON.stringify(kept[i + 1]) === JSON.stringify(own) ? [it] : [it, own];
  });
}

/** The record without what he gave back. Paths are also noted, as an earlier rename may still lead to them. */
function lift(kept: Kept[], given: Lift): Kept[] {
  const next = carried(kept).flatMap((it): Kept[] => {
    if (Array.isArray(it) || it.lifted) return [it];
    const t: Taken = { ...it };
    if (given.scope === 'whole' || (given.scope && t.scope === 'off')) delete t.scope;
    if (t.folders) t.folders = union(t.folders, given.folders);
    if (t.excluded) t.excluded = minus(t.excluded, given.excluded);
    if (t.removed) t.removed = perChat(t.removed, given.removed, minus);
    if (given.chats) delete t.chats;
    if (given.leftOut === false) delete t.leftOut;
    if (t.off) t.off = minus(t.off, given.ais);
    if (t.only) t.only = union(t.only, given.ais);
    if (t.unmark) t.unmark = minus(t.unmark, given.marks);
    const empty = Object.values(t).every(value => Array.isArray(value) ? !value.length : typeof value === 'object' && !Object.keys(value).length);
    return empty && !t.only && !t.folders ? [] : [t];
  });
  const paths: Paths = { excluded: given.excluded, removed: given.removed };
  const moved = kept.some(Array.isArray) && (!!paths.excluded!.length || !!Object.keys(paths.removed!).length);
  if (!moved) return next;
  // One note of what was put back is enough where nothing came in between.
  const last = next.at(-1), earlier = last && !Array.isArray(last) ? last.lifted : undefined;
  if (!earlier) return [...next, { lifted: paths }];
  return [...next.slice(0, -1), { lifted: { excluded: union(earlier.excluded, paths.excluded), removed: perChat(earlier.removed, paths.removed, union) } }];
}

/** What could be wider than any choice, for a change while the choices cannot be told. */
const WIDEST: Saved = { ...NONE, scope: 'whole', chats: true };
const RANK = { '': 0, off: 0, folders: 1, whole: 2 };
/** The part of a change that takes something away, or nothing. */
function takenBy(now: Saved, change: Partial<Saved>): Taken | undefined {
  const taken: Taken = {}, added = (before: string[], after: string[]) => after.filter(it => !before.includes(it));
  const { scope, folders, excluded, removed, chats, leftOut, ais, always } = change;
  // Picking less than the whole vault is recorded even where less is all there is now: an older file may return.
  if (scope === 'folders') { taken.scope = scope; taken.folders = folders ?? now.folders; }
  else if (scope === 'off') taken.scope = scope;
  if (folders && now === WIDEST) { taken.scope ??= 'folders'; taken.folders = folders; }
  else if (folders && added(folders, now.folders).length) taken.folders = folders;
  if (excluded && added(now.excluded, excluded).length) taken.excluded = added(now.excluded, excluded);
  const left = Object.entries(removed ?? {}).map(([chat, paths]) => [chat, added(now.removed[chat] ?? [], paths)] as const).filter(([, paths]) => paths.length);
  if (left.length) taken.removed = Object.fromEntries(left);
  if (chats === false) taken.chats = false;
  if (leftOut && !now.leftOut) taken.leftOut = true;
  const off = ais ? Object.keys(now.ais).filter(ai => !Object.hasOwn(ais, ai)) : [];
  if (off.length) taken.off = off;
  const unmark = always ? now.always.filter(note => !always.some(it => it.path === note.path)).map(note => note.path) : [];
  if (unmark.length) taken.unmark = unmark;
  return Object.keys(taken).length ? taken : undefined;
}

function followMove(choices: Saved, move: Move): Saved {
  const removed: Record<string, string[]> = {};
  for (const [chat, paths] of Object.entries(choices.removed)) {
    const both = [...paths, ...paths.flatMap(path => movedPath(path, move) ?? [])];
    for (const name of [chat, movedPath(chat, move)]) if (name !== undefined) removed[name] = [...new Set([...removed[name] ?? [], ...both])];
  }
  const [from, to] = move, key = keyOf(from);
  const excluded = choices.excluded.flatMap(raw => {
    const entry = entryOf(raw), end = entry.folder ? '/' : '';
    if (!entry.key || !key) return [];
    // Something that moved out of an excluded folder is excluded by itself, as a note or a folder.
    if (covers(entry, key)) return [key.startsWith(`${entry.key}/`) ? to : to + end];
    return entry.key.startsWith(`${key}/`) ? [to + entry.key.slice(key.length) + end] : [];
  });
  return { ...choices, removed, excluded: [...new Set([...choices.excluded, ...excluded])] };
}

const file = (folder: string) => path.join(folder, 'notes.json');
/** A rename could overwrite another window's new file. Link a fully flushed
 * private copy instead. Unsupported filesystems fail closed. Clean up only
 * our own staging name, never an existing settings file. */
function publishFirst(name: string, text: string) {
  const stage = name + '.' + randomUUID();
  const fd = openSync(stage, 'wx', 0o600);
  try {
    try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
    linkSync(stage, name);
  }
  finally { try { unlinkSync(stage); } catch { /* Does not undo publication. */ } }
}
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

/** Choosing exclusions also sends an empty "cleared". That widens only if something was cleared. */
function takesAway(saved: Saved, change: Partial<Saved>) {
  const { cleared, ...rest } = change;
  return !widens(saved, cleared || saved.cleared ? change : rest);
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
function isKept(it: unknown): it is Kept {
  if (Array.isArray(it)) return it.length === 2 && strings(it);
  if (!record(it)) return false;
  const { scope, folders, excluded, removed, chats, leftOut, off, unmark, only, lifted } = it;
  return [undefined, 'off', 'folders'].includes(scope as string) && [folders, excluded, off, unmark, only].every(list => list === undefined || strings(list))
    && (removed === undefined || record(removed) && Object.values(removed).every(strings))
    && [undefined, false].includes(chats as boolean) && [undefined, true].includes(leftOut as boolean)
    && (lifted === undefined || record(lifted) && isKept(lifted));
}

/** Everything has to be right. Half a list of exclusions would be worse than none. */
function valid(value: unknown): value is Saved {
  if (!record(value)) return false;
  const { scope, folders, excluded, chats, leftOut, ais, always, removed, cleared } = value;
  return ['', 'off', 'whole', 'folders'].includes(scope as string) && [folders, excluded].every(strings) && typeof chats === 'boolean' && typeof leftOut === 'boolean' && ['undefined', 'string'].includes(typeof cleared)
    && record(ais) && strings(Object.values(ais)) && record(removed) && Object.values(removed).every(strings)
    && Array.isArray(always) && always.every(it => record(it) && typeof it.path === 'string' && typeof it.print === 'string');
}
