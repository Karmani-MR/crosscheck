// The two changes to a file that organizing makes, both to the same file, so that its dates and attributes stay. Text is only ever
// added at the end, or that end taken off again, and a copy of the old text is on disk until that is done. No name is written over
// or removed blindly: what stands there is first moved aside and looked at, and a name is only taken with a link, which refuses a
// taken one. When a save gets in the way, files are kept rather than tidied.
import { randomBytes } from 'node:crypto';
import * as disk from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { Kept, Untouched } from './organize';

export type Disk = Pick<typeof disk, 'closeSync' | 'fchmodSync' | 'fstatSync' | 'fsyncSync' | 'ftruncateSync' | 'writeSync' | 'linkSync' | 'lstatSync' | 'openSync' | 'readFileSync' | 'renameSync' | 'unlinkSync' | 'writeFileSync'>;

const FULL = 'The disk is full, so nothing was changed.';
const FAILED = 'The note could not be written, so it is as it was.';
const NEWER = 'The note changed just now, so it was left as it is.';
const NO_LINKS = 'This disk cannot move or rename a note without risking another file, so nothing was changed. Do it in Obsidian instead.';
const NO_LINK_CODES = /^(EPERM|ENOTSUP|EOPNOTSUPP|ENOSYS|EXDEV|EMLINK)$/;
const code = (error: unknown) => (error as { code?: string } | null)?.code ?? '';
const refused = (error: unknown) => error instanceof Untouched || error instanceof Kept ? error : new Untouched(/^(ENOSPC|EDQUOT)$/.test(code(error)) ? FULL : FAILED);
const short = (path: string) => path.slice(path.lastIndexOf(sep) + 1);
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

/** Gives the file at `aside` its name back, unless something new has taken it. Then both stay. */
function putBack(fs: Disk, aside: string, path: string) {
  try { fs.linkSync(aside, path); } catch { throw new Kept(`A save arrived during the change, so nothing was removed. The earlier file is kept as the hidden file ${short(aside)} next to the note.`); }
  remove(fs, aside);
}

/** Takes away the name `path` only if it is one more name of the file at `other`. Anything else stays where it is. */
function dropExtra(fs: Disk, path: string, other: string) {
  const aside = hidden(path, 'extra');
  try { fs.renameSync(path, aside); } catch { return false; }
  let extra = false;
  try { extra = same(fs.lstatSync(aside, { bigint: true }), fs.lstatSync(other, { bigint: true })); } catch { /* then it stays */ }
  if (extra) remove(fs, aside); else putBack(fs, aside, path);
  return extra;
}

/** When a move is given up but the new name could not be taken back: both stay, and the words say so. */
function takeBack(fs: Disk, to: string, from: string) {
  if (!dropExtra(fs, to, from)) throw new Kept(`A save arrived during the move, so nothing was removed. The note is at its old name, and there is also a file named ${short(to)} at the destination. Look at both.`);
}

const NOFOLLOW = disk.constants.O_NOFOLLOW ?? 0;

/**
 * Adds to the end of the note, or takes exactly that end off again for Undo: `next` starts with `current`, or `current` with `next`.
 * The file stays the same file, so its creation date, macOS tags and other attributes stay. Nothing already in it is written over.
 * `still` is asked right before. Throws `Untouched` if the note is as it was, and `Kept` if a save got in the way.
 */
export function replaceNote(path: string, current: string, next: string, still: () => boolean, fs: Disk = disk) {
  const was = Buffer.from(current), want = Buffer.from(next);
  const add = want.length > was.length, [short_, long] = add ? [was, want] : [want, was];
  if (!long.subarray(0, short_.length).equals(short_)) throw new Untouched(FAILED);
  const recovery = hidden(path, 'recovery'), kept = `A copy of the text from before it is the hidden file ${short(recovery)} next to the note.`;
  let fd: number | undefined, touched = false;
  const holds = () => fs.readFileSync(path);
  /** Whether the name still leads to the file that is open. */
  const ours = () => same(fs.fstatSync(fd!, { bigint: true }), fs.lstatSync(path, { bigint: true }));
  try {
    copy(fs, recovery, current, Number(fs.lstatSync(path, { bigint: true }).mode & 0o777n));
    // Appending always goes to the end as it is then, also past a save made in the meantime.
    fd = fs.openSync(path, disk.constants.O_RDWR | NOFOLLOW | (add ? disk.constants.O_APPEND : 0));
    const seen = fs.fstatSync(fd, { bigint: true });
    if (!still() || !holds().equals(was) || !ours()) throw new Untouched(NEWER);
    // A cut must not follow any save, so the file is asked once more right before it.
    if (!add) {
      const now = fs.fstatSync(fd, { bigint: true });
      if (now.mtimeNs !== seen.mtimeNs || now.size !== seen.size) throw new Untouched(NEWER);
    }
    touched = true;
    if (add) for (let at = was.length; at < want.length;) at += fs.writeSync(fd, want, at, want.length - at);
    else fs.ftruncateSync(fd, want.length);
    fs.fsyncSync(fd);
    if (!ours()) throw new Kept(`The note was replaced by another save during the change, and that save was left as it is. ${kept}`);
    if (!holds().equals(want)) throw new Kept(`The note was saved again during the change. Check it. ${kept}`);
  } catch (error) {
    if (!touched) { remove(fs, recovery); throw refused(error); }
    if (error instanceof Kept) throw error;
    // Only a part of our own addition is taken off again. Anything else in the file stays.
    let back = false;
    try {
      const now = holds();
      back = ours() && (now.equals(was) || (add && now.length <= want.length && now.length > was.length && now.equals(want.subarray(0, now.length))));
      if (back && now.length > was.length) { fs.ftruncateSync(fd!, was.length); fs.fsyncSync(fd!); }
    } catch { back = false; }
    if (!back) throw new Kept(`The change could not be finished or checked. Look at the note. ${kept}`);
    remove(fs, recovery);
    throw refused(error);
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* it is already on disk */ }
  }
  remove(fs, recovery);
}

/** Moves a note without ever replacing or removing a file that is not it. */
export function moveNote(from: string, to: string, fs: Disk = disk) {
  const recovery = hidden(from, 'recovery');
  let text: string;
  try {
    text = fs.readFileSync(from, 'utf8');
    copy(fs, recovery, text, Number(fs.lstatSync(from, { bigint: true }).mode & 0o777n));
  } catch (error) { remove(fs, recovery); throw refused(error); }
  try { fs.linkSync(from, to); } catch (error) {
    remove(fs, recovery);
    if (code(error) === 'EEXIST') throw new Untouched('That destination is already in use.');
    throw NO_LINK_CODES.test(code(error)) ? new Untouched(NO_LINKS) : refused(error);
  }
  // Out of the way first, then looked at. Removing it by its old name could remove a file that was saved there a moment ago.
  const aside = hidden(from, 'moving');
  try { fs.renameSync(from, aside); } catch (error) { takeBack(fs, to, from); remove(fs, recovery); throw refused(error); }
  let original: disk.BigIntStats;
  try {
    original = fs.lstatSync(aside, { bigint: true });
    if (!same(original, fs.lstatSync(to, { bigint: true }))) throw new Untouched(NEWER);
    fs.unlinkSync(aside);
  } catch (error) {
    // Back to the old name, which is only taken if something new was saved there.
    putBack(fs, aside, from);
    // The new name goes only if it is still one more name of what is at the old one. If not, the copy stays too.
    takeBack(fs, to, from);
    remove(fs, recovery);
    throw refused(error);
  }
  // The destination can have been saved over just before the old name went. Then the copy is the note, and it stays.
  let there = false;
  try { there = same(original, fs.lstatSync(to, { bigint: true })); } catch { /* gone */ }
  if (!there) throw new Kept(`A save arrived during the move. A copy of the note is the hidden file ${short(recovery)} in the folder it was in.`);
  remove(fs, recovery);
  settle(fs, from); settle(fs, to);
}
