// Each AI's own memory switch, off unless Marc turns it on. Locked-off AIs can't be turned on in this version.
import { Modal, Setting, type App } from 'obsidian';
import type { LiveStore } from '../../app/live-store';
import { isLockedOff } from '../../memory/picker';
import { itself, type MemorySettings } from '../../memory/settings';

export class MemorySwitchesModal extends Modal {
  /** `save` changes one switch; saves run one at a time from what is saved. */
  constructor(app: App, private store: LiveStore, private settings: () => MemorySettings, private save: (ai: string, on: boolean) => Promise<void>) { super(app); }
  onOpen() {
    this.modalEl.addClass('crosscheck-modal');
    this.setTitle('Which AIs may get memories');
    this.contentEl.createEl('p', { cls: 'crosscheck-faint', text: 'An AI gets memories only when its switch is on. You still see every memory in the text before it is sent.' });
    for (const p of this.store.get().providers) {
      let info; try { info = this.store.noteChoices?.about(p.id); } catch { info = { program: true }; }
      const locked = isLockedOff(p.id, itself(info));
      new Setting(this.contentEl).setName(p.name).setDesc(locked ? 'Crosscheck shares no memories with this AI in this version.' : '')
        .addToggle(t => t.setValue(!locked && this.settings().memoryOn?.[p.id] === true).setDisabled(locked).onChange(async v => {
          try { await this.save(p.id, v); } catch { /* not saved: show what is saved */ }
          t.setValue(this.settings().memoryOn?.[p.id] === true);
        }));
    }
  }
  onClose() { this.contentEl.empty(); }
}
