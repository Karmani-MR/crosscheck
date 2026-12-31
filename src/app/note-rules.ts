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
const NOT_RECORDED = 'Crosscheck could not record what you took away. Check your notes settings before you turn notes on again.';
const MARKER_FAILED = 'Crosscheck could not verify the recovery lock. All permissions were turned off. Save again before closing Obsidian or older permissions may return after restart.';
const LOST = 'Crosscheck lost track of a rename or of something you took away, so notes are off. Before you turn them on again, check your permissions, your exclusions and what you left out in each chat.';
/** A rename that may not be in the file yet: the old path and the new one. */
export type Move = [from: string, to: string];
/** What a change takes away. It can only narrow what is in the file. */
export interface Taken {
  scope?: 'off' | 'folders'; folders?: string[]; excluded?: string[]; removed?: Record<string, string[]>;
  chats?: false; leftOut?: true; off?: string[]; unmark?: string[];
}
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
  /** The recorded entries that the choices held here already follow, so a write of them settles these. */
  private followed = new Set<string>();
  private followsLost = false;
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
    this.followed.clear();
    this.followsLost = false;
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
      if (kept !== 'lost') for (const it of kept) { this.saved = follow(this.saved, it); this.followed.add(JSON.stringify(it)); }
      const marker = this.host.unsaved?.get();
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
      if (kept === 'lost') {
        // What was taken away or moved is not known. Save again must not turn anything on by itself.
        this.wanted = { ...this.wanted ?? this.saved, scope: 'off', folders: [], chats: false, ais: {} };
        this.saved = closed(this.saved);
        this.problem = UNSAVED_BEFORE;
        this.pins.clear();
        this.followsLost = true;
        this.recoveryWarning = LOST;
        this.rememberPending();
      }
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
    const pins = retrying ? [] : [...this.pins.values()];
    try {
      this.host.unsaved?.set(true, pins);
      this.expectedMarker = this.markerVersion();
    }
    catch {
      try { this.expectedMarker = this.markerVersion(); } catch { this.expectedMarker = undefined; }
      this.pins.clear();
      if (this.wanted) this.wanted.ais = {};
      this.recoveryWarning = MARKER_FAILED;
      return false;
    }
    return true;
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
    const ids = Object.keys(this.saved.ais);
    if (ids.filter(ai => !(ai === CHAT && this.host.checkingChat?.()) && !this.allowed(ai)).length) this.save({ ais: { ...this.saved.ais } });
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
  private save(change: Partial<Saved>, retry?: readonly string[], granting?: string, protects = false, taken?: Taken) {
    // Written down first: however this is refused or fails, it must still hold after a restart.
    // A window that is out of date cannot tell what there is to take from, so it records as if there were everything.
    const current = () => !!this.saved && !this.saved.cleared && (this.wanted ? this.currentRecovery() : this.currentDisk());
    const takes = protects ? undefined : taken ?? takenBy(current() ? this.shown : WIDEST, change);
    const recorded = !takes || !!taken || this.record(takes);
    const { saved, wanted } = this;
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
    const next = { ...wanted ?? saved, ...change }, counts = !!wanted || Object.keys(change).some(it => !UNCOUNTED.includes(it));
    // A stale window can save an unrelated choice without ever asking allowed().
    // Never copy its old grant back over a revocation in the other window.
    if (granting !== CHAT && Object.hasOwn(next.ais, CHAT) && !this.host.checkingChat?.() && !this.matches(next, CHAT)) this.denied.add(CHAT);
    // From here it is part of what will be written, now or with Save again.
    if (takes) { this.followed.add(JSON.stringify(takes)); if (!recorded) this.followsLost = true; }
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
      this.settleKept(next);
      // Preserve edits (including renamed paths) without authorizing the stale permissions.
      if (wanted && !retry) {
        this.wanted = next;
        this.saved = closed(this.saved);
        return;
      }
      if (wanted) {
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
      if (!recorded) this.recoveryWarning = NOT_RECORDED;
      // The real error could hold a path.
      throw new Error(UNSAVED);
    } finally {
      if (change.always) this.cut = false;
      if (counts || this.wanted) this.touch(); else this.emit();
    }
  }

  /** What another window recorded since counts here at once. This window stays out of date and writes nothing. */
  private absorb() {
    if (!this.saved || this.keptNow() === this.keptSeen) return;
    const kept = this.readKept();
    if (kept === 'lost') { this.saved = closed(this.saved); return; }
    for (const it of kept) {
      this.saved = follow(this.saved, it);
      if (this.wanted) this.wanted = follow(this.wanted, it);
    }
  }

  /** What he chose, also if it could not be saved and does not count. */
  private get shown() { this.absorb(); return this.wanted ?? this.saved ?? NONE; }
  get choice(): Choice { const { scope, folders, excluded, chats, leftOut } = this.shown; return structuredClone({ scope, folders, excluded, chats, leftOut }); }
  saveAgain(shown?: readonly string[]) {
    if (this.wanted) this.save({}, shown ?? Object.keys(this.wanted.ais));
  }
  acknowledgeNone() { if (this.cleared && !this.shown.excluded.length) this.save({ cleared: undefined }); }
  choose(change: Partial<Choice>) {
    if (this.cleared && !change.excluded?.length && (change.scope === 'whole' || change.scope === 'folders')) {
      throw new Error('Add your exclusions first, or confirm that you have none.');
    }
    this.save(change.excluded?.length ? { ...change, cleared: undefined } : change);
  }

  setupGrant(ai: string) { return this.saved?.ais[ai] === setupPrint(ai); }

  /** Empty switches alone do not establish freshness: an explicit "off"
   * also leaves no entry. Never offer to fill in an existing file. */
  unconfigured() {
    try {
      if (!this.saved || this.written !== undefined || this.denied.size || this.saved.cleared || this.saved.scope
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
    this.absorb();
    if (!this.saved) throw new Error(this.problem || UNREADABLE);
    if (!this.wanted && !this.currentDisk()) return { whole: false, folders: [], excluded: [...this.saved.excluded], chats: false };
    const { folders, excluded, chats, ais } = this.saved, scope = Object.keys(ais).some(ai => this.allowed(ai)) ? this.saved.scope : 'off';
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
    if (!this.saved || !Object.hasOwn(this.saved.ais, ai) || !this.currentDisk()) return false;
    if (ai === CHAT && this.host.checkingChat?.()) return false;
    if (!this.matches(this.saved, ai) || (this.host.pendingIdentity && !this.identity(ai))) this.denied.add(ai);
    return !this.denied.has(ai);
  }
  /** Settings preview only. Pending choices never authorize a read or send. */
  pendingChoice(ai: string) { if (this.pins.has(ai)) this.checkPending(false); return this.matches(this.wanted, ai); }

  allow(ai: string, on: boolean) {
    // Also when this copy does not know of the permission: another window may have given it.
    const taken: Taken | undefined = on ? undefined : { off: [ai] };
    const recorded = !taken || this.record(taken);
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
    if (!recorded) this.followsLost = true;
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
    try { this.save({ ais: { ...this.saved.ais, [CHAT]: print } }, undefined, CHAT); }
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
    if (!this.record(taken)) this.followsLost = true;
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
  private record(it: Kept) {
    const all = this.readKept();
    try {
      if (all === 'lost') throw new Error();
      this.writeKept([...all, it]);
      return true;
    } catch {
      try { this.writeKept('lost'); } catch { /* The caller warns. */ }
      return false;
    }
  }
  /** After the file was written. A failure here only means the entries are applied once more.
   * A file that stands in for a lost one does not settle them: the old file may return without them. */
  private settleKept(written: Saved) {
    if (written.cleared) return;
    try {
      const all = this.readKept();
      if (all === 'lost') { if (this.followsLost) this.writeKept(null); return; }
      const rest = all.filter(it => !this.followed.has(JSON.stringify(it)));
      if (rest.length !== all.length) this.writeKept(rest.length ? rest : null);
    } catch { /* Kept. */ }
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
    // An exclusion that moved is for the finder to ask about, but if the file cannot be written now, it has to be recorded.
    const excludes = healthy && follow(this.saved!, move).excluded.length > this.saved!.excluded.length;
    // Choices that cannot be told may name it. Without any choices ever, there is nothing to keep.
    if (healthy ? !listed && !excludes : this.host.existed?.get() === false) return;
    const removed: Record<string, string[]> = {};
    for (const [chat, paths] of all) removed[to(chat) ?? chat] = [...new Set([...removed[to(chat) ?? chat] ?? [], ...paths.map(path => to(path) ?? path)])];
    const recorded = this.record(move);
    if (!recorded) this.followsLost = true;
    const keep = () => {
      if (!this.saved) return;
      this.followed.add(JSON.stringify(move));
      this.saved = follow(this.saved, move);
      if (this.wanted) this.wanted = follow(this.wanted, move);
    };
    if (healthy) this.followed.add(JSON.stringify(move)); else keep();
    if (!listed && !healthy) { this.touch(); return; }
    try { this.save(listed ? { removed } : {}, undefined, undefined, true); }
    catch (error) {
      // A pending save must carry it. Otherwise the file is unchanged, and the record holds it for the next start.
      if (this.wanted) keep(); else if (healthy) this.followed.delete(JSON.stringify(move));
      if (!recorded) this.recoveryWarning = `Crosscheck could not record that "${before}" is now "${after}". Check that it is still left out or excluded before you turn notes on again.`;
      this.touch();
      throw error;
    }
  }
}

/** Where a path is after a rename of it or of a folder above it, if it moved. */
const movedPath = (path: string, [from, to]: Move) => path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : undefined;

/** Applies one recorded entry. It only narrows, so doing it again is harmless. */
function follow(choices: Saved, it: Kept): Saved {
  return Array.isArray(it) ? followMove(choices, it) : takeAway(choices, it);
}

function takeAway(choices: Saved, { scope, folders, excluded = [], removed = {}, chats, leftOut, off = [], unmark = [] }: Taken): Saved {
  const next = { ...choices };
  if (scope === 'off' && next.scope) next.scope = 'off';
  if (scope === 'folders' && next.scope === 'whole') { next.scope = 'folders'; next.folders = folders ?? []; }
  else if (folders) next.folders = next.folders.filter(folder => folders.includes(folder));
  next.excluded = [...new Set([...next.excluded, ...excluded])];
  next.removed = { ...next.removed };
  for (const [chat, paths] of Object.entries(removed)) next.removed[chat] = [...new Set([...next.removed[chat] ?? [], ...paths])];
  if (chats === false) next.chats = false;
  if (leftOut) next.leftOut = true;
  next.ais = Object.fromEntries(Object.entries(next.ais).filter(([ai]) => !off.includes(ai)));
  next.always = next.always.filter(note => !unmark.includes(note.path));
  return next;
}

/** What could be wider than any choice, for a change while the choices cannot be told. */
const WIDEST: Saved = { ...NONE, scope: 'whole', chats: true };
const RANK = { '': 0, off: 0, folders: 1, whole: 2 };
/** The part of a change that takes something away, or nothing. */
function takenBy(now: Saved, change: Partial<Saved>): Taken | undefined {
  const taken: Taken = {}, added = (before: string[], after: string[]) => after.filter(it => !before.includes(it));
  const { scope, folders, excluded, removed, chats, leftOut, ais, always } = change;
  if (scope !== undefined && RANK[scope] < RANK[now.scope]) {
    if (scope === 'folders') { taken.scope = scope; taken.folders = folders ?? now.folders; } else taken.scope = 'off';
  }
  if (folders && now === WIDEST) { taken.scope ??= 'folders'; taken.folders = folders; }
  else if (folders && added(folders, now.folders).length) taken.folders = folders;
  if (excluded && added(now.excluded, excluded).length) taken.excluded = added(now.excluded, excluded);
  const left = Object.entries(removed ?? {}).map(([chat, paths]) => [chat, added(now.removed[chat] ?? [], paths)] as const).filter(([, paths]) => paths.length);
  if (left.length) taken.removed = Object.fromEntries(left);
  if (chats === false && now.chats) taken.chats = false;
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
  const { scope, folders, excluded, removed, chats, leftOut, off, unmark } = it;
  return [undefined, 'off', 'folders'].includes(scope as string) && [folders, excluded, off, unmark].every(list => list === undefined || strings(list))
    && (removed === undefined || record(removed) && Object.values(removed).every(strings))
    && [undefined, false].includes(chats as boolean) && [undefined, true].includes(leftOut as boolean);
}

/** Everything has to be right. Half a list of exclusions would be worse than none. */
function valid(value: unknown): value is Saved {
  if (!record(value)) return false;
  const { scope, folders, excluded, chats, leftOut, ais, always, removed, cleared } = value;
  return ['', 'off', 'whole', 'folders'].includes(scope as string) && [folders, excluded].every(strings) && typeof chats === 'boolean' && typeof leftOut === 'boolean' && ['undefined', 'string'].includes(typeof cleared)
    && record(ais) && strings(Object.values(ais)) && record(removed) && Object.values(removed).every(strings)
    && Array.isArray(always) && always.every(it => record(it) && typeof it.path === 'string' && typeof it.print === 'string');
}
