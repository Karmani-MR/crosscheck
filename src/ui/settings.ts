import { PluginSettingTab, Setting, type App, type Plugin } from 'obsidian';
import type { ProviderView, Settings, Store } from '../app/store';
import { SYNC, fill, named } from './dom';
import { LIMITS } from './providers';

/** One row per tool, then the folders. Everything it shows comes from the store. */
export class CrosscheckSettings extends PluginSettingTab {
  private rows = new Map<string, { setting: Setting; file: HTMLInputElement }>();
  private stopListening?: () => void;
  constructor(app: App, plugin: Plugin, private store: Store) { super(app, plugin); }

  display() {
    this.hide();
    const { containerEl: el, store } = this;
    el.empty();
    el.addClass('crosscheck-settings');
    this.rows.clear();
    new Setting(el).setName('AI tools').setDesc('Crosscheck uses the tools and accounts you already have. It never sees a password or key.').setHeading();
    for (const p of store.get().providers) this.addRow(p);

    new Setting(el).setName('Folders').setHeading();
    const { folder, answers, taskFolder } = store.get().settings;
    this.addFolder('Page folder', 'New pages are saved here.', folder, value => ({ folder: value }));
    this.addFolder('Answers folder', `New questions and answers are saved here, one file each. Sync it and back it up with your notes. ${SYNC}`, answers, value => ({ answers: value }));
    this.addFolder('Task folder', 'Optional. Notes here with "to: codex" (or another AI) and "status: pending" in their properties appear under Needs you. Answers stay on the page and are not written back to the task note.', taskFolder, value => ({ taskFolder: value }));
    this.stopListening = store.subscribe(() => this.draw());
    this.draw();
  }

  /** Closing the window does not count as leaving a field, so what was typed is saved here too. */
  hide() {
    this.stopListening?.();
    this.stopListening = undefined;
    this.containerEl.findAll('input').forEach(el => el.dispatchEvent(new Event('change')));
    super.hide();
  }

  private addRow(p: ProviderView) {
    const { store } = this;
    const setting = new Setting(this.containerEl).setName(p.name);
    setting.settingEl.addClass('crosscheck-provider');
    setting.settingEl.dataset.provider = p.id;
    let file!: HTMLInputElement, save!: () => void;
    setting.addText(text => {
      file = text.inputEl;
      text.setPlaceholder('Path to the tool, found automatically').setValue(p.file);
      named(file, `Path to ${p.name}`);
      save = () => {
        const now = store.get().providers.find(view => view.id === p.id)?.file;
        if (file.value.trim() !== now) store.setProvider(p.id, { file: file.value.trim() });
      };
      file.addEventListener('change', save);
    });
    const add = (text: string, run: () => void, tooltip = '') => setting.addButton(b => {
      b.setButtonText(text).onClick(() => { save(); run(); });
      if (tooltip) b.setTooltip(tooltip);
      // Leaving the field saves the path and redraws the row, which could move this button away before the click lands.
      b.buttonEl.addEventListener('mousedown', event => event.preventDefault());
    });
    add('Check', () => { void store.checkProvider(p.id); });
    add('Send test question', () => { void store.testProvider(p.id); }, 'Send test question. Asks one short real question and uses your plan.');
    this.rows.set(p.id, { setting, file });
  }

  private addFolder(name: string, desc: string, value: string, change: (value: string) => Partial<Settings>) {
    let saved = value;
    const setting = new Setting(this.containerEl).setName(name).setDesc(desc);
    const error = setting.descEl.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
    setting.addText(text => {
      text.setPlaceholder(name === 'Task folder' ? 'Off' : 'Vault folder').setValue(value);
      named(text.inputEl, name);
      // Saved when done, so a half-typed folder is never used.
      text.inputEl.addEventListener('change', () => {
        const hidden = name === 'Answers folder' && text.getValue().split(/[\\/]/).some(part => part.trim().startsWith('.'));
        error.setText(hidden ? "Obsidian can't see files in a folder that starts with a dot, so this was not saved." : '');
        if (hidden || text.getValue().trim() === saved) return;
        saved = text.getValue().trim();
        void this.store.setSettings(change(saved));
      });
    });
  }

  private draw() {
    for (const p of this.store.get().providers) {
      const row = this.rows.get(p.id);
      if (!row) continue;
      const { setting } = row, { settingEl, descEl } = setting;
      settingEl.dataset.state = p.state;
      setting.controlEl.findAll('button').forEach(el => { (el as HTMLButtonElement).disabled = p.state === 'testing'; });
      fill(descEl, [p.state, p.message, p.readOnly], () => {
        descEl.createDiv({ cls: 'crosscheck-provider-state', text: p.message });
        if (p.state === 'signed-out') descEl.createEl('code', { cls: 'crosscheck-command', text: p.signInCommand });
        if (p.state === 'missing') descEl.createEl('a', { text: `Get ${p.name}`, href: p.installUrl, attr: { target: '_blank', rel: 'noopener noreferrer' } });
        if (!p.readOnly) descEl.createDiv({ text: LIMITS });
      });
    }
  }
}
