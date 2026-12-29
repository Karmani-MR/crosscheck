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
const full = 'The private run history is full. Keep or clear old history before running another agent.';

// The caller supplies a dedicated device-local location, not a vault setting.
// Exports, synced notes and fabricated receipts never authorize restoration.
export class Journal {
  private readonly key: Buffer;
  private readonly identity: string;

  constructor(private dir: string, private vault: string, root: string) {
    check(dir === resolve(dir) && relative(root, dir).split('/')[0] === '..' &&
      relative(dir, root).split('/')[0] === '..' && realpathSync.native(dirname(dir)) === dirname(dir),
      'Choose a private history folder outside this vault.');
    try { mkdirSync(dir, { mode: 0o700 }); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
    this.identity = this.directory();
    if (!readdirSync(dir).length) this.write('key', randomBytes(32));
    this.key = this.read('key');
    check(this.key.length === 32, lost);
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

  private write(name: string, bytes: Buffer) {
    check(this.directory() === this.identity, lost);
    const path = join(this.dir, name);
    const temp = name === 'key' ? path : join(this.dir, randomUUID() + '.tmp');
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

  save(run: Receipt) {
    check(UUID.test(run.id) && this.read('key').equals(this.key), lost);
    const body = JSON.stringify(run);
    const bytes = Buffer.from(this.sign(body) + '\n' + body);
    const name = run.id + '.json';
    const names = readdirSync(this.dir);
    const used = names.filter(n => n !== name).reduce((total, n) => total + lstatSync(join(this.dir, n)).size, 0);
    // A new run must leave room for result stamps and later Undo messages
    // on every existing receipt. Updates can use that reserve.
    const reserve = names.includes(name) ? 0 : 16384 * names.length;
    check(used + bytes.length + reserve <= LIMIT, full);
    this.write(name, bytes);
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
