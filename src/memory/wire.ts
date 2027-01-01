// The one memory function chats and agents both call. It decides nothing new: picker, block and the book's last check do.
// It answers at once and waits for nothing, so it can be asked again right before the text leaves. It fails closed.
import { MEMORIES_ONLY, NOTES_ONLY, WITH_BOTH, WITH_NOTES, WITHOUT_BOTH, WITHOUT_BOTH_LOCKED, WITHOUT_NOTES, WITHOUT_NOTES_LOCKED } from '../context/sentences';
import { MEMORIES_ONLY_NOTES_LOCKED, memoryBlock, WITH_MEMORIES } from './block';
import type { Context, MemoryBook } from './lifecycle';
import { isLockedOff, pick, type AiInfo } from './picker';
import type { Memory, Picked } from './types';
import { isMemoryNote, noteBody } from './note';

/** A memory block's opening line, whatever its fence. */
const FENCE = /<<<MEMORY-[0-9a-f]{16}/;
export const hasMemoryBlock = (text: string) => FENCE.test(text);

/** For Marc, never for an AI. */
export const MEMORY_CHANGED = 'Your memories changed after you looked at the text, so nothing was sent. Look at the text again.';
export const MEMORY_UNSEEN = 'Memories would go with this question. Show the text and look at it first.';

export interface Prepared {
  /** The marked block, or '' when no memory goes. */
  block: string;
  picked: Picked[];
  /** The notes lead, swapped for the one that also speaks of memories. */
  lead(notes: string | undefined): string | undefined;
  /** Right before the text leaves: why it may not, or ''. Waits for nothing. */
  still(): string;
}

export interface MemoryHook {
  /** Reads the book again. Chats call it before showing the text; nothing calls it between showing and sending. */
  refresh(): Promise<void>;
  /** `ai` is the provider ID; `info` what decides a lock. Never for the drafter of an agent. */
  prepare(o: { question: string; ai: string; info?: AiInfo }): Prepared;
  /** The memories as last read. */
  list?(): readonly unknown[];
  /** Whether the book ever held a memory: paused and forgotten ones count, as earlier answers may repeat them. */
  held?(): boolean;
  /** After a switch: whether this AI gets memories now, and why not, for Marc. */
  explain?(ai: string, info?: AiInfo, name?: string): { gets: boolean; why: string };
  /** Earlier thread text going again to `ai`: every memory block cut out; today's come only from prepare(). */
  forHistory?(ai: string, info: AiInfo | undefined, earlier: string): { text: string; removed: number };
}

/** For Marc, after a switch. Never sent to an AI. */
export const SWITCH_NOT_READY = "Memories aren't ready yet, so none go with this question.";
export const SWITCH_PERPLEXITY = 'Perplexity gets no memories until you read its memory warning and allow it.';
export const SWITCH_MODEL = 'This model leaves it open which company gets the text, so it gets no memories. Choose a single model.';
export const switchLocked = (name: string) => `Crosscheck shares no memories with ${name} in this version.`;
export const switchOff = (name: string) => `Memory is turned off for ${name}.`;
export const switchOn = (name: string) => `${name} gets your approved memories when they match the question.`;
export const SWITCH_NONE_NOW = 'No memory is in use right now.';
/** With a switch or memory off: what the cut does not reach. */
export const RESTATED = 'Only marked memory blocks are left out. Earlier answers are sent as written and may repeat facts from your memories in their own words.';
/** What stands where an earlier memory block was cut out for an AI that may not get it. */
export const SWITCH_CUT = '[An earlier memory was left out for this AI.]';
/** Above this, the whole earlier text is cut: no slow scan of a huge paste. */
export const HISTORY_LIMIT = 2_000_000;
/**
 * Cuts every memory block out of a text, in one pass. Each fence token opens a cut at the start of its line that ends at the end of the line
 * of the next same token; with none after it, at the end of the text; a closing fence with no opening before it cuts from the start.
 */
export function cutMemories(text: string): { text: string; removed: number } {
  if (typeof text !== 'string' || text.length > HISTORY_LIMIT) return { text: SWITCH_CUT, removed: 1 };
  const re = /MEMORY-[0-9a-f]{16}/g, hits: { id: string; at: number }[] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) hits.push({ id: m[0], at: m.index });
  if (!hits.length) return { text, removed: 0 };
  const next = new Map<number, number>(), last = new Map<string, number>();
  for (let i = hits.length - 1; i >= 0; i--) { const h = hits[i]!, n = last.get(h.id); if (n !== undefined) next.set(i, n); last.set(h.id, i); }
  // Line breaks found once, so each look-up is a binary search (no slow scan of a long line again and again).
  const breaks: number[] = []; for (let k = 0; k < text.length; k++) { const c = text.charCodeAt(k); if (c === 10 || c === 13) breaks.push(k); }
  const after = (at: number) => { let lo = 0, hi = breaks.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (breaks[mid]! < at) lo = mid + 1; else hi = mid; } return lo; };
  const lineStart = (at: number) => { const i = after(at); return i === 0 ? 0 : breaks[i - 1]! + 1; };
  const lineEnd = (at: number) => { const i = after(at); return i < breaks.length ? breaks[i]! : text.length; };
  const cuts: [number, number][] = [], used = new Set<number>();
  for (let i = 0; i < hits.length; i++) {
    if (used.has(i)) continue;
    const h = hits[i]!, j = next.get(i), closing = text.startsWith('>>>', h.at + h.id.length);
    if (j !== undefined && !closing) { used.add(j); cuts.push([lineStart(h.at), lineEnd(hits[j]!.at + h.id.length)]); }
    else if (closing) cuts.push([0, lineEnd(h.at + h.id.length)]);
    else { cuts.push([lineStart(h.at), text.length]); break; } // to the end: nothing after it is kept anyway
  }
  cuts.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const c of cuts) { const m = merged[merged.length - 1]; if (m && c[0] <= m[1]) m[1] = Math.max(m[1], c[1]); else merged.push([...c]); }
  let out = '', from = 0;
  for (const [a, b] of merged) { out += text.slice(from, a) + SWITCH_CUT; from = b; }
  out += text.slice(from);
  return { text: out, removed: merged.length };
}
/** For the preview: how many were cut. */
export const leftOut = (n: number, name: string) => n === 1 ? `1 earlier memory was left out for ${name}.` : `${n} earlier memories were left out for ${name}.`;

const NONE: Prepared = { block: '', picked: [], lead: l => l, still: () => '' };

/** Same words, now also about memories. `withMemories` only when a block really goes, which only an allowed AI gets. */
export function leadWith(notes: string | undefined, withMemories: boolean): string | undefined {
  if (notes === WITHOUT_NOTES_LOCKED) return withMemories ? MEMORIES_ONLY_NOTES_LOCKED : WITHOUT_BOTH_LOCKED;
  if (notes === WITH_NOTES) return withMemories ? WITH_BOTH : NOTES_ONLY;
  if (notes === WITHOUT_NOTES || notes === undefined) return withMemories ? MEMORIES_ONLY : notes === undefined ? undefined : WITHOUT_BOTH;
  // A lead this doesn't know: kept, and memories get their own sentence beside the block.
  return withMemories ? `${notes}\n\n${WITH_MEMORIES}` : notes;
}

const TOKEN = /MEMORY-[0-9a-f]{16}/g;
const count = (text: string, part: string) => { let n = 0; for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + part.length)) n++; return n; };
const tokens = (text: string) => { const m = new Map<string, number>(); for (const t of text.match(TOKEN) ?? []) m.set(t, (m.get(t) ?? 0) + 1); return m; };
/** Whether a text holds anything that looks like a memory fence. */
export const hasMemoryText = (text: string) => new RegExp(TOKEN.source).test(text);

const BLOCKS = /<<<(MEMORY-[0-9a-f]{16})\n[\s\S]*?\n\1>>>/g;
const blocks = (text: string) => text.match(BLOCKS) ?? [];
const QUESTION = '\n\nQuestion from the user:\n';

/**
 * At Send, against `built`: the text Crosscheck would build now, today's memory block in its own slot. Fails closed.
 * - Whole blocks are compared, not fence tokens: any memory block in the outgoing text that is not today's must be in `built` as often
 *   (a note or the question quoting one); so a quoted token can't carry a forgotten block in.
 * - Today's block, if it goes: once, whole, in its slot right before the question, with the memory sentence as often as built has it,
 *   and seen. A block he took out entirely is his choice.
 */
export function checkSent(packet: string, built: string, now: Prepared, seen: boolean): string {
  // Line ends as one kind, so a CRLF copy is judged like the text itself.
  packet = packet.replace(/\r\n?/g, '\n'); built = built.replace(/\r\n?/g, '\n');
  const have = blocks(packet), may = blocks(built);
  const left = new Map<string, number>(); for (const b of may) if (b !== now.block) left.set(b, (left.get(b) ?? 0) + 1);
  for (const b of have) { if (b === now.block) continue; const n = left.get(b) ?? 0; if (!n) return MEMORY_CHANGED; left.set(b, n - 1); }
  // Bare fence tokens may only be as many as built has, so nothing half-made goes either.
  const tok = tokens(packet), tokMay = tokens(built);
  for (const [t, n] of tok) if (n > (tokMay.get(t) ?? 0)) return MEMORY_CHANGED;
  if (!now.block) return '';
  const fence = now.block.slice(3, now.block.indexOf('\n'));
  if (!tok.has(fence)) return '';
  if (count(packet, now.block) !== 1 || count(built, now.block) !== 1) return MEMORY_CHANGED;
  if (count(packet, now.block + QUESTION) !== 1) return MEMORY_CHANGED;
  // Its slot is right before the real question: as many "Question from the user:" follow it, and precede it, as in the built text,
  // so a second one can't stand in front of it.
  const split = (t: string) => { const i = t.indexOf(now.block); return [count(t.slice(0, i), QUESTION.trim()), count(t.slice(i), QUESTION.trim())]; };
  const [pb, pa] = split(packet), [bb, ba] = split(built);
  if (pb !== bb || pa !== ba) return MEMORY_CHANGED;
  // The lead that speaks of memories, exactly the one built has, as often, and before the block.
  const lead = [WITH_BOTH, MEMORIES_ONLY, MEMORIES_ONLY_NOTES_LOCKED, WITH_MEMORIES].find(l => count(built, l) > 0);
  if (!lead || count(packet, lead) !== count(built, lead) || packet.indexOf(lead) > packet.indexOf(now.block)) return MEMORY_CHANGED;
  return seen ? '' : MEMORY_UNSEEN;
}

export class MemoryWire implements MemoryHook {
  private memories: Memory[] = [];
  private prints: ReadonlyMap<string, string> = new Map();
  private read = false;
  private again?: Promise<void>;
  /** Called after a refresh that changed what is usable, so screens make their text again. */
  changed?: () => void;
  /** `locked`: the memory lock (memoryLocked with the saved settings); default the old lock. Asked at preview and again at the last check.
   * `identity`: the recipient as saved now (program, saved model, the Perplexity yes), read fresh; if it differs at the last check from preview, nothing is sent.
   * `ready`: the shared connector is there and no exclusions question is open. Asked on every call; no memory, typed ones too, while it says no. */
  constructor(private book: MemoryBook, private ctx: Context, private memoryOn: (ai: string) => boolean, private ready: () => boolean = () => true, private infoNow: (ai: string) => AiInfo | undefined = () => undefined, private readSync?: (path: string) => string | null, private locked: (ai: string, info?: AiInfo) => boolean = isLockedOff, private identity: (ai: string) => string = () => '') {}
  /** Each memory's own note, read from disk now, waiting for nothing: there, and holding exactly the approved words. No reader: as last read. */
  private onDisk(m: Memory) {
    if (!this.readSync) return true;
    try { return this.book.isApproved(this.readSync(m.path), m.record.hash); } catch { return false; }
  }
  private isReady() { try { return this.ready() === true; } catch { return false; } }
  /** Switch and lock as they are now, with fresh information about the AI. */
  private allowedNow(ai: string, model?: string) {
    try { const info = { ...this.infoNow(ai), ...(model !== undefined && { model }) }; return this.memoryOn(ai) === true && this.locked(ai, info) === false; } catch { return false; }
  }

  /** The memories as last read, for Marc's own lists. Not for sending: prepare() checks again. */
  list(): readonly Memory[] { return this.memories; }
  held() { return this.book.held(); }

  async refresh() {
    if (!this.isReady()) { this.memories = []; this.prints = new Map(); this.read = false; return; }
    try { const u = await this.book.usable(this.ctx); this.memories = u.memories; this.prints = u.prints; this.read = true; }
    catch { this.memories = []; this.prints = new Map(); this.read = false; }
  }

  /**
   * After a switch of AI or model: whether this AI gets memories now, and why not, in one plain sentence for Marc. No memory text, no path.
   * The same checks as prepare(); prepare() still decides what goes. Anything unknown about the AI: no.
   */
  explain(ai: string, info?: AiInfo, name = ai): { gets: boolean; why: string } {
    try {
      let known: AiInfo | undefined; try { known = this.infoNow(ai); } catch { return { gets: false, why: SWITCH_NOT_READY }; }
      // What the caller says on top, but an empty value never hides one known now (a model that locks).
      const now: AiInfo = { ...known }; for (const [k, v] of Object.entries(info ?? {})) if (v !== undefined) (now as Record<string, unknown>)[k] = v;
      if (!this.isReady()) return { gets: false, why: SWITCH_NOT_READY };
      if (this.locked(ai, now) !== false) {
        let itself = true; try { itself = this.locked(ai, { ...now, model: 'any' }) !== false; } catch { itself = true; }
        // Locked only with this model: the model is the reason. Perplexity itself: its own warning, unless it is an address or a program.
        if (!itself) return { gets: false, why: SWITCH_MODEL };
        if (ai === 'perplexity' && !now.address && !now.program) return { gets: false, why: SWITCH_PERPLEXITY };
        return { gets: false, why: switchLocked(name) };
      }
      if (this.memoryOn(ai) !== true) return { gets: false, why: switchOff(name) };
      return { gets: true, why: switchOn(name) };
    } catch { return { gets: false, why: SWITCH_NOT_READY }; }
  }

  /**
   * Earlier messages of a thread that go again, to any AI. Memory is never carried as text: every memory block in them is cut out and
   * counted, also for an AI that may get memories (a memory forgotten or paused since must not go again), so today's memories come only from
   * prepare(). Cut by fence tokens, not by the exact block shape: quoted, indented, CRLF, cut-off or interleaved blocks go whole. Any doubt: more is cut.
   */
  forHistory(_ai: string, _info: AiInfo | undefined, earlier: string): { text: string; removed: number } {
    try { return cutMemories(earlier); } catch { return { text: SWITCH_CUT, removed: 1 }; }
  }

  prepare({ question, ai, info: given }: { question: string; ai: string; info?: AiInfo }): Prepared {
    try {
      // What is known about the AI now, with what the caller says on top: the same as the last check uses.
      let known: AiInfo | undefined; try { known = this.infoNow(ai); } catch { return NONE; }
      const info: AiInfo = { ...known, ...given };
      if (!this.read || !this.isReady() || this.memoryOn(ai) !== true || this.locked(ai, info) !== false) return NONE;
      let seenAs: string; try { seenAs = this.identity(ai); } catch { return NONE; }
      // The book's own last check first: forgotten, paused or changed memories drop out here, also between showing and sending.
      const live = this.book.stillUsable(this.memories, this.ctx, this.prints).memories;
      // What was read may be out of date (a note's print moved on): read again, and tell the screens once that is done.
      if (live.length < this.memories.length && !this.again) {
        const state = () => JSON.stringify([this.memories.map(m => m.id), [...this.prints]]), before = state();
        // Only a refresh that changed something is told, so a memory that stays out can't start a loop.
        this.again = this.refresh().finally(() => { this.again = undefined; if (state() !== before) this.changed?.(); });
      }
      const r = pick({ question, memories: live.filter(m => this.onDisk(m)), ai, aiInfo: info, memoryOn: this.memoryOn, locked: this.locked });
      if (!r.picked.length) return NONE;
      const block = memoryBlock(r.picked), ids = r.picked.map(p => p.id);
      const book = this.book, ctx = this.ctx, prints = this.prints, all = this.memories, model = info?.model;
      return {
        block, picked: r.picked, lead: l => leadWith(l, true),
        still: () => {
          try {
            // Everything again, waiting for nothing: connector ready, his switch, the lock with fresh information, then the records.
            if (!this.isReady() || !this.allowedNow(ai, model) || this.identity(ai) !== seenAs) return MEMORY_CHANGED;
            const ok = new Set(book.stillUsable(all, ctx, prints).memories.filter(m => this.onDisk(m)).map(m => m.id));
            return ids.every(id => ok.has(id)) ? '' : MEMORY_CHANGED;
          } catch { return MEMORY_CHANGED; }
        },
      };
    } catch { return NONE; }
  }
}

/** What vault context's sent part becomes with memory in it: one more part after the notes, and the lead that speaks of both. */
export function withMemory<C extends { lead?: string; parts?: { name: 'notes' | 'memory'; block: string }[]; pieces?: { place: string; text: string }[] }>(context: C | undefined, m: Prepared): C | undefined {
  if (!m.block) return context;
  const c = (context ?? { parts: [], pieces: [], placed: [] }) as C;
  return { ...c, lead: m.lead(c.lead), parts: [...c.parts ?? [], { name: 'memory', block: m.block }],
    pieces: [...c.pieces ?? [], ...m.picked.map((p, i) => ({ place: `memory ${i + 1}`, text: p.text }))] };
}
