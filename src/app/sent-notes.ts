import { createHash } from 'node:crypto';
import type { Kept, SentContext } from '../context/contract';
import type { Notes } from './notes-contract';
import { noteName } from './notes-words';
import type { Result } from './store';

/** Where a note stands in the block, for the screen that asks whether he saw it. */
export interface Placed { name: string; version: string; from: number; to: number }
interface Asked { model: string; notes?: Kept[]; edited?: boolean }
interface Sent { context?: SentContext & { placed: Placed[] }; /** Right before the text leaves. Says why it may not, or nothing. It waits for nothing. */ still(): string }

/** Whether this goes to Perplexity with anything from notes or memories in it. Then its text is read first, in every setting. */
export function perplexityHoldsForReview(ask: { provider: string; notes?: readonly unknown[] }, memory: string | undefined, ...texts: string[]) {
  return ask.provider === 'perplexity' && !!(ask.notes?.length || memory
    || texts.some(text => /<\/?notes-[a-f0-9]{16}(?:-\d+)?>|MEMORY-[0-9a-f]{16}/i.test(text)));
}

/** A Perplexity note grant is not a Send approval. Compare the entire visible
 * packet to the one rebuilt inside the chat edit, not just a note substring.
 * A stale note fence must not survive after the selection has been cleared. */
export function checkPerplexityNotes(ask: { provider: string; packet: string; seen?: boolean; notes?: readonly Kept[]; memory?: string }, built: string, currentMemory = '') {
  if (ask.provider !== 'perplexity') return '';
  const fence = /<\/?notes-[a-f0-9]{16}(?:-\d+)?>/i;
  const memory = /MEMORY-[0-9a-f]{16}/;
  // Editing can remove both fences without removing the text between them.
  if (!ask.notes?.length && !ask.memory && !currentMemory && !fence.test(ask.packet) && !fence.test(built)
    && !memory.test(ask.packet) && !memory.test(built)) return '';
  if (ask.seen !== true) return 'Review the full text before sending it to Perplexity.';
  if (ask.packet !== built || (ask.memory ?? '') !== currentMemory || (ask.notes?.length && !fence.test(built)))
    return 'Nothing was sent. Rebuild and review the text, or remove the notes and memories before editing it for Perplexity.';
  return '';
}

/** `chat` is its file, because a new chat gets its name while the question is on its way. The notes for one question, checked again, and the check to repeat right before the text leaves. */
export async function sentNotes(notes: Notes | undefined, ask: Asked, ai: string, chat: { readonly path: string }): Promise<Result<Sent>> {
  if (!notes) return { ok: true, value: { still: () => '' } };
  const kept = structuredClone(ask.notes ?? []), { model } = ask, who = { kind: 'chat' as const, ai, model };
  const packed = await notes.pack(who, kept);
  if (!packed.ok) return { ok: false, message: notes.words(packed.changed, ai) };
  const name = ({ path }: Kept) => noteName(path);
  return { ok: true, value: {
    context: {
      lead: packed.lead, parts: packed.block ? [{ name: 'notes', block: packed.block }] : [],
      pieces: kept.flatMap(it => [{ place: `the name of "${name(it)}"`, text: name(it) }, { place: `"${name(it)}"`, text: it.text }]),
      placed: placed(packed.block, kept),
    },
    still: () => packed.still() ?? (kept.some(it => notes.removed(chat.path).includes(it.path)) ? 'You removed a note from the list, so nothing was sent.' : ''),
  } };
}

/** The same only for the same note with the same text. */
export const versionOf = (path: string, text: string) => createHash('sha256').update(JSON.stringify([path, text])).digest('hex');

/** The block's own tag cannot stand in a note, so nothing in one can move these places. */
function placed(block: string, kept: Kept[]): Placed[] {
  const tag = block.slice(1, block.indexOf('>'));
  return kept.map(({ path, text }, i) => {
    const start = `<${tag}-${i + 1}>\n`, from = block.indexOf(start), to = block.indexOf(`\n</${tag}-${i + 1}>`);
    if (from < 0 || to < 0) throw new Error('The notes could not be put into the text.');
    return { name: noteName(path), version: versionOf(path, text), from: from + start.length, to };
  });
}
