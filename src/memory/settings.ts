// Each AI's own shared-memory switch. Codex and Claude start on in a fresh profile; Perplexity also needs its own yes on the memory warning screen.
import { randomUUID } from 'node:crypto';
import { ACCEPT_VERSION, memoryLocked, validAccepted, type Accepted, type ContextLock, type Current, type Target } from './perplexity';
import type { AiInfo } from './picker';
import type { AiId } from './types';
/** `true`/`false`: Marc's own choice. `'notes'`: Marc chose "follow notes again". */
export type SwitchValue = boolean | 'notes';
/**
 * `absent`: what an AI without its own value does. 'notes' in a fresh profile and in a version-2 file; 'off' for a file from before
 * version 2 (which kept only true, so a missing AI may have been turned off) and for a broken file. Missing here counts as 'off'.
 */
/**
 * `starts: 'on'`: a fresh profile. The built-in AIs (Codex, Claude) without their own value are on; kept in the file once one is saved.
 * `broken`: never saved; the file could not be read or understood.
 */
export interface MemorySettings {
  version?: 2; memoryOn: Record<AiId, SwitchValue>; absent?: 'notes' | 'off'; starts?: 'on'; broken?: true;
  /** Written only by the Perplexity memory warning screen's Allow button. A switch that is on never counts as this. Kept only in a version-2 file. */
  perplexityMemoryAccepted?: Accepted;
}
/** The built-in AIs that are on in a fresh profile. Added AIs and programs are not among them. */
export const BUILT_IN: readonly AiId[] = ['codex', 'claude'];
/** A fresh profile, no settings file yet: Codex and Claude on; every other AI off until he turns it on or lets it follow notes. */
export const DEFAULT_MEMORY_SETTINGS: MemorySettings = { version: 2, memoryOn: {}, absent: 'off', starts: 'on' };
/** An existing profile without a settings file: nothing was ever chosen, so all off. */
export const UNCHOSEN_MEMORY_SETTINGS: MemorySettings = { version: 2, memoryOn: {}, absent: 'off' };
/** A file that can't be read or understood: all off, nothing follows notes. */
export const BROKEN_MEMORY_SETTINGS: MemorySettings = { version: 2, memoryOn: {}, absent: 'off', broken: true };

/**
 * What a switch is about: the AI itself, as vault context's own switch judges it (notes-words: model 'any'). The model actually sent
 * is checked again at preview and at the last check before sending, so a locked model never gets memories.
 */
export const itself = (info: AiInfo | undefined): AiInfo => ({ ...info, model: 'any' });

export type MemoryState = 'on' | 'off' | 'default-on' | 'follows-notes-on' | 'follows-notes-off' | 'locked';
const asked = (notesOn: (ai: AiId) => boolean, ai: AiId) => { try { return notesOn(ai) === true; } catch { return false; } };
/** What his switch says now, with the notes permission asked now. Any error: off. */
export const memoryState = (s: MemorySettings | undefined, info: (ai: AiId) => AiInfo | undefined = () => undefined, lock?: ContextLock, current?: Current, notesOn: (ai: AiId) => boolean = () => false) => (ai: AiId): MemoryState => {
  try {
    if (memoryLocked(ai, itself(info(ai)), s, lock, current)) return 'locked';
    const map = s?.memoryOn, v = map && Object.prototype.hasOwnProperty.call(map, ai) ? map[ai] : undefined;
    if (v === true) return 'on';
    // Perplexity, past its own warning: only his own explicit on counts, never a default or notes.
    if (ai === 'perplexity') return 'off';
    if (v === false) return 'off';
    if (v === undefined && s?.starts === 'on' && BUILT_IN.includes(ai)) return 'default-on';
    const follows = v === 'notes' || (v === undefined && s?.absent === 'notes');
    if (!follows) return 'off';
    return asked(notesOn, ai) ? 'follows-notes-on' : 'follows-notes-off';
  } catch { return 'locked'; }
};
/** On: his explicit true, or following notes while that AI may get notes. An explicit false always wins. */
export const memorySwitch = (s: MemorySettings | undefined, info: (ai: AiId) => AiInfo | undefined = () => undefined, lock?: ContextLock, current?: Current, notesOn: (ai: AiId) => boolean = () => false) => {
  const state = memoryState(s, info, lock, current, notesOn);
  return (ai: AiId) => { const now = state(ai); return now === 'on' || now === 'default-on' || now === 'follows-notes-on'; };
};

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/**
 * What was in the file, already parsed. Version 2: true, false and 'notes' are kept. A file from before version 2: only true is kept,
 * every other AI stays off. Anything else is broken: all off. A missing file is not this: use DEFAULT_MEMORY_SETTINGS.
 */
export function normalSettings(raw: unknown): MemorySettings {
  if (!isMap(raw)) return { ...BROKEN_MEMORY_SETTINGS, memoryOn: {} };
  const on = raw.memoryOn, out: Record<string, SwitchValue> = {};
  if (raw.version === 2) {
    if (!isMap(on)) return { ...BROKEN_MEMORY_SETTINGS, memoryOn: {} };
    for (const [k, v] of Object.entries(on)) if (v === true || v === false || v === 'notes') out[k] = v;
    const absent = raw.absent === undefined || raw.absent === 'notes' ? 'notes' : 'off';
    const a = raw.perplexityMemoryAccepted;
    const yes = validAccepted(a) ? { perplexityMemoryAccepted: { version: ACCEPT_VERSION, at: a.at, nonce: a.nonce, target: { provider: a.target.provider, file: a.target.file, resolvedFile: a.target.resolvedFile, moved: a.target.moved } } } : {};
    return { version: 2, memoryOn: out, absent, ...(raw.starts === 'on' && { starts: 'on' as const }), ...yes };
  }
  if (raw.version !== undefined) return { ...BROKEN_MEMORY_SETTINGS, memoryOn: {} };
  // A file from before version 2 carries no Perplexity yes: it is asked again.
  if (isMap(on)) for (const [k, v] of Object.entries(on)) if (v === true) out[k] = true;
  return { version: 2, memoryOn: out, absent: 'off' };
}

const copy = (m: MemorySettings): MemorySettings => ({ ...m, memoryOn: { ...m.memoryOn } });
/** The file's text, or null when there is no file. `fresh`: a fresh profile (only then does a missing file turn Codex and Claude on). */
export function readSettings(text: string | null, fresh = true): MemorySettings {
  if (text === null) return copy(fresh ? DEFAULT_MEMORY_SETTINGS : UNCHOSEN_MEMORY_SETTINGS);
  try { return normalSettings(JSON.parse(text)); } catch { return copy(BROKEN_MEMORY_SETTINGS); }
}
/** Readers that have seen a settings file this session: after that, a missing file is not a fresh profile but all off. */
const seenFile = new WeakSet<object>();
/** While a saver reads before writing: the readers it used, so they count as having seen a file once it writes one. */
let reading: Set<object> | undefined;
/** The settings as they are on disk now. `readText` throws when it can't tell: broken, all off. Once it gave a file, a missing one reads as all off. */
export function settingsNow(readText: () => string | null, fresh: boolean): MemorySettings {
  try {
    reading?.add(readText);
    const text = readText();
    if (text !== null) seenFile.add(readText);
    return readSettings(text, fresh && !seenFile.has(readText));
  } catch { return copy(BROKEN_MEMORY_SETTINGS); }
}

/** What memory asks of the notes: may this AI get notes now, and are any notes in use at all. Any doubt: no. */
export interface NotesNow { permission(ai: AiId): string; get(): { choice: { scope: string; folders?: unknown }; ready: boolean; problem: string } }
/** True only if this AI may get notes and some notes may be used now (not "None", not "Only folders you pick" with no folder picked, loaded, no problem). Any error: false. */
export function notesUsable(notes: NotesNow | undefined, ai: AiId): boolean {
  try {
    if (!notes || notes.permission(ai) !== 'on') return false;
    const g = notes.get();
    return g.ready === true && !g.problem && (g.choice?.scope === 'whole' || (g.choice?.scope === 'folders' && Array.isArray(g.choice.folders) && g.choice.folders.length > 0));
  } catch { return false; }
}

/** A short print of a text, for an offer id. Not for security: the offer is checked again against the file itself. */
const print = (t: string) => { let h = 0x811c9dc5; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); };
/**
 * An offer to turn memory on for the built-in AIs he never chose for, in an existing profile. Undefined when there is nothing to offer:
 * a fresh profile (already on), a broken file, any AI turned off by him, any saved choice for Codex or Claude, or none that would change. `text`: the file's text, or null.
 */
export function defaultsOffer(text: string | null, s: MemorySettings, locked: (ai: AiId) => boolean): { id: string; ais: AiId[] } | undefined {
  try {
    if (s.broken || s.starts === 'on') return undefined;
    // Any off anywhere, or any saved choice for Codex or Claude: he has chosen, so nothing is offered.
    if (Object.values(s.memoryOn).some(v => v === false)) return undefined;
    if (BUILT_IN.some(ai => Object.prototype.hasOwnProperty.call(s.memoryOn, ai))) return undefined;
    const ais = BUILT_IN.filter(ai => !locked(ai));
    if (!ais.length) return undefined;
    return { id: `memory-defaults-${print(`${text ?? '\0none'}\n${ais.join(',')}`)}`, ais };
  } catch { return undefined; }
}

/**
 * Saves one switch at a time. `start`: the settings, or how to read them from disk now; read again right before each save, so a change
 * made in another view is kept and a later click can't bring back an earlier value.
 */
export function switchSaver(write: (text: string) => Promise<void>, start: MemorySettings | (() => MemorySettings), readAsync?: () => Promise<string | null>) {
  let now = typeof start === 'function' ? undefined : start.version === 2 ? normalSettings({ ...start, absent: start.absent ?? 'off' }) : normalSettings(start);
  const read = typeof start === 'function' ? start : () => now!;
  let queue: Promise<void> = Promise.resolve();
  /** `edit` gets what is saved now; it returns the new settings, or a sentence for why nothing is saved. */
  const change = (edit: (saved: MemorySettings) => MemorySettings | string) => {
    const run = queue.then(async () => {
      // Read as saved now. A text that can't be read: as last saved here.
      if (readAsync && now) try { now = readSettings(await readAsync(), false); } catch { /* as last saved here */ }
      const used = new Set<object>(); reading = used;
      let saved: MemorySettings; try { saved = read(); } finally { reading = undefined; }
      const next = edit(saved);
      if (typeof next === 'string') throw new Error(next);
      // From the first save on, the file counts as seen: if it vanishes later, all off, never the fresh defaults again. Marked before the write,
      // so a read while the write is on its way can't bring the defaults back either.
      for (const r of used) seenFile.add(r);
      const clean = normalSettings(next); await write(JSON.stringify(clean)); if (now) now = clean;
    });
    queue = run.catch(() => {});
    return run;
  };
  return {
    get: () => read(),
    set: (ai: AiId, on: SwitchValue) => change(saved => ({ ...saved, memoryOn: { ...saved.memoryOn, [ai]: on } })),
    change,
    /** Only for the Perplexity memory warning screen's Allow button, for the target it warned about. `still`: asked again right before writing. It turns no switch on. */
    accept: (target: Target, still: () => boolean, at: Date = new Date()) => change(saved => still() !== true ? 'The program for Perplexity changed. Read the warning again.'
      : { ...saved, perplexityMemoryAccepted: { version: ACCEPT_VERSION, at: at.toISOString(), nonce: randomUUID(), target } }),
  };
}
