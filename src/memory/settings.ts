// Each AI's own shared-memory switch. Codex and Claude start on in a fresh profile; Perplexity also needs its own yes on the memory warning screen.
import { randomUUID } from 'node:crypto';
import { ACCEPT_VERSION, targetPrint, memoryLocked, validAccepted, type Accepted, type ContextLock, type Current, type Target } from './perplexity';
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
  /** For each AI he turned on himself: a print of the program or address it was turned on for. Another one now: off until he turns it on again. */
  bound?: Record<AiId, string>;
}
/** What memory checks of the AI as it is now. `print`: the program or address now (undefined: unknown, so off). `defaultOk`: may the fresh default use it (a plain built-in, no program of his own, no router). */
/** Prefix of a binding written by the one-click default offer. */
export const DEFAULT_MARK = 'default:';
export interface Binding {
  print(ai: AiId): string | undefined; defaultOk(ai: AiId): boolean;
  /** Only on this computer, never saved in the settings file: the program last allowed and the one now, for the question after a change. */
  program?(ai: AiId): { was: string | undefined; now: string; print: string } | undefined;
  /** His one click on that question: memory for this AI only, for exactly the program shown (`print`). */
  allow?(ai: AiId, shown: { now: string; print: string }): Promise<void>;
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

/** `changed`: he turned it on, but for another program, address or model than this AI has now (or before this was kept): off until he turns it on again. */
export type MemoryState = 'on' | 'off' | 'changed' | 'default-on' | 'follows-notes-on' | 'follows-notes-off' | 'locked';
const asked = (notesOn: (ai: AiId) => boolean, ai: AiId) => { try { return notesOn(ai) === true; } catch { return false; } };
/** What his switch says now, with the notes permission asked now. Any error: off. */
export const memoryState = (s: MemorySettings | undefined, info: (ai: AiId) => AiInfo | undefined = () => undefined, lock?: ContextLock, current?: Current, notesOn: (ai: AiId) => boolean = () => false, binding?: Binding) => (ai: AiId): MemoryState => {
  try {
    if (memoryLocked(ai, itself(info(ai)), s, lock, current)) return 'locked';
    const map = s?.memoryOn, v = map && Object.prototype.hasOwnProperty.call(map, ai) ? map[ai] : undefined;
    if (v === true) {
      // Bound to what he turned it on for. Perplexity has its own warning and target instead.
      if (binding && ai !== 'perplexity') {
        const was = s?.bound?.[ai], now = binding.print(ai);
        if (typeof was !== 'string' || now === undefined) return 'changed';
        // Turned on by the one-click default offer: kept only under the same rules as the fresh default.
        if (was.startsWith(DEFAULT_MARK)) { try { return was === DEFAULT_MARK + now && binding.defaultOk(ai) === true ? 'default-on' : 'changed'; } catch { return 'changed'; } }
        if (was !== now) return 'changed';
      }
      return 'on';
    }
    // Perplexity, past its own warning: only his own explicit on counts, never a default or notes.
    if (ai === 'perplexity') return 'off';
    if (v === false) return 'off';
    if (v === undefined && s?.starts === 'on' && BUILT_IN.includes(ai)) { try { return !binding || binding.defaultOk(ai) === true ? 'default-on' : 'off'; } catch { return 'off'; } }
    const follows = v === 'notes' || (v === undefined && s?.absent === 'notes');
    if (!follows) return 'off';
    return asked(notesOn, ai) ? 'follows-notes-on' : 'follows-notes-off';
  } catch { return 'locked'; }
};
/** On: his explicit true, or following notes while that AI may get notes. An explicit false always wins. */
export const memorySwitch = (s: MemorySettings | undefined, info: (ai: AiId) => AiInfo | undefined = () => undefined, lock?: ContextLock, current?: Current, notesOn: (ai: AiId) => boolean = () => false, binding?: Binding) => {
  const state = memoryState(s, info, lock, current, notesOn, binding);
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
    const yes = validAccepted(a) ? { perplexityMemoryAccepted: { version: ACCEPT_VERSION, at: a.at, nonce: a.nonce, target: { provider: a.target.provider, print: a.target.print } } } : {};
    const bound: Record<string, string> = {};
    if (isMap(raw.bound)) for (const [k, v] of Object.entries(raw.bound)) if (out[k] === true && typeof v === 'string' && /^(default:)?[0-9a-f]{64}$/.test(v)) bound[k] = v;
    return { version: 2, memoryOn: out, absent, ...(raw.starts === 'on' && { starts: 'on' as const }), ...yes, ...(Object.keys(bound).length > 0 && { bound }) };
  }
  if (raw.version !== undefined) return { ...BROKEN_MEMORY_SETTINGS, memoryOn: {} };
  // A file from before version 2 carries no Perplexity yes: it is asked again. His explicit off is kept as off.
  if (isMap(on)) for (const [k, v] of Object.entries(on)) if (v === true || v === false) out[k] = v;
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
export function switchSaver(write: (text: string) => Promise<void>, start: MemorySettings | (() => MemorySettings), readAsync?: () => Promise<string | null>, print?: (ai: AiId) => string | undefined) {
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
    /** An on is bound to the program or address now; with none known, nothing is saved. Any other value drops the binding. */
    set: (ai: AiId, on: SwitchValue) => change(saved => {
      const bound = { ...saved.bound }; delete bound[ai];
      if (on === true && print) { let p: string | undefined; try { p = print(ai); } catch { p = undefined; } if (p === undefined) return 'This AI\'s program or address could not be checked, so memory stays off.'; bound[ai] = p; }
      return { ...saved, memoryOn: { ...saved.memoryOn, [ai]: on }, bound };
    }),
    change,
    /** Binds his earlier on to the program now, only if it is still the one he was shown (`shown`), and only if it is his on. Keeps a Turn on's default mark. */
    rebind: (ai: AiId, shown: string) => change(saved => {
      let now: string | undefined; try { now = print?.(ai); } catch { now = undefined; }
      const was = saved.bound?.[ai];
      if (saved.memoryOn[ai] !== true || now === undefined || now !== shown) return 'The program changed again, so nothing changed. Look again.';
      return { ...saved, bound: { ...saved.bound, [ai]: (typeof was === 'string' && was.startsWith(DEFAULT_MARK) ? DEFAULT_MARK : '') + now } };
    }),
    /** Only for the Perplexity memory warning screen's Allow button, for the target it warned about. `still`: asked again right before writing. It turns no switch on. */
    accept: (target: Target, still: () => boolean, at: Date = new Date()) => change(saved => still() !== true ? 'The program for Perplexity changed. Read the warning again.'
      : { ...saved, perplexityMemoryAccepted: { version: ACCEPT_VERSION, at: at.toISOString(), nonce: randomUUID(), target: targetPrint(target) } }),
  };
}
