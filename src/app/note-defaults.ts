import { digest } from '../agent-files/guard';
import { setupModel } from '../context/locked';
import { liveBuiltIn } from './notes-live';
import { pendingIdentity } from './notes-words';
import type { ProviderView, Store } from './store';

// This is a fixed offer, not a loop over the provider registry. A new provider
// or a service with a familiar display name must never inherit permission.
export const DEFAULT_RECIPIENTS = ['codex', 'claude'] as const;
const names = { codex: 'Codex', claude: 'Claude' };

/** One built-in, no program override, no routing model or ambiguous alias.
 * Empty model means the built-in tool's own default. */
export function defaultRecipient(providers: ProviderView[], ai: string) {
  const id = DEFAULT_RECIPIENTS.find(it => it === ai);
  if (!id) return undefined;
  const p = providers.find(it => it.id === id);
  if (!p || p.name !== names[id] || p.own !== undefined || p.file !== '' || typeof p.model !== 'string') return undefined;
  if (!setupModel(p.model)) return undefined;
  return pendingIdentity(providers, id);
}

/** While reviewing, require the displayed model to be current. Later a
 * normal send may have remembered a different allowed model; the connector
 * checks the request itself, including on the last pre-send check. */
export function liveDefault(store: Pick<Store, 'get' | 'recipient'>, ai: string, reviewing: boolean) {
  const view = liveBuiltIn(store, ai);
  if (!view || !setupModel(view.liveModel) || (reviewing && view.liveModel !== view.model)) return;
  return defaultRecipient([view], ai);
}

/** Only the opaque print reaches the caller, never a path or program setup. */
export function defaultOffer(providers: ProviderView[], version: number) {
  const pair = DEFAULT_RECIPIENTS.map(id => defaultRecipient(providers, id));
  return pair.every(Boolean) ? digest(JSON.stringify([version, pair])) : undefined;
}
