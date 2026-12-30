// The one memory function chats and agents both call. It decides nothing new: picker, block and the book's last check do.
// It answers at once and waits for nothing, so it can be asked again right before the text leaves. It fails closed.
import { MEMORIES_ONLY, NOTES_ONLY, WITH_BOTH, WITH_NOTES, WITHOUT_BOTH, WITHOUT_BOTH_LOCKED, WITHOUT_NOTES, WITHOUT_NOTES_LOCKED } from '../context/sentences';
import { memoryBlock, WITH_MEMORIES } from './block';
import type { Context, MemoryBook } from './lifecycle';
import { pick, type AiInfo } from './picker';
import type { Memory, Picked } from './types';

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
}

const NONE: Prepared = { block: '', picked: [], lead: l => l, still: () => '' };

/** Same words, now also about memories. The locked ones never get memories. */
export function leadWith(notes: string | undefined, withMemories: boolean): string | undefined {
  if (notes === WITHOUT_NOTES_LOCKED) return WITHOUT_BOTH_LOCKED;
  if (notes === WITH_NOTES) return withMemories ? WITH_BOTH : NOTES_ONLY;
  if (notes === WITHOUT_NOTES || notes === undefined) return withMemories ? MEMORIES_ONLY : notes === undefined ? undefined : WITHOUT_BOTH;
  // A lead this doesn't know: kept, and memories get their own sentence beside the block.
  return withMemories ? `${notes}\n\n${WITH_MEMORIES}` : notes;
}

/**
 * Checks a text at Send against what memory gives now. A text with no memory block is his own choice (he took it out);
 * one with a block must hold exactly today's block, and a block that goes must have been seen.
 */
export function checkSent(packet: string, now: Prepared, seen: boolean): string {
  if (!hasMemoryBlock(packet)) return '';
  if (!now.block || !packet.includes(now.block)) return MEMORY_CHANGED;
  // Only one block: a second one could be an old one he didn't notice.
  if (packet.split(FENCE).length - 1 !== 1) return MEMORY_CHANGED;
  return seen ? '' : MEMORY_UNSEEN;
}

export class MemoryWire implements MemoryHook {
  private memories: Memory[] = [];
  private prints: ReadonlyMap<string, string> = new Map();
  private read = false;
  constructor(private book: MemoryBook, private ctx: Context, private memoryOn: (ai: string) => boolean) {}

  /** The memories as last read, for Marc's own lists. Not for sending: prepare() checks again. */
  list(): readonly Memory[] { return this.memories; }

  async refresh() {
    try { const u = await this.book.usable(this.ctx); this.memories = u.memories; this.prints = u.prints; this.read = true; }
    catch { this.memories = []; this.prints = new Map(); this.read = false; }
  }

  prepare({ question, ai, info }: { question: string; ai: string; info?: AiInfo }): Prepared {
    try {
      if (!this.read || !this.memoryOn(ai)) return NONE;
      // The book's own last check first: forgotten, paused or changed memories drop out here, also between showing and sending.
      const live = this.book.stillUsable(this.memories, this.ctx, this.prints).memories;
      const r = pick({ question, memories: live, ai, aiInfo: info, memoryOn: this.memoryOn });
      if (!r.picked.length) return NONE;
      const block = memoryBlock(r.picked), ids = r.picked.map(p => p.id);
      const book = this.book, ctx = this.ctx, prints = this.prints, all = this.memories;
      return {
        block, picked: r.picked, lead: l => leadWith(l, true),
        still: () => {
          try {
            const ok = new Set(book.stillUsable(all, ctx, prints).memories.map(m => m.id));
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
