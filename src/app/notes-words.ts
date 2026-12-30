import type { Refusal } from '../context/contract';
import { RESTART } from '../context/sentences';
import { isContextLockedOff, isLockedOff } from '../context/locked';
import { hideKeys, type Detail } from '../context/private';
import type { OwnSetup, ProviderView } from './store';

/** The name of a note for the screen. A key in it stays hidden there too. */
export const noteName = (path: string) => hideKeys(path.split('/').at(-1)!.replace(/\.md$/i, '')).text;

type View = { id: string; name: string; own?: OwnSetup };
/** What the connector has to know about an AI. */
export const about = ({ own }: View) => !own ? {} : own.kind === 'program' ? { program: true } : { address: own.url };

/** Recovery must be able to show one unambiguous, eligible switch for this AI. */
export function pendingIdentity(providers: ProviderView[], ai: string) {
  const matches = providers.filter(p => p.id === ai), view = matches[0];
  if (matches.length !== 1 || !view?.name.trim() || typeof view.model !== 'string' || neverWhy(view, view.model)) return undefined;
  return JSON.stringify([view.model, view.file]);
}

/** Why this AI gets no notes in this version, whatever the user chooses. Empty if he can allow it. Without a model it is only about the AI itself. */
export function neverWhy(ai: View, model = '') {
  if (/^(muse|antigravity)$/i.test(ai.id)) return `${ai.name} is available for chat only in this pilot. It gets no vault notes or shared memories.`;
  // Eligibility for a switch is not consent. The connector requires both.
  if (ai.id === 'perplexity' && !ai.own && !isContextLockedOff(ai.id, { model }, 'chat-notes', true)) return '';
  // Any name that is not locked itself.
  const itself = isLockedOff(ai.id, { ...about(ai), model: 'any' });
  if (!itself && (!model || !isLockedOff(ai.id, { ...about(ai), model }))) return '';
  if (ai.own?.kind === 'program') return `${ai.name} gets no notes in this version. Crosscheck cannot limit the tools of an added program.`;
  if (!itself && !isLockedOff('', { model })) return `"${model}" of ${ai.name} gets no notes in this version. The name leaves it open which company gets the text. Choose a single model.`;
  return `${itself ? ai.name : `This model of ${ai.name}`} gets no notes in this version. Perplexity may be able to reach a computer that is connected to your account, and Crosscheck cannot prevent that.`;
}

/** What was noticed in a note, passwords first. */
export function mayHold(found: Detail[], list: (words: string[]) => string) {
  const rest = found.filter(it => it !== 'possible password').map(it => it.endsWith('details') ? it : `${/^(email|ID)/.test(it) ? 'an' : 'a'} ${it}`), words = found.length > rest.length ? ['a password', ...rest] : rest;
  return words.length ? `May hold ${list(words)}` : '';
}

/** Beside the switch for an added AI. */
export const SERVICE = "This service can pass the text on to other companies. It can add routing, fallbacks or tools in the account's own settings, and Crosscheck can't see that.";
/** Wherever notes are in the list, and beside a text that was opened. */
export const CAN_MISS = 'Crosscheck can miss passwords. Check the text before you send it.';

/** Two reasons that say nothing about what he allowed. */
export const FOR_NOW = 'No notes are used for now.', NOT_STARTED = 'Crosscheck could not start reading notes in this vault, so none are used. Restart Obsidian to try again.';

/** Not an error: he can try again in a moment. */
export const TRY_AGAIN = 'Your vault just changed. Please try again.';

/** He has no question to answer then, so it has to say what is wrong. */
export const NO_FOLDER = "Crosscheck can't read its own plugin folder, so no notes are used. Check that the folder is there and can be opened, then try again.";

/** Why nothing was sent. For the screen only. */
export function changedWords(changed: { path: string; why: Refusal | 'changed' }[], ai: string) {
  const whys = new Set(changed.map(it => it.why)), end = 'Look at the list, then send.';
  if (whys.has('restart')) return RESTART;
  if (whys.has('checking')) return TRY_AGAIN;
  if (whys.has('plugin-folder')) return NO_FOLDER;
  if (whys.has('ai')) return `${ai} may not get notes. ${end}`;
  if (whys.has('not-chosen') || whys.has('confirm')) return `What may be used from your notes changed. ${end}`;
  const names = (list: typeof changed) => [...new Set(list.map(it => `"${noteName(it.path)}"`))].join(', ');
  const edited = changed.filter(it => it.why === 'changed'), lost = changed.filter(it => it.why === 'missing'), gone = changed.filter(it => it.why !== 'changed' && it.why !== 'missing');
  return [edited.length && `${names(edited)} changed since the list was shown.`, lost.length && `${names(lost)} no longer ${lost.length > 1 ? 'exist' : 'exists'}.`, gone.length && `${names(gone)} can no longer be used.`, end].filter(Boolean).join(' ');
}
