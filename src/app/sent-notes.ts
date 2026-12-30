import { createHash } from 'node:crypto';
import type { Kept, SentContext } from '../context/contract';
import type { Notes } from './notes-contract';
import { noteName } from './notes-words';
import type { Result } from './store';

/** Where a note stands in the block, for the screen that asks whether he saw it. */
export interface Placed { name: string; version: string; from: number; to: number }
interface Asked { model: string; notes?: Kept[]; edited?: boolean }
interface Sent { context?: SentContext & { placed: Placed[] }; /** Right before the text leaves. Says why it may not, or nothing. It waits for nothing. */ still(): string }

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
