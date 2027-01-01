// The two changes to a file that organizing makes. The note is never emptied or written into: its new text is complete on disk
// before it takes the note's place, and a copy of the old text is there until it has.
import { randomBytes } from 'node:crypto';
import * as disk from 'node:fs';
import { dirname, join } from 'node:path';
import { Untouched } from './organize';

export type Disk = Pick<typeof disk, 'closeSync' | 'fchmodSync' | 'fsyncSync' | 'linkSync' | 'lstatSync' | 'openSync' | 'readFileSync' | 'renameSync' | 'unlinkSync' | 'writeFileSync'>;

const FULL = 'The disk is full, so nothing was changed.';
const FAILED = 'The note could not be written, so it is as it was.';
const NEWER = 'The note changed just now, so it was left as it is.';
const NO_LINKS = 'This disk cannot move or rename a note without risking another file, so nothing was changed. Do it in Obsidian instead.';
const code = (error: unknown) => (error as { code?: string } | null)?.code ?? '';
const refused = (error: unknown) => error instanceof Untouched ? error : new Untouched(/^(ENOSPC|EDQUOT)$/.test(code(error)) ? FULL : FAILED);
const same = (a: disk.BigIntStats, b: disk.BigIntStats) => a.dev === b.dev && a.ino === b.ino;
const hidden = (beside: string, what: string) => join(dirname(beside), `.crosscheck-${what}-${randomBytes(6).toString('hex')}.md`);

/** A hidden new file, written, synced and read back. */
function copy(fs: Disk, path: string, text: string, mode: number) {
  const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = disk.constants;
  const file = fs.openSync(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
  try { fs.fchmodSync(file, mode); fs.writeFileSync(file, text); fs.fsyncSync(file); } finally { fs.closeSync(file); }
  if (fs.readFileSync(path, 'utf8') !== text) throw new Untouched(FAILED);
}

const remove = (fs: Disk, path: string) => { try { fs.unlinkSync(path); } catch { /* a hidden file stays, which loses nothing */ } };

/** So that the new names are on the disk too. Not every system can do this for a folder. */
function settle(fs: Disk, path: string) {
  try { const dir = fs.openSync(dirname(path), 'r'); try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); } } catch { /* the file itself is synced */ }
}

/**
 * Puts `next` where the note holds `current`. `still` is asked right before the swap. Throws `Untouched` if the note was left alone.
 * Returns the identity of the file that is the note now.
 */
export function replaceNote(path: string, current: string, next: string, still: () => boolean, fs: Disk = disk): string {
  const recovery = hidden(path, 'recovery'), fresh = hidden(path, 'new'), held = hidden(path, 'old');
  let swapped = false, made = '', newer = false;
  try {
    const was = fs.lstatSync(path, { bigint: true }), mode = Number(was.mode & 0o777n);
    copy(fs, recovery, current, mode);
    copy(fs, fresh, next, mode);
    const s = fs.lstatSync(fresh, { bigint: true });
    made = [s.dev, s.ino, s.birthtimeNs].join(':');
    const now = fs.lstatSync(path, { bigint: true });
    if (!still() || !same(was, now) || was.mtimeNs !== now.mtimeNs || was.size !== now.size || fs.readFileSync(path, 'utf8') !== current) throw new Untouched(NEWER);
    // A second name for the old file, so that a save that slips in right now can be put back. Not every disk can.
    let second = false;
    try { fs.linkSync(path, held); second = true; } catch { /* the checks above are all there is then */ }
    fs.renameSync(fresh, path);
    swapped = true;
    if (second) {
      newer = fs.readFileSync(held, 'utf8') !== current;
      if (newer) { fs.renameSync(held, path); swapped = false; throw new Untouched(NEWER); }
      fs.unlinkSync(held);
    }
    settle(fs, path);
  } catch (error) {
    if (!swapped) {
      // If a newer save could not be put back, its file stays.
      if (!newer || error instanceof Untouched) remove(fs, held);
      remove(fs, fresh); remove(fs, recovery);
      throw refused(error);
    }
    throw new Error('The note was changed, but not everything could be checked. Hidden copies of the old text are next to the note.');
  }
  remove(fs, recovery);
  return made;
}

/** Moves a note without ever replacing or removing a file that is not it. */
export function moveNote(from: string, to: string, fs: Disk = disk) {
  try { fs.linkSync(from, to); } catch (error) {
    if (code(error) === 'EEXIST') throw new Untouched('That destination is already in use.');
    if (/^(EPERM|ENOTSUP|EOPNOTSUPP|ENOSYS|EXDEV|EMLINK)$/.test(code(error))) throw new Untouched(NO_LINKS);
    throw refused(error);
  }
  // Out of the way first, then looked at. Removing it by its old name could remove a file that was saved there a moment ago.
  const aside = hidden(from, 'moving');
  try { fs.renameSync(from, aside); } catch (error) { remove(fs, to); throw refused(error); }
  try {
    if (!same(fs.lstatSync(aside, { bigint: true }), fs.lstatSync(to, { bigint: true }))) throw new Untouched(NEWER);
    fs.unlinkSync(aside);
  } catch (error) {
    // Back to the old name, which is only taken if something new was saved there.
    try { fs.linkSync(aside, from); fs.unlinkSync(aside); } catch { throw new Error('The note could not be put back. It is a hidden file next to where it was.'); }
    remove(fs, to);
    throw refused(error);
  }
  settle(fs, from); settle(fs, to);
}
