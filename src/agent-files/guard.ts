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
export function check(value: unknown, why: string): asserts value {
  if (!value) throw new Error(why);
}

export interface Grant {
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

function physical(s: BigIntStats) {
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
  const key = fold(name);
  return key === 'crosscheck answers' ||
    /^(?:agents?|claude|gemini|skills?|copilot|codex|cursor|windsurf|clinerules)(?:\..+|[ _-]+(?:instructions?|guide|rules|override|local|final|v\d+))?(?:[ _-]+(?:\(?copy\)?|\(?\d+\)?))*\.md$/.test(key) ||
    /\.(?:instructions?|agent|prompt|chatmode)(?:\..+)?\.md$/.test(key);
}

/** A protected folder from the settings, in the form paths are compared in. */
export function protectedKey(raw: string) {
  const parts = raw.replace(/\\/g, '/').split('/').map(s => s.trim()).filter(Boolean);
  check(parts.every(s => s !== '.' && s !== '..'), 'Check the protected folder settings.');
  return fold(parts.join('/'));
}

function component(name: string) {
  check(typeof name === 'string' && name.length > 0 && Buffer.byteLength(name) <= 200 &&
    /^[\p{L}\p{N}\p{Sc}\p{Extended_Pictographic}()_¿¡-][\p{L}\p{M}\p{N}\p{Sc}\p{Extended_Pictographic} &!,()'’+%_.=;@–—“”，。、¿¡-]*$/u.test(name) && !/[ .]$/.test(name) &&
    !name.includes('..') && !/%[a-f0-9]{2}/i.test(name) && name.normalize('NFKC') === name.replace(/，/g, ','),
    'Use an unambiguous visible name.');
  check(!reserved(name), 'This name is reserved for configuration or instructions.');
}

export function noteName(name: string) {
  component(name);
  check(name.endsWith('.md') && !/[ .]\.md$/.test(name), 'Only Markdown notes are allowed.');
}

function directory(path: string, device: bigint) {
  const stat = lstatSync(path, { bigint: true });
  check(stat.isDirectory() && stat.dev === device && realpathSync.native(path) === path,
    'Choose a real local folder, not an alias, mount or link.');
  return physical(stat);
}

// Look at the actual directory even on case-sensitive disks. A missing exact
// name does not authorize creating a different spelling of an existing file.
function child(parent: string, name: string) {
  const key = fold(name);
  const match = readdirSync(parent).filter(other => fold(other) === key);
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
    const key = fold(path);
    for (const raw of this.excluded()) {
      const prefix = protectedKey(raw);
      check(prefix && key !== prefix && !key.startsWith(prefix + '/'), 'That path is protected.');
    }
  }

  bind(path: string, edit: boolean, create: boolean): Grant {
    check(typeof edit === 'boolean' && typeof create === 'boolean' && (!create || edit), 'Invalid folder grant.');
    check(directory(this.root, this.device) === this.vault, 'The vault has changed.');
    this.allowed(path);
    const parts = path.split('/');
    check(parts.length <= 16, 'Choose a shallower folder.');
    let dir = this.root, identity = this.vault;
    for (const part of parts) {
      component(part);
      check(child(dir, part), 'The folder is missing.');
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
    const grant = grants.filter(g => path === g.path || path.startsWith(g.path + '/'))
      .sort((a, b) => b.path.length - a.path.length)[0];
    check(grant, 'This folder is outside the allowed folders.');
    this.verify(grant);
    return this.bind(path, grant.edit, grant.create);
  }

  /** The only path construction for a vault file. No nested or relative destinations. */
  private locate(grant: Grant, name: string) {
    noteName(name);
    this.verify(grant);
    this.allowed(grant.path + '/' + name);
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

  read(grant: Grant, name: string): Image | null {
    const { path, mark } = this.locate(grant, name);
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
