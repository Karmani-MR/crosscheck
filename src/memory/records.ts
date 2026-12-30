// The approval record lives outside the vault and decides whether a memory may be used, not the note.
import { createHmac, randomBytes } from 'node:crypto';
import type { RecordFile } from './types';

export interface PrivateIO { read(name: string): Promise<string | null>; write(name: string, text: string): Promise<void> }
const RECORDS = 'memory-records.json', KEY = 'memory-key';

export class Records {
  private constructor(private io: PrivateIO, private key: Buffer, public file: RecordFile, public readonly broken: boolean) {}
  static async open(io: PrivateIO, vaultPath: string, folder: string) {
    let k = await io.read(KEY), broken = false;
    if (k === null) { k = randomBytes(32).toString('hex'); await io.write(KEY, k); }
    if (!/^[0-9a-f]{64}$/.test(k.trim())) { broken = true; k = randomBytes(32).toString('hex'); }
    const raw = await io.read(RECORDS);
    let file: RecordFile = { version: 1, vaultPath, folder, memories: [], forgotten: [] };
    if (raw !== null) {
      try { const f = JSON.parse(raw) as RecordFile; if (f.version === 1 && Array.isArray(f.memories) && Array.isArray(f.forgotten)) file = f; else broken = true; }
      catch { broken = true; }
    }
    // Unreadable records or key: nothing is usable and nothing is overwritten until Marc looks.
    if (broken) file = { version: 1, vaultPath, folder, memories: [], forgotten: [] };
    return new Records(io, Buffer.from(k.trim(), 'hex'), file, broken);
  }
  /** Keyed hash, so a short fact can't be guessed from it. */
  hash(text: string) { return createHmac('sha256', this.key).update(normalize(text)).digest('hex'); }
  /** True when the vault or memory folder moved, or this is another computer: nothing is used until Marc confirms. */
  moved(vaultPath: string, folder: string) { return this.file.vaultPath !== vaultPath || this.file.folder !== folder; }
  snapshot() { return JSON.stringify(this.file); }
  /** Saves; if that fails or times out, puts back what was there and saves that, so a memory Marc was told failed is never used, now or after a late write lands. */
  async saveOrUndo(before: string) {
    try { await this.save(); }
    catch (e) { this.file = JSON.parse(before) as RecordFile; await this.save().catch(() => {}); throw e; }
  }
  async save() {
    if (this.broken) throw new Error('Crosscheck could not read its memory records, so it will not change them.'); await this.io.write(RECORDS, JSON.stringify(this.file, null, 1)); }
}
export const normalize = (t: string) => t.replace(/\r\n/g, '\n').trim();
