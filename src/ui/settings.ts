import * as obsidian from 'obsidian';
import { PluginSettingTab, Setting, type App, type BaseComponent, type ButtonComponent, type Plugin } from 'obsidian';
import type { Agents } from '../app/agents-contract';
import type { Notes } from '../app/notes-contract';
import type { OwnSetup, ProviderView, Settings, Store } from '../app/store';
import { TEST_PROMPT } from '../app/store';
import { starters } from '../providers/own';
import { live, owner, RUN_STATES, statusOf } from './agents/progress';
import { looksLikeKey } from '../providers/types';
import { tucked } from './providers';
import { providerApproval, testDetails, unsafeTest } from './picker';
import { SYNC, Watch, fill, named, tell } from './dom';
import { NotesSettings } from './notes-settings';

/** Obsidian's own field for choosing a key. It hands over only the key's name, so Crosscheck never has a field with a key in it. Since Obsidian 1.11.4. */
type KeyField = new (app: App, el: HTMLElement) => BaseComponent & { setValue(name: string): unknown; onChange(done: (name: string) => void): unknown };
const { SecretComponent } = obsidian as unknown as { SecretComponent?: KeyField };

/** What is typed in the form for an added AI. `args` has one argument per line. */
interface Draft { id?: string; start: number; kind: OwnSetup['kind']; name: string; url: string; /** The name of a key, never a key. */ secret: string; env: string; file: string; args: string; model: string }
type Words = 'name' | 'url' | 'env' | 'file' | 'args' | 'model';
const CHOOSE = -1;
const NO_KEYS = 'This looks like a key. It was not saved. Use the key picker or enter only an environment variable name.';

/** Never cache a pasted key in a draft or echo it in a validation message. */
function protect(field: HTMLInputElement | HTMLTextAreaElement) {
  field.addEventListener('input', () => {
    const unsafe = looksLikeKey(field.value) || /--(?:api-key|password|token|secret)(?:=|\s+)\S/i.test(field.value);
    if (unsafe) {
      field.value = '';
      tell(undefined, NO_KEYS);
    }
    field.setCustomValidity(unsafe ? NO_KEYS : '');
  });
}

/** One row per AI, then the agents, what may be used from notes, and the folders. Everything it shows comes from the store. */
export class CrosscheckSettings extends PluginSettingTab {
  private rows = new Map<string, Setting>();
  private removing = new Set<string>();
  private found!: HTMLElement;
  private absent!: ReturnType<typeof tucked>;
  private preview?: HTMLElement;
  private presets = new Map<number, Draft>();
  private formEl!: HTMLElement;
  /** Kept when the settings close, so a form that is not finished is still there next time. */
  private draft?: Draft;
  private builtin?: string;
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
    const review = new Setting(el).setName('Let me review the text before each send').setDesc('On: a chat question is sent only after its exact text has been on this screen, and a teammate run only after you have read its text. Handoffs between teammates always show their text first. Drafting a teammate and the Test button follow their own rules. Off: one press sends your question with the notes and memories you allowed, once they are named above the message box. If those names do not all fit on screen, the text is shown first. Perplexity still shows the text first when notes or memories would go. A likely password or characters that do not show also stop the press once: for a chat question in both settings, for a teammate run when this is off.').addToggle(toggle => {
      toggle.setValue(!!store.get().settings.review).onChange(on => { void store.setSettings({ review: on }); });
      named(toggle.toggleEl, 'Let me review the text before each send');
    });
    review.settingEl.dataset.cc = 'review-setting';
    new Setting(el).setName('AI tools').setDesc('Use an app you already have or add a service. Test shows the question before you send it.').setHeading();
    this.formEl = el.createDiv({ cls: 'crosscheck-own-form' });
    this.formEl.addEventListener('input', () => this.clearApproval());
    this.formEl.addEventListener('change', () => this.clearApproval());
    this.found = el.createDiv();
    this.absent = tucked(el);
    this.drawForm();
    this.addAgents();
    if (this.notes) this.notesPart = new NotesSettings(this.app, el, this.notes, store, this.notesDraft);
    // SHARED MEMORY: the section from ui/memory/settings-part.ts, right after the notes section.
    { const memoryEl = el.createDiv(); void import('./memory/settings-part').then(m => m.drawMemorySettings(this.app, memoryEl)); }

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
    this.clearApproval();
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
  private action(setting: Setting, text: string, run: (b: ButtonComponent) => void, tooltip = '', action?: string) {
    setting.addButton(b => {
      if (action) b.buttonEl.dataset.cc = action;
      b.setButtonText(text).onClick(() => run(b));
      if (tooltip) b.setTooltip(tooltip);
      b.buttonEl.addEventListener('mousedown', event => event.preventDefault());
    });
  }

  private clearApproval() {
    this.preview?.remove();
    this.preview = undefined;
  }

  private reviewTest(id: string, trigger: HTMLButtonElement, file?: string) {
    if (!trigger.isConnected || !this.stopListening) return;
    this.clearApproval();
    if (this.draft?.id === id) {
      tell(trigger, 'Save or cancel your edits before testing this AI.');
      return;
    }
    const p = this.store.get().providers.find(view => view.id === id);
    if (!p || (file !== undefined && p.file !== file)) {
      tell(trigger, 'The settings were not saved. Check the path before testing.');
      return;
    }
    if (p.modelUse === 'needed' && !p.model.trim()) {
      tell(trigger, 'Choose Edit and enter a model before testing.');
      return;
    }
    if (unsafeTest(p)) { tell(trigger, NO_KEYS); return; }
    this.confirm(p, trigger, 'test', () => { void this.store.testProvider(id); });
  }

  /** Only one pending action in settings. Neither the trigger nor a held key
   * can confirm it. Re-read the actual target even before a queued redraw. */
  private confirm(p: ProviderView, trigger: HTMLButtonElement, action: 'test' | 'remove', run: () => void) {
    const row = this.rows.get(p.id)?.settingEl;
    if (!this.stopListening || !trigger.isConnected || !row?.contains(trigger)) return;
    this.clearApproval();
    const approve = providerApproval(this.store, p, run);
    if (!approve) { tell(trigger, 'Check the current settings and try again.'); return; }
    const removing = action === 'remove';
    const title = `${removing ? 'Remove' : 'Test'} ${looksLikeKey(p.name) ? 'this AI' : p.name}`;
    const panel = this.preview = row.createDiv({ cls: removing ? 'crosscheck-remove' : 'crosscheck-test', attr: { role: 'group', 'aria-label': title, tabindex: '-1' } });
    panel.createEl('strong', { text: title });
    if (removing) panel.createDiv({ text: 'This removes the AI from this computer. Chats keep its answers.' });
    else {
      panel.createEl('pre', { text: TEST_PROMPT });
      for (const text of testDetails(p)) panel.createDiv({ text });
    }
    const actions = new Setting(panel);
    actions.addButton(b => b.setButtonText('Cancel').onClick(() => {
      if (this.preview === panel) { this.clearApproval(); trigger.focus(); }
    }));
    actions.addButton(b => {
      b.setButtonText(removing ? 'Remove it?' : 'Send test question').setDisabled(true);
      if (removing) b.setWarning();
      panel.win.setTimeout(() => { if (this.preview === panel) b.setDisabled(false); }, 700);
      b.buttonEl.addEventListener('keydown', event => {
        if (event.repeat) { event.preventDefault(); event.stopImmediatePropagation(); }
      }, true);
      b.onClick(event => {
        if (event.detail > 1 || b.buttonEl.disabled || this.preview !== panel || !panel.isConnected) return;
        this.clearApproval();
        if (!this.stopListening || this.rows.get(p.id)?.settingEl !== row || !row.contains(trigger) || !approve()) {
          tell(trigger, 'The AI or its settings changed. Review it again.');
        }
        if (!this.formEl.contains(row.doc.activeElement)) trigger.focus();
      });
    });
    panel.focus();
    panel.scrollIntoView({ block: 'nearest' });
  }

  private addRow(p: ProviderView, parent: HTMLElement) {
    const { store } = this;
    const setting = new Setting(parent).setName(p.name);
    setting.settingEl.addClass('crosscheck-provider');
    setting.settingEl.dataset.provider = p.id;
    this.rows.set(p.id, setting);
    let save = (): string | undefined | false => undefined;
    if (!p.own) setting.addText(text => {
      const file = text.inputEl;
      const advanced = setting.controlEl.createEl('details', { cls: 'crosscheck-advanced' });
      advanced.createEl('summary', { text: 'Advanced' });
      advanced.append(file);
      protect(file);
      file.addEventListener('input', () => this.clearApproval());
      text.setPlaceholder('Path to the tool, found automatically').setValue(p.file);
      named(file, `Path to ${p.name}`);
      save = () => {
        if (!file.validity.valid || looksLikeKey(file.value)) { tell(undefined, NO_KEYS); return false; }
        const now = store.get().providers.find(view => view.id === p.id)?.file;
        if (file.value.trim() !== now) store.setProvider(p.id, { file: file.value.trim() });
        return file.value.trim();
      };
      file.addEventListener('change', save);
    });
    this.action(setting, p.own?.kind === 'online' ? 'Check models with key' : 'Check', () => {
      this.clearApproval();
      if (save() === false) return;
      void store.checkProvider(p.id);
    });
    this.action(setting, 'Test', b => {
      const file = save();
      if (file === false) return;
      // The store batches path changes. Preview only the path actually saved.
      queueMicrotask(() => this.reviewTest(p.id, b.buttonEl, file));
    }, '', 'test-ai');
    if (p.own) this.addOwnButtons(setting, p);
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

  private addOwnButtons(setting: Setting, p: ProviderView) {
    this.action(setting, 'Edit', () => {
      if (this.removing.has(p.id)) return;
      this.clearApproval();
      if (this.draft && this.draft.id !== p.id) {
        tell(undefined, 'Save or cancel the open setup before editing another AI.');
        this.formEl.scrollIntoView({ block: 'nearest' });
        return;
      }
      const current = this.store.get().providers.find(view => view.id === p.id);
      if (!current?.own) return;
      this.draft ??= { ...typed(current.own), id: p.id, model: current.model };
      this.drawForm(true);
    });
    this.action(setting, 'Remove', b => {
      if (this.removing.has(p.id)) return;
      if (this.draft?.id === p.id) { tell(b.buttonEl, 'Save or cancel your edits before removing this AI.'); return; }
      const current = this.store.get().providers.find(view => view.id === p.id);
      if (!current?.own) return;
      this.confirm(current, b.buttonEl, 'remove', async () => {
        if (this.removing.has(p.id) || this.draft?.id === p.id) return;
        this.removing.add(p.id);
        this.draw();
        try {
          const removed = await this.store.removeOwn(p.id);
          if (!removed.ok) tell(b.buttonEl, removed.message);
        } catch { tell(b.buttonEl, 'Could not verify removal. Check your saved AIs.'); }
        finally {
          // Only update the rows. A different form may now have unsaved edits and focus.
          this.removing.delete(p.id);
          if (this.stopListening) this.draw();
        }
      });
    });
  }

  /** The button that opens it, or the form itself. */
  private drawForm(focus = false) {
    const { formEl: el, draft } = this;
    el.empty();
    if (!draft) {
      this.presets.clear();
      this.builtin = undefined;
      new Setting(el).setName('Connect an app or service').setDesc('Choose a built-in tool, a local model or an online service.').addButton(b => b.setButtonText('Add an AI').onClick(() => {
        this.clearApproval();
        this.draft = { ...typed(starters[0]!.setup), start: CHOOSE };
        this.drawForm(true);
      }));
      return;
    }
    new Setting(el).setName(draft.id ? `Change ${draft.name}` : 'Add an AI').setHeading();
    const builtins = this.store.get().providers.filter(p => !p.own);
    if (!draft.id) new Setting(el).setName('Choose an AI').addDropdown(d => {
      d.addOption(String(CHOOSE), 'Choose an AI');
      for (const p of builtins) d.addOption('app:' + p.id, p.name + ' (built in)');
      starters.forEach(({ label }, i) => d.addOption(String(i), label));
      d.setValue(this.builtin ? 'app:' + this.builtin : String(draft.start)).onChange(i => {
        this.presets.set(draft.start, draft);
        this.builtin = i.startsWith('app:') ? i.slice(4) : undefined;
        if (!this.builtin) this.draft = this.presets.get(Number(i)) ?? { ...typed(starters[Number(i)]!.setup), start: Number(i) };
        this.drawForm(true);
      });
      named(d.selectEl, 'Choose an AI');
    });
    const close = () => {
      this.draft = undefined;
      this.drawForm();
      el.find('button')?.focus();
    };
    const builtin = builtins.find(p => p.id === this.builtin);
    if (!builtin && draft.start === CHOOSE) {
      const apps = builtins.filter(p => p.id === 'muse' || p.id === 'antigravity').map(p => p.name);
      new Setting(el).setDesc(apps.length
        ? `Already use ${apps.join(' or ')}? Choose the built-in app. The online Meta and Google Gemini services use separate API keys.`
        : 'Choose a built-in app to use its existing sign-in, or choose a local or online service.')
        .addButton(b => b.setButtonText('Cancel').onClick(close));
      if (focus) el.find('select')?.focus();
      return;
    }
    if (builtin) {
      const show = () => {
        const row = this.rows.get(builtin.id)!.settingEl;
        if (this.absent.el.contains(row)) this.absent.el.open = true;
        row.scrollIntoView({ block: 'center' });
        return row;
      };
      new Setting(el).setName(builtin.name).setDesc('Already built in. Open its settings to find the app, sign in or review a test. No API key is needed here.')
        .addButton(b => b.setButtonText('Show settings').onClick(() => show().find('button')?.focus()))
        .addButton(b => b.setButtonText('Review test').setCta().onClick(() => show().find('[data-cc="test-ai"]')?.click()))
        .addButton(b => b.setButtonText('Done').onClick(close));
      if (focus) el.find('select')?.focus();
      return;
    }
    const main = el.createDiv(), advanced = el.createEl('details', { cls: 'crosscheck-advanced' });
    advanced.createEl('summary', { text: 'Advanced' });
    advanced.open = !!draft.id || !starters[draft.start]!.setup.name;
    const field = (key: Words, name: string, desc: string, placeholder = '') => {
      const target = ['file', 'args', 'url'].includes(key) ? advanced : main;
      const setting = new Setting(target).setName(name).setDesc(desc);
      const add = (field: HTMLInputElement | HTMLTextAreaElement) => {
        field.value = draft[key];
        field.placeholder = placeholder;
        field.spellcheck = false;
        field.dataset.own = key;
        protect(field);
        named(field, name);
        field.addEventListener('input', () => { if (field.validity.valid) draft[key] = field.value; });
      };
      if (key === 'args') setting.addTextArea(text => { text.inputEl.rows = 5; add(text.inputEl); });
      else setting.addText(text => add(text.inputEl));
    };
    field('name', 'Name', 'It is shown with "(added)" after it.');
    if (draft.kind === 'server') {
      field('url', 'Address', 'A server on this computer that uses the OpenAI chat format.', 'http://localhost:11434/v1');
      field('model', 'Model', 'Enter the model your server runs to test it. You can also choose it under each question.');
    } else if (draft.kind === 'online') {
      field('url', 'Address', 'A service that uses the OpenAI chat format. It starts with https://. The text of a question goes there each time you press Send.', 'https://api.openai.com/v1');
      const safe = this.store.keysAreSafe && !!SecretComponent;
      const key = new Setting(main).setName('API key').setDesc(safe
        ? "Obsidian keeps it, encrypted, apart from your notes. Crosscheck saves only its name, and reads it when you press a button. Other plugins can read keys kept there too."
        : 'Obsidian cannot keep a key safely on this computer, so it cannot be entered here. Use an environment variable.');
      key.settingEl.dataset.own = 'key';
      if (safe) {
        const choose = new SecretComponent!(this.app, key.controlEl);
        choose.setValue(draft.secret);
        choose.onChange(name => {
          if (looksLikeKey(name)) { draft.secret = ''; choose.setValue(''); tell(undefined, NO_KEYS); }
          else draft.secret = name;
        });
      }
      field('env', 'Environment variable', `${safe ? 'Instead of a key above, the' : 'The'} name of a variable that holds the key. Type its name here, never the key. Crosscheck looks for it in Obsidian's environment, then in your login shell.`, 'OPENAI_API_KEY');
      field('model', 'Model', 'Enter a model to test it, or save first and check which models are available.');
      el.createDiv({ cls: 'setting-item-description', text: 'The owner of the key pays: each question, test question and challenge may cost money.' });
    } else {
      field('file', 'Program', 'Its full path, or its name if a terminal finds it. The question reaches it on standard input. Never use a shell here, or a language such as Python without a script: it would run the text of the chat as commands.', '/usr/local/bin/tool');
      field('args', 'Arguments', 'One per line, without quotes. An option and its value are two lines. {model} stands for the model. Do not put a key or password here: it would be stored as plain text.');
      field('model', 'Model', 'Optional. It needs {model} in the arguments.');
      el.createDiv({ cls: 'setting-item-description', text: 'Crosscheck cannot limit an added program. It can read, change and send whatever you can.' });
    }
    if (draft.kind !== 'program') {
      const destination = main.createDiv({ cls: 'setting-item-description' });
      const update = () => {
        let host = '';
        try { host = new URL(draft.url).host; } catch { /* The store validates on Save. */ }
        destination.setText(host ? `Destination: ${host}. Change it under Advanced.` : 'Set the address under Advanced.');
      };
      advanced.addEventListener('input', update);
      update();
    }
    el.createDiv({ cls: 'setting-item-description', text: 'Save adds the settings without sending a question. Choose Test on the AI to review it first.' });
    const end = new Setting(el), error = end.descEl.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
    end.addButton(b => b.setButtonText('Save').setCta().onClick(async () => {
      if (el.findAll('input[data-own], textarea[data-own]').some(field => !(field as HTMLInputElement).validity.valid)) {
        error.setText(NO_KEYS);
        return;
      }
      b.setDisabled(true);
      const { kind, name, url, file, env, secret } = draft;
      const setup: OwnSetup = kind === 'server' ? { kind, name, url } : kind === 'online' ? { kind, name, url, key: env.trim() ? { env } : { secret } } : { kind, name, file, args: draft.args.split('\n').map(arg => arg.trim()).filter(Boolean) };
      const before = JSON.stringify(draft);
      const user = new Watch(this.app, el.doc), saved = await this.store.saveOwn(setup, draft.model, draft.id)
        .catch(() => ({ ok: false as const, message: 'Could not save these settings. Check your changes and try again.' })).finally(() => user.stop());
      // A field that loses the focus is saved, even if it is only half typed. The form itself goes away.
      const stay = user.movedOn() && !el.contains(el.doc.activeElement);
      if (saved.ok && this.draft === draft) {
        if (before === JSON.stringify(draft)) this.draft = undefined;
        else draft.id = saved.value;
      }
      if (!el.isConnected || !b.buttonEl.isConnected) return;
      if (saved.ok && !this.draft) { this.drawForm(); if (!stay) el.find('button')?.focus(); return; }
      b.setDisabled(false);
      if (saved.ok) { error.setText('You edited this setup during the save. Save again to keep the latest changes.'); return; }
      if (!draft.id && !starters[draft.start]!.setup.name) advanced.open = true;
      error.setText(saved.message);
    }));
    end.addButton(b => b.setButtonText('Cancel').onClick(close));
    if (!focus) return;
    el.find(draft.id ? 'input' : 'select')?.focus();
    el.scrollIntoView({ block: 'nearest' });
  }

  private addAgents() {
    const { agents, containerEl: el } = this;
    if (!agents) return;
    new Setting(el).setName('Teammates (pilot)').setHeading();
    const setting = new Setting(el).setName('Let teammates change notes in this vault').setDesc('Off unless you turn it on, for this vault on this computer. A teammate gets only the notes you choose. Simple changes are made without asking and can be undone. Moves, deletions and removed lines wait for you. Use a separate vault that is not synced, and keep a copy of it.');
    const error = setting.descEl.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' }, text: agents.get().problem });
    const list = el.createDiv({ attr: { 'data-agents': 'list' } });
    setting.addToggle(toggle => {
      const show = () => { const { on, problem } = agents.get(); error.setText(problem); if (toggle.getValue() !== on) toggle.setValue(on); this.drawAgents(list); };
      toggle.setValue(agents.get().on).onChange(on => { if (on !== agents.get().on) agents.turnOn(on); show(); });
      this.stopAgents = agents.subscribe(show);
      named(toggle.toggleEl, 'Let teammates change notes in this vault');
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
      new Setting(el).setName('Your teammates').setDesc(rows.length ? 'Open a teammate to give it a task or review what waits for you.' : 'No teammates yet. Open the teammates tab to make one.')
        .addButton(b => b.setButtonText('Open all teammates').onClick(() => openAgents()));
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

  /** Follow the store's ready-first order without rebuilding fields on each
   * status change. A missing app stays tucked during a recheck. */
  private tuck(providers: ProviderView[]) {
    const { found, absent } = this;
    for (const [id, row] of this.rows) {
      const now = providers.find(p => p.id === id);
      if (now && (!now.own || row.nameEl.getText() === now.name)) continue;
      row.settingEl.parentElement!.remove();
      this.rows.delete(id);
    }
    const away: ProviderView[] = [];
    let next = found.firstElementChild;
    for (const p of providers) {
      if (!this.rows.has(p.id)) this.addRow(p, found.createDiv());
      const place = this.rows.get(p.id)!.settingEl.parentElement!;
      const gone = !p.own && (p.state === 'missing' || (p.state === 'checking' && place.parentElement === absent.el));
      if (gone && place === next) next = place.nextElementSibling;
      if (gone) away.push(p);
      if (gone ? place.parentElement !== absent.el : place !== next) {
        const active = place.doc.activeElement;
        const focused = place.contains(active);
        if (gone) absent.el.append(place);
        else found.insertBefore(place, next);
        if (gone && focused) absent.el.open = true;
        if (focused) (active as HTMLElement).focus();
      }
      if (!gone) next = place.nextElementSibling;
    }
    absent.set(away, providers.length - away.length);
  }

  private draw() {
    const { providers } = this.store.get();
    this.tuck(providers);
    for (const p of providers) {
      const setting = this.rows.get(p.id);
      if (!setting) continue;
      const { settingEl, descEl } = setting;
      settingEl.dataset.state = p.state;
      setting.controlEl.findAll('button').forEach(el => { (el as HTMLButtonElement).disabled = p.state === 'testing' || this.removing.has(p.id); });
      fill(descEl, [p.state, p.message, p.where, p.limits, p.own], () => {
        descEl.createDiv({ cls: 'crosscheck-provider-state', text: p.message });
        if (p.state === 'signed-out') descEl.createEl('code', { cls: 'crosscheck-command', text: p.signInCommand });
        if (p.state === 'missing' && p.installUrl) descEl.createEl('a', { text: `Get ${p.name}`, href: p.installUrl, attr: { target: '_blank', rel: 'noopener noreferrer' } });
        if (p.own?.kind === 'program') descEl.createDiv({ text: 'See the program and arguments under Edit → Advanced.' });
        descEl.createDiv({ text: looksLikeKey(p.where) ? NO_KEYS : `${p.where}.${p.limits && ` ${p.limits}`}` });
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
