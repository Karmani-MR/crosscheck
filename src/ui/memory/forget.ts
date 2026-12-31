// Forget from a command: pick a memory, see what Forget does, confirm. One click forgets one memory.
import { Modal, Notice, SuggestModal, type App } from 'obsidian';
import type { DeletedFiles, ForgetShown, MemoryBook } from '../../memory';
import { forgetQuestion } from '../../memory/screens';
import { shownPlain } from '../../memory/checks';
/** Every line kept, long words broken, direction isolated: what Marc reads is what is there. */
export const SHOWN_STYLE = 'white-space: pre-wrap; overflow-wrap: anywhere; unicode-bidi: isolate';
type Item = { id: string; text: string; state?: 'approved' | 'changed' | 'missing'; shown?: ForgetShown; file?: string };


export class ForgetPicker extends SuggestModal<Item> {
  /** `memories`: every record in the book (book.forgetList), not only usable ones. */
  constructor(app: App, private book: MemoryBook, private memories: () => readonly Item[], private done: () => void, private deleted: DeletedFiles = 'system') { super(app); this.setPlaceholder('Which memory should Crosscheck forget?'); }
  getSuggestions(q: string) { const s = q.toLowerCase(); return this.memories().filter(m => m.text.toLowerCase().includes(s) || (m.file ?? '').toLowerCase().includes(s)); }
  renderSuggestion(m: Item, el: HTMLElement) {
    // The whole wording, every line, and its file, so rows that start alike can be told apart.
    el.createDiv({ text: shownPlain(m.text), attr: { style: SHOWN_STYLE, dir: 'auto' } });
    if (m.file) el.createDiv({ cls: 'crosscheck-faint', text: shownPlain(m.file), attr: { style: SHOWN_STYLE, dir: 'ltr' } });
  }
  onChooseSuggestion(m: Item) {
    // Judged again now, the way Forget will judge it, so the question never promises what Forget won't do.
    void this.book.forgetState(m.id).then(f => { if (!f) { new Notice('That memory is already gone.'); return; } new ForgetConfirm(this.app, this.book, { ...m, text: f.state === 'approved' ? f.words : `${f.name}${f.words ? `: ${f.words}` : ''}`, state: f.state, shown: f }, this.done, this.deleted).open(); });
  }
}

class ForgetConfirm extends Modal {
  private pressed = false;
  constructor(app: App, private book: MemoryBook, private m: Item, private done: () => void, private deleted: DeletedFiles) { super(app); }
  onOpen() {
    const q = forgetQuestion(this.book, this.m.id, this.m.text, this.deleted, this.done, this.m.shown ?? this.m.state);
    this.modalEl.addClass('crosscheck-modal'); this.setTitle(q.title);
    const c = this.contentEl; c.createEl('p', { text: q.text, attr: { style: `${SHOWN_STYLE}; max-height: 40vh; overflow-y: auto`, dir: 'auto' } });
    if (q.items.length) { const ul = c.createEl('ul'); for (const i of q.items) ul.createEl('li', { text: i }); c.createEl('p', { cls: 'crosscheck-faint', text: q.more }); }
    const row = c.createDiv({ cls: 'modal-button-container' });
    const go = row.createEl('button', { text: q.action, cls: 'mod-warning' });
    go.addEventListener('click', async event => {
      if (event.detail > 1 || this.pressed) return; this.pressed = true; go.disabled = true;
      const said = await q.run(); this.close(); if (said) new Notice(said);
    });
    row.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
  }
  onClose() { this.contentEl.empty(); }
}
