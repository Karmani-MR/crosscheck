import type { App } from 'obsidian';
import type { Saved } from '../context/index';
import { NOT_SAVED } from '../context/sentences';

const KEY = 'crosscheck-note-exclusions', isList = (value: unknown): value is string[] => Array.isArray(value) && value.every(one => typeof one === 'string');

/**
 * The questions about exclusions that are open, and the exclusions he confirmed as missing. Only their paths, in Obsidian's own storage for this vault on this computer.
 * It writes without waiting: when the settings window closes, Obsidian can lose the answer to a file call, and he closes it right after he answers. It also means that no older write can land over a newer one.
 * Reading it back shows what Obsidian has, not what is on the disk already. After a crash the last change can be missing.
 */
export function noteLists(app: Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>) {
  const load = (): Saved | undefined => {
    try {
      const { open, missing } = app.loadLocalStorage(KEY) as Saved;
      return isList(open) && isList(missing) ? { open, missing } : undefined;
    } catch { return; }
  };
  // Without them it is like the first day: the finder asks about each exclusion that names nothing.
  let now = load() ?? { open: [], missing: [] };
  return {
    read: () => structuredClone(now),
    /** Fails if it is not there afterwards. The error of the storage could hold a path. */
    save({ open, missing }: Saved) {
      const next = { open: [...open], missing: [...missing] };
      try { app.saveLocalStorage(KEY, next); } catch { throw new Error(NOT_SAVED); }
      if (JSON.stringify(load()) !== JSON.stringify(next)) throw new Error(NOT_SAVED);
      now = next;
    },
  };
}
