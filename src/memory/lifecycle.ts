// Writing, approving, correcting and forgetting memories. Only Marc's press saves anything; one press, one memory.
import { randomBytes } from 'node:crypto';
import { refusal, mentionsOtherPeople, shownPlain, type Refusal } from './checks';
import { MEMORY_SUBFOLDER, memoryFolder } from './paths';
import { judge, opening } from '../context/gate';
import { hasPasswordFlag, mayRemember, plain } from './context-adapter';
/** The selected lines, as plain text, for keyed hashes that notice when the source's words change. */
/** The selected words as plain text; only a keyed hash and their length are stored. */
export const anchorText = (t: string) => plain(t.replace(/\r\n?/g, '\n')).toLowerCase();
import { approvedCopy, foreignProperties, hasOptOut, isMemoryNote, noteBody, noteName, renderNote } from './note';
import { PLACE_STEP, Records, normalize, type PrivateIO } from './records';
import { FILE_LIMIT_MS, IN_FLIGHT, limit, steadyPrivate, steadyVault } from './steady';
import type { Memory, MemoryRecord, Source } from './types';

export interface VaultIO {
  read(path: string): Promise<string | null>;
  /** `mine`: checked on the file as it is, with no wait, right before writing; if it says no, nothing is written and NOT_MINE is thrown. */
  write(path: string, text: string, mine?: (now: string | null) => boolean): Promise<void>;
  /** Moves to the trash; throws if it can't, so nothing claims it was trashed. `mine` as for write. */
  trash(path: string, where: 'system' | 'local', mine?: (now: string | null) => boolean): Promise<void>;
  list(folder: string): Promise<string[]>;
  /** Cheaper than read when only existence matters. */
  exists?(path: string): Promise<boolean>;
  /** Resolves once no earlier write or trash of this file is still under way. */
  settled?(path: string): Promise<void>;
}
/** A trash or write refused because the file is no longer the copy Marc approved. */
/** What Forget's question told Marc; Forget does no more than that. */
export interface ForgetShown { state: 'approved' | 'changed' | 'missing'; hash?: string; /** The file the question names, as a vault path. */ file?: string }
export const NOT_MINE = 'not-the-approved-copy';
export type DeletedFiles = 'system' | 'local' | 'none';
export interface Context { excluded: (path: string) => boolean; ownerNames: string[]; /** Obsidian's parseYaml, for vault context's property check. */ parseYaml?: (text: string) => unknown;
  /** The connector's standing(path): 'yes', or why the note may not be used now ('missing' when deleted). When given, memory reads no source note itself. */
  standing: (path: string) => Promise<string> | string;
  /** The connector's openForUser(path): the text as Marc may see it, or undefined. standing() doesn't read the note, so this catches crosscheck-context: false inside it. */
  openForUser: (path: string) => Promise<OpenedNote | undefined> | OpenedNote | undefined;
  /** The connector's stillForUser(path, print): the last step before anything from a note is stored. Answers at once; undefined means yes. Nothing is awaited after it. */
  stillForUser: (path: string, print: string) => string | undefined;
  /** For a source that is gone: true only if it is still gone, no late question has arrived and the disk is not ahead inside an exclusion. Answers at once. See memoryContext(). */
  stillMissing: (path: string) => boolean }
type GateCtx = Pick<Context, 'excluded' | 'parseYaml' | 'standing' | 'openForUser' | 'stillForUser' | 'stillMissing'>;
/** What a source check found: a last step to call right before the change, with nothing awaited after it. */
type Gate = { ok: false; why: string } | { ok: true; gone: boolean; opened?: OpenedNote; final: () => boolean };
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
  private constructor(private vault: VaultIO, public records: Records, private folder: string, private vaultPath: string, private now: () => Date, private fileMs: number) {}
  static async open(o: { vault: VaultIO; priv: PrivateIO; vaultPath: string; chatFolder: string; now?: () => Date; fileLimitMs?: number; parseYaml?: (s: string) => unknown }) {
    const folder = memoryFolder(o.chatFolder);
    // Every file call has a time limit, so one lost answer can't hang memory or hold later writes.
    const book = new MemoryBook(steadyVault(o.vault, o.fileLimitMs), await Records.open(steadyPrivate(o.priv, o.fileLimitMs), o.vaultPath, folder), folder, o.vaultPath, o.now ?? (() => new Date()), o.fileLimitMs ?? FILE_LIMIT_MS);
    book.parseYaml = o.parseYaml; return book;
  }
  /** Obsidian's own YAML reader, when there is one, for the opt-out too. */
  parseYaml?: (s: string) => unknown;
  /** The one check that a file is still the copy Marc approved with these words. */
  isApproved(note: string | null, hash: string) { return approvedCopy(note, hash, t => this.records.hash(t), this.parseYaml); }

  /**
   * One queue for every operation that reads or changes the records: each runs alone, start to end, so none sees another half done.
   * Every file call has a time limit, so a lost answer can't hold the queue.
   */
  private chain: Promise<unknown> = Promise.resolve();
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const go = () => { this.plainOnce.clear(); return run().finally(() => this.plainOnce.clear()); };
    const next = this.chain.then(go, go);
    this.chain = next.catch(() => {});
    return next;
  }
  /** Cards whose approval is waiting its turn: their words are what Marc pressed approve on, so they can't be edited until it is done. */
  private approving = new Set<string>();
  /** A pause that could not be saved yet. */
  private resave = false;
  approve(draftId: string, ctx?: Context) {
    this.approving.add(draftId);
    return this.serial(() => this._approve(draftId, ctx)).finally(() => this.approving.delete(draftId));
  }
  /** Forgotten in this session: stopped the moment Forget is pressed, before it waits its turn. Never cleared. */
  private halted = new Set<string>();
  /** Memories whose source was just removed: paused the moment it's reported, until the pause is recorded. */
  private pausing = new Map<string, number>();
  private stoppedNow(id: string) { return this.halted.has(id) || this.pausing.has(id) || this.records.isStopped(id); }
  /** Every wording Marc approved for a memory in this session, so a late write of one of them still counts as his copy. */
  private approvedWords = new Map<string, Set<string>>();
  private noteApproved(id: string, hash: string) { const s = this.approvedWords.get(id) ?? new Set<string>(); s.add(hash); this.approvedWords.set(id, s); }
  /** Every memory Marc has, for the Forget list: also paused, changed, moved or missing ones, and while notes aren't ready. Never for sending. */
  /** The files Forget looks at for a memory: where it is now and where it was approved. Forget and its question use the same ones. */
  private forgetPaths(rec: MemoryRecord) { return [...new Set([this.currentPath(rec), rec.path])]; }
  private forgetWords(rec: MemoryRecord) { return new Set([rec.hash, ...this.approvedWords.get(rec.id) ?? []]); }
  private forgetMine(rec: MemoryRecord) { const words = this.forgetWords(rec); return (note: string | null) => [...words].some(h => this.isApproved(note, h)); }
  /**
   * What Forget will do with the files, judged exactly as Forget judges them: 'approved' if one of them is the approved copy (it is trashed),
   * 'changed' if files are there but none is (they stay), 'missing' if none is there. Asked again right before the question is shown.
   */
  async forgetState(id: string): Promise<ForgetShown & { name: string; words: string } | null> {
    const rec = this.records.file.memories.find(m => m.id === id); if (!rec) return null;
    const mine = this.forgetMine(rec);
    let state: 'approved' | 'changed' | 'missing' = 'missing', name = '', words = '', file = '';
    for (const p of this.forgetPaths(rec)) {
      let note: string | null = null;
      // A file that can't be read is not "missing": Forget would try it again, so the question can't promise nothing moves. It counts as changed.
      let unreadable = false;
      try { note = await this.vault.read(p); } catch { note = null; unreadable = true; }
      if (unreadable) { if (state === 'missing') { state = 'changed'; name = p.slice(p.lastIndexOf('/') + 1); file = p; } continue; }
      if (note === null) continue;
      const here = p.slice(p.lastIndexOf('/') + 1);
      if (mine(note)) return { state: 'approved', hash: this.records.hash(noteBody(note)), name: shownPlain(here), words: shownPlain(noteBody(note)), file: p };
      if (state === 'missing') { state = 'changed'; name = here; file = p; words = noteBody(note); }
    }
    if (state === 'missing') { const at = this.currentPath(rec); name = at.slice(at.lastIndexOf('/') + 1); file = at; }
    return { state, name: shownPlain(name), words: shownPlain(words), file };
  }
  async forgetList(): Promise<{ id: string; text: string; state: 'approved' | 'changed' | 'missing'; file?: string }[]> {
    const out: { id: string; text: string; state: 'approved' | 'changed' | 'missing'; file?: string }[] = [];
    for (const rec of this.records.file.memories) {
      const f = await this.forgetState(rec.id); if (!f) continue;
      // A changed file is found by its file name and by the words it holds now; the old words are not kept anywhere.
      out.push({ id: rec.id, state: f.state, file: f.file,
        text: f.state === 'approved' ? f.words : f.state === 'missing' ? `(note not found) ${f.name}` : `(changed since you approved it) ${f.name}${f.words ? `: ${f.words}` : ''}` });
    }
    return out;
  }
  /**
   * `shown`: what the question Marc confirmed said. If it said the file stays (changed) or that there is none (missing), nothing is trashed,
   * also not by a late retry, whatever is on disk by then. If it said the approved note moves, only a copy with exactly those words moves.
   */
  forget(id: string, deleted: DeletedFiles, shown?: ForgetShown) { this.halted.add(id); this.drafts.delete(id); return this.serial(() => this._forget(id, deleted, shown)); }
  sourceRemoved(path: string) {
    const ids = path ? this.records.file.memories.filter(m => m.source.kind !== 'typed' && m.source.path === path).map(m => m.id) : [];
    for (const id of ids) this.pausing.set(id, (this.pausing.get(id) ?? 0) + 1);
    return this.serial(() => this._sourceRemoved(path)).finally(() => { for (const id of ids) { const n = this.pausing.get(id)! - 1; if (n) this.pausing.set(id, n); else this.pausing.delete(id); } });
  }
  keepAfterSourceRemoved(id: string, ctx: GateCtx) { return this.serial(() => this._keepAfterSourceRemoved(id, ctx)); }
  keepAfterSourceChanged(id: string, ctx: GateCtx) { return this.serial(() => this._keepAfterSourceChanged(id, ctx)); }
  reapprovalCard(id: string, ctx: Context) { return this.serial(() => this._reapprovalCard(id, ctx)); }
  reapprove(id: string, shownText: string, ctx: Context) { return this.serial(() => this._reapprove(id, shownText, ctx)); }
  usable(ctx: GateCtx) { return this.serial(() => this._usable(ctx)); }
  /** Whether a memory was ever kept here. Records that can't be read count as yes. */
  held() { return this.records.broken || this.records.held; }
  sourceIsBack(id: string, ctx: Pick<Context, 'standing'>) { return this.serial(() => this._sourceIsBack(id, ctx)); }
  private get here() { return `${this.vaultPath}\n${this.folder}`; }

  /**
   * One check of a memory's source for every path that stores or gives out: approve, corrections, reapprove, both keeps, usable.
   * Only through the connector. A gone source counts only if Marc kept the memory without it (or is about to).
   */
  private async gate(s: Source, ctx: GateCtx, o: { keptWithoutSource?: boolean; anchor?: MemoryRecord['anchor']; id?: string; changedOk?: boolean } = {}): Promise<Gate> {
    if (s.kind === 'typed') return { ok: true, gone: false, final: () => true };
    const path = s.path;
    if (ctx.excluded(path)) return { ok: false, why: 'excluded-source' };
    // The connector's answers have the same time limit as file calls; one that never comes counts as no.
    let st: string; try { st = await limit(Promise.resolve(ctx.standing(path)), this.fileMs, 'standing'); } catch { return { ok: false, why: 'excluded-source' }; }
    if (st === 'missing') {
      if (!o.keptWithoutSource) return { ok: false, why: 'source-missing' };
      return { ok: true, gone: true, final: () => !ctx.excluded(path) && ctx.stillMissing(path) };
    }
    if (st !== 'yes') return { ok: false, why: 'excluded-source' };
    let opened: OpenedNote | undefined; try { opened = await limit(Promise.resolve(ctx.openForUser(path)), this.fileMs, 'openForUser'); } catch { return { ok: false, why: 'excluded-source' }; }
    if (!opened || opened.print === undefined || sourceOptedOut(opened.text, ctx.parseYaml)) return { ok: false, why: 'excluded-source' };
    // Note level, every time: a note with any line the connector flags for passwords is never a source. No Keep for it.
    if (hasPasswordFlag(opened)) return { ok: false, why: 'source-password' };
    if (o.anchor && !o.changedOk && !(await this.anchorIn(opened, o.anchor, o.id))) return { ok: false, why: 'source-changed' };
    const print = opened.print;
    return { ok: true, gone: false, opened, final: () => !ctx.excluded(path) && ctx.stillForUser(path, print) === undefined };
  }
  /** Where each memory's words were last found, in this session only. Never written anywhere. */
  private seen = new Map<string, number>();
  /** Whether the selected words are still in the source. The search always finishes; the note's plain text is made once per note per operation. */
  private async anchorIn(opened: OpenedNote, anchor: NonNullable<MemoryRecord['anchor']>, id?: string): Promise<boolean> {
    let full = this.plainOnce.get(opened.text);
    if (full === undefined) { full = anchorText(opened.text); this.plainOnce.set(opened.text, full); }
    const hint = (id !== undefined ? this.seen.get(id) : undefined) ?? (anchor.place !== undefined ? anchor.place * PLACE_STEP : 0);
    const k = await this.records.findAnchor(full, anchor, hint);
    if (k >= 0 && id !== undefined) this.seen.set(id, k);
    return k >= 0;
  }
  /** Plain text per note text, for one operation only. */
  private plainOnce = new Map<string, string>();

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
    const d = this.drafts.get(id); if (!d || this.approving.has(id)) return null;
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
  private async _approve(draftId: string, ctx?: Context): Promise<Approved> {
    const d = this.drafts.get(draftId);
    if (!d) return { ok: false, why: 'already-settled' };
    if (this.stoppedNow(d.id) || (d.replaces && this.stoppedNow(d.replaces))) { this.drafts.delete(draftId); return { ok: false, why: 'memory-gone' }; }
    if (this.records.broken) return { ok: false, why: 'records-unreadable' };
    if (ctx) this.checks(d, ctx);
    if (d.refused) return { ok: false, why: d.refused };
    const old = d.replaces ? this.records.file.memories.find(m => m.id === d.replaces) : undefined;
    if (d.replaces && !old) { this.drafts.delete(draftId); return { ok: false, why: 'memory-gone' }; }
    // Settled before any wait, so two presses at once can't both write; put back if it doesn't go through.
    this.drafts.delete(draftId);
    const back = (why: string): Approved => { this.drafts.set(d.id, d); return { ok: false, why }; };
    // The source is checked again through the connector at the moment of approval, for new memories and corrections alike.
    // A correction is Marc's own wording, so a gone source doesn't stop it; the memory keeps its pause until he keeps or forgets it.
    if (d.source.kind !== 'typed' && !ctx) return back('excluded-source');
    let g: Gate = { ok: true, gone: false, final: () => true };
    if (ctx) {
      g = await this.gate(d.source, ctx, old ? { keptWithoutSource: true, anchor: old.paused ? undefined : old.anchor } : {});
      if (!g.ok) return back(g.why);
      if (!old && d.source.kind !== 'typed') {
        const ok = mayRemember(g.opened, g.opened?.text ?? '', d.selection ?? d.text, ctx.parseYaml);
        if (!ok.ok) return back(ok.why);
      }
    }
    let keep: string[] = [];
    if (old) {
      const now = await this.vault.read(this.currentPath(old));
      if (!this.isApproved(now, old.hash)) return back('note-changed');
      keep = foreignProperties(now!);
    }
    const approved = this.now().toISOString();
    const rec: MemoryRecord = old
      ? { ...old, path: this.currentPath(old), hash: this.records.hash(d.text), approved, confirmedIn: this.here }
      : { id: d.id, path: `${this.folder}/${noteName(d.id)}`, hash: this.records.hash(d.text), source: d.source, scope: null, approved, confirmedIn: this.here, anchor: this.anchorOf(d, g.opened) };
    // A source that is back ends 'kept without it', so a later deletion pauses it again.
    if (old && !g.gone) delete rec.keptWithoutSource;
    // The last step before anything is stored: the source may still be used and is what Marc was shown. Nothing is awaited between it and the change.
    // A memory from a note or chat needs words to watch: a selection with no plain text is refused.
    if (!old && d.source.kind !== 'typed' && !rec.anchor) return back('empty-selection');
    // A new memory never writes over a file that is already there, unless it is this same approved wording from an earlier press.
    if (!old) { const there = await this.vault.read(rec.path); if (there !== null && !this.isApproved(there, rec.hash)) return back('note-exists'); }
    if (!g.final()) return back('changed-while-saving');
    const before = this.records.one(rec.id);
    this.records.put(rec); this.noteApproved(rec.id, rec.hash);
    const prior = old?.hash;
    const mayWrite = (now: string | null) => prior === undefined ? now === null || this.isApproved(now, rec.hash) : this.isApproved(now, prior);
    try { await this.vault.write(rec.path, renderNote(d.text, d.sourceLabel, approved, keep), mayWrite); }
    catch (e) { this.records.restore(rec.id, before); this.drafts.set(d.id, d); if (e instanceof Error && e.message === NOT_MINE) return back(old ? 'note-changed' : 'note-exists'); throw e instanceof Error && e.message === IN_FLIGHT ? e : new Error('write-failed'); }
    // Forget pressed while this waited: it is not committed.
    let done: 'saved' | 'undone';
    try { done = await this.records.change(rec.id, before, () => !this.halted.has(rec.id)); } catch (e) { this.drafts.set(d.id, d); throw e instanceof Error && (e.message === 'unconfirmed' || e.message === IN_FLIGHT) ? e : new Error('write-failed'); }
    if (done === 'undone') return { ok: false, why: 'memory-gone' };
    return { ok: true, memory: { id: rec.id, path: rec.path, text: normalize(d.text), record: rec }, remains: old ? WHAT_REMAINS : [] };
  }

  /** A memory from a note or chat watches the words it came from: the selection, or else its own wording. */
  private anchorOf(d: Draft, opened?: OpenedNote) {
    if (d.source.kind === 'typed') return undefined;
    const a = anchorText(d.selection ?? d.text);
    if (!a) return undefined;
    // Only a rough place, in steps of PLACE_STEP characters: where to look first, not where exactly the words are.
    const k = opened ? anchorText(opened.text).indexOf(a) : -1;
    return { hash: this.records.hash(a), length: a.length, ...(k >= 0 ? { place: Math.floor(k / PLACE_STEP) } : {}) };
  }
  /** What the confirmation says before Forget. */
  forgetPreview(deleted: DeletedFiles) {
    const where = deleted === 'local' ? "your vault's .trash folder" : 'the system trash';
    return { notFound: false, where, remains: [...WHAT_REMAINS, `The note itself, in ${where}, until you empty it.`] };
  }
  /** After Marc confirms: the note goes to the trash, never deleted outright; the record and open corrections go. */
  private async _forget(id: string, deleted: DeletedFiles, shown?: ForgetShown) {
    const rec = this.records.file.memories.find(m => m.id === id); if (!rec) return null;
    if (this.records.broken) throw new Error('records-unreadable');
    const preview = this.forgetPreview(deleted);
    // Stopping comes first and never waits on a file: from here on it is not used. Saving that, and trashing the note, follow.
    // One confirmation, one file: when the question named a file, only that file is tried, now and on any retry. Other copies stay; he is told.
    const all = this.forgetPaths(rec);
    const paths = shown?.state === 'approved' && shown.file ? [shown.file] : all;
    const others = shown?.file ? all.filter(p => p !== shown.file) : [];
    for (const [k, d] of this.drafts) if (d.replaces === id) this.drafts.delete(k);
    const key = sourceKey(rec.source);
    if (key) this.records.file.forgotten.push({ sourceHash: this.records.hash(key), forgotten: this.now().toISOString() });
    const stopSaved = await this.records.stop(id).then(() => true, () => false);
    const recSaved = await this.records.save().then(() => true, () => { this.resave = true; return false; });
    let moved = false, trashFailed = false, leftInPlace = false;
    const where = deleted === 'local' ? 'local' : 'system';
    // Only the exact copy Marc approved is trashed. A replaced or changed file at that path is left where it is, and he is told.
    const mineAny = this.forgetMine(rec);
    const isMine = (note: string | null) => shown === undefined ? mineAny(note)
      : shown.state === 'approved' && shown.hash !== undefined && note !== null && mineAny(note) && this.records.hash(noteBody(note)) === shown.hash;
    const mine = async (p: string) => isMine(await this.vault.read(p));
    // The question said the file stays, or that there is none: no file is read, tried or trashed, so nothing can contradict it.
    if (shown && shown.state !== 'approved') leftInPlace = shown.state === 'changed';
    else for (const p of paths) {
      try {
        const note = await this.vault.read(p);
        if (note === null) continue;
        if (!isMine(note)) { leftInPlace = true; continue; }
        await this.vault.trash(p, where, isMine); moved = true;
      }
      catch (e) {
        if (e instanceof Error && e.message === NOT_MINE) { leftInPlace = true; continue; }
        trashFailed = true;
        // A note write still under way could put the note back once it lands: trash it again then, but only if it is still the approved copy. Not awaited; best effort.
        void this.vault.settled?.(p).then(async () => { if (!this.records.file.memories.some(m => m.id === id) && await mine(p)) await this.vault.trash(p, where, isMine); }).catch(() => {});
      }
    }
    // Only if nothing at all could be written might it come back after a restart; Marc is told.
    const unsaved = !stopSaved && !recSaved && !moved;
        const otherCopies: string[] = [];
    for (const p of others) { try { if (await this.vault.read(p) !== null) otherCopies.push(p); } catch { otherCopies.push(p); } }
    const out = { ...preview, trashFailed, unsaved, leftInPlace, moved, otherCopies };
    return moved || trashFailed || leftInPlace ? out : { ...out, notFound: true, remains: WHAT_REMAINS };
  }

  /** A source note or chat was deleted or excluded: those memories pause until Marc decides. */
  private async _sourceRemoved(path: string) {
    if (!path) return [];
    const hit = this.records.file.memories.filter(m => m.source.kind !== 'typed' && m.source.path === path);
    for (const m of hit) m.paused = true;
    // A pause is the safe direction: if its save fails or must wait for an earlier one, it stays paused here and is saved again on the next check.
    if (hit.length) await this.records.save().catch(() => { this.resave = true; });
    return hit.map(m => m.id);
  }
  /** Marc's answer "keep it". A left-out source can't be kept; a source that's back just unpauses; a gone one is kept without it. */
  private async _keepAfterSourceRemoved(id: string, ctx: GateCtx): Promise<'kept' | 'source-back' | 'excluded' | 'missing'> {
    const m = this.records.file.memories.find(r => r.id === id);
    if (!m || m.source.kind === 'typed' || m.pending || this.halted.has(m.id)) return 'missing';
    // He is answering 'keep it without the source', so a gone source counts here. Its words must still be there if it is back.
    const g = await this.gate(m.source, ctx, { keptWithoutSource: true, anchor: m.anchor, id: m.id });
    // Right before the change, nothing awaited after: a source that's back must still be what was opened; a gone one must still be gone, with no late question.
    if (!g.ok || !g.final()) return 'excluded';
    const back = !g.gone;
    const before = this.records.one(m.id);
    delete m.paused; if (!back) m.keptWithoutSource = true; else delete m.keptWithoutSource;
    if (await this.records.change(m.id, before, () => !this.stoppedNow(m.id)) === 'undone') return 'missing'; return back ? 'source-back' : 'kept';
  }
  /** Marc keeps a memory whose source words changed: it stops watching those words. */
  private async _keepAfterSourceChanged(id: string, ctx: GateCtx) {
    const m = this.records.file.memories.find(r => r.id === id); if (!m || m.pending || this.halted.has(m.id)) return false;
    // The source must still be usable now; only the watched words are let go.
    const g = await this.gate(m.source, ctx, { keptWithoutSource: m.keptWithoutSource, anchor: m.anchor, id: m.id, changedOk: true });
    if (!g.ok || !g.final()) return false;
    const before = this.records.one(m.id); delete m.anchor; if (!g.gone) delete m.keptWithoutSource; return (await this.records.change(m.id, before, () => !this.stoppedNow(m.id))) === 'saved';
  }
  /** Whether a paused memory's source is back, for the row's wording. */
  private async _sourceIsBack(id: string, ctx: Pick<Context, 'standing'>) { const m = this.records.file.memories.find(r => r.id === id); return !!m && m.source.kind !== 'typed' && (await limit(Promise.resolve(ctx.standing(m.source.path)), this.fileMs, 'standing').catch(() => 'no')) === 'yes'; }


  /** Folders to protect in the agent file gate and leave out of the note search: the current one and every recorded one. */
  protectedPaths() {
    const set = new Set([this.folder]);
    for (const m of this.records.file.memories) set.add(m.path.split('/').slice(0, -1).join('/'));
    return [...set].filter(Boolean);
  }
  private currentPath(m: MemoryRecord) { return `${this.folder}/${m.path.split('/').pop()}`; }
  /** The card for re-approval after a move, rename or new computer: the note's current text, with the same checks. */
  private async _reapprovalCard(id: string, ctx: Context) {
    const m = this.records.file.memories.find(r => r.id === id); if (!m) return null;
    const note = await this.vault.read(this.currentPath(m)); if (note === null) return null;
    const d: Draft = { id: m.id, text: noteBody(note), source: m.source, sourceLabel: sourceLabel(m.source), untrusted: isUntrusted(m.source), warnings: [], refused: null };
    return this.checks(d, ctx);
  }
  /** One press confirms one memory, only if the note still says exactly what Marc was shown and passes the checks. */
  private async _reapprove(id: string, shownText: string, ctx: Context): Promise<{ ok: boolean; why?: string }> {
    if (this.halted.has(id)) return { ok: false, why: 'missing' };
    const card = await this._reapprovalCard(id, ctx);
    if (!card) return { ok: false, why: 'missing' };
    if (normalize(card.text) !== normalize(shownText)) return { ok: false, why: 'changed-since-shown' };
    if (card.refused) return { ok: false, why: card.refused };
    const m = this.records.file.memories.find(r => r.id === id)!;
    // Its source is checked through the connector, also when it was kept without it, and last of all with the gate's final step.
    const g = await this.gate(m.source, ctx, { keptWithoutSource: m.keptWithoutSource, anchor: m.anchor, id: m.id });
    if (!g.ok) return { ok: false, why: g.why === 'source-missing' ? 'source-gone' : g.why };
    // Put back the memory properties if they were stripped, so the note isn't asked about again at once.
    const note = await this.vault.read(this.currentPath(m));
    if (note === null || normalize(noteBody(note)) !== normalize(card.text)) return { ok: false, why: 'changed-since-shown' };
    const repair = !isMemoryNote(note) || !hasOptOut(note, this.parseYaml);
    if (!g.final()) return { ok: false, why: 'changed-while-saving' };
    const before = this.records.one(m.id);
    m.path = this.currentPath(m); m.hash = this.records.hash(card.text); m.approved = this.now().toISOString(); m.confirmedIn = this.here;
    if (!g.gone) delete m.keptWithoutSource;
    if (repair) {
      // The repair writes only over the copy Marc was just shown, read again right before writing.
      const shownCopy = (now: string | null) => now === note;
      // A repair that still wouldn't pass the one check would ask him again at once: say so instead, and change nothing.
      const fixed = renderNote(card.text, card.sourceLabel, m.approved, foreignProperties(note));
      if (!this.isApproved(fixed, m.hash)) { this.records.restore(m.id, before); return { ok: false, why: 'properties-unreadable' }; }
      try { await this.vault.write(m.path, fixed, shownCopy); }
      catch (e) { this.records.restore(m.id, before); if (e instanceof Error && e.message === NOT_MINE) return { ok: false, why: 'changed-since-shown' }; throw e instanceof Error && e.message === IN_FLIGHT ? e : new Error('write-failed'); }
    }
    if (await this.records.change(m.id, before, () => !this.halted.has(m.id)) === 'undone') return { ok: false, why: 'missing' };
    // Only now, with the re-approval saved, do these words count as approved for Forget.
    this.noteApproved(m.id, m.hash); return { ok: true };
  }

  /** Memories that may be used now, and those that need Marc first. A note without a matching record is never used. */
  private async _usable(ctx: GateCtx) {
    if (this.resave && !this.records.broken) await this.records.save().then(() => { this.resave = false; }, () => {});
    const fileMoved = this.records.moved(this.vaultPath, this.folder);
    type Why = 'unconfirmed' | 'changed' | 'moved' | 'paused' | 'source-excluded' | 'source-password' | 'source-changed' | 'missing' | 'no-record' | 'records-unreadable';
    const memories: Memory[] = [], needsApproval: { id: string | null; path: string; why: Why }[] = [];
    const known = new Set<string>(), unpause = new Set<string>();
    const prints = new Map<string, string>(), finals = new Map<string, () => boolean>();
    for (const rec of this.records.file.memories) {
      known.add(this.currentPath(rec));
      if (rec.pending) { needsApproval.push({ id: rec.id, path: this.currentPath(rec), why: 'unconfirmed' }); continue; }
      if ((rec.confirmedIn ? rec.confirmedIn !== this.here : fileMoved) || !rec.path.startsWith(this.folder + '/')) { needsApproval.push({ id: rec.id, path: this.currentPath(rec), why: 'moved' }); continue; }
      if (rec.source.kind !== 'typed') {
        // Checked every time through the connector: a left-out, opted-out or password source always pauses; a gone one pauses until Marc keeps it.
        const g = await this.gate(rec.source, ctx, { keptWithoutSource: rec.keptWithoutSource && !rec.paused, anchor: rec.anchor, id: rec.id });
        if (!g.ok) {
          const why: Why = g.why === 'source-changed' ? 'source-changed' : g.why === 'source-missing' ? 'paused' : g.why === 'source-password' ? 'source-password' : 'source-excluded';
          needsApproval.push({ id: rec.id, path: rec.path, why }); continue;
        }
        finals.set(rec.id, g.final);
        if (g.opened?.print !== undefined) prints.set(rec.id, g.opened.print);
        // A source that is back ends 'kept without it': if it goes again, Marc is asked again, even if that pause can't be saved.
        if (!g.gone && (rec.paused || rec.keptWithoutSource)) unpause.add(rec.id);
      }
      const note = await this.vault.read(rec.path);
      if (note === null) { needsApproval.push({ id: rec.id, path: rec.path, why: 'missing' }); continue; }
      const text = noteBody(note);
      if (!this.isApproved(note, rec.hash)) { needsApproval.push({ id: rec.id, path: rec.path, why: 'changed' }); continue; }
      memories.push({ id: rec.id, path: rec.path, text, record: rec });
    }
    // Notes in the folder with no record are listed, never used. They can only become memories as new cards.
    for (const p of await this.vault.list(this.folder))
      if (!known.has(p) && p.endsWith('.md') && !p.slice(this.folder.length + 1).includes('/'))
        needsApproval.push({ id: null, path: p, why: this.records.broken ? 'records-unreadable' : 'no-record' });
    const last = () => {
      const out = this.stillUsable(memories, ctx, prints, unpause);
      for (const m of [...out.memories]) if (finals.has(m.id) && !finals.get(m.id)!()) { out.memories.splice(out.memories.indexOf(m), 1); out.paused.push({ id: m.id, path: m.path, why: 'source-excluded' }); }
      return out;
    };
    // A paused memory whose source is back is unpaused only once every last check passed, and saved before it is returned.
    let out = last();
    const back = out.memories.filter(m => unpause.has(m.id));
    // Unpaused only after a save that worked, and committed only if every check still passes after that await. Any failure keeps it paused.
    const failed = new Set<string>();
    for (const m of back) {
      const rec = this.records.file.memories.find(r => r.id === m.id);
      if (!rec || this.records.broken) { failed.add(m.id); continue; }
      const before = this.records.one(m.id);
      delete rec.paused; delete rec.keptWithoutSource;
      try { if (await this.records.change(m.id, before, () => last().memories.some(x => x.id === m.id)) === 'undone') failed.add(m.id); }
      catch { failed.add(m.id); const r = this.records.file.memories.find(x => x.id === m.id); if (r) r.paused = true; }
    }
    out = last();
    for (const m of [...out.memories]) if (failed.has(m.id)) { out.memories.splice(out.memories.indexOf(m), 1); out.paused.push({ id: m.id, path: m.path, why: 'source-excluded' }); }
    // A memory Marc forgot while this ran is not listed as needing him.
    return { memories: out.memories, needsApproval: [...needsApproval, ...out.paused].filter(n => !n.id || !this.halted.has(n.id)), prints };
  }
  /**
   * Answers at once and reads nothing: keeps only memories whose source may still be used and is what was opened,
   * or is still gone if kept without it. Whoever sends memories calls this right before sending, with nothing awaited after it.
   */
  stillUsable(memories: Memory[], ctx: Pick<Context, 'excluded' | 'stillForUser' | 'stillMissing'>, prints: ReadonlyMap<string, string>, unpausing: ReadonlySet<string> = new Set()) {
    const kept: Memory[] = [], paused: { id: string; path: string; why: 'source-excluded' }[] = [];
    for (const m of memories) {
      // Still a memory now: not forgotten, paused, re-worded or moved since usable(), and the records are readable.
      const rec = this.records.file.memories.find(r => r.id === m.id);
      const current = !this.records.broken && !!rec && !rec.pending && !this.stoppedNow(m.id) && (!rec.paused || unpausing.has(rec.id)) && rec.hash === m.record.hash && rec.hash === this.records.hash(m.text)
        && (rec.confirmedIn ? rec.confirmedIn === this.here : !this.records.moved(this.vaultPath, this.folder)) && rec.path === m.path;
      const s = m.record.source, print = prints.get(m.id);
      const ok = current && (s.kind === 'typed' || (!ctx.excluded(s.path) && (print !== undefined ? ctx.stillForUser(s.path, print) === undefined : rec!.keptWithoutSource === true && ctx.stillMissing(s.path))));
      if (ok) kept.push(m); else paused.push({ id: m.id, path: m.path, why: 'source-excluded' });
    }
    return { memories: kept, paused };
  }
}
export { MEMORY_SUBFOLDER };
