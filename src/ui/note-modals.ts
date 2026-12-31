import { FuzzySuggestModal, Modal, type App } from 'obsidian';
import type { Notes } from '../app/notes-contract';
import { hiddenCharacters } from '../hidden';
import { CAN_MISS, mayHold } from '../app/notes-words';
import { button, list, plural } from './dom';
import { drawHidden } from './hidden';
import { InSight } from './in-sight';

/** Obsidian opens dialogs in the window that last had the focus, and the settings can have one of their own. */
function moveTo(modal: Modal, at?: HTMLElement) {
  if (!at || modal.containerEl.doc === at.doc) return;
  at.doc.body.append(modal.containerEl);
  at.win.focus();
}

/** Every word of a note as an AI could get it, before he adds or marks it. */
export class NoteModal extends Modal {
  constructor(app: App, private note: NonNullable<Awaited<ReturnType<Notes['open']>>>, private actions: { text: string; cta?: boolean; run(): string }[], private at?: HTMLElement, /** Every line of it was on screen. */ private read?: () => void) { super(app); }
  private timer = 0;
  open() { super.open(); moveTo(this, this.at); this.look(); }
  onOpen() {
    const { name, text, hidden, personal, passwordLines = [], passwordPlace } = this.note, { contentEl: el } = this, found = mayHold(personal, list);
    this.modalEl.addClass('crosscheck-modal');
    this.setTitle(name);
    const says = [found && `${found}.`, passwordPlace && 'Its name, folder or properties say that it may hold passwords.', hidden && `${plural(hidden, 'likely key')} hidden and not sent.`, CAN_MISS].filter(it => typeof it === 'string' && it);
    el.createEl('p', { text: says.join(' '), attr: { 'data-cc': 'note-says' } });
    if (passwordLines.length) {
      el.createDiv({ text: 'Look at these lines:' });
      const lines = el.createEl('ul', { cls: 'crosscheck-hidden-spots', attr: { 'data-cc': 'password-lines' } });
      for (const { from, to } of passwordLines) lines.createEl('li', { text: `Line ${text.slice(0, from).split('\n').length}: ${text.slice(from, to).trim()}` });
    }
    el.createEl('textarea', { cls: 'crosscheck-note-text', attr: { readonly: '', 'aria-label': 'The text of the note', 'data-cc': 'note-text' } }).value = text;
    this.modalEl.addEventListener('scroll', () => this.look(), true);
    if (hiddenCharacters(text).length) drawHidden(el, text);
    const error = el.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } }), row = el.createDiv({ cls: 'modal-button-container' });
    for (const { text, cta, run } of this.actions) button(row, { once: true, text, cls: cta ? 'mod-cta' : '', run: () => { const problem = run(); if (problem) error.setText(problem); else this.close(); } }).setAttr('data-cc', cta ? 'note-add' : 'note-always');
    button(row, { text: 'Close', run: () => this.close() });
  }
  /** Only what stands still for a moment can have been read. */
  private inSight?: InSight;
  private look() {
    const field = this.contentEl.querySelector<HTMLTextAreaElement>('textarea');
    if (!this.read || !field) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      if (!field.isConnected || field.doc.visibilityState !== 'visible' || !(this.inSight ??= new InSight(field)).look([{ from: 0, to: field.value.length, key: 'all' }]).length) return;
      this.read?.();
      this.read = undefined;
    }, 250);
  }
  onClose() { window.clearTimeout(this.timer); this.contentEl.empty(); }
}

/** A note cannot be cut out of a text he changed, so the text is built again. */
export class LoseEdits extends Modal {
  constructor(app: App, private name: string, private go: () => void, private at?: HTMLElement) { super(app); }
  open() { super.open(); moveTo(this, this.at); }
  onOpen() {
    this.modalEl.addClass('crosscheck-modal');
    this.setTitle(`Remove "${this.name}"?`);
    this.contentEl.createEl('p', { text: 'The text is built again without this note. What you changed in the text is lost.', attr: { 'data-cc': 'lose-edits' } });
    const row = this.contentEl.createDiv({ cls: 'modal-button-container' });
    button(row, { once: true, text: 'Remove and lose my changes', cls: 'mod-warning', run: () => { this.close(); this.go(); } }).setAttr('data-cc', 'lose-yes');
    button(row, { text: 'Keep my text', run: () => this.close() }).setAttr('data-cc', 'lose-no');
  }
  onClose() { this.contentEl.empty(); }
}

/** Notes or folders, by their path. */
export class PathPicker extends FuzzySuggestModal<string> {
  constructor(app: App, private paths: string[], placeholder: string, private choose: (path: string) => void, private at?: HTMLElement) { super(app); this.setPlaceholder(placeholder); }
  open() { super.open(); moveTo(this, this.at); this.inputEl.focus(); }
  getItems() { return this.paths; }
  getItemText(path: string) { return path.replace(/\.md$/i, ''); }
  onChooseItem(path: string) { this.choose(path); }
}

/** Obsidian has no public way to open the settings of a plugin. */
export function openSettings(app: App) {
  const { setting } = app as unknown as { setting?: { open(): void; openTabById(id: string): void } };
  setting?.open();
  setting?.openTabById('crosscheck');
}

export function closeSettings(app: App) {
  (app as unknown as { setting?: { close(): void } }).setting?.close();
}
