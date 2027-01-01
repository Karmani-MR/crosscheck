import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { check } from './guard';
import type { Receipt } from './contract';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const LIMIT = 32 * 1024 * 1024;
const lost = 'The private run history is missing or damaged. Undo is not available for this run.';
const full = 'The private run history is full. Keep or clear old history before running another teammate.';

// The caller supplies a dedicated device-local location, not a vault setting.
// Exports, synced notes and fabricated receipts never authorize restoration.
export class Journal {
  propertyProblem?: string;
  private readonly key: Buffer;
  private readonly identity: string;

  constructor(private dir: string, private vault: string, root: string) {
    check(dir === resolve(dir) && relative(root, dir).split('/')[0] === '..' &&
      relative(dir, root).split('/')[0] === '..' && realpathSync.native(dirname(dir)) === dirname(dir),
      'Choose a private history folder outside this vault.');
    try { mkdirSync(dir, { mode: 0o700 }); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
    this.identity = this.directory();
    if (readdirSync(dir).every(name => name === '.DS_Store')) this.write('key', randomBytes(32));
    this.key = this.readKey();
    check(this.key.length === 32, lost);
    // macOS can renumber a disk. Do not mistake all receipts for damaged
    // ones, or silently trust a different volume mounted at the same path.
    const marker = 'vault';
    const binding = this.sign('vault identity');
    if (readdirSync(dir).includes(marker)) {
      check(this.read(marker).toString() === binding,
        'The vault, disk identifier or private history key changed. Check the volume before setting up access again. Keep the original history for recovery.');
    } else this.write(marker, Buffer.from(binding));
  }

  private directory() {
    const s = lstatSync(this.dir, { bigint: true });
    check(s.isDirectory() && realpathSync.native(this.dir) === this.dir && process.getuid &&
      s.uid === BigInt(process.getuid()) && (s.mode & 0o077n) === 0n, lost);
    return [s.dev, s.ino, s.birthtimeNs].join(':');
  }

  private read(name: string) {
    check(this.directory() === this.identity, lost);
    const fd = openSync(join(this.dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const s = fstatSync(fd);
      check(s.isFile() && s.nlink === 1 && s.uid === process.getuid!() &&
        (s.mode & 0o077) === 0 && s.size <= LIMIT, lost);
      return readFileSync(fd);
    } finally { closeSync(fd); }
  }

  private write(name: string, bytes: Buffer, exclusive = false) {
    check(this.directory() === this.identity, lost);
    const path = join(this.dir, name);
    const temp = exclusive || name === 'key' ? path : join(this.dir, randomUUID() + '.tmp');
    const fd = openSync(temp, 'wx', 0o600);
    try {
      try { writeFileSync(fd, bytes); fsyncSync(fd); }
      finally { closeSync(fd); }
      if (temp !== path) renameSync(temp, path);
      const parent = openSync(this.dir, 'r');
      try { fsyncSync(parent); } finally { closeSync(parent); }
    } catch (e) {
      if (temp !== path) try { unlinkSync(temp); } catch { /* keep the last durable record */ }
      throw e;
    }
  }

  private sign(body: string) {
    return createHmac('sha256', this.key).update(this.vault + '\n' + body).digest('hex');
  }

  private readKey() {
    try { return this.read('key'); }
    catch { throw new Error('The private history key is missing or unreadable. Keep the history and restore the original key.'); }
  }

  properties(): string[] {
    check(this.readKey().equals(this.key), lost);
    this.propertyProblem = undefined;
    try {
      if (!readdirSync(this.dir).includes('properties')) return [];
      const data = this.read('properties').toString('utf8'), body = data.slice(65);
      check(data.slice(0, 65) === this.sign('properties\n' + body) + '\n', lost);
      const names = JSON.parse(body);
      check(Array.isArray(names) && names.every(n => typeof n === 'string'), lost);
      return names;
    } catch {
      this.propertyProblem = 'Cannot verify the local property list. No remembered properties were used.';
      return [];
    }
  }

  allow(names: string[]) {
    const body = JSON.stringify([...new Set([...this.properties(), ...names])]);
    check(Buffer.byteLength(body) <= 8192, 'The local property list is full.');
    this.write('properties', Buffer.from(this.sign('properties\n' + body) + '\n' + body));
    this.propertyProblem = undefined;
  }

  /** Whether a record of this size has room, in place of the one with that name if there is one. */
  fits(size: number, name = '') {
    const names = readdirSync(this.dir);
    const used = names.filter(n => n !== name).reduce((total, n) => total + lstatSync(join(this.dir, n)).size, 0);
    // A new run must leave room for result stamps and later Undo messages
    // on every existing receipt. Updates can use that reserve.
    const reserve = names.includes(name) ? 0 : 16384 * names.length;
    return used + size + reserve <= LIMIT;
  }

  save(run: Receipt, initial = false) {
    check(typeof run.id === 'string' && UUID.test(run.id), 'Invalid run ID.');
    check(this.readKey().equals(this.key), lost);
    const body = JSON.stringify(run);
    const bytes = Buffer.from(this.sign(body) + '\n' + body);
    const name = run.id + '.json';
    check(!initial || !readdirSync(this.dir).includes(name), 'A receipt already exists for this run.');
    check(this.fits(bytes.length, name), full);
    // Create the first record exclusively even if another writer won the race.
    this.write(name, bytes, initial);
  }

  load(id: string): Receipt {
    try {
      check(UUID.test(id) && this.read('key').equals(this.key), lost);
      const data = this.read(id + '.json').toString('utf8');
      const body = data.slice(65);
      check(data.slice(0, 65) === this.sign(body) + '\n', lost);
      const run = JSON.parse(body);
      check(run.id === id, lost);
      return run;
    } catch { throw new Error(lost); }
  }

  ids() {
    check(this.directory() === this.identity, lost);
    return readdirSync(this.dir).filter(n => n.endsWith('.json') && UUID.test(n.slice(0, -5))).map(n => n.slice(0, -5));
  }
}
