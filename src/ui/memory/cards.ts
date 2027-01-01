// The memory screens in Obsidian. Plain modals in the plugin's existing style; the logic is in src/memory/screens.ts.
import { Modal, Notice, type App } from 'obsidian';
import { button } from '../dom';
import { ConfirmModal } from '../modals';
import { shownPlain } from '../../memory/checks';
import { SHOWN_STYLE } from './forget';
import { STORAGE_NOTICE, forgetQuestion, reapprovalList, type Card } from '../../memory/screens';
import type { Context, DeletedFiles, MemoryBook } from '../../memory/lifecycle';

/** Write, Remember this or correct: the full wording that will be saved, its source, and one Approve. */
export class MemoryCardModal extends Modal {
  constructor(app: App, private card: Card, private firstTime: boolean, private done?: (remains: string[]) => void) { super(app); }
  onOpen() {
    this.modalEl.addClass('crosscheck-modal');
    this.setTitle(this.card.title);
    const c = this.contentEl;
    if (this.firstTime) c.createEl('p', { cls: 'crosscheck-faint', text: STORAGE_NOTICE });
    const box = c.createEl('label', { cls: 'crosscheck-field' });
    box.createSpan({ text: 'What will be saved, word for word' });
    const area = box.createEl('textarea', { attr: { rows: 4 } });
    area.value = this.card.view().text;
    const source = c.createDiv({ cls: 'crosscheck-source' });
    const warn = c.createDiv({ cls: 'crosscheck-faint' });
    const error = c.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
    const actions = c.createDiv({ cls: 'modal-button-container' });
    const approve = button(actions, { once: true, text: 'Approve', cls: 'mod-cta', run: () => { void press(); } });
    button(actions, { text: 'Cancel', run: () => this.close() });
    const draw = () => {
      const v = this.card.view();
      source.setText(`Source: ${v.source}${v.untrusted ? ' (untrusted)' : ''}`);
      warn.empty(); for (const w of [...v.warnings, ...(v.note ? [v.note] : [])]) warn.createDiv({ text: w });
      error.setText(v.refused ?? ''); error.toggle(!!v.refused);
      approve.disabled = !v.canApprove;
    };
    area.addEventListener('input', () => { this.card.setText(area.value); draw(); });
    const press = async () => {
      approve.disabled = true;
      const r = await this.card.approve();
      if (r.problem) { error.setText(r.problem); error.show(); draw(); return; }
      this.done?.(r.remains);
      this.close();
    };
    draw();
    area.focus();
  }
  onClose() { this.contentEl.empty(); }
}

/** The question is worded from what Forget will really do with the files, read right before it is shown. */
export async function openForget(app: App, at: HTMLElement, book: MemoryBook, id: string, name: string, deleted: DeletedFiles, done?: () => void) {
  const f = await book.forgetState(id); if (!f) { new Notice('That memory is already gone.'); return; }
  // Worded from the file as it is now, never from the row's older text, so it names what Forget will act on.
  const now = f.state === 'approved' ? f.words : `${f.name}${f.words ? `: ${f.words}` : ''}`;
  new ConfirmModal(app, at, forgetQuestion(book, id, now || name, deleted, done, f)).open();
}

/** One screen for all memories that need approval again; one press per memory. */
export class ReapproveModal extends Modal {
  constructor(app: App, private book: MemoryBook, private ctx: Context, private deleted: DeletedFiles, private active: () => readonly { id: string; text: string; record: { source: { kind: string } } }[] = () => [], private done?: () => void) { super(app); }
  async onOpen() {
    this.modalEl.addClass('crosscheck-modal');
    this.setTitle('Your memories');
    const c = this.contentEl, rows = await reapprovalList(this.book, this.ctx), active = this.active();
    // What is in use now, each with Forget. Said only as it is: no message about a move unless something needs approving.
    c.createEl('p', { cls: 'crosscheck-faint', text: active.length ? `${active.length === 1 ? '1 memory is' : `${active.length} memories are`} in use. Each goes only to AIs whose memory switch is on, and is named above the message box before you send it. With review on, and always for Perplexity, you see it in the text first.` : 'No memory is in use.' });
    if (active.length) {
      const used = c.createEl('ul', { attr: { 'data-cc': 'memories-in-use' } });
      for (const m of active) {
        const li = used.createEl('li');
        li.createDiv({ text: shownPlain(m.text), attr: { style: SHOWN_STYLE, dir: 'auto' } });
        li.createDiv({ cls: 'crosscheck-faint', text: shownPlain((m as { path?: string }).path ?? ''), attr: { style: SHOWN_STYLE, dir: 'ltr' } });
        li.createDiv({ cls: 'crosscheck-source', text: `Source: ${m.record.source.kind === 'typed' ? 'typed by you' : m.record.source.kind === 'chat' ? 'a chat' : 'a note'}` });
        button(li, { once: true, text: 'Forget', run: () => void openForget(this.app, li, this.book, m.id, m.text, this.deleted, () => { li.remove(); this.done?.(); }) });
      }
    }
    if (!rows.length) return;
    c.createEl('p', { cls: 'crosscheck-faint', text: 'These are not used until you decide. Each says why.' });
    const list = c.createEl('ul', { attr: { 'data-cc': 'memories-waiting' } });
    for (const row of rows) {
      const li = list.createEl('li');
      li.createDiv({ text: shownPlain(row.text ?? row.path), attr: { style: SHOWN_STYLE, dir: 'auto' } });
      if (row.text !== null) li.createDiv({ cls: 'crosscheck-faint', text: shownPlain(row.path), attr: { style: SHOWN_STYLE, dir: 'ltr' } });
      if (row.source) li.createDiv({ cls: 'crosscheck-source', text: `Source: ${row.source}` });
      for (const w of row.warnings) li.createDiv({ cls: 'crosscheck-faint', text: w });
      const status = li.createDiv({ cls: 'crosscheck-faint', text: String(row.why ?? '') });
      if (row.keep) { const keep = row.keep; const k = button(li, { once: true, text: 'Keep it', run: () => { k.disabled = true; void keep().then(p => { status.setText(p || 'Kept'); if (p) k.disabled = false; else this.done?.(); }, () => { status.setText('Something went wrong. Nothing was changed.'); k.disabled = false; }); } }); }
      if (row.forgetId) { const id = row.forgetId; button(li, { once: true, text: 'Forget', run: () => void openForget(this.app, li, this.book, id, row.text ?? row.path, this.deleted, () => { li.remove(); this.done?.(); }) }); }
      if (!row.approve) continue;
      const run = row.approve;
      const b = button(li, { once: true, text: 'Approve this one', run: () => { b.disabled = true; void run().then(p => { status.setText(p || 'Approved'); if (p) b.disabled = false; else this.done?.(); }, () => { status.setText('Something went wrong. Nothing was changed.'); b.disabled = false; }); } });
    }
  }
  onClose() { this.contentEl.empty(); }
}
