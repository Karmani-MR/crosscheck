// The two changes to a file that organizing makes. A tag or link is added at the end of the same file, and a copy of the old text
// is on disk first. Undo never cuts that file: it moves it out of the vault into Crosscheck's private folder (beside the note under
// a hidden name only if that can't be done) and puts a trimmed copy in its place. No name
// is written over or removed blindly: what stands there is first moved aside and looked at, and a name is only taken with a link,
// which refuses a taken one. When a save gets in the way, files are kept rather than tidied.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as disk from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { Kept, Untouched } from './organize';

export type Disk = Pick<typeof disk, 'closeSync' | 'fchmodSync' | 'fstatSync' | 'fsyncSync' | 'ftruncateSync' | 'writeSync' | 'linkSync' | 'lstatSync' | 'openSync' | 'readdirSync' | 'readFileSync' | 'renameSync' | 'unlinkSync' | 'writeFileSync'> & { clone(from: string, to: string): void };

/**
 * A new file with the same text. On a Mac, `cp -c -p` also keeps the creation date, tags and other attributes. Elsewhere Node can
 * keep only the text and the mode: the creation date and extended attributes of the copy are new.
 */
export function clone(from: string, to: string) {
  if (process.platform === 'darwin') execFileSync('/bin/cp', ['-c', '-p', '--', from, to], { stdio: 'ignore', timeout: 10_000 });
  else disk.copyFileSync(from, to, disk.constants.COPYFILE_EXCL);
}
const REAL: Disk = { ...disk, clone };

const FULL = 'The disk is full, so nothing was changed.';
const FAILED = 'The note could not be written, so it is as it was.';
const NEWER = 'The note changed just now, so it was left as it is.';
const NO_LINKS = 'This disk cannot move or rename a note without risking another file, so nothing was changed. Do it in Obsidian instead.';
const NO_LINKS_UNDO = 'This disk cannot undo that without risking another file, so nothing was changed. Take the tag or link off in the note instead.';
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
  const it = dirname(aside) === dirname(path) ? `the hidden file ${short(aside)}` : `the file ${aside}`;
  try { fs.linkSync(aside, path); remove(fs, aside); return; } catch (error) {
    if (code(error) === 'EEXIST') throw new Kept(`A save arrived during the change, so nothing was removed. The earlier file is kept as ${it}.`);
  }
  // Never a rename instead: it would replace a file saved to the name a moment ago.
  throw new Kept(`The note could not be given its name back. Nothing was deleted or replaced. It is ${it}. If there is no file called ${short(path)} now, move it back and give it that name.`);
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

/** What an Undo left: where the note from before it is (a full path outside the vault, or else the name of a hidden file beside the note), and the identity of the file now at the note's name. */
export interface Undone { copy: string; outside: boolean; made: string }

/**
 * Adds to the end of the note, or takes exactly that end off again for Undo: `next` starts with `current`, or `current` with `next`.
 * `still` is asked right before. Throws `Untouched` if the note is as it was, and `Kept` if it may not be.
 *
 * Adding goes into the same file, so its creation date, tags and other attributes stay, and a copy of the text from before is on
 * disk until it is done. A write that fails is never rolled back by cutting, which could cut a newer save: the file stays as it is
 * and the copy is kept.
 */
export function replaceNote(path: string, current: string, next: string, still: () => boolean, fs: Disk = REAL, keepIn: () => string = () => ''): Undone | undefined {
  const was = Buffer.from(current), want = Buffer.from(next);
  const add = want.length > was.length, [short_, long] = add ? [was, want] : [want, was];
  if (!long.subarray(0, short_.length).equals(short_)) throw new Untouched(FAILED);
  if (!add) return takeOff(fs, path, was, want, still, keepIn);
  const recovery = hidden(path, 'recovery'), kept = `A copy of the text from before it is the hidden file ${short(recovery)} next to the note.`;
  let fd: number | undefined, touched = false;
  const holds = () => fs.readFileSync(path);
  /** Whether the name still leads to the file that is open. */
  const ours = () => same(fs.fstatSync(fd!, { bigint: true }), fs.lstatSync(path, { bigint: true }));
  try {
    copy(fs, recovery, current, Number(fs.lstatSync(path, { bigint: true }).mode & 0o777n));
    // Appending always goes to the end as it is then, also past a save made in the meantime.
    fd = fs.openSync(path, disk.constants.O_RDWR | NOFOLLOW | disk.constants.O_APPEND);
    if (!still() || !holds().equals(was) || !ours()) throw new Untouched(NEWER);
    touched = true;
    for (let at = was.length; at < want.length;) at += fs.writeSync(fd, want, at, want.length - at);
    fs.fsyncSync(fd);
    if (!ours()) throw new Kept(`The note was replaced by another save during the change, and that save was left as it is. ${kept}`);
    if (!holds().equals(want)) throw new Kept(`The note was saved again during the change. Check it. ${kept}`);
  } catch (error) {
    if (!touched) { remove(fs, recovery); throw refused(error); }
    if (error instanceof Kept) throw error;
    // Nothing is cut or written to put it right. It is only looked at: as it was, or left as it is with the copy.
    let unchanged = false;
    try { unchanged = ours() && holds().equals(was); } catch { /* then it counts as changed */ }
    if (!unchanged) throw new Kept(`The change could not be finished or checked. The tag or link, or a part of it, may be at the end of the note. Nothing was cut off. Look at the note. ${kept}`);
    remove(fs, recovery);
    throw refused(error);
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* it is already on disk */ }
  }
  remove(fs, recovery);
}

const PENDING = '.pending';
interface Pending { note: string; copies: string[]; trimmed: string }
const taken = (fs: Disk, path: string) => { try { fs.lstatSync(path); return true; } catch { return false; } };

function remember(fs: Disk, folder: string, pending: Pending) {
  const record = join(folder, `${randomBytes(6).toString('hex')}${PENDING}`);
  try { copy(fs, record, JSON.stringify(pending), 0o600); } catch (error) { remove(fs, record); throw error; }
  settle(fs, record);
  return record;
}

/**
 * At start: gives back the name of any note that a crash or a failed disk left without one during Undo. Nothing is replaced: a file
 * that now has the name stays. `folder` is where the records are, and only notes inside `root` are looked at.
 */
export function restoreNotes(folder: string, root: string, fs: Disk = REAL) {
  const restored: string[] = [], failed: string[] = [];
  let names: string[] = [];
  try { names = fs.readdirSync(folder).map(String).filter(name => name.endsWith(PENDING)); } catch { /* nothing was ever undone */ }
  for (const name of names) {
    const record = join(folder, name);
    try {
      const written = JSON.parse(String(fs.readFileSync(record, 'utf8'))) as Pending;
      // The paths are taken as they resolve: a note only inside the vault, its files only where Undo puts them.
      const note = resolve(written.note), trimmed = written.trimmed && resolve(written.trimmed);
      if (!note.startsWith(root + sep)) continue;
      const copies = written.copies.filter(Boolean).map(at => resolve(at)).filter(at => dirname(at) === resolve(folder) || dirname(at) === dirname(note) && short(at).startsWith('.crosscheck-recovery-'));
      const from = copies.find(at => taken(fs, at) && fs.lstatSync(at).isFile());
      let there = true;
      try { fs.lstatSync(note); } catch (error) { if (code(error) !== 'ENOENT') continue; there = false; }
      if (!there) {
        if (!from) continue;
        putBack(fs, from, note);
        restored.push(short(note));
      } else if (from && !same(fs.lstatSync(from, { bigint: true }), fs.lstatSync(note, { bigint: true }))) {
        failed.push(`There is a file called ${short(note)}, so it was left as it is. An earlier file of that note, from an Undo that did not finish cleanly, is ${dirname(from) === dirname(note) ? `the hidden file ${short(from)} next to it` : `in Crosscheck's private folder: ${from}`}.`);
      }
      // The unfinished trimmed copy. The note's text is in the file that has its name.
      if (trimmed && dirname(trimmed) === dirname(note) && short(trimmed).startsWith('.crosscheck-next-')) remove(fs, trimmed);
      remove(fs, record);
    } catch (error) { if (error instanceof Kept) failed.push(error.message); }
  }
  return { restored, failed };
}

/**
 * Undo of a tag or link. The file with the note is moved away and never written to again, so that a program that already had it
 * open writes into a file that is kept. It goes to `keepIn`, a folder outside the vault, by a rename, which only works on the same
 * disk; otherwise it stays beside the note under a hidden name. A copy of it is cut, and gets the note's name with a link, which
 * replaces nothing. The moved file is kept also when all went well.
 */
function takeOff(fs: Disk, path: string, was: Buffer, want: Buffer, still: () => boolean, keepIn: () => string): Undone {
  const trimmed = hidden(path, 'next');
  let backup = hidden(path, 'recovery'), outside = false;
  /** Said in messages: where the note from before Undo is. */
  const where = () => outside ? `the file ${backup}` : `the hidden file ${short(backup)} next to the note`;
  let seen: disk.BigIntStats, record = '';
  /** The record goes once the note's name is taken again. */
  const forget = () => { if (record && taken(fs, path)) remove(fs, record); };
  /** Whether the file is still the one that was looked at, with nothing written into it. */
  const unchanged = (at: string) => {
    const now = fs.lstatSync(at, { bigint: true });
    return same(now, seen) && now.mtimeNs === seen.mtimeNs && now.size === seen.size && fs.readFileSync(at).equals(was);
  };
  try {
    seen = fs.lstatSync(path, { bigint: true });
    if (!still() || !unchanged(path)) throw new Untouched(NEWER);
    // Without hard links the name could not be given without replacing, so that is asked first.
    const probe = hidden(path, 'probe');
    try { fs.linkSync(path, probe); } catch (error) { throw NO_LINK_CODES.test(code(error)) ? new Untouched(NO_LINKS_UNDO) : error; }
    remove(fs, probe);
    const folder = keepIn();
    const away = folder && join(folder, `${randomBytes(4).toString('hex')} ${short(path).slice(-80)}`);
    // Written before the name is free for a moment, so that the next start can give it back after a crash.
    if (folder) record = remember(fs, folder, { note: path, copies: [away, backup], trimmed });
    if (away) try {
      fs.renameSync(path, away);
      backup = away;
      outside = true;
    } catch { /* another disk, or no such place: it stays beside the note */ }
    if (!outside) fs.renameSync(path, backup);
  } catch (error) { forget(); throw refused(error); }
  try {
    if (!unchanged(backup)) throw new Untouched(NEWER);
    fs.clone(backup, trimmed);
    const fd = fs.openSync(trimmed, disk.constants.O_RDWR | NOFOLLOW);
    try {
      if (!fs.readFileSync(trimmed).equals(was)) throw new Untouched(NEWER);
      fs.ftruncateSync(fd, want.length);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (!fs.readFileSync(trimmed).equals(want)) throw new Untouched(FAILED);
    if (!unchanged(backup)) throw new Untouched(NEWER);
    fs.linkSync(trimmed, path);
  } catch (error) {
    remove(fs, trimmed);
    // Throws `Kept`, with its own words, if the name is taken or can't be given back.
    // If this throws, the record stays, so that the next start tries again.
    putBack(fs, backup, path);
    forget();
    throw refused(error);
  }
  forget();
  remove(fs, trimmed);
  settle(fs, path);
  let now: disk.BigIntStats;
  try {
    now = fs.lstatSync(path, { bigint: true });
    if (!fs.readFileSync(path).equals(want)) throw new Kept(`The note was saved again during Undo. Check it. The note from before Undo is ${where()}.`);
    if (!unchanged(backup)) throw new Kept(`Something wrote into the note during Undo. Nothing is lost: that text is in ${where()}. Copy it from there.`);
  } catch (error) {
    throw error instanceof Kept ? error : new Kept(`Undo could not be checked. Look at the note. The note from before Undo is ${where()}.`);
  }
  return { copy: outside ? backup : short(backup), outside, made: [now.dev, now.ino, now.birthtimeNs].join(':') };
}

/** Moves a note without ever replacing or removing a file that is not it. */
export function moveNote(from: string, to: string, fs: Disk = REAL) {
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
