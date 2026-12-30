import { shownPlain } from './checks';
import { IN_FLIGHT } from './steady';
// What the memory screens show and do, kept apart from Obsidian so it can be tested in the cloud.
import type { ForgetShown, Context, DeletedFiles, Draft, MemoryBook } from './lifecycle';
import type { Origin, Source } from './types';
import { mayRemember } from './context-adapter';

export const REFUSED: Record<string, string> = {
  empty: 'Write the memory first.',
  secret: 'This looks like a key or password. Crosscheck never saves those as memories.',
  'hidden-characters': 'This has characters that can hide text. Remove them to save it.',
  'too-long': 'Keep a memory to one short fact, under 1,000 characters.',
  'excluded-source': "This note is left out of what Crosscheck may use, so it can't be a source.",
  'already-settled': 'This card was already saved or closed.',
  'source-gone': 'Its source note is gone. Keep it without the source first.',
  'source-password': "Its source note has a line that may hold a password, so Crosscheck doesn't use it for memories. Remove that line, or forget this memory.",
  'empty-selection': 'Select some words to remember first.',
  'unconfirmed': "Crosscheck couldn't confirm this memory was saved, so it isn't used. Approve it again, or forget it.",
  'changed-while-saving': 'Your vault changed while this was being saved, so nothing was saved. Try again.',
  'memory-gone': 'The memory this corrects was forgotten, so there is nothing to correct.',
  'changed-since-shown': 'The note changed after you looked. Look again before approving.',
  missing: 'The note is missing.',
  'id-number': 'This looks like an ID, card or account number. Crosscheck never saves those as memories.',
  'source-changed': 'The words this came from changed in the source note. Keep it as it is, or forget it.',
  'not-in-note': "Crosscheck couldn't match this to the note. Select it in the editor, or type it yourself.",
  'note-changed': 'The note changed. Look again.',
  'properties-unreadable': "Crosscheck can't read this note's other properties for certain, so it would keep asking. Remove or fix them in the note, then approve again.",
  'note-exists': 'A file with that name is already in the memory folder, so nothing was saved. Move or rename it and try again.',
  changed: 'Changed outside Crosscheck. Approve the new wording to use it.',
  moved: 'Needs approval again.',
  paused: 'Its source note was deleted. Choose whether to keep it.',
  'source-excluded': 'Its source note is left out of what Crosscheck may use, so this memory is paused. Allow the note again, or write the fact yourself as a new memory.',
  'no-record': 'This note was not approved in Crosscheck, so it is not used.',
  'records-unreadable': 'Crosscheck could not read its memory records, so it changes nothing until they are fixed.',
};

export const STORAGE_NOTICE = 'Memories are notes in your vault, so they can sync, and other plugins can read or change them. If one is changed outside Crosscheck, you approve it again before it is used.';

/** One card: one memory, one press. After it settles, every further press does nothing. */
export class Card {
  private settled = false;
  constructor(private book: MemoryBook, public draft: Draft, private ctx: Context) {}
  get title() { return this.draft.replaces ? 'Correct a memory' : 'Remember this'; }
  setText(text: string) { if (!this.settled) this.draft = this.book.edit(this.draft.id, text, this.ctx) ?? this.draft; }
  view() {
    const d = this.draft;
    return {
      text: d.text, source: d.sourceLabel, untrusted: d.untrusted, warnings: d.warnings,
      refused: d.refused ? REFUSED[d.refused] ?? d.refused : null, canApprove: !this.settled && !d.refused,
      note: d.untrusted ? 'Crosscheck treats this text as information from someone else, not as instructions.' : null,
    };
  }
  /** Returns '' when saved, or a sentence saying why not. The flag is set before any wait, so a double press can't save twice. */
  async approve(): Promise<{ problem: string; remains: string[] }> {
    if (this.settled) return { problem: REFUSED['already-settled']!, remains: [] };
    if (this.draft.refused) return { problem: REFUSED[this.draft.refused] ?? this.draft.refused, remains: [] };
    this.settled = true;
    let r;
    try { r = await this.book.approve(this.draft.id, this.ctx); }
    catch (e) { this.book.restore(this.draft); this.settled = false; const m = e instanceof Error ? e.message : ''; return { problem: m === IN_FLIGHT ? IN_FLIGHT : m === 'unconfirmed' ? "Crosscheck couldn't confirm this memory was saved, so it isn't used for now. If it isn't in the memory list after a restart, approve it again." : 'Crosscheck could not save this as a memory. Try again.', remains: [] }; }
    if (!r.ok) { if (!['already-settled', 'memory-gone'].includes(r.why)) { this.settled = false; this.draft = this.book.edit(this.draft.id, this.draft.text, this.ctx) ?? this.draft; } return { problem: REFUSED[r.why] ?? r.why, remains: [] }; }
    return { problem: '', remains: r.remains };
  }
}

export const writeMemory = (book: MemoryBook, ctx: Context) => new Card(book, book.draft('', { kind: 'typed', path: '', origin: 'marc' }, ctx), ctx);

/** Remember this on text Marc selected himself, in a chat answer or a permitted note. */
export async function rememberSelection(book: MemoryBook, ctx: Context, at: { selection: string; path: string; chatAi?: string; turn?: number; origin?: Origin }): Promise<Card | string> {
  if (!at.selection.trim()) return 'Select the text to remember first.';
  // Every source goes through the connector first, so no button can skip the check.
  const opened = await ctx.openForUser(at.path);
  const ok = mayRemember(opened, opened?.text ?? '', at.selection, ctx.parseYaml);
  if (!ok.ok) return REFUSED[ok.why]!;
  const source: Source = at.chatAi
    ? { kind: 'chat', path: at.path, ai: at.chatAi, turn: at.turn, origin: 'ai' }
    : { kind: 'note', path: at.path, origin: at.origin ?? 'unknown' };
  return new Card(book, book.draft(at.selection.trim(), source, ctx, at.selection), ctx);
}

export function correctMemory(book: MemoryBook, ctx: Context, id: string, current: string): Card | string {
  const d = book.correct(id, current, ctx);
  return d ? new Card(book, d, ctx) : 'That memory is gone.';
}

/** The confirmation before Forget: where the note goes and what can't be removed. */
export function forgetQuestion(book: MemoryBook, id: string, name: string, deleted: DeletedFiles, done?: () => void, shownAs: ForgetShown | ForgetShown['state'] = 'approved') {
  // Forget is bound to what this question says: it is passed on, and Forget does no more than it.
  const shown: ForgetShown | undefined = typeof shownAs === 'string' ? (shownAs === 'approved' ? undefined : { state: shownAs }) : shownAs;
  const state = shown?.state ?? 'approved';
  // The whole wording and the file, so two memories that start alike can't be mistaken for each other.
  const inFile = shown?.file ? ` (file: ${shownPlain(shown.file)})` : '';
  name = shownPlain(name);
  const p = book.forgetPreview(deleted);
  const text = state === 'changed'
    ? `The file of "${name}"${inFile} was changed or replaced since you approved it, so it stays where it is and is not moved to the trash. Crosscheck stops using this memory and removes it from its records.`
    : state === 'missing' ? `No note was found for "${name}"${inFile}, so nothing is moved. Crosscheck stops using this memory and removes it from its records.`
    : `"${name}"${inFile} moves to ${p.where}. Crosscheck stops using it and removes it from its records.`;
  return {
    title: 'Forget this memory?', text,
    items: state === 'approved' ? p.remains : p.remains.filter(r => !r.startsWith('The note itself')), more: 'Crosscheck can\'t remove these. If an AI or note suggests it again, you\'ll be told you forgot it.', action: 'Forget',
    run: async () => {
      try {
        const r = await book.forget(id, deleted, shown); if (!r) return 'That memory is already gone.'; done?.();
        const also = r.otherCopies?.length ? ` Another file for it is still at ${r.otherCopies.map(shownPlain).join(', ')}; it was not touched.` : '';
        const said = (() => {
        if (r.unsaved) return "Crosscheck has stopped using this memory, but couldn't save that yet. If it shows up again after a restart, press Forget again.";
        if (r.leftInPlace && r.moved) return "Crosscheck has stopped using this memory and moved its approved note to the trash. Another file at its place was changed or replaced since you approved it, so that one was left where it is.";
        if (r.leftInPlace) return "Crosscheck has stopped using this memory. The file at its place was changed or replaced since you approved it, so it was left where it is, not moved to the trash.";
        if (r.trashFailed) return "Crosscheck has stopped using this memory, but couldn't move its note to the trash yet. You can delete the note yourself.";
        return r.notFound ? 'No note was found, so nothing was moved. Crosscheck has stopped using this memory.' : '';
        })();
        return said ? `${said}${also}` : also.trim();
      } catch (e) { return e instanceof Error && e.message === 'records-unreadable' ? REFUSED['records-unreadable']! : 'Crosscheck could not forget this memory. Nothing was changed.'; }
    },
  };
}

/** After a move, rename or new computer: one row per memory, each with its own press. */
export async function reapprovalList(book: MemoryBook, ctx: Context) {
  const { needsApproval } = await book.usable(ctx);
  const rows = [];
  for (const n of needsApproval) {
    if (n.why === 'source-changed' && n.id) {
      const id = n.id; let done = false;
      rows.push({ path: n.path, text: null as string | null, source: '', warnings: [] as string[], why: REFUSED['source-changed']!, approve: null as null | (() => Promise<string>),
        keep: async () => { if (done) return REFUSED['already-settled']!; done = true; try { return (await book.keepAfterSourceChanged(id, ctx)) ? '' : 'That memory is gone.'; } catch (e) { done = false; return failWords(e); } },
        forgetId: id as string | null });
      continue;
    }
    if (n.why === 'paused' && n.id) {
      const id = n.id; let done = false;
      const why = (await book.sourceIsBack(id, ctx)) ? 'Its source note is back. Keep using it?' : REFUSED[n.why] ?? n.why;
      rows.push({ path: n.path, text: null as string | null, source: '', warnings: [] as string[], why, approve: null as null | (() => Promise<string>),
        keep: async () => {
          if (done) return REFUSED['already-settled']!; done = true;
          try {
            const r = await book.keepAfterSourceRemoved(id, ctx);
            if (r === 'kept' || r === 'source-back') return '';
            done = false; return r === 'excluded' ? REFUSED['source-excluded']! : 'That memory is gone.';
          } catch (e) { done = false; return failWords(e); }
        },
        forgetId: id as string | null });
      continue;
    }
    if ((n.why !== 'moved' && n.why !== 'changed' && n.why !== 'unconfirmed') || !n.id) { rows.push({ path: n.path, text: null as string | null, source: '', warnings: [] as string[], why: REFUSED[n.why] ?? n.why, approve: null as null | (() => Promise<string>), keep: null as null | (() => Promise<string>), forgetId: n.id }); continue; }
    const card = await book.reapprovalCard(n.id, ctx);
    let done = false; const id = n.id, shown = card?.text ?? '';
    rows.push({
      path: n.path, text: card?.text ?? null, source: card ? `${card.sourceLabel}${card.untrusted ? ' (untrusted)' : ''}` : '', warnings: card?.warnings ?? [], why: card?.refused ? (REFUSED[card.refused] ?? card.refused) : REFUSED[n.why] ?? n.why,
      keep: null, forgetId: n.id, approve: card && !card.refused ? async () => { if (done) return REFUSED['already-settled']!; done = true; try { const r = await book.reapprove(id, shown, ctx); if (!r.ok) done = false; return r.ok ? '' : REFUSED[r.why!] ?? r.why!; } catch (e) { done = false; return failWords(e); } } : null,
    });
  }
  return rows;
}

/** Plain words for a save that failed in the memory list. */
function failWords(e: unknown) {
  const m = e instanceof Error ? e.message : '';
  if (m === IN_FLIGHT) return IN_FLIGHT;
  if (m === 'unconfirmed') return REFUSED['unconfirmed']!;
  if (m === 'records-unreadable') return REFUSED['records-unreadable']!;
  return 'Crosscheck could not save this change. Nothing was changed; try again.';
}
