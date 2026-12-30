// Each AI's own memory switch, off unless Marc turns it on. Locked-off AIs can't be turned on in this version.
// Perplexity first needs its own yes on the memory warning screen; until then it has a button to read the warning, not a toggle.
import { ButtonComponent, Modal, Notice, Setting, type App } from 'obsidian';
import type { LiveStore } from '../../app/live-store';
import { ALLOW, CANCEL, memoryLocked, needsWarning, WARNING_TITLE, WARNING_WORDS, warningChoice, type Current, type Target } from '../../memory/perplexity';
import { itself, type MemorySettings } from '../../memory/settings';

/** Perplexity's memory warning, about the program saved when it opened. Cancel is the default; only Allow writes the yes, once, and
 * only if that program is still the one saved. Escape or closing writes nothing. */
export class PerplexityMemoryWarning extends Modal {
  private choice;
  constructor(app: App, ai: string, current: Current, accept: (t: Target) => Promise<void>, private after: () => void) {
    super(app);
    let warned: Target | undefined; try { warned = current(ai); } catch { warned = undefined; }
    this.choice = warningChoice(warned, () => current(ai), accept);
  }
  onOpen() {
    this.modalEl.addClass('crosscheck-modal');
    this.setTitle(WARNING_TITLE);
    for (const text of WARNING_WORDS) this.contentEl.createEl('p', { text });
    const row = this.contentEl.createDiv({ cls: 'modal-button-container' });
    const cancel = new ButtonComponent(row).setButtonText(CANCEL).setCta().onClick(() => { this.choice.cancel(); this.close(); });
    new ButtonComponent(row).setButtonText(ALLOW).setWarning().onClick(async () => {
      let ok = false; try { ok = await this.choice.allow(); } catch { ok = false; }
      if (!ok) new Notice('Nothing was allowed: the program for Perplexity changed, or the choice could not be saved. Read the warning again.');
      this.close();
    });
    cancel.buttonEl.focus();
  }
  onClose() { this.choice.cancel(); this.contentEl.empty(); this.after(); }
}

export class MemorySwitchesModal extends Modal {
  /** `save` changes one switch; saves run one at a time from what is saved. `accept` only for the warning screen's Allow. */
  constructor(app: App, private store: LiveStore, private settings: () => MemorySettings, private save: (ai: string, on: boolean) => Promise<void>, private accept: (t: Target) => Promise<void> = async () => { throw new Error('no'); }, private current: Current = () => undefined) { super(app); }
  onOpen() { this.draw(); }
  private draw() {
    this.contentEl.empty();
    this.modalEl.addClass('crosscheck-modal');
    this.setTitle('Which AIs may get memories');
    this.contentEl.createEl('p', { cls: 'crosscheck-faint', text: 'An AI gets memories only when its switch is on. You still see every memory in the text before it is sent.' });
    for (const p of this.store.get().providers) {
      let info; try { info = this.store.noteChoices?.about(p.id); } catch { info = { program: true }; }
      const s = this.settings();
      if (needsWarning(p.id, itself(info), s, undefined, this.current)) {
        new Setting(this.contentEl).setName(p.name).setDesc('Crosscheck shares no memories with this AI until you read the warning and allow it.')
          .addButton(b => b.setButtonText('Read the warning').onClick(() => new PerplexityMemoryWarning(this.app, p.id, this.current, this.accept, () => this.draw()).open()));
        continue;
      }
      const locked = memoryLocked(p.id, itself(info), s, undefined, this.current);
      new Setting(this.contentEl).setName(p.name).setDesc(locked ? 'Crosscheck shares no memories with this AI in this version.' : '')
        .addToggle(t => t.setValue(!locked && s.memoryOn?.[p.id] === true).setDisabled(locked).onChange(async v => {
          try { await this.save(p.id, v); } catch { /* not saved: show what is saved */ }
          t.setValue(this.settings().memoryOn?.[p.id] === true);
        }));
    }
  }
  onClose() { this.contentEl.empty(); }
}
