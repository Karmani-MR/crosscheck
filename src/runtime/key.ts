import type { KeyPlace } from '../providers/own';
import { forgetShell, shellValue } from './locate';

/** Obsidian's own key storage. Missing where it does not exist or does not encrypt. */
export interface Vault { get(name: string): string | null }
export type Key = { ok: true; value: string } | { ok: false; message: string };
const no = (message: string): Key => ({ ok: false, message });

export const NO_STORE = 'Obsidian cannot keep a key safely on this computer. Use an environment variable instead.';

export const NO_CONTACT = 'Not contacted yet. Crosscheck contacts it only when you press a button.';

/** Obsidian's storage is read again for every press. What the login shell gave is kept in memory until the service refuses it. No message ever has the key or a part of it. */
export async function readKey(place: KeyPlace, vault: Vault | undefined): Promise<Key> {
  let value: string | null | undefined, from: string;
  if ('secret' in place) {
    if (!vault) return no(NO_STORE);
    from = 'Obsidian\'s key storage';
    try { value = vault.get(place.secret); } catch { return no('Obsidian could not read the key.'); }
  } else {
    from = `the environment variable ${place.env}`;
    value = process.env[place.env] || await shellValue(place.env);
    // The next try looks again, because it may have been set in between.
    if (!value) forgetShell(place.env);
  }
  value = value?.trim();
  if (!value) return no(`There is no key in ${from}. Add it, then try again.`);
  // Anything else could not be sent, or could not be told apart in a reply.
  return /^[\x21-\x7e]{8,}$/.test(value) ? { ok: true, value } : no(`What is in ${from} does not look like a key.`);
}

/** After a refusal the key may be replaced, so the terminal is asked again next time. */
export function forgetKey({ key }: { key?: KeyPlace }) { if (key && 'env' in key) forgetShell(key.env); }
