// Writing, approving, correcting and forgetting memories. Only Marc's press saves anything; one press, one memory.
import { randomBytes } from 'node:crypto';
import { refusal, mentionsOtherPeople, type Refusal } from './checks';
import { memoryFolder } from './paths';
import { noteBody, noteName, renderNote } from './note';
import { Records, type PrivateIO } from './records';
import type { Memory, MemoryRecord, Source } from './types';

export interface VaultIO {
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
  /** Moves to the trash. Returns where it went. */
  trash(path: string, where: 'system' | 'local'): Promise<void>;
  list(folder: string): Promise<string[]>;
}
export type DeletedFiles = 'system' | 'local' | 'none';

export interface Draft {
  id: string; text: string; source: Source; sourceLabel: string; untrusted: boolean;
  warnings: string[]; refused: Refusal | 'excluded-source' | null; replaces?: string;
}

export const WHAT_REMAINS = [
  'Text already sent to an AI provider.',
  'Earlier answers in chats, which can go out again with the recent turns of a follow-up.',
  'Saved decisions, next steps and goals that quote it.',
  'Synced copies and backups of your vault.',
];

const basename = (p: string) => p.split('/').pop()!.replace(/\.md$/, '');
export function sourceLabel(s: Source) {
  if (s.kind === 'typed') return 'You wrote this';
  if (s.kind === 'chat') return `From ${s.ai ?? 'an AI'}'s answer in ${basename(s.path)}`;
  if (s.origin === 'marc') return `From your note ${basename(s.path)}`;
  if (s.origin === 'ai' || s.origin === 'website') return `From your note ${basename(s.path)} (written by ${s.origin === 'ai' ? 'an AI' : 'a website'})`;
  return `From your note ${basename(s.path)}; Crosscheck can't tell who wrote it`;
}
export const isUntrusted = (s: Source) => s.kind === 'chat' || (s.kind === 'note' && s.origin !== 'marc');
const sourceKey = (s: Source) => `${s.kind}:${s.path}:${s.ai ?? ''}`;

export class MemoryBook {
  private drafts = new Map<string, Draft>();
  private constructor(private vault: VaultIO, public records: Records, private folder: string, private vaultPath: string, private now: () => Date) {}
  static async open(o: { vault: VaultIO; priv: PrivateIO; vaultPath: string; chatFolder: string; now?: () => Date }) {
    const folder = memoryFolder(o.chatFolder);
    return new MemoryBook(o.vault, await Records.open(o.priv, o.vaultPath, folder), folder, o.vaultPath, o.now ?? (() => new Date()));
  }

  /** A card for Marc: the full wording that will be saved and where it came from. Nothing is saved yet. */
  draft(text: string, source: Source, ctx: { excluded: (path: string) => boolean; ownerNames: string[] }): Draft {
    const id = randomBytes(6).toString('hex');
    const warnings: string[] = [];
    const refused = source.kind !== 'typed' && ctx.excluded(source.path) ? 'excluded-source' as const : refusal(text);
    if (mentionsOtherPeople(text, ctx.ownerNames)) warnings.push('This seems to be about someone else. Save it only if they would be fine with that.');
    const forgot = this.records.file.forgotten.find(f => f.sourceHash === this.records.hash(sourceKey(source)));
    if (forgot) warnings.push(`You forgot something from here on ${forgot.forgotten.slice(0, 10)}.`);
    const d: Draft = { id, text, source, sourceLabel: sourceLabel(source), untrusted: isUntrusted(source), warnings, refused };
    this.drafts.set(id, d);
    return d;
  }

  /** Change the wording on the card before approving. Checks run again. */
  edit(id: string, text: string, ctx: { ownerNames: string[] }) {
    const d = this.drafts.get(id); if (!d) return null;
    d.text = text; d.refused = d.refused === 'excluded-source' ? d.refused : refusal(text);
    d.warnings = d.warnings.filter(w => !w.startsWith('This seems'));
    if (mentionsOtherPeople(text, ctx.ownerNames)) d.warnings.unshift('This seems to be about someone else. Save it only if they would be fine with that.');
    return d;
  }

  /** One press approves exactly this card. A second press on the same card does nothing. */
  async approve(draftId: string): Promise<{ ok: true; memory: Memory } | { ok: false; why: string }> {
    const d = this.drafts.get(draftId);
    if (!d) return { ok: false, why: 'already-settled' };
    if (d.refused) return { ok: false, why: d.refused };
    this.drafts.delete(draftId);
    const approved = this.now().toISOString();
    const rec: MemoryRecord = d.replaces
      ? { ...this.records.file.memories.find(m => m.id === d.replaces)!, hash: this.records.hash(d.text), approved, confirmedIn: `${this.vaultPath}\n${this.folder}` }
      : { id: d.id, path: `${this.folder}/${noteName(d.id)}`, hash: this.records.hash(d.text), source: d.source, scope: null, approved, confirmedIn: `${this.vaultPath}\n${this.folder}` };
    await this.vault.write(rec.path, renderNote(d.text, d.sourceLabel, approved));
    this.records.file.memories = [...this.records.file.memories.filter(m => m.id !== rec.id), rec];
    delete (rec as { paused?: boolean }).paused;
    await this.records.save();
    return { ok: true, memory: { id: rec.id, path: rec.path, text: d.text.trim(), record: rec } };
  }

  /** A correction is a new card that replaces the old wording once approved. */
  correct(id: string, text: string, ctx: { ownerNames: string[] }): Draft | null {
    const rec = this.records.file.memories.find(m => m.id === id); if (!rec) return null;
    const d: Draft = { id: randomBytes(6).toString('hex'), text, source: rec.source, sourceLabel: sourceLabel(rec.source), untrusted: isUntrusted(rec.source), warnings: [], refused: refusal(text), replaces: id };
    if (mentionsOtherPeople(text, ctx.ownerNames)) d.warnings.push('This seems to be about someone else. Save it only if they would be fine with that.');
    this.drafts.set(d.id, d);
    return d;
  }

  /** What the confirmation says before Forget. */
  forgetPreview(deleted: DeletedFiles) {
    const where = deleted === 'local' ? "your vault's .trash folder" : 'the system trash';
    return { where, remains: [...WHAT_REMAINS, `The note itself, in ${where}, until you empty it.`] };
  }
  /** After Marc confirms: the note goes to the trash, never deleted outright; the record and caches go. */
  async forget(id: string, deleted: DeletedFiles) {
    const rec = this.records.file.memories.find(m => m.id === id); if (!rec) return null;
    const preview = this.forgetPreview(deleted);
    await this.vault.trash(rec.path, deleted === 'local' ? 'local' : 'system');
    this.records.file.memories = this.records.file.memories.filter(m => m.id !== id);
    this.records.file.forgotten.push({ sourceHash: this.records.hash(sourceKey(rec.source)), forgotten: this.now().toISOString() });
    await this.records.save();
    return preview;
  }

  /** A source note or chat was deleted or excluded: those memories pause until Marc decides. */
  async sourceRemoved(path: string) {
    const hit = this.records.file.memories.filter(m => m.source.path === path);
    for (const m of hit) (m as { paused?: boolean }).paused = true;
    if (hit.length) await this.records.save();
    return hit.map(m => m.id);
  }
  async keepAfterSourceRemoved(id: string) {
    const m = this.records.file.memories.find(r => r.id === id) as (MemoryRecord & { paused?: boolean }) | undefined;
    if (!m) return false; delete m.paused; await this.records.save(); return true;
  }

  /** After a move, rename or new computer: one press confirms one memory, against its current text. */
  async reapprove(id: string) {
    const m = this.records.file.memories.find(r => r.id === id); if (!m) return false;
    const text = await this.vault.read(m.path); if (text === null) return false;
    m.hash = this.records.hash(noteBody(text)); m.approved = this.now().toISOString();
    m.path = m.path.startsWith(this.folder + '/') ? m.path : `${this.folder}/${m.path.split('/').pop()}`;
    m.confirmedIn = `${this.vaultPath}\n${this.folder}`;
    await this.records.save(); return true;
  }

  /** Memories that may be used now, and those that need Marc first. A note without a matching record is never used. */
  async usable(): Promise<{ memories: Memory[]; needsApproval: { id: string; path: string; why: 'changed' | 'moved' | 'paused' | 'missing' }[] }> {
    const here = `${this.vaultPath}\n${this.folder}`, fileMoved = this.records.moved(this.vaultPath, this.folder);
    const memories: Memory[] = [], needsApproval: { id: string; path: string; why: 'changed' | 'moved' | 'paused' | 'missing' }[] = [];
    for (const rec of this.records.file.memories) {
      if (rec.confirmedIn ? rec.confirmedIn !== here : fileMoved) { needsApproval.push({ id: rec.id, path: rec.path, why: 'moved' }); continue; }
      if ((rec as { paused?: boolean }).paused) { needsApproval.push({ id: rec.id, path: rec.path, why: 'paused' }); continue; }
      const note = await this.vault.read(rec.path);
      if (note === null) { needsApproval.push({ id: rec.id, path: rec.path, why: 'missing' }); continue; }
      const text = noteBody(note);
      if (this.records.hash(text) !== rec.hash) { needsApproval.push({ id: rec.id, path: rec.path, why: 'changed' }); continue; }
      memories.push({ id: rec.id, path: rec.path, text, record: rec });
    }
    return { memories, needsApproval };
  }
}
