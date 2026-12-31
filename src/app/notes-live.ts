import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { providers } from '../providers';
import { neverWhy } from './notes-words';
import type { ProviderView, Recipient, Store } from './store';

type Source = Pick<Store, 'get' | 'recipient'>;
type Resolution = { resolvedFile?: string };

/** The displayed settings can lag another window. The recipient reads current
 * preferences; verify the actual registered object, not just its display name. */
export function liveBuiltIn(store: Source, ai: string): (ProviderView & Resolution & { liveModel: string }) | undefined {
  try {
    const matches = store.get().providers.filter(p => p.id === ai);
    const view: (ProviderView & Resolution) | undefined = matches[0];
    const registered = providers.find(p => p.id === ai);
    if (!view || matches.length !== 1 || view.own !== undefined || !registered || registered.kind !== 'built-in'
      || view.name !== registered.name || typeof view.model !== 'string' || typeof view.file !== 'string') return;
    const to: (Recipient & Resolution) | undefined = store.recipient({ provider: ai, model: view.model });
    // Send can remember a different, selected model before the view catches up.
    // Both models must be eligible. The connector also gates the question's model.
    if (!to || to.ai !== registered || to.provider !== ai || to.own !== undefined || to.name !== view.name
      || to.file !== view.file || to.model !== view.model || typeof to.set !== 'string'
      || neverWhy(view, to.model) || neverWhy(view, to.set)) return;
    // Neither a typed path nor automatic discovery identifies the verified
    // executable by itself. This requirement does not affect offline setup.
    if (ai === 'perplexity' && (typeof view.resolvedFile !== 'string'
      || !path.isAbsolute(view.resolvedFile) || to.resolvedFile !== view.resolvedFile)) return;
    return { ...view, liveModel: to.set };
  } catch { return; }
}

/** An independent, device-local revision. Even a window opened before the
 * grant must invalidate it on a path change, including A → B → A. */
export class PerplexityRoute {
  constructor(private store: Source, private read: () => unknown, private write: (revision: string) => void) {}

  private initial = true;
  /** Notification hint only. Authorization always uses the live recipient. */
  observed() {
    const view: (ProviderView & Resolution) | undefined = this.store.get().providers.find(p => p.id === 'perplexity');
    return view?.resolvedFile;
  }

  /** Only the unresolved check at startup may defer a decision. A failure
   * or any completed lookup permanently ends that exception this session. */
  checking() {
    if (!this.initial) return false;
    try {
      const rows = this.store.get().providers.filter(p => p.id === 'perplexity');
      const view: (ProviderView & Resolution) | undefined = rows[0];
      if (rows.length === 1 && view && view.state === 'checking' && view.resolvedFile === undefined
        && view.own === undefined && typeof this.read() === 'string') return true;
    } catch { /* Treat a failed lookup as a decision, not a delay. */ }
    this.initial = false;
    return false;
  }

  invalidate() {
    try {
      const revision = randomUUID();
      this.write(revision);
      return this.read() === revision;
    } catch { return false; }
  }

  private binding(review: boolean) {
    try {
      const view = liveBuiltIn(this.store, 'perplexity'), revision = this.read();
      if (!view || (typeof revision !== 'string' || !revision) && !(review && revision == null)) return;
      const target = [view.id, view.file, view.resolvedFile, revision];
      if (!review) return JSON.stringify(target);
      if (view.liveModel === view.model) return JSON.stringify([...target, view.model]);
    } catch { /* Never expose preferences or executable paths in messages. */ }
    return;
  }

  target() { return this.binding(false); }

  review() {
    const shown = this.binding(true);
    if (!shown) return;
    let used = false;
    return () => {
      if (used) return false;
      used = true;
      return this.binding(true) === shown && this.invalidate();
    };
  }
}
