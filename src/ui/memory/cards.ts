// The memory screens in Obsidian. Plain modals in the plugin's existing style; the logic is in src/memory/screens.ts.
import { Modal, type App } from 'obsidian';
import { button } from '../dom';
import { ConfirmModal } from '../modals';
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
    const approve = button(actions, { text: 'Approve', cls: 'mod-cta', run: () => { void press(); } });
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

export function openForget(app: App, at: HTMLElement, book: MemoryBook, id: string, name: string, deleted: DeletedFiles, done?: () => void) {
  new ConfirmModal(app, at, forgetQuestion(book, id, name, deleted, done)).open();
}

/** One screen for all memories that need approval again; one press per memory. */
export class ReapproveModal extends Modal {
  constructor(app: App, private book: MemoryBook, private ctx: Context, private deleted: DeletedFiles) { super(app); }
  async onOpen() {
    this.modalEl.addClass('crosscheck-modal');
    this.setTitle('Approve your memories again');
    const c = this.contentEl;
    c.createEl('p', { cls: 'crosscheck-faint', text: 'The vault or the memory folder moved, or this is another computer. Nothing here is used until you approve it.' });
    const list = c.createEl('ul');
    for (const row of await reapprovalList(this.book, this.ctx)) {
      const li = list.createEl('li');
      li.createDiv({ text: row.text ?? row.path });
      if (row.source) li.createDiv({ cls: 'crosscheck-source', text: `Source: ${row.source}` });
      for (const w of row.warnings) li.createDiv({ cls: 'crosscheck-faint', text: w });
      const status = li.createDiv({ cls: 'crosscheck-faint', text: String(row.why ?? '') });
      if (row.keep) { const keep = row.keep; const k = button(li, { text: 'Keep it', run: () => { k.disabled = true; void keep().then(p => { status.setText(p || 'Kept'); if (p) k.disabled = false; }, () => { status.setText('Something went wrong. Nothing was changed.'); k.disabled = false; }); } }); }
      if (row.forgetId) { const id = row.forgetId; button(li, { text: 'Forget', run: () => openForget(this.app, li, this.book, id, row.text ?? row.path, this.deleted, () => li.remove()) }); }
      if (!row.approve) continue;
      const run = row.approve;
      const b = button(li, { text: 'Approve this one', run: () => { b.disabled = true; void run().then(p => { status.setText(p || 'Approved'); if (p) b.disabled = false; }, () => { status.setText('Something went wrong. Nothing was changed.'); b.disabled = false; }); } });
    }
  }
  onClose() { this.contentEl.empty(); }
}
