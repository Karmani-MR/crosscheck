// Forget from a command: pick a memory, see what Forget does, confirm. One click forgets one memory.
import { Modal, Notice, SuggestModal, type App } from 'obsidian';
import type { MemoryBook } from '../../memory';
import { forgetQuestion } from '../../memory/screens';
import type { Memory } from '../../memory/types';

const firstLine = (t: string) => t.split('\n')[0]!.slice(0, 80);

export class ForgetPicker extends SuggestModal<Memory> {
  constructor(app: App, private book: MemoryBook, private memories: () => readonly Memory[], private done: () => void) { super(app); this.setPlaceholder('Which memory should Crosscheck forget?'); }
  getSuggestions(q: string) { const s = q.toLowerCase(); return this.memories().filter(m => m.text.toLowerCase().includes(s)); }
  renderSuggestion(m: Memory, el: HTMLElement) { el.setText(firstLine(m.text)); }
  onChooseSuggestion(m: Memory) { new ForgetConfirm(this.app, this.book, m, this.done).open(); }
}

class ForgetConfirm extends Modal {
  private pressed = false;
  constructor(app: App, private book: MemoryBook, private m: Memory, private done: () => void) { super(app); }
  onOpen() {
    const q = forgetQuestion(this.book, this.m.id, firstLine(this.m.text), 'system', this.done);
    this.modalEl.addClass('crosscheck-modal'); this.setTitle(q.title);
    const c = this.contentEl; c.createEl('p', { text: q.text });
    if (q.items.length) { const ul = c.createEl('ul'); for (const i of q.items) ul.createEl('li', { text: i }); c.createEl('p', { cls: 'crosscheck-faint', text: q.more }); }
    const row = c.createDiv({ cls: 'modal-button-container' });
    const go = row.createEl('button', { text: q.action, cls: 'mod-warning' });
    go.addEventListener('click', async () => {
      if (this.pressed) return; this.pressed = true; go.disabled = true;
      const said = await q.run(); this.close(); if (said) new Notice(said);
    });
    row.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
  }
  onClose() { this.contentEl.empty(); }
}
