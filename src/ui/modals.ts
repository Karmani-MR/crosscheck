import { FuzzySuggestModal, Modal, type App } from 'obsidian';
import type { PageSummary } from '../app/store';
import { button } from './dom';
import { noteName } from './names';

/** A small form. `submit` returns a sentence if something went wrong, and nothing the user typed is lost. */
abstract class FormModal extends Modal {
  private error?: HTMLElement;
  private busy = false;
  constructor(app: App, private at?: HTMLElement) { super(app); }

  open() {
    super.open();
    if (!this.at || this.containerEl.doc === this.at.doc) return;
    this.at.doc.body.append(this.containerEl);
    this.at.win.focus();
    // Moving it took the focus out of it.
    this.contentEl.querySelector('input')?.focus();
  }

  protected abstract send(): Promise<string>;

  protected field(label: string, tag: 'input' | 'textarea', placeholder: string, rows = 3) {
    const box = this.contentEl.createEl('label', { cls: 'crosscheck-field' });
    box.createSpan({ text: label });
    const el = box.createEl(tag, { attr: tag === 'input' ? { placeholder, type: 'text' } : { placeholder, rows } });
    // It was about what the fields held before.
    el.addEventListener('input', () => this.error?.hide());
    box.addEventListener('keydown', event => {
      // Enter in a text area is a new line, so there it needs the modifier.
      if (event.key !== 'Enter' || event.isComposing || (tag === 'textarea' && !event.metaKey && !event.ctrlKey)) return;
      event.preventDefault();
      void this.submit();
    });
    return el;
  }

  protected finish(text: string) {
    this.modalEl.addClass('crosscheck-modal');
    this.error = this.contentEl.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
    this.error.hide();
    const actions = this.contentEl.createDiv({ cls: 'modal-button-container' });
    button(actions, { text, cls: 'mod-cta', once: true, run: () => { void this.submit(); } });
    button(actions, { text: 'Cancel', run: () => this.close() });
  }

  private async submit() {
    if (this.busy) return;
    this.busy = true;
    const problem = await this.send();
    this.busy = false;
    // Closing it twice takes the focus back a second time in Obsidian 1.10.
    if (!problem) { if (this.containerEl.isConnected) this.close(); return; }
    this.error?.setText(problem);
    this.error?.show();
  }

  onClose() { this.contentEl.empty(); }
}

export class PasteChatModal extends FormModal {
  private from?: HTMLInputElement | HTMLTextAreaElement;
  private chat?: HTMLInputElement | HTMLTextAreaElement;
  constructor(app: App, at: HTMLElement | undefined, private paste: (input: { from: string; chat: string }) => Promise<string>) { super(app, at); }
  onOpen() {
    this.setTitle('Paste a chat');
    this.from = this.field('Where it came from', 'input', 'ChatGPT');
    this.chat = this.field('The chat', 'textarea', 'Paste the answer or the whole conversation.', 9);
    this.contentEl.createDiv({ cls: 'crosscheck-faint', text: 'It is added to the thread as it is. The next AI you ask will see it.' });
    this.finish('Add to chat');
    this.from.focus();
  }
  protected send() {
    if (!this.chat!.value.trim()) { this.chat!.focus(); return Promise.resolve('Paste some text first.'); }
    return this.paste({ from: this.from!.value.trim(), chat: this.chat!.value });
  }
}

interface Question { title: string; text: string; items?: string[]; more?: string; action: string; run(): Promise<string>; closed?(): void }

/** Asks before something that can't be taken back, and names what it is about. */
export class ConfirmModal extends FormModal {
  constructor(app: App, at: HTMLElement, private question: Question) { super(app, at); }
  onOpen() {
    const { title, text, items = [], more, action } = this.question;
    this.setTitle(title);
    if (text) this.contentEl.createEl('p', { text, attr: { style: 'white-space: pre-wrap; overflow-wrap: anywhere; unicode-bidi: isolate; max-height: 40vh; overflow-y: auto', dir: 'auto' } });
    if (items.length) { const list = this.contentEl.createEl('ul'); for (const item of items) list.createEl('li', { text: item }); }
    if (more) this.contentEl.createEl('p', { text: more });
    this.finish(action);
  }
  onClose() { super.onClose(); this.question.closed?.(); }
  protected send() { return this.question.run(); }
}

export class PagePicker extends FuzzySuggestModal<PageSummary> {
  constructor(app: App, private pages: PageSummary[], private choose: (path: string) => void) {
    super(app);
    this.setPlaceholder('Open a chat');
  }
  getItems() { return this.pages; }
  getItemText(page: PageSummary) {
    const note = noteName(page, this.pages);
    return `${page.title}${page.sample ? ' (sample)' : ''}${note && ` · ${note}`}`;
  }
  onChooseItem(page: PageSummary) { this.choose(page.path); }
}
