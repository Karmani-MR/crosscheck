import type { FileGate } from '../agent-files';
import { safePath } from '../agent-files/permission';

/** A note whose text went into a run: which file it was, and how many likely keys were hidden in it. A run from before that was counted has no number. */
export interface NoteBehind { path: string; identity: string; hidden?: number }
/** How such a note stands now. Undefined if it is gone, or no longer a note the agent can have. */
export type NoteNow = ReturnType<FileGate['recall']> | undefined;

/** Whether the AI may have the note, and so its name too. One with personal details never goes along again, also not one the user once added. */
export const shared = (now: NonNullable<NoteNow>) => !('refused' in now) && !now.personal;
/** Says which note or folder, but not why: what was found in it is nobody's business on this screen. */
export const notShared = (path: string) => `${safePath(path)} is not shared with this AI now.`;

/**
 * An earlier reply can quote every note behind it, so it goes out again only if each of them could go out now with nothing more held back than then.
 * Says for one note why not, or gives an empty text. `gone` is for a note that is not there: what is known about that, if anything.
 */
export function noteProblem({ path, identity, hidden }: NoteBehind, now: NoteNow, reply: boolean, gone = ''): string {
  const quotes = reply ? ' Its reply can quote words from it.' : '';
  return !now ? `${safePath(path)} ${gone || 'was moved or deleted, or the teammate can no longer read it.'}${quotes}`
    : 'refused' in now || now.personal ? notShared(path)
    : now.identity !== identity ? `${safePath(path)} is not the same file as then.${quotes}`
    // Not only from none to one: a second key could be in the reply just as well.
    : now.hidden > (hidden ?? 0) ? `More of ${safePath(path)} is held back now than then.${quotes}` : '';
}
