import { FuzzySuggestModal, type App } from 'obsidian';
import type { AgentDraft } from '../../app/agents-contract';
import { button, named } from '../dom';
import { Pane, type Desk, type Place } from './desk';

const EMPTY: AgentDraft = { name: '', job: '', instructions: '', model: '', folders: [], enabled: true };
const ACCESS = [['read', 'Read only'], ['edit', 'Read and edit'], ['create', 'Read, edit and make new notes']] as const;
const LATER = ['Search the web', 'Run commands on this computer', 'Work in the cloud'];

/** Makes an agent or changes one. What was typed goes straight into the draft, so an update never touches it. */
export class AgentForm extends Pane {
  private readonly draft: AgentDraft;
  private name!: HTMLInputElement;
  private folders!: HTMLElement;
  private error!: HTMLElement;

  constructor(desk: Desk, private place: Place) {
    super(desk);
    const { kind, id } = place, key = `${kind}:${id}`, { forms } = desk.drafts;
    const from = desk.agents.get().agents.find(a => a.id === id);
    const fresh = (): AgentDraft => {
      const { name, job, instructions, model, folders, enabled } = from ?? EMPTY;
      return { name: kind === 'copy' ? `${name} copy` : name, job, instructions, model, folders: folders.map(f => ({ ...f })), enabled };
    };
    this.draft = forms.get(key) ?? fresh();
    forms.set(key, this.draft);
  }

  onload() {
    const { el, draft, place: { kind } } = this;
    const form = el.createDiv({ cls: 'crosscheck-agent-form' });
    form.createEl('h2', { text: kind === 'edit' ? `Change ${draft.name}` : 'New agent' });
    this.name = this.text(form, 'Name', 'Editor', 'name');
    this.text(form, 'Job', 'Keep the plans up to date', 'job');
    const what = this.field(form, 'Instructions').createEl('textarea', { attr: { rows: '5', placeholder: 'How it should work, for every task. Keep lines short. Never change a date.' } });
    what.value = draft.instructions;
    what.addEventListener('input', () => { draft.instructions = what.value; this.error.hide(); });

    form.createEl('h3', { cls: 'crosscheck-heading', text: 'Folders' });
    form.createDiv({ cls: 'crosscheck-faint', text: 'It can use only these folders and what is inside them. For each task you still choose the notes it gets.' });
    this.folders = form.createDiv({ cls: 'crosscheck-folders' });
    this.drawFolders();
    button(form, { text: 'Add a folder', icon: 'folder-plus', action: 'add-folder', run: () => this.addFolder() });

    form.createEl('h3', { cls: 'crosscheck-heading', text: 'AI' });
    form.createDiv({ text: 'Codex' });
    form.createDiv({ cls: 'crosscheck-faint', text: 'The only one agents can use in this pilot.' });
    this.text(form, 'Model', 'The default of Codex', 'model');

    form.createEl('h3', { cls: 'crosscheck-heading', text: 'Not available yet' });
    const later = form.createEl('ul', { cls: 'crosscheck-later' });
    for (const text of LATER) later.createEl('li', { text });

    if (kind === 'edit') {
      const box = form.createEl('label', { cls: 'crosscheck-tick' }), on = box.createEl('input', { type: 'checkbox' });
      on.checked = draft.enabled;
      on.addEventListener('change', () => { draft.enabled = on.checked; });
      box.createSpan({ text: 'This agent may be run' });
      form.createDiv({ cls: 'crosscheck-faint', text: 'If you save a change, what still waits in its earlier runs can only be left out.' });
    }
    this.error = form.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
    this.error.hide();
    const actions = form.createDiv({ cls: 'crosscheck-actions' });
    button(actions, { text: 'Save', cls: 'crosscheck-main', action: 'save', run: () => this.save() });
    button(actions, { text: 'Cancel', action: 'cancel', run: () => this.leave(kind === 'new' ? undefined : { kind: 'task', id: this.place.id }) });
  }

  draw() { return this.place.kind === 'new' || this.desk.agents.get().agents.some(a => a.id === this.place.id); }
  focus() { this.name.focus(); }

  private field(form: HTMLElement, label: string) {
    const box = form.createEl('label', { cls: 'crosscheck-field' });
    box.createSpan({ text: label });
    return box;
  }

  private text(form: HTMLElement, label: string, placeholder: string, part: 'name' | 'job' | 'model') {
    const el = this.field(form, label).createEl('input', { type: 'text', attr: { placeholder, 'data-field': part, spellcheck: part === 'model' ? 'false' : 'true' } });
    el.value = this.draft[part];
    el.addEventListener('input', () => { this.draft[part] = el.value; this.error.hide(); });
    return el;
  }

  private addFolder() {
    const { folders } = this.draft;
    const free = this.desk.agents.folders().filter(path => !folders.some(f => f.path === path));
    if (!free.length) { this.wrong('There is no other folder an agent may use.'); return; }
    new FolderPicker(this.desk.app, free, path => {
      folders.push({ path, edit: false, create: false });
      this.drawFolders();
      // The picker gives the focus back to the button when it closes.
      this.el.win.setTimeout(() => this.folders.findAll('select').at(-1)?.focus(), 0);
    }).open();
  }

  private drawFolders() {
    const { folders } = this.draft;
    this.folders.empty();
    this.error?.hide();
    for (const folder of folders) {
      const row = this.folders.createDiv({ cls: 'crosscheck-folder', attr: { 'data-folder': folder.path } });
      row.createSpan({ cls: 'crosscheck-path', text: folder.path });
      const select = row.createEl('select', { cls: 'dropdown' });
      for (const [value, text] of ACCESS) select.createEl('option', { value, text });
      select.value = folder.create ? 'create' : folder.edit ? 'edit' : 'read';
      select.addEventListener('change', () => { folder.create = select.value === 'create'; folder.edit = select.value !== 'read'; this.error.hide(); });
      named(select, `What it may do in ${folder.path}`);
      button(row, { text: '', icon: 'x', cls: 'crosscheck-quiet', label: `Remove ${folder.path}`, run: () => {
        folders.remove(folder);
        this.drawFolders();
        this.el.find('[data-action="add-folder"]')?.focus();
      } });
    }
  }

  private save() {
    const { kind, id } = this.place, done = this.desk.agents.saveAgent(this.draft, kind === 'edit' ? id : undefined);
    if (done.ok) this.leave({ kind: 'task', id: done.value }); else this.wrong(done.message);
  }

  private leave(to?: Place) {
    this.desk.drafts.forms.delete(`${this.place.kind}:${this.place.id}`);
    this.desk.go(to);
  }

  private wrong(message: string) { this.error.setText(message); this.error.show(); this.error.scrollIntoView({ block: 'nearest' }); }
}

class FolderPicker extends FuzzySuggestModal<string> {
  constructor(app: App, private folders: string[], private choose: (path: string) => void) { super(app); this.setPlaceholder('Choose a folder'); }
  getItems() { return this.folders; }
  getItemText(path: string) { return path; }
  onChooseItem(path: string) { this.choose(path); }
}
