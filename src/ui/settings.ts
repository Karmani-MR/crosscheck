import * as obsidian from 'obsidian';
import { PluginSettingTab, Setting, type App, type BaseComponent, type ButtonComponent, type Plugin } from 'obsidian';
import type { Agents } from '../app/agents-contract';
import type { Notes } from '../app/notes-contract';
import type { OwnSetup, ProviderView, Settings, Store } from '../app/store';
import { starters } from '../providers/own';
import { live, owner, RUN_STATES, statusOf } from './agents/progress';
import { SYNC, Watch, fill, named, tell } from './dom';
import { NotesSettings } from './notes-settings';

/** Obsidian's own field for choosing a key. It hands over only the key's name, so Crosscheck never has a field with a key in it. Since Obsidian 1.11.4. */
type KeyField = new (app: App, el: HTMLElement) => BaseComponent & { setValue(name: string): unknown; onChange(done: (name: string) => void): unknown };
const { SecretComponent } = obsidian as unknown as { SecretComponent?: KeyField };

/** What is typed in the form for an added AI. `args` has one argument per line. */
interface Draft { id?: string; start: number; kind: OwnSetup['kind']; name: string; url: string; /** The name of a key, never a key. */ secret: string; env: string; file: string; args: string; model: string }
type Words = 'name' | 'url' | 'env' | 'file' | 'args' | 'model';

/** One row per AI, then the agents, what may be used from notes, and the folders. Everything it shows comes from the store. */
export class CrosscheckSettings extends PluginSettingTab {
  private rows = new Map<string, Setting>();
  private added!: HTMLElement;
  private formEl!: HTMLElement;
  /** Kept when the settings close, so a form that is not finished is still there next time. */
  private draft?: Draft;
  private notesPart?: NotesSettings;
  /** Kept in the same way: an exclusion that is half typed is not in use, and not lost. */
  private notesDraft = { exclude: '' };
  private stopListening?: () => void;
  private stopAgents?: () => void;
  constructor(app: App, plugin: Plugin, private store: Store, private agents?: Agents, private notes?: Notes, private openAgents?: (id?: string) => void) { super(app, plugin); }

  display() {
    this.hide();
    const { containerEl: el, store } = this;
    el.empty();
    el.addClass('crosscheck-settings');
    this.rows.clear();
    new Setting(el).setName('AI tools').setDesc('Crosscheck uses the tools and accounts you already have, and never sees their passwords or keys. A key is used only for an online service you add yourself.').setHeading();
    for (const p of store.get().providers) if (!p.own) this.addRow(p);
    this.added = el.createDiv();
    this.formEl = el.createDiv({ cls: 'crosscheck-own-form' });
    this.drawForm();
    this.addAgents();
    if (this.notes) this.notesPart = new NotesSettings(this.app, el, this.notes, store, this.notesDraft);
    // SHARED MEMORY: its one call (ui/memory/settings-part.ts) goes here, right after the notes section.

    new Setting(el).setName('Folders').setHeading();
    const { folder, answers, taskFolder } = store.get().settings;
    this.addFolder('Chat folder', 'New chats are saved here.', folder, value => ({ folder: value }));
    this.addFolder('Answers folder', `New questions and answers are saved here, one file each. Sync it and back it up with your notes. ${SYNC}`, answers, value => ({ answers: value }));
    this.addFolder('Task folder', 'Optional. Notes here with "to: codex" (or another AI) and "status: pending" in their properties appear under Needs you. Answers stay in the chat and are not written back to the task note.', taskFolder, value => ({ taskFolder: value }));
    this.stopListening = store.subscribe(() => this.draw());
    this.draw();
  }

  /** Closing the window does not count as leaving a field, so what was typed is saved here too. */
  hide() {
    this.stopListening?.();
    this.stopListening = undefined;
    this.stopAgents?.();
    this.stopAgents = undefined;
    this.notesPart?.close();
    this.notesPart = undefined;
    this.containerEl.findAll('input[type="text"]').forEach(el => el.dispatchEvent(new Event('change')));
    super.hide();
  }

  /** A button that keeps the focus where it is: leaving a field saves it and redraws the row, which could move the button away before the click lands. */
  private action(setting: Setting, text: string, run: (b: ButtonComponent) => void, tooltip = '') {
    setting.addButton(b => {
      b.setButtonText(text).onClick(() => run(b));
      if (tooltip) b.setTooltip(tooltip);
      b.buttonEl.addEventListener('mousedown', event => event.preventDefault());
    });
  }

  private addRow(p: ProviderView, parent = this.containerEl) {
    const { store } = this;
    const setting = new Setting(parent).setName(p.name);
    setting.settingEl.addClass('crosscheck-provider');
    setting.settingEl.dataset.provider = p.id;
    this.rows.set(p.id, setting);
    let save = () => {};
    if (!p.own) setting.addText(text => {
      const file = text.inputEl;
      text.setPlaceholder('Path to the tool, found automatically').setValue(p.file);
      named(file, `Path to ${p.name}`);
      save = () => {
        const now = store.get().providers.find(view => view.id === p.id)?.file;
        if (file.value.trim() !== now) store.setProvider(p.id, { file: file.value.trim() });
      };
      file.addEventListener('change', save);
    });
    this.action(setting, 'Check', () => { save(); void store.checkProvider(p.id); });
    this.action(setting, 'Send test question', () => { save(); void store.testProvider(p.id); },
      p.own ? p.own.kind === 'online' ? 'Send test question. Asks one short real question, which may cost money.' : 'Send test question. Asks one short real question.' : 'Send test question. Asks one short real question and uses your plan.');
    if (p.own) this.addOwnButtons(setting, p, p.own);
    if (!p.memory?.on) return;
    const memory = new Setting(parent).setName(`Use ${p.name}'s own memory`).addToggle(toggle => {
      toggle.setValue(p.memory!.used).onChange(used => {
        store.setProvider(p.id, { memory: used });
        memory.setDesc(used ? p.memory!.on! : p.memory!.off);
      });
      named(toggle.toggleEl, `Use ${p.name}'s own memory`);
    }).setDesc(p.memory.used ? p.memory.on : p.memory.off);
    memory.settingEl.dataset.memory = p.id;
  }

  private addOwnButtons(setting: Setting, p: ProviderView, own: OwnSetup) {
    this.action(setting, 'Edit', () => {
      this.draft = { ...typed(own), id: p.id, model: p.model };
      this.drawForm(true);
    });
    let sure = false;
    this.action(setting, 'Remove', b => {
      if (!sure) {
        sure = true;
        b.setButtonText('Remove it? Chats keep its answers').setWarning();
        b.buttonEl.focus();
        b.buttonEl.addEventListener('blur', () => { sure = false; b.setButtonText('Remove').buttonEl.removeClass('mod-warning'); }, { once: true });
        return;
      }
      const removed = this.store.removeOwn(p.id);
      if (!removed.ok) { tell(b.buttonEl, removed.message); return; }
      if (this.draft?.id === p.id) this.draft = undefined;
      this.drawForm();
      this.formEl.find('button')?.focus();
    });
  }

  /** The button that opens it, or the form itself. */
  private drawForm(focus = false) {
    const { formEl: el, draft } = this;
    el.empty();
    if (!draft) {
      new Setting(el).setName('Add an AI').setDesc('A server or a command-line program on this computer, or a service online.').addButton(b => b.setButtonText('Add an AI').onClick(() => {
        this.draft = { ...typed(starters[0]!.setup), model: '' };
        this.drawForm(true);
      }));
      return;
    }
    new Setting(el).setName(draft.id ? `Change ${draft.name}` : 'Add an AI').setHeading();
    if (!draft.id) new Setting(el).setName('Start from').addDropdown(d => {
      starters.forEach(({ label }, i) => d.addOption(String(i), label));
      d.setValue(String(draft.start)).onChange(i => {
        this.draft = { ...typed(starters[Number(i)]!.setup), start: Number(i), model: draft.model };
        this.drawForm(true);
      });
      named(d.selectEl, 'Start from');
    });
    const field = (key: Words, name: string, desc: string, placeholder = '') => {
      const setting = new Setting(el).setName(name).setDesc(desc);
      const add = (field: HTMLInputElement | HTMLTextAreaElement) => {
        field.value = draft[key];
        field.placeholder = placeholder;
        field.spellcheck = false;
        field.dataset.own = key;
        named(field, name);
        field.addEventListener('input', () => { draft[key] = field.value; });
      };
      if (key === 'args') setting.addTextArea(text => { text.inputEl.rows = 5; add(text.inputEl); });
      else setting.addText(text => add(text.inputEl));
    };
    field('name', 'Name', 'It is shown with "(added)" after it.');
    if (draft.kind === 'server') {
      field('url', 'Address', 'A server on this computer that uses the OpenAI chat format.', 'http://localhost:11434/v1');
      field('model', 'Model', 'Optional. You can also choose it under each question.');
    } else if (draft.kind === 'online') {
      field('url', 'Address', 'A service that uses the OpenAI chat format. It starts with https://. The text of a question goes there each time you press Send.', 'https://api.openai.com/v1');
      const safe = this.store.keysAreSafe && !!SecretComponent;
      const key = new Setting(el).setName('API key').setDesc(safe
        ? "Obsidian keeps it, encrypted, apart from your notes. Crosscheck saves only its name, and reads it when you press a button. Other plugins can read keys kept there too."
        : 'Obsidian cannot keep a key safely on this computer, so it cannot be entered here. Use an environment variable.');
      key.settingEl.dataset.own = 'key';
      if (safe) {
        const choose = new SecretComponent!(this.app, key.controlEl);
        choose.setValue(draft.secret);
        choose.onChange(name => { draft.secret = name; });
      }
      field('env', 'Environment variable', `${safe ? 'Instead of a key above, the' : 'The'} name of a variable that holds the key. Type its name here, never the key. Crosscheck looks for it in Obsidian's environment, then in your login shell.`, 'OPENAI_API_KEY');
      field('model', 'Model', 'Optional. You can also choose it under each question.');
      el.createDiv({ cls: 'setting-item-description', text: 'The owner of the key pays: each question, test question and challenge may cost money.' });
    } else {
      field('file', 'Program', 'Its full path, or its name if a terminal finds it. The question reaches it on standard input. Never use a shell here, or a language such as Python without a script: it would run the text of the chat as commands.', '/usr/local/bin/tool');
      field('args', 'Arguments', 'One per line, without quotes. An option and its value are two lines. {model} stands for the model. Do not put a key or password here: it would be stored as plain text.');
      field('model', 'Model', 'Optional. It needs {model} in the arguments.');
      el.createDiv({ cls: 'setting-item-description', text: 'Crosscheck cannot limit an added program. It can read, change and send whatever you can.' });
    }
    const end = new Setting(el), error = end.descEl.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
    end.addButton(b => b.setButtonText('Save').setCta().onClick(async () => {
      b.setDisabled(true);
      const { kind, name, url, file, env, secret } = draft;
      const setup: OwnSetup = kind === 'server' ? { kind, name, url } : kind === 'online' ? { kind, name, url, key: env.trim() ? { env } : { secret } } : { kind, name, file, args: draft.args.split('\n').map(arg => arg.trim()).filter(Boolean) };
      const user = new Watch(this.app, el.doc), saved = await this.store.saveOwn(setup, draft.model, draft.id).finally(() => user.stop());
      // A field that loses the focus is saved, even if it is only half typed. The form itself goes away.
      const stay = user.movedOn() && !el.contains(el.doc.activeElement);
      if (saved.ok && this.draft === draft) this.draft = undefined;
      if (!el.isConnected || !b.buttonEl.isConnected) return;
      if (saved.ok) { this.drawForm(); if (!stay) el.find('button')?.focus(); return; }
      b.setDisabled(false);
      error.setText(saved.message);
    }));
    end.addButton(b => b.setButtonText('Cancel').onClick(() => {
      this.draft = undefined;
      this.drawForm();
      el.find('button')?.focus();
    }));
    if (!focus) return;
    el.find('input')?.focus();
    el.scrollIntoView({ block: 'nearest' });
  }

  private addAgents() {
    const { agents, containerEl: el } = this;
    if (!agents) return;
    new Setting(el).setName('Agents (pilot)').setHeading();
    const setting = new Setting(el).setName('Let agents change notes in this vault').setDesc('Off unless you turn it on, for this vault on this computer. An agent gets only the notes you choose. Simple changes are made without asking and can be undone. Moves, deletions and removed lines wait for you. Use a separate vault that is not synced, and keep a copy of it.');
    const error = setting.descEl.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' }, text: agents.get().problem });
    const list = el.createDiv({ attr: { 'data-agents': 'list' } });
    setting.addToggle(toggle => {
      const show = () => { const { on, problem } = agents.get(); error.setText(problem); if (toggle.getValue() !== on) toggle.setValue(on); this.drawAgents(list); };
      toggle.setValue(agents.get().on).onChange(on => { if (on !== agents.get().on) agents.turnOn(on); show(); });
      this.stopAgents = agents.subscribe(show);
      named(toggle.toggleEl, 'Let agents change notes in this vault');
    });
    setting.settingEl.dataset.agents = 'switch';
    this.drawAgents(list);
  }

  /** Every agent in one place. It only shows them and opens the agents tab: nothing here changes or runs one. */
  private drawAgents(el: HTMLElement) {
    const { agents, openAgents } = this;
    if (!agents || !openAgents) return;
    const { on, agents: all, runs } = agents.get();
    const rows = on ? all.map(agent => {
      const own = runs.filter(run => owner(run) === agent.id), active = own.find(live);
      const held = own.filter(run => !live(run)).reduce((n, run) => n + run.changes.filter(c => c.state === 'held').length, 0);
      const status = [active && RUN_STATES[active.state], held && `Needs you ${held}`].filter(Boolean).join(' · ') || statusOf(agent);
      return { id: agent.id, name: agent.name, text: `${status}. ${agent.problem || agent.job}` };
    }) : [];
    fill(el, [on, rows], () => {
      if (!on) return;
      new Setting(el).setName('Your agents').setDesc(rows.length ? 'Open an agent to give it a task or review what waits for you.' : 'No agents yet. Open the agents tab to make one.')
        .addButton(b => b.setButtonText('Open all agents').onClick(() => openAgents()));
      for (const { id, name, text } of rows) {
        const row = new Setting(el).setName(name).setDesc(text).addButton(b => { b.setButtonText('Open').onClick(() => openAgents(id)); named(b.buttonEl, `Open ${name}`); });
        row.settingEl.dataset.agent = id;
      }
    });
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
        const hidden = text.getValue().split(/[\\/]/).some(part => part.trim().startsWith('.'));
        error.setText(hidden ? "Obsidian can't see files in a folder that starts with a dot, so this was not saved." : '');
        if (hidden || text.getValue().trim() === saved) return;
        saved = text.getValue().trim();
        void this.store.setSettings(change(saved));
      });
    });
  }

  private draw() {
    const { providers } = this.store.get(), added = providers.filter(p => p.own);
    fill(this.added, added.map(p => [p.id, p.own]), () => added.forEach(p => this.addRow(p, this.added)));
    for (const p of providers) {
      const setting = this.rows.get(p.id);
      if (!setting) continue;
      const { settingEl, descEl } = setting;
      settingEl.dataset.state = p.state;
      setting.controlEl.findAll('button').forEach(el => { (el as HTMLButtonElement).disabled = p.state === 'testing'; });
      fill(descEl, [p.state, p.message, p.where, p.limits, p.own], () => {
        descEl.createDiv({ cls: 'crosscheck-provider-state', text: p.message });
        if (p.state === 'signed-out') descEl.createEl('code', { cls: 'crosscheck-command', text: p.signInCommand });
        if (p.state === 'missing' && p.installUrl) descEl.createEl('a', { text: `Get ${p.name}`, href: p.installUrl, attr: { target: '_blank', rel: 'noopener noreferrer' } });
        if (p.own?.kind === 'program') descEl.createEl('code', { cls: 'crosscheck-command', text: [p.own.file, ...p.own.args].join(' ') });
        descEl.createDiv({ text: `${p.where}.${p.limits && ` ${p.limits}`}` });
        if (p.memory && !p.memory.on) descEl.createDiv({ text: p.memory.off });
      });
    }
  }
}

const typed = (setup: OwnSetup): Draft => ({
  start: 0, kind: setup.kind, name: setup.name, model: '',
  url: setup.kind === 'program' ? '' : setup.url,
  secret: setup.kind === 'online' && 'secret' in setup.key ? setup.key.secret : '',
  env: setup.kind === 'online' && 'env' in setup.key ? setup.key.env : '',
  file: setup.kind === 'program' ? setup.file : '',
  args: setup.kind === 'program' ? setup.args.join('\n') : '',
});
