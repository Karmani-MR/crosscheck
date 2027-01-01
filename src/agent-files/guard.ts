import { createHash } from 'node:crypto';
import {
  closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync, readdirSync, readSync,
  realpathSync, writeFileSync, type BigIntStats,
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

export const MAX_NOTE = 128 * 1024;
export const MAX_TOTAL = 512 * 1024;
export const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
// Lower case comes first too: upper case alone leaves ẞ as it is, but turns ß into SS.
export const fold = (s: string) => s.normalize('NFKC').toLowerCase().toUpperCase().toLowerCase().normalize('NFC');
// Only for denying a path or a new name. Never resolve a read, write, grant or Undo by appearance.
/** The most folders inside one another that may be used. */
export const MAX_DEPTH = 16;
const blank = /[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800\u{13441}\u{13442}\u{16fe4}\u{1107f}\u2d7f\u{1bc9d}]/gu;
export const visibleFold = (s: string) => fold(s.replace(blank, ''));
class Refusal extends Error {}
export function check(value: unknown, why: string): asserts value {
  if (!value) throw new Refusal(why);
}

/** The path of a whole-vault grant, and of the folder of a note at the top. No folder can have this name, and an empty path still means nothing. */
export const TOP = '.';
export const folderOf = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : TOP;
export const joinPath = (folder: string, name: string) => folder === TOP ? name : folder + '/' + name;
export const covers = (grant: { path: string; scope?: 'vault' }, folder: string) =>
  grant.scope === 'vault' || folder === grant.path || folder.startsWith(grant.path + '/');

export interface Grant {
  /** Only on a whole-vault grant, together with the path `.`. */
  scope?: 'vault';
  path: string;
  identity: string;
  edit: boolean;
  create: boolean;
}

export interface Image {
  text: string;
  hash: string;
  stamp: string;
  mode: number;
}

export function physical(s: BigIntStats) {
  check(s.ino > 0n && s.birthtimeNs > 0n, 'This disk cannot identify files reliably.');
  return [s.dev, s.ino, s.birthtimeNs].join(':');
}

function stamp(s: BigIntStats) {
  check(s.isFile() && s.nlink === 1n && s.size <= BigInt(MAX_NOTE), 'Expected one small, unlinked note.');
  return [physical(s), s.mtimeNs, s.ctimeNs, s.size].join(':');
}

/** The part of a stamp that stays when the file is written to. A copy or a file saved in its place has another. */
export const fileOf = (stamp: string) => stamp.split(':').slice(0, 3).join(':');

/** Crosscheck's saved answers, and instruction files for AI tools. */
export function reserved(name: string) {
  const key = visibleFold(name);
  return key === 'crosscheck answers' ||
    /^(?:agents?|claude|gemini|skills?|copilot|codex|cursor|windsurf|clinerules)(?:\..+|[ _-]+(?:instructions?|guide|rules|override|local|final|v\d+))?(?:[ _-]+(?:\(?copy\)?|\(?\d+\)?))*\.md$/.test(key) ||
    /\.(?:instructions?|agent|prompt|chatmode)(?:\..+)?\.md$/.test(key);
}

/** A protected folder from the settings, in the form paths are compared in. */
export function protectedKey(raw: string) {
  const parts = raw.replace(/\\/g, '/').split('/').map(s => s.trim()).filter(Boolean);
  check(parts.every(s => s !== '.' && s !== '..'), 'Check the protected folder settings.');
  return visibleFold(parts.join('/'));
}

// For the character check only: treat a complete emoji as one allowed character.
// In particular, neither a bare # or * nor a loose joiner is a valid extension.
const emoji = /[0-9#*]\ufe0f\u20e3|\p{Regional_Indicator}{2}|\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}|(?:\p{Emoji_Modifier_Base}\p{Emoji_Modifier}|\p{Extended_Pictographic}[\ufe0e\ufe0f]?)(?:\u200d(?:\p{Emoji_Modifier_Base}\p{Emoji_Modifier}|\p{Extended_Pictographic}[\ufe0e\ufe0f]?))*/gu;
function component(name: string) {
  check(typeof name === 'string' && name.length > 0 && Buffer.byteLength(name) <= 200 &&
    /^[\p{L}\p{N}\p{Sc}\p{Extended_Pictographic}()_¿¡-][\p{L}\p{M}\p{N}\p{Sc}\p{Extended_Pictographic} &!,()'’+%_.=;@–—“”，。、¿¡-]*$/u.test(name.replace(emoji, 'A')) && !/[ .]$/.test(name) &&
    !name.includes('..') && !/%[a-f0-9]{2}/i.test(name) && name.normalize('NFKC') === name.replace(/，/g, ','),
    'Use an unambiguous visible name.');
  check(!reserved(name), 'This name is reserved for configuration or instructions.');
}

export function noteName(name: string) {
  component(name);
  check(name.endsWith('.md') && !/[ .]\.md$/.test(name), 'Only Markdown notes are allowed.');
}

// This stricter rule is for an agent's new destination, never an existing path or recovery.
export function proposedName(name: string) {
  noteName(name);
  check(!/[#*]/.test(name), 'Choose a new name without # or *.');
  const plain = name.replace(emoji, 'A')
    .replace(/(?<=\p{L})(?<=\p{Script=Mongolian})[\u180b-\u180d\u180f]|(?<=\p{Script=Han})[\ufe00-\ufe02\u{e0100}-\u{e01ef}]/gu, '');
  check(plain === plain.replace(blank, ''), 'Use an unambiguous visible name.');
}

function directory(path: string, device: bigint) {
  const stat = lstatSync(path, { bigint: true });
  check(stat.isDirectory() && stat.dev === device && realpathSync.native(path) === path,
    'Choose a real local folder, not an alias, mount or link.');
  return physical(stat);
}

/** Exists only while listing choices. Keep every spelling on disk, not just the folders Obsidian knows. */
type Listing = Map<string, Map<string, string[]> | null>;
const unavailableFolder = 'Crosscheck could not check this folder on disk.';
function bySpelling(parent: string, listing: Listing) {
  const known = listing.get(parent);
  check(known !== null, unavailableFolder);
  if (known) return known;
  const names = new Map<string, string[]>();
  // A failed read and a successful but empty listing have different explanations.
  listing.set(parent, null);
  for (const actual of readdirSync(parent)) {
    const key = fold(actual), matches = names.get(key);
    if (matches) matches.push(actual);
    else names.set(key, [actual]);
  }
  listing.set(parent, names);
  return names;
}

// Look at the actual directory even on case-sensitive disks. A missing exact
// name does not authorize creating a different spelling of an existing file.
function child(parent: string, name: string, listing?: Listing) {
  const key = fold(name);
  const match = listing ? bySpelling(parent, listing).get(key) ?? [] : readdirSync(parent).filter(other => fold(other) === key);
  check(match.length === 0 || (match.length === 1 && match[0] === name), 'Ambiguous spelling or case.');
  return match.length === 1;
}

/** For a local, unsynced pilot vault. Never accept a model-supplied vault root. */
export class Guard {
  readonly vault: string;
  private device: bigint;

  constructor(readonly root: string, private excluded: () => readonly string[]) {
    check(isAbsolute(root) && root === resolve(root) && root !== '/' && !!constants.O_NOFOLLOW,
      'A local vault with link protection is required.');
    this.device = lstatSync(root, { bigint: true }).dev;
    this.vault = directory(root, this.device);
  }

  private allowed(path: string) {
    const key = visibleFold(path);
    for (const raw of this.excluded()) {
      const prefix = protectedKey(raw);
      check(prefix && key !== prefix && !key.startsWith(prefix + '/'), 'That path is protected.');
    }
  }

  /** The list gives out no grants. Save, verify, read and write always check the disk afresh. */
  selectableFolders(paths: readonly string[], refused?: (path: string, reason: string) => void) {
    const listing: Listing = new Map();
    return paths.filter(path => {
      try { this.inspect(path, false, false, listing); return true; }
      catch (error) {
        // Filesystem error text can contain an absolute path. Only show our own messages.
        refused?.(path, error instanceof Refusal ? error.message : unavailableFolder);
        return false;
      }
    });
  }

  bind(path: string, edit: boolean, create: boolean): Grant {
    return this.inspect(path, edit, create);
  }

  private inspect(path: string, edit: boolean, create: boolean, listing?: Listing): Grant {
    check(typeof edit === 'boolean' && typeof create === 'boolean' && (!create || edit), 'Invalid folder grant.');
    check(directory(this.root, this.device) === this.vault, 'The vault has changed.');
    this.allowed(path);
    if (path === TOP) return { scope: 'vault', path, identity: this.vault, edit, create };
    const parts = path.split('/');
    check(parts.length <= MAX_DEPTH, 'Choose a shallower folder.');
    let dir = this.root, identity = this.vault;
    for (const part of parts) {
      component(part);
      check(child(dir, part, listing), 'The folder is missing.');
      dir = join(dir, part);
      identity += '/' + directory(dir, this.device);
    }
    return { path, identity, edit, create };
  }

  verify(grant: Grant) {
    check(this.bind(grant.path, grant.edit, grant.create).identity === grant.identity,
      'The folder or disk identifier changed. Check the volume and set up access again.');
  }

  // Bind every intervening folder, not just the top-level grant. Replacing a
  // selected subfolder must not redirect a pending write or a later Undo.
  within(grants: readonly Grant[], path: string): Grant {
    // A chosen folder says more than the whole vault.
    const size = (g: Grant) => g.scope ? 0 : g.path.length;
    const grant = grants.filter(g => covers(g, path)).sort((a, b) => size(b) - size(a))[0];
    check(grant, 'This folder is outside the allowed folders.');
    this.verify(grant);
    return this.bind(path, grant.edit, grant.create);
  }

  /** The only path construction for a vault file. No nested or relative destinations. */
  private locate(grant: Grant, name: string) {
    noteName(name);
    this.verify(grant);
    this.allowed(joinPath(grant.path, name));
    const dir = join(this.root, grant.path);
    const exists = child(dir, name);
    const path = join(dir, name);
    if (!exists) return { path, mark: null };
    const stat = lstatSync(path, { bigint: true });
    check(stat.dev === this.device && stat.isFile() && realpathSync.native(path) === path,
      'This is not a direct local file.');
    return { path, mark: stamp(stat) };
  }

  exists(grant: Grant, name: string) {
    return this.locate(grant, name).mark !== null;
  }

  /** Pin a picked note without reading its contents. Never resolve its ID by name alone. */
  noteStamp(grant: Grant, name: string) {
    return this.locate(grant, name).mark;
  }

  /** Called only after the exact file is known to be absent. Check all siblings, even unindexed ones. */
  checkNew(grant: Grant, name: string) {
    proposedName(name);
    this.verify(grant);
    const key = visibleFold(name);
    check(!readdirSync(join(this.root, grant.path)).some(other => visibleFold(other) === key),
      'A name in this folder looks the same. Choose another name.');
  }

  /** An existing source may already have a lookalike sibling. After moving
   * the source away, that sibling would prevent restoring the original name. */
  checkRestorable(grant: Grant, name: string) {
    proposedName(name);
    this.verify(grant);
    const key = visibleFold(name);
    check(!readdirSync(join(this.root, grant.path)).some(other => other !== name && visibleFold(other) === key),
      'Another name would prevent Undo. Choose a different note.');
  }

  read(grant: Grant, name: string, expectedStamp?: string): Image | null {
    const { path, mark } = this.locate(grant, name);
    if (expectedStamp !== undefined) check(mark === expectedStamp, 'The note changed before it could be read.');
    if (!mark) return null;
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const s = fstatSync(fd, { bigint: true });
      check(stamp(s) === mark, 'The file was replaced.');
      const bytes = Buffer.alloc(Number(s.size));
      check(readSync(fd, bytes) === bytes.length && stamp(fstatSync(fd, { bigint: true })) === mark &&
        this.locate(grant, name).mark === mark, 'The file changed while reading.');
      const text = bytes.toString('utf8');
      check(Buffer.from(text).equals(bytes) && !text.includes('\0'), 'A UTF-8 text note is required.');
      return { text, hash: digest(text), stamp: mark, mode: Number(s.mode & 0o777n) };
    } finally { closeSync(fd); }
  }

  create(grant: Grant, name: string, text: string, restoring: boolean, mode?: number) {
    const { path, mark } = this.locate(grant, name);
    check(mark === null && (grant.create || restoring) && grant.edit, 'Creation is not allowed here.');
    if (!restoring) this.checkNew(grant, name);
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      mode === undefined ? 0o666 : 0o600);
    try {
      const s = fstatSync(fd, { bigint: true });
      check(stamp(s) === this.locate(grant, name).mark, 'The new file changed.');
      writeFileSync(fd, text);
      if (mode !== undefined) fchmodSync(fd, mode & 0o777);
      fsyncSync(fd);
    } finally { closeSync(fd); }
  }
}
