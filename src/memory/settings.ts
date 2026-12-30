// Each AI's own shared-memory switch. Off unless Marc turns it on; Perplexity can't be turned on in this version.
import { isLockedOff, type AiInfo } from './picker';
import type { AiId } from './types';
export interface MemorySettings { memoryOn: Record<AiId, boolean> }
export const DEFAULT_MEMORY_SETTINGS: MemorySettings = { memoryOn: {} };
/** Anything other than an explicit true is off. */
/**
 * What a switch is about: the AI itself, as vault context's own switch judges it (notes-words: model 'any'). The model actually sent
 * is checked again at preview and at the last check before sending, so a locked model never gets memories.
 */
export const itself = (info: AiInfo | undefined): AiInfo => ({ ...info, model: 'any' });
export const memorySwitch = (s: MemorySettings | undefined, info: (ai: AiId) => AiInfo | undefined = () => undefined) => (ai: AiId) => !isLockedOff(ai, itself(info(ai))) && s?.memoryOn?.[ai] === true;

/** Anything but a map of true/false is read as all off. */
export function normalSettings(raw: unknown): MemorySettings {
  const on = (raw as { memoryOn?: unknown } | null)?.memoryOn, out: Record<string, boolean> = {};
  if (on && typeof on === 'object' && !Array.isArray(on)) for (const [k, v] of Object.entries(on)) if (v === true) out[k] = true;
  return { memoryOn: out };
}

/** Saves one switch at a time, each from what is saved now plus this one change, so a later click can't bring back an earlier value. */
export function switchSaver(write: (text: string) => Promise<void>, start: MemorySettings) {
  let now = normalSettings(start), queue: Promise<void> = Promise.resolve();
  return {
    get: () => now,
    set(ai: AiId, on: boolean) {
      const run = queue.then(async () => { const next = normalSettings({ memoryOn: { ...now.memoryOn, [ai]: on } }); await write(JSON.stringify(next)); now = next; });
      queue = run.catch(() => {});
      return run;
    },
  };
}
