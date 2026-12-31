// What the Settings part needs from shared memory, set once memory has started. Until then Settings says memory isn't ready.
import type { App } from 'obsidian';
import type { LiveStore } from '../../app/live-store';
import type { Binding, MemorySettings, SwitchValue } from '../../memory/settings';
import type { Current, Target } from '../../memory/perplexity';

export interface MemoryControls {
  store: LiveStore;
  settings: () => MemorySettings;
  /** One switch, saved one at a time from what is saved. */
  save: (ai: string, value: SwitchValue) => Promise<void>;
  /** Whether that AI may get notes now. Fails closed. */
  notesOn: (ai: string) => boolean;
  /** Only for the Perplexity memory warning's Allow. */
  accept: (t: Target) => Promise<void>;
  /** The Perplexity program as saved now. */
  current: Current;
  binding?: Binding;
  /** Runs one of memory's own commands by its id, such as 'memory-write'. */
  run: (id: string) => void;
  /** Told when who may get notes changes. Returns how to stop. */
  subscribe: (changed: () => void) => () => void;
}

const controls = new WeakMap<App, MemoryControls>();
export const memoryControls = (app: App) => controls.get(app);
export function setMemoryControls(app: App, c: MemoryControls | undefined) { if (c) controls.set(app, c); else controls.delete(app); }
