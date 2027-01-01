// The approval record lives outside the vault and decides whether a memory may be used, not the note.
import { createHmac, randomBytes } from 'node:crypto';
import type { RecordFile } from './types';

export interface PrivateIO { read(name: string): Promise<string | null>; write(name: string, text: string): Promise<void> }
const RECORDS = 'memory-records.json', KEY = 'memory-key', STOPPED = 'memory-stopped.json';
/** The longest the anchor search runs before it lets the window draw again. */
const SLICE_MS = 8;
/** The rough place is stored in steps of this many characters, never the exact offset. */
export const PLACE_STEP = 256;

export class Records {
  private constructor(private io: PrivateIO, private key: Buffer, public file: RecordFile, public readonly broken: boolean, private stopped: Set<string>) {}
  /**
   * Marc forgot this memory. It is dropped here at once; the id is also written to a small separate file, so it stays stopped
   * after a restart even if the records file can't be written right now. Throws if that write fails; the drop here stands either way.
   */
  /** Forgotten here or in an earlier session. */
  isStopped(id: string) { return this.stopped.has(id); }
  get held() { return this.file.memories.length + this.file.forgotten.length + this.stopped.size > 0; }
  async stop(id: string) {
    this.file.memories = this.file.memories.filter(m => m.id !== id);
    this.stopped.add(id);
    // Another window may have written the list too: what is on disk is kept. A list that can't be read is never written over.
    const raw = await this.io.read(STOPPED);
    if (raw !== null) {
      const a: unknown = JSON.parse(raw);
      if (!Array.isArray(a) || !a.every(x => typeof x === 'string')) throw new Error('stopped-unreadable');
      for (const x of a) this.stopped.add(x);
    }
    await this.io.write(STOPPED, JSON.stringify([...this.stopped]));
  }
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
    // Forgotten memories stay forgotten, whatever the records file still says. An unreadable list stops everything.
    const sraw = await io.read(STOPPED); let stopped = new Set<string>();
    if (sraw !== null) { try { const a = JSON.parse(sraw); if (Array.isArray(a) && a.every(x => typeof x === 'string')) stopped = new Set(a); else broken = true; } catch { broken = true; } }
    if (broken) file = { version: 1, vaultPath, folder, memories: [], forgotten: [] };
    file.memories = file.memories.filter(m => !stopped.has(m.id));
    return new Records(io, Buffer.from(k.trim(), 'hex'), file, broken, stopped);
  }
  /** Keyed hash, so a short fact can't be guessed from it. */
  hash(text: string) { return createHmac('sha256', this.key).update(normalize(text)).digest('hex'); }
  /**
   * Where the anchored words are in text, or -1. Only the keyed HMAC is compared; nothing else is derived from the words.
   * It looks outward from `first` (where Crosscheck last saw them, in memory only, or the stored rough place) until it has tried every offset,
   * so a prepend or an edit elsewhere only moves where it is found. It always finishes the search, and yields to the window every few milliseconds instead of blocking it.
   */
  async findAnchor(text: string, anchor: { hash: string; length: number }, first = 0): Promise<number> {
    const n = anchor.length, last = text.length - n;
    if (n <= 0 || last < 0) return -1;
    const c = Math.min(Math.max(0, Math.round(first)), last);
    let since = Date.now();
    for (let d = 0; c - d >= 0 || c + d <= last; d++) {
      for (const k of d ? [c - d, c + d] : [c]) if (k >= 0 && k <= last && this.hash(text.slice(k, k + n)) === anchor.hash) return k;
      if (Date.now() - since >= SLICE_MS) { await new Promise(r => setTimeout(r, 0)); since = Date.now(); }
    }
    return -1;
  }
  /** True when the vault or memory folder moved, or this is another computer: nothing is used until Marc confirms. */
  moved(vaultPath: string, folder: string) { return this.file.vaultPath !== vaultPath || this.file.folder !== folder; }
  snapshot() { return JSON.stringify(this.file); }
  /** One record as it is now (a copy), or null. */
  one(id: string): string | null { const m = this.file.memories.find(r => r.id === id); return m ? JSON.stringify(m) : null; }
  put(rec: RecordFile['memories'][number]) { this.file.memories = [...this.file.memories.filter(m => m.id !== rec.id), rec]; }
  /** Puts back one record only, never the whole file. */
  restore(id: string, before: string | null) { this.file.memories = this.file.memories.filter(m => m.id !== id); if (before) this.file.memories.push(JSON.parse(before)); }
  /**
   * Changes one record in two saves. The first writes it marked pending, which is never usable, also after a restart; the second clears the mark and is the commit.
   * If the first fails or times out, the record is put back in memory (and on disk, if it can be written). If `still` says no between the two, the change is undone instead of committed.
   * If the commit fails or times out, the record stays pending here, and on disk unless that write landed: it is then a memory Marc approved, never one he was told failed.
   */
  async change(id: string, before: string | null, still: () => boolean = () => true): Promise<'saved' | 'undone'> {
    const rec = this.file.memories.find(m => m.id === id);
    if (!rec) throw new Error('memory-gone');
    rec.pending = true;
    try { await this.save(); }
    catch (e) { this.restore(id, before); throw e; }
    // The check sees the record as it will be once committed; nothing is awaited while the mark is off.
    delete rec.pending; let ok: boolean; try { ok = still(); } catch { ok = false; } rec.pending = true;
    // Put back exactly as it was, an unconfirmed record staying unconfirmed.
    if (!ok) { this.restore(id, before); await this.save().catch(() => {}); return 'undone'; }
    delete rec.pending;
    try { await this.save(); }
    catch { rec.pending = true; throw new Error('unconfirmed'); }
    return 'saved';
  }
  /** Saves; if that fails or times out, puts back what was there and saves that, so a memory Marc was told failed is never used, now or after a late write lands. */
  async saveOrUndo(before: string) {
    try { await this.save(); }
    catch (e) { this.file = JSON.parse(before) as RecordFile; await this.save().catch(() => {}); throw e; }
  }
  async save() {
    if (this.broken) throw new Error('Crosscheck could not read its memory records, so it will not change them.'); await this.io.write(RECORDS, JSON.stringify(this.file, null, 1)); }
}
export const normalize = (t: string) => t.replace(/\r\n/g, '\n').trim();
