// Each AI's own shared-memory switch. Off unless Marc turns it on; Perplexity also needs its own yes on the memory warning screen.
import { randomUUID } from 'node:crypto';
import { ACCEPT_VERSION, memoryLocked, validAccepted, type Accepted, type ContextLock, type Current, type Target } from './perplexity';
import type { AiInfo } from './picker';
import type { AiId } from './types';
export interface MemorySettings {
  memoryOn: Record<AiId, boolean>;
  /** Written only by the Perplexity memory warning screen's Allow button. A switch that is on never counts as this. */
  perplexityMemoryAccepted?: Accepted;
}
export const DEFAULT_MEMORY_SETTINGS: MemorySettings = { memoryOn: {} };
/** Anything other than an explicit true is off. */
/**
 * What a switch is about: the AI itself, as vault context's own switch judges it (notes-words: model 'any'). The model actually sent
 * is checked again at preview and at the last check before sending, so a locked model never gets memories.
 */
export const itself = (info: AiInfo | undefined): AiInfo => ({ ...info, model: 'any' });
export const memorySwitch = (s: MemorySettings | undefined, info: (ai: AiId) => AiInfo | undefined = () => undefined, lock?: ContextLock, current?: Current) => (ai: AiId) => !memoryLocked(ai, itself(info(ai)), s, lock, current) && s?.memoryOn?.[ai] === true;

/** Anything but a map of true/false is read as all off. A Perplexity yes is kept only as its exact shape, version and a real time. */
export function normalSettings(raw: unknown): MemorySettings {
  const r = raw as { memoryOn?: unknown; perplexityMemoryAccepted?: unknown } | null;
  const on = r?.memoryOn, out: Record<string, boolean> = {};
  if (on && typeof on === 'object' && !Array.isArray(on)) for (const [k, v] of Object.entries(on)) if (v === true) out[k] = true;
  const a = r?.perplexityMemoryAccepted;
  if (!validAccepted(a)) return { memoryOn: out };
  const { provider, file, resolvedFile, moved } = a.target;
  return { memoryOn: out, perplexityMemoryAccepted: { version: ACCEPT_VERSION, at: a.at, nonce: a.nonce, target: { provider, file, resolvedFile, moved } } };
}

/** Saves one switch at a time, each from what is saved now plus this one change, so a later click can't bring back an earlier value. */
/** `read`: the file as saved now, so a change made in another window is the start of this one. */
export function switchSaver(write: (text: string) => Promise<void>, start: MemorySettings, read?: () => Promise<string | null>) {
  let now = normalSettings(start), queue: Promise<void> = Promise.resolve();
  const fresh = async () => { if (!read) return; try { const t = await read(); now = normalSettings(t ? JSON.parse(t) : {}); } catch { /* as last saved here */ } };
  return {
    get: () => now,
    set(ai: AiId, on: boolean) {
      const run = queue.then(async () => { await fresh(); const next = normalSettings({ ...now, memoryOn: { ...now.memoryOn, [ai]: on } }); await write(JSON.stringify(next)); now = next; });
      queue = run.catch(() => {});
      return run;
    },
    /** Only for the Perplexity memory warning screen's Allow button, for the target it warned about. `still`: asked again right before writing. It turns no switch on. */
    accept(target: Target, still: () => boolean, at: Date = new Date()) {
      const run = queue.then(async () => {
        await fresh();
        if (still() !== true) throw new Error('The program for Perplexity changed. Read the warning again.');
        const next = normalSettings({ ...now, perplexityMemoryAccepted: { version: ACCEPT_VERSION, at: at.toISOString(), nonce: randomUUID(), target } });
        await write(JSON.stringify(next)); now = next;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}
