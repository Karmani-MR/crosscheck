// Each AI's own shared-memory switch. Off unless Marc turns it on; Perplexity can't be turned on in this version.
import { isLockedOff, type AiInfo } from './picker';
import type { AiId } from './types';
export interface MemorySettings { memoryOn: Record<AiId, boolean> }
export const DEFAULT_MEMORY_SETTINGS: MemorySettings = { memoryOn: {} };
/** Anything other than an explicit true is off. */
export const memorySwitch = (s: MemorySettings | undefined, info: (ai: AiId) => AiInfo | undefined = () => undefined) => (ai: AiId) => !isLockedOff(ai, info(ai)) && s?.memoryOn?.[ai] === true;
