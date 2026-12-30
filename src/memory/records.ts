// The approval record lives outside the vault and decides whether a memory may be used, not the note.
import { createHmac, randomBytes } from 'node:crypto';
import type { RecordFile } from './types';

export interface PrivateIO { read(name: string): Promise<string | null>; write(name: string, text: string): Promise<void> }
const RECORDS = 'memory-records.json', KEY = 'memory-key';
/** How far each way from the hint the scan looks before it looks everywhere. */
const NEAR = 4096;
/** The rough place is stored in steps of this many characters, never the exact offset. */
export const PLACE_STEP = 256;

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
    // Test builds of 92b8dd25 stored a rolling hash of the words; it is dropped here and gone from the file at the next save.
    for (const m of file.memories) if (m.anchor && 'roll' in m.anchor) delete (m.anchor as { roll?: number }).roll;
    return new Records(io, Buffer.from(k.trim(), 'hex'), file, broken);
  }
  /** Keyed hash, so a short fact can't be guessed from it. */
  hash(text: string) { return createHmac('sha256', this.key).update(normalize(text)).digest('hex'); }
  /**
   * Where the anchored words are in text, or -1. Looks first at `first` (an offset Crosscheck remembers in memory only, or the stored rough place),
   * then around it, then everywhere, spending at most budget.left keyed hashes. Only the keyed HMAC is compared; nothing else is derived from the words.
   * If the budget runs out first it gives -2, and the caller treats the words as gone, so the memory pauses.
   */
  findAnchor(text: string, anchor: { hash: string; length: number }, budget: { left: number }, first?: number): number {
    const n = anchor.length, last = text.length - n;
    if (n <= 0 || last < 0) return -1;
    const tried = new Set<number>();
    const at = (k: number) => { if (k < 0 || k > last || tried.has(k)) return false; tried.add(k); budget.left--; return this.hash(text.slice(k, k + n)) === anchor.hash; };
    if (first !== undefined) {
      const c = Math.min(Math.max(0, Math.round(first)), last);
      // Outward from the hint, up to a few thousand characters each way.
      for (let d = 0; d <= NEAR; d++) { if (budget.left <= 0) return -2; if (at(c - d)) return c - d; if (d && at(c + d)) return c + d; }
    }
    for (let k = 0; k <= last; k++) { if (tried.has(k)) continue; if (budget.left <= 0) return -2; if (at(k)) return k; }
    return -1;
  }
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
