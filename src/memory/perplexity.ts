// Perplexity and shared memory. Locked unless vault context's lock lets it through for 'shared-memory', and that lock is only
// asked with optedIn true after Marc allowed it on the memory warning screen, in this version of the warning.
// The grant is memory's own: a yes for notes in chats does not count here, and this yes does not count for notes.
// A saved memory switch, or anything in the notes settings, never counts as having allowed it.
import { createHash } from 'node:crypto';
import { isContextLockedOff, PERPLEXITY_CAUTION } from '../context/locked';
import type { AiInfo } from './picker';
import type { MemorySettings } from './settings';

/** The shape of vault context's lock. True: locked. */
export type ContextLock = (ai: string, info: AiInfo, scope: 'chat-notes' | 'shared-memory', optedIn: boolean) => boolean;
/** Vault context's lock, the one rule for notes and memory. */
export const CONTEXT_LOCK: ContextLock = isContextLockedOff;
/** Vault context's caution, shown first on the memory warning screen. */
export { PERPLEXITY_CAUTION };

/** Raised when the warning's words change, so an earlier yes no longer counts. */
/** 2: the saved target is a fingerprint only (no program path in the settings file); a yes saved as 1 is asked again. */
export const ACCEPT_VERSION = 2;
/** What the warning was about: the built-in provider, its program as saved on this computer ('' for PATH), the program that was
 * actually found for it, and how often the saved program was changed. */
export interface Target { provider: string; file: string; resolvedFile: string; moved: number }
/** What is saved of a target: the provider and a one-way fingerprint. Never a path, address or name. */
export interface SavedTarget { provider: string; print: string }
export interface Accepted { version: number; at: string; nonce: string; target: SavedTarget }
/** A one-way fingerprint (sha256), so the settings file, which may sync, holds no path, address, key name or argument. */
export const fingerprint = (text: string) => createHash('sha256').update(text).digest('hex');
export const targetPrint = (t: Target): SavedTarget => ({ provider: t.provider, print: fingerprint(JSON.stringify(['perplexity-memory-target', t.provider, t.file, t.resolvedFile, t.moved])) });
/** The target as saved now, read fresh on every call, never kept from when a window opened. */
export type Current = (ai: string) => Target | undefined;
const NO_TARGET: Current = () => undefined;

/** What memory reads of LiveStore's Recipient, fresh from saved preferences. `moved` and `resolvedFile` come from vault context's change. */
export interface RecipientLike { provider?: unknown; file?: unknown; resolvedFile?: unknown; moved?: unknown }
/** The target from a fresh recipient. Only the built-in Perplexity has one; no recipient, no counter, or no known program: none, so locked. */
export function targetFrom(ai: string, r: RecipientLike | undefined): Target | undefined {
  if (ai !== 'perplexity' || !r || typeof r !== 'object' || r.provider !== ai) return undefined;
  if (typeof r.moved !== 'number' || !Number.isSafeInteger(r.moved) || r.moved < 0) return undefined;
  const set = typeof r.file === 'string' ? r.file.trim() : undefined, resolved = typeof r.resolvedFile === 'string' ? r.resolvedFile.trim() : '';
  return set === undefined || !resolved ? undefined : { provider: ai, file: set, resolvedFile: resolved, moved: r.moved };
}
export const sameTarget = (a: Target | undefined, b: Target | undefined) => !!a && !!b && a.provider === b.provider && a.file === b.file && a.resolvedFile === b.resolvedFile && a.moved === b.moved;

/** The saved yes's shape: this version, a real time, a nonce and a target. */
export function validAccepted(a: unknown): a is Accepted {
  const x = a as Partial<Accepted> | null, t = x?.target as Partial<SavedTarget> | undefined;
  return !!x && typeof x === 'object' && x.version === ACCEPT_VERSION && typeof x.at === 'string' && !Number.isNaN(Date.parse(x.at))
    && typeof x.nonce === 'string' && x.nonce.length >= 8 && !!t && typeof t === 'object' && typeof t.provider === 'string'
    && typeof t.print === 'string' && /^[0-9a-f]{64}$/.test(t.print);
}
/** Only a yes to this version of the warning, for exactly the target as it is saved now, counts. */
export function accepted(s: MemorySettings | undefined, ai = 'perplexity', current: Current = NO_TARGET): boolean {
  const a = s?.perplexityMemoryAccepted;
  if (!validAccepted(a) || a.target.provider !== ai) return false;
  try { const now = current(ai); return !!now && a.target.print === targetPrint(now).print; } catch { return false; }
}

/** Whether this AI, with this information, gets no memories. Fails closed. */
export function memoryLocked(ai: string, info: AiInfo | undefined, s: MemorySettings | undefined, lock: ContextLock = CONTEXT_LOCK, current: Current = NO_TARGET): boolean {
  try { return lock(ai, { ...info }, 'shared-memory', accepted(s, ai, current)) !== false; } catch { return true; }
}

/** Not locked, and his own switch for it is on. */
export function perplexityMemoryAllowed(ai: string, info: AiInfo | undefined, s: MemorySettings | undefined, lock: ContextLock = CONTEXT_LOCK, current: Current = NO_TARGET): boolean {
  return !memoryLocked(ai, info, s, lock, current) && s?.memoryOn?.[ai] === true;
}

/** Locked now, but a yes on the warning screen could let it through: then the switch offers the warning instead of a toggle. */
export function needsWarning(ai: string, info: AiInfo | undefined, s: MemorySettings | undefined, lock: ContextLock = CONTEXT_LOCK, current: Current = NO_TARGET): boolean {
  if (accepted(s, ai, current)) return false;
  try { return !!current(ai) && lock(ai, { ...info }, 'shared-memory', false) !== false && lock(ai, { ...info }, 'shared-memory', true) === false; } catch { return false; }
}

/** The warning screen's own words, after vault context's caution. Approved by Privacy. */
export const MEMORY_TURN_ON = 'Turning this on lets Crosscheck add your approved memories to questions you send to Perplexity, after you see them in the text.';
export const NOT_NOTES = 'This does not let Perplexity get any of your notes; that is a separate choice under Notes for AIs.';
export const WARNING_TITLE = 'Allow approved memories for Perplexity?';
export const CANCEL = 'Cancel', ALLOW = 'Allow approved memories';
/** All the screen's text, in order. */
export const WARNING_WORDS: readonly string[] = [PERPLEXITY_CAUTION, MEMORY_TURN_ON, NOT_NOTES];

/**
 * The screen's choice. `warned` is the target read when the screen opened. Only Allow writes, once, and only if the target saved
 * now is still exactly that one; Cancel, Escape and closing write nothing and end it.
 */
export function warningChoice(warned: Target | undefined, current: () => Target | undefined, accept: (t: Target) => Promise<void>) {
  let done = false;
  return {
    async allow() {
      if (done) return false; done = true;
      let now: Target | undefined; try { now = current(); } catch { return false; }
      if (!warned || !sameTarget(warned, now)) return false;
      await accept(warned); return true;
    },
    cancel() { done = true; },
    get done() { return done; },
  };
}
