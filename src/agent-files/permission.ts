import type { Connector, Policy, Refusal, Verdict, Who } from '../context/contract';
import { hideKeys } from '../context/private';
import { RESTART } from '../context/sentences';
import { check } from './guard';

export type AgentPolicy = Policy & Pick<Connector, 'watch'> & Partial<Pick<Connector, 'open' | 'openForUser' | 'mayFill'>>;
export interface Access { policy: AgentPolicy; who: Who }
export type Usable = Exclude<Verdict, { use: 'no' }>;
const unavailable = 'Crosscheck cannot check access to notes right now.';
const refuse = () => { throw new Error(unavailable); };
/** Until the store supplies the vault connector, no note can go out. */
export const disconnected: AgentPolicy = { mayRead: refuse, mayUse: refuse, mayName: refuse, watch: refuse };
const message: Record<Refusal, string> = {
  'not-chosen': 'Choose which notes Crosscheck may use in settings first.',
  confirm: 'Check the excluded notes and folders in settings first.',
  checking: 'Your vault just changed. Please try again.',
  restart: RESTART,
  'plugin-folder': "Crosscheck can't read its own plugin folder, so no notes are used. Check that the folder is there and can be opened, then try again.",
  missing: 'The note is no longer listed in the vault.',
  ai: 'This AI is not allowed to receive notes.',
  excluded: 'This note is excluded.',
  folder: 'This folder is not allowed.',
  unreadable: 'Crosscheck cannot read this note.',
};

/** A refusal that would be the same for every note, in words for the list of notes. Empty for a refusal of one note. */
export const noNotes = (reason: string, name = 'Codex') => reason === message.ai ? `${name} isn’t allowed notes. Allow it in Settings, under Notes for AIs.`
  : reason === message['not-chosen'] || reason === message.confirm || vaultProblem(reason) ? reason : '';

/** These are not individual exclusions. Dropping one item cannot resolve them. */
export const vaultProblem = (reason: string) => reason === message.checking || reason === message['plugin-folder'] || reason === message.restart;

/** Only an explicit refusal of this note may be skipped beside another one. Unknown or vault-wide failures still stop preparation. */
export class RefusedNote extends Error {}
function denied(why: Refusal): never {
  switch (why) {
    case 'missing': case 'excluded': case 'folder': case 'ai': case 'unreadable': throw new RefusedNote(message[why]);
    case 'not-chosen': case 'confirm': case 'plugin-folder': case 'checking': case 'restart': throw new Error(message[why]);
    default: return refuse();
  }
}

export const notSent = (path: string, reason: string) => 'Not sent: ' + safePath(path) + '. ' + reason;

export function folderProblem({ policy, who }: Access, path: string) {
  let result;
  try { result = policy.mayName(path, who); } catch { return refuse(); }
  if (result?.use === 'yes') return '';
  if (result?.use !== 'no') return refuse();
  if (result.why === 'excluded') return 'This folder is excluded.';
  if (result.why === 'missing') return 'This folder is no longer listed in the vault.';
  if (result.why === 'unreadable') return `Crosscheck doesn't give an AI the name of "${safePath(path)}", because it may not use any note in it.`;
  return message[result.why] ?? unavailable;
}

export function leftOut(details: readonly string[]) {
  const reasons = [];
  if (details.some(reason => reason !== 'possible password')) reasons.push('personal details');
  if (details.includes('possible password')) reasons.push('a possible password');
  return 'This may contain ' + (reasons.join(' and ') || 'private information') + '. Check the text before adding it.';
}

export function checkRead({ policy, who }: Access, path: string) {
  let result;
  try { result = policy.mayRead(path, who); } catch { return refuse(); }
  if (result?.use === 'no') denied(result.why);
  check(result?.use === 'yes', unavailable);
}

/** Never forward a thrown message: it could contain a piece of the raw note. */
export function checkUse({ policy, who }: Access, path: string, raw: string): Usable {
  let result;
  try { result = structuredClone(policy.mayUse(path, raw, who)); } catch { return refuse(); }
  if (result?.use === 'no') denied(result.why);
  check(result, unavailable);
  check(['yes', 'keys-hidden', 'left-out'].includes(result.use) && typeof result.text === 'string' &&
    typeof result.print === 'string' && Number.isSafeInteger(result.hidden) && result.hidden >= 0 &&
    (result.use !== 'left-out' || (result.why === 'personal' && Array.isArray(result.details))), unavailable);
  return result;
}

export function unchanged(a: Usable, b: Usable) {
  return a.use === b.use && a.text === b.text && a.hidden === b.hidden && a.print === b.print &&
    (a.use !== 'left-out' || (b.use === 'left-out' && a.why === b.why && JSON.stringify(a.details) === JSON.stringify(b.details)));
}

/** The connector counts keys in the title as well as the text. Its verdict carries only the body. */
export function safePath(path: string) {
  return path.split('/').map(part => part.endsWith('.md') ?
    hideKeys(part.slice(0, -3)).text + '.md' : hideKeys(part).text).join('/');
}
