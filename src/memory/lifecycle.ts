// Writing, approving, correcting and forgetting memories. Only Marc's press saves anything; one press, one memory.
import { randomBytes } from 'node:crypto';
import { refusal, mentionsOtherPeople, type Refusal } from './checks';
import { MEMORY_SUBFOLDER, memoryFolder } from './paths';
import { judge, opening } from '../context/gate';
import { mayRemember, plain } from './context-adapter';
/** The selected lines, as plain text, for keyed hashes that notice when the source's words change. */
/** The selected words as plain text; only a keyed hash and their length are stored. */
export const anchorText = (t: string) => plain(t.replace(/\r\n?|\n/g, ' ')).toLowerCase();
import { foreignProperties, hasOptOut, isMemoryNote, noteBody, noteName, renderNote } from './note';
import { Records, normalize, type PrivateIO } from './records';
import { steadyPrivate, steadyVault } from './steady';
import type { Memory, MemoryRecord, Source } from './types';

export interface VaultIO {
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
  /** Moves to the trash; throws if it can't, so nothing claims it was trashed. */
  trash(path: string, where: 'system' | 'local'): Promise<void>;
  list(folder: string): Promise<string[]>;
  /** Cheaper than read when only existence matters. */
  exists?(path: string): Promise<boolean>;
}
export type DeletedFiles = 'system' | 'local' | 'none';
export interface Context { excluded: (path: string) => boolean; ownerNames: string[]; /** Obsidian's parseYaml, for vault context's property check. */ parseYaml?: (text: string) => unknown;
  /** The connector's standing(path): 'yes', or why the note may not be used now ('missing' when deleted). When given, memory reads no source note itself. */
  standing: (path: string) => Promise<string> | string;
  /** The connector's openForUser(path): the text as Marc may see it, or undefined. standing() doesn't read the note, so this catches crosscheck-context: false inside it. */
  openForUser: (path: string) => Promise<OpenedNote | undefined> | OpenedNote | undefined;
  /** The connector's stillForUser(path, print): the last step before anything from a note is stored. Answers at once; undefined means yes. Nothing is awaited after it. */
  stillForUser: (path: string, print: string) => string | undefined }
export interface OpenedNote { text: string; /** From openForUser, to hand to stillForUser. */ print?: string; passwordLines?: { from: number; to: number }[]; passwordPlace?: true; personal?: readonly string[] }
/** One rule with vault context: a source whose properties opt out, or can't be read for certain, may not be used. */
export const sourceOptedOut = (text: string, parseYaml?: (t: string) => unknown) => { const k = judge(opening(text), parseYaml); return k === 'excluded' || k === 'unreadable'; };

export interface Draft {
  id: string; text: string; source: Source; sourceLabel: string; untrusted: boolean;
  warnings: string[]; refused: Refusal | 'excluded-source' | null; replaces?: string;
  /** The words Marc selected in the source, kept in memory only until approval; only keyed hashes of their lines are stored. */
  selection?: string;
}
export type Approved = { ok: true; memory: Memory; remains: string[] } | { ok: false; why: string };

export const WHAT_REMAINS = [
  'Text already sent to an AI provider.',
  'Earlier answers in chats, which can go out again with the recent turns of a follow-up. You can leave those turns out.',
  'Saved decisions, next steps and goals that quote it.',
  'Synced copies and backups of your vault.',
];
const OTHERS = 'This seems to be about someone else. Save it only if they would be fine with that.';

const basename = (p: string) => p.split('/').pop()!.replace(/\.md$/, '');
export function sourceLabel(s: Source) {
  if (s.kind === 'typed') return 'You wrote this';
  if (s.kind === 'chat') return `From ${s.ai ?? 'an AI'}'s answer in ${basename(s.path)}`;
  if (s.origin === 'marc') return `From your note ${basename(s.path)}`;
  if (s.origin === 'ai' || s.origin === 'website') return `From your note ${basename(s.path)} (written by ${s.origin === 'ai' ? 'an AI' : 'a website'})`;
  return `From your note ${basename(s.path)}; Crosscheck can't tell who wrote it`;
}
/** The kind of source only, for the sent text. Names stay on screen. */
export function sentSource(s: Source) {
  if (s.kind === 'typed') return 'you wrote this';
  if (s.kind === 'chat') return `from ${s.ai ? s.ai.replace(/[^\w .-]/g, '').slice(0, 30) : 'an AI'}'s answer`;
  if (s.origin === 'marc') return 'from your note';
  if (s.origin === 'ai') return 'from a note written by an AI';
  if (s.origin === 'website') return 'from a note from a website';
  return 'from a note, author unknown';
}
export const isUntrusted = (s: Source) => s.kind === 'chat' || (s.kind === 'note' && s.origin !== 'marc');
/** Typed memories have no source to warn about. */
const sourceKey = (s: Source) => s.kind === 'typed' ? null : `${s.kind}:${s.path}:${s.ai ?? ''}`;

export class MemoryBook {
  private drafts = new Map<string, Draft>();
  private constructor(private vault: VaultIO, public records: Records, private folder: string, private vaultPath: string, private now: () => Date) {}
  static async open(o: { vault: VaultIO; priv: PrivateIO; vaultPath: string; chatFolder: string; now?: () => Date; fileLimitMs?: number }) {
    const folder = memoryFolder(o.chatFolder);
    // Every file call has a time limit, so one lost answer can't hang memory or hold later writes.
    return new MemoryBook(steadyVault(o.vault, o.fileLimitMs), await Records.open(steadyPrivate(o.priv, o.fileLimitMs), o.vaultPath, folder), folder, o.vaultPath, o.now ?? (() => new Date()));
  }
  private get here() { return `${this.vaultPath}\n${this.folder}`; }

  private checks(d: Draft, ctx: Context) {
    const excluded = d.source.kind !== 'typed' && ctx.excluded(d.source.path);
    d.refused = excluded ? 'excluded-source' : refusal(d.text);
    d.warnings = [];
    if (mentionsOtherPeople(d.text, ctx.ownerNames)) d.warnings.push(OTHERS);
    const key = sourceKey(d.source);
    const forgot = key && this.records.file.forgotten.find(f => f.sourceHash === this.records.hash(key));
    if (forgot) d.warnings.push(`You forgot something from here on ${forgot.forgotten.slice(0, 10)}.`);
    return d;
  }

  /** A card for Marc: the full wording that will be saved and where it came from. Nothing is saved yet. */
  draft(text: string, source: Source, ctx: Context, selection?: string): Draft {
    const d: Draft = { id: randomBytes(6).toString('hex'), text, source, sourceLabel: sourceLabel(source), untrusted: isUntrusted(source), warnings: [], refused: null, selection };
    this.drafts.set(d.id, this.checks(d, ctx));
    return d;
  }
  /** Put a card back after a failed save, so Marc can try again. */
  restore(d: Draft) { this.drafts.set(d.id, d); }
  /** Change the wording on the card before approving. Checks run again. */
  edit(id: string, text: string, ctx: Context) {
    const d = this.drafts.get(id); if (!d) return null;
    d.text = text; return this.checks(d, ctx);
  }
  /** A correction is a new card that replaces the old wording once approved. Same checks as a new card. */
  correct(id: string, text: string, ctx: Context): Draft | null {
    const rec = this.records.file.memories.find(m => m.id === id); if (!rec) return null;
    const d: Draft = { id: randomBytes(6).toString('hex'), text, source: rec.source, sourceLabel: sourceLabel(rec.source), untrusted: isUntrusted(rec.source), warnings: [], refused: null, replaces: id };
    this.drafts.set(d.id, this.checks(d, ctx));
    return d;
  }

  /** One press approves exactly this card. A second press on the same card does nothing. */
  async approve(draftId: string, ctx?: Context): Promise<Approved> {
    const d = this.drafts.get(draftId);
    if (!d) return { ok: false, why: 'already-settled' };
    if (this.records.broken) return { ok: false, why: 'records-unreadable' };
    if (ctx) this.checks(d, ctx);
    if (d.refused) return { ok: false, why: d.refused };
    const old = d.replaces ? this.records.file.memories.find(m => m.id === d.replaces) : undefined;
    if (d.replaces && !old) { this.drafts.delete(draftId); return { ok: false, why: 'memory-gone' }; }
    // Settled before any wait, so two presses at once can't both write; put back if it doesn't go through.
    this.drafts.delete(draftId);
    const back = (why: string): Approved => { this.drafts.set(d.id, d); return { ok: false, why }; };
    // A source note is checked again through the connector at the moment of approval.
    let print: string | undefined;
    if (d.source.kind !== 'typed' && !d.replaces) {
      if (!ctx) return back('excluded-source');
      const s = await ctx.standing(d.source.path);
      if (s !== 'yes') return back('excluded-source');
      const o = await ctx.openForUser(d.source.path);
      const ok = mayRemember(o, o?.text ?? '', d.selection ?? d.text, ctx.parseYaml);
      if (!ok.ok) return back(ok.why);
      print = o!.print;
    }
    let keep: string[] = [];
    if (old) {
      const now = await this.vault.read(this.currentPath(old));
      if (now === null || this.records.hash(noteBody(now)) !== old.hash) return back('note-changed');
      keep = foreignProperties(now);
    }
    const approved = this.now().toISOString();
    const rec: MemoryRecord = old
      ? { ...old, path: this.currentPath(old), hash: this.records.hash(d.text), approved, confirmedIn: this.here }
      : { id: d.id, path: `${this.folder}/${noteName(d.id)}`, hash: this.records.hash(d.text), source: d.source, scope: null, approved, confirmedIn: this.here, anchor: d.selection && anchorText(d.selection) ? { hash: this.records.hash(anchorText(d.selection)), length: anchorText(d.selection).length } : undefined };
    // The last step before anything is stored: the source may still be used and is what Marc was shown. Nothing is awaited between it and the change.
    if (d.source.kind !== 'typed' && !d.replaces && (print === undefined || ctx!.stillForUser(d.source.path, print) !== undefined)) return back('changed-while-saving');
    const before = this.records.snapshot();
    this.records.file.memories = [...this.records.file.memories.filter(m => m.id !== rec.id), rec];
    try { await this.vault.write(rec.path, renderNote(d.text, d.sourceLabel, approved, keep)); }
    catch { this.records.file = JSON.parse(before); this.drafts.set(d.id, d); throw new Error('write-failed'); }
    try { await this.records.saveOrUndo(before); } catch { this.drafts.set(d.id, d); throw new Error('write-failed'); }
    return { ok: true, memory: { id: rec.id, path: rec.path, text: normalize(d.text), record: rec }, remains: old ? WHAT_REMAINS : [] };
  }

  /** What the confirmation says before Forget. */
  forgetPreview(deleted: DeletedFiles) {
    const where = deleted === 'local' ? "your vault's .trash folder" : 'the system trash';
    return { notFound: false, where, remains: [...WHAT_REMAINS, `The note itself, in ${where}, until you empty it.`] };
  }
  /** After Marc confirms: the note goes to the trash, never deleted outright; the record and open corrections go. */
  async forget(id: string, deleted: DeletedFiles) {
    const rec = this.records.file.memories.find(m => m.id === id); if (!rec) return null;
    if (this.records.broken) throw new Error('records-unreadable');
    const preview = this.forgetPreview(deleted);
    let moved = false;
    for (const p of new Set([this.currentPath(rec), rec.path])) if (await this.vault.read(p) !== null) { await this.vault.trash(p, deleted === 'local' ? 'local' : 'system'); moved = true; }
    for (const [k, d] of this.drafts) if (d.replaces === id) this.drafts.delete(k);
    this.records.file.memories = this.records.file.memories.filter(m => m.id !== id);
    const key = sourceKey(rec.source);
    if (key) this.records.file.forgotten.push({ sourceHash: this.records.hash(key), forgotten: this.now().toISOString() });
    await this.records.save();
    return moved ? preview : { ...preview, notFound: true, remains: WHAT_REMAINS };
  }

  /** A source note or chat was deleted or excluded: those memories pause until Marc decides. */
  async sourceRemoved(path: string) {
    if (!path) return [];
    const hit = this.records.file.memories.filter(m => m.source.kind !== 'typed' && m.source.path === path);
    for (const m of hit) m.paused = true;
    if (hit.length) await this.records.save();
    return hit.map(m => m.id);
  }
  /** Marc's answer "keep it". A left-out source can't be kept; a source that's back just unpauses; a gone one is kept without it. */
  async keepAfterSourceRemoved(id: string, ctx: Pick<Context, 'excluded' | 'parseYaml' | 'standing' | 'openForUser' | 'stillForUser'>): Promise<'kept' | 'source-back' | 'excluded' | 'missing'> {
    const m = this.records.file.memories.find(r => r.id === id);
    if (!m || m.source.kind === 'typed') return 'missing';
    if (ctx.excluded(m.source.path)) return 'excluded';
    const s = await ctx.standing(m.source.path);
    if (s !== 'yes' && s !== 'missing') return 'excluded';
    const back = s === 'yes';
    let print: string | undefined;
    if (back) { const o = await ctx.openForUser(m.source.path); if (!o || o.print === undefined || sourceOptedOut(o.text, ctx.parseYaml)) return 'excluded'; print = o.print; }
    // Right before the change, nothing awaited after: a source that's back must still be what was opened; a gone one must still be gone.
    if (back ? ctx.stillForUser(m.source.path, print!) !== undefined : ctx.excluded(m.source.path) || ctx.standing(m.source.path) !== 'missing') return 'excluded';
    const before = this.records.snapshot();
    delete m.paused; if (!back) m.keptWithoutSource = true;
    await this.records.saveOrUndo(before); return back ? 'source-back' : 'kept';
  }
  /** Marc keeps a memory whose source words changed: it stops watching those words. */
  async keepAfterSourceChanged(id: string) { const m = this.records.file.memories.find(r => r.id === id); if (!m) return false; const before = this.records.snapshot(); delete m.anchor; await this.records.saveOrUndo(before); return true; }
  /** Whether a paused memory's source is back, for the row's wording. */
  async sourceIsBack(id: string, ctx: Pick<Context, 'standing'>) { const m = this.records.file.memories.find(r => r.id === id); return !!m && m.source.kind !== 'typed' && (await ctx.standing(m.source.path)) === 'yes'; }


  /** Folders to protect in the agent file gate and leave out of the note search: the current one and every recorded one. */
  protectedPaths() {
    const set = new Set([this.folder]);
    for (const m of this.records.file.memories) set.add(m.path.split('/').slice(0, -1).join('/'));
    return [...set].filter(Boolean);
  }
  private currentPath(m: MemoryRecord) { return `${this.folder}/${m.path.split('/').pop()}`; }
  /** The card for re-approval after a move, rename or new computer: the note's current text, with the same checks. */
  async reapprovalCard(id: string, ctx: Context) {
    const m = this.records.file.memories.find(r => r.id === id); if (!m) return null;
    const note = await this.vault.read(this.currentPath(m)); if (note === null) return null;
    const d: Draft = { id: m.id, text: noteBody(note), source: m.source, sourceLabel: sourceLabel(m.source), untrusted: isUntrusted(m.source), warnings: [], refused: null };
    return this.checks(d, ctx);
  }
  /** One press confirms one memory, only if the note still says exactly what Marc was shown and passes the checks. */
  async reapprove(id: string, shownText: string, ctx: Context): Promise<{ ok: boolean; why?: string }> {
    const card = await this.reapprovalCard(id, ctx);
    if (!card) return { ok: false, why: 'missing' };
    if (normalize(card.text) !== normalize(shownText)) return { ok: false, why: 'changed-since-shown' };
    if (card.refused) return { ok: false, why: card.refused };
    const m = this.records.file.memories.find(r => r.id === id)!;
    // Its source, unless typed or kept without it, is checked through the connector, and last of all with stillForUser.
    let print: string | undefined;
    const src = m.source.kind !== 'typed' && !m.keptWithoutSource ? m.source.path : undefined;
    if (src !== undefined) {
      if (ctx.excluded(src) || await ctx.standing(src) !== 'yes') return { ok: false, why: 'excluded-source' };
      const o = await ctx.openForUser(src);
      if (!o || o.print === undefined || sourceOptedOut(o.text, ctx.parseYaml)) return { ok: false, why: 'excluded-source' };
      print = o.print;
    }
    if (src !== undefined && ctx.stillForUser(src, print!) !== undefined) return { ok: false, why: 'changed-while-saving' };
    const before = this.records.snapshot();
    m.path = this.currentPath(m); m.hash = this.records.hash(card.text); m.approved = this.now().toISOString(); m.confirmedIn = this.here;
    await this.records.saveOrUndo(before); return { ok: true };
  }

  /** Memories that may be used now, and those that need Marc first. A note without a matching record is never used. */
  async usable(ctx: Pick<Context, 'excluded' | 'parseYaml' | 'standing' | 'openForUser' | 'stillForUser'>) {
    const fileMoved = this.records.moved(this.vaultPath, this.folder);
    type Why = 'changed' | 'moved' | 'paused' | 'source-excluded' | 'source-changed' | 'missing' | 'no-record' | 'records-unreadable';
    const memories: Memory[] = [], needsApproval: { id: string | null; path: string; why: Why }[] = [];
    const known = new Set<string>(); let cleared = false;
    const prints = new Map<string, string>();
    for (const rec of this.records.file.memories) {
      known.add(this.currentPath(rec));
      if ((rec.confirmedIn ? rec.confirmedIn !== this.here : fileMoved) || !rec.path.startsWith(this.folder + '/')) { needsApproval.push({ id: rec.id, path: this.currentPath(rec), why: 'moved' }); continue; }
      if (rec.source.kind !== 'typed') {
        // Checked every time: a left-out or opted-out source always pauses; a gone one pauses until Marc keeps it.
        // Only through the connector: 'missing' is the only deleted state, every other reason pauses, and 'yes' still checks the note's own opt-out.
        let src: string | null = '', out = ctx.excluded(rec.source.path);
        if (!out) {
          const s = await ctx.standing(rec.source.path);
          out = s !== 'yes' && s !== 'missing'; if (s === 'missing') src = null;
          if (s === 'yes') {
            const o = await ctx.openForUser(rec.source.path); out = !o || o.print === undefined || sourceOptedOut(o.text, ctx.parseYaml);
            if (o?.print !== undefined) prints.set(rec.id, o.print);
            // The words it came from must still be in the source; an edit elsewhere changes nothing.
            if (!out && o && rec.anchor) {
              // Still there if any stretch of the source's plain text, of the same length, has the same keyed hash.
              const src = anchorText(o.text), n = rec.anchor.length, want = rec.anchor.hash;
              let found = false;
              for (let k = 0; k + n <= src.length && !found; k++) found = this.records.hash(src.slice(k, k + n)) === want;
              if (!found) { needsApproval.push({ id: rec.id, path: rec.path, why: 'source-changed' }); continue; }
            }
          }
        }
        if (out) { needsApproval.push({ id: rec.id, path: rec.path, why: 'source-excluded' }); continue; }
        if (src === null && (rec.paused || !rec.keptWithoutSource)) { needsApproval.push({ id: rec.id, path: rec.path, why: 'paused' }); continue; }
        if (src !== null && rec.paused) { delete rec.paused; cleared = true; }
      }
      const note = await this.vault.read(rec.path);
      if (note === null) { needsApproval.push({ id: rec.id, path: rec.path, why: 'missing' }); continue; }
      const text = noteBody(note);
      if (!isMemoryNote(note) || !hasOptOut(note) || this.records.hash(text) !== rec.hash) { needsApproval.push({ id: rec.id, path: rec.path, why: 'changed' }); continue; }
      memories.push({ id: rec.id, path: rec.path, text, record: rec });
    }
    // Notes in the folder with no record are listed, never used. They can only become memories as new cards.
    for (const p of await this.vault.list(this.folder))
      if (!known.has(p) && p.endsWith('.md') && !p.slice(this.folder.length + 1).includes('/'))
        needsApproval.push({ id: null, path: p, why: this.records.broken ? 'records-unreadable' : 'no-record' });
    if (cleared && !this.records.broken) await this.records.save();
    // Last, with nothing awaited after it: every source looked at again without reading it.
    const out = this.stillUsable(memories, ctx, prints);
    return { memories: out.memories, needsApproval: [...needsApproval, ...out.paused], prints };
  }
  /**
   * Answers at once and reads nothing: keeps only memories whose source may still be used and is what was opened,
   * or is still gone if kept without it. Whoever sends memories calls this right before sending, with nothing awaited after it.
   */
  stillUsable(memories: Memory[], ctx: Pick<Context, 'excluded' | 'standing' | 'stillForUser'>, prints: ReadonlyMap<string, string>) {
    const kept: Memory[] = [], paused: { id: string; path: string; why: 'source-excluded' }[] = [];
    for (const m of memories) {
      const s = m.record.source, print = prints.get(m.id);
      const ok = s.kind === 'typed' || (!ctx.excluded(s.path) && (print !== undefined ? ctx.stillForUser(s.path, print) === undefined : m.record.keptWithoutSource === true && ctx.standing(s.path) === 'missing'));
      if (ok) kept.push(m); else paused.push({ id: m.id, path: m.path, why: 'source-excluded' });
    }
    return { memories: kept, paused };
  }
}
export { MEMORY_SUBFOLDER };
