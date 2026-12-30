// The approval record lives outside the vault and decides whether a memory may be used, not the note.
import { createHmac, randomBytes } from 'node:crypto';
import type { RecordFile } from './types';

export interface PrivateIO { read(name: string): Promise<string | null>; write(name: string, text: string): Promise<void> }
const RECORDS = 'memory-records.json', KEY = 'memory-key';

export class Records {
  private constructor(private io: PrivateIO, private key: Buffer, public file: RecordFile) {}
  static async open(io: PrivateIO, vaultPath: string, folder: string) {
    let k = await io.read(KEY);
    if (!k) { k = randomBytes(32).toString('hex'); await io.write(KEY, k); }
    const raw = await io.read(RECORDS);
    let file: RecordFile = { version: 1, vaultPath, folder, memories: [], forgotten: [] };
    if (raw) { try { const f = JSON.parse(raw) as RecordFile; if (f.version === 1) file = f; } catch { /* unreadable records: nothing is usable */ } }
    return new Records(io, Buffer.from(k, 'hex'), file);
  }
  /** Keyed hash, so a short fact can't be guessed from it. */
  hash(text: string) { return createHmac('sha256', this.key).update(normalize(text)).digest('hex'); }
  /** True when the vault or memory folder moved, or this is another computer: nothing is used until Marc confirms. */
  moved(vaultPath: string, folder: string) { return this.file.vaultPath !== vaultPath || this.file.folder !== folder; }
  async save() { await this.io.write(RECORDS, JSON.stringify(this.file, null, 1)); }
}
export const normalize = (t: string) => t.replace(/\r\n/g, '\n').trim();
