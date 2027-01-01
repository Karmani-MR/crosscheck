import { FuzzySuggestModal, type App, type FuzzyMatch } from 'obsidian';
import { WHOLE_VAULT, type AgentDraft, type AgentView } from '../../app/agents-contract';
import { button, named } from '../dom';
import { modelField } from '../model-menu';
import { Describe, type DraftForm } from './describe';
import { Pane, type Desk, type FormDraft, type Place } from './desk';
import { disclosure, icon } from './progress';

const EMPTY: AgentDraft = { name: '', job: '', instructions: '', ask: '', ai: 'codex', model: '', folders: [], enabled: true };
/** Words to start from. Each is only text in the form, to change before Save. */
const STARTERS = [
  { name: 'Editor', job: 'Keep notes clear and up to date', instructions: 'Keep lines short. Change only what the task needs.', ask: 'A date, a price or a name would change.' },
  { name: 'Reviewer', job: 'Check notes for mistakes and gaps', instructions: 'Say what is wrong and where. Change nothing unless the task says to.', ask: 'Any note would change.' },
  { name: 'Planner', job: 'Turn notes into next steps', instructions: 'List each step with who does it and by when. Say what is not known.', ask: 'A step needs a person or a date that no note names.' },
  { name: 'Summarizer', job: 'Write short summaries of notes', instructions: 'Keep a summary under ten lines. Put it in a new note where you may make one.', ask: 'Notes disagree with each other.' },
];
const ACCESS = [['read', 'Read only'], ['edit', 'Read and edit'], ['create', 'Read, edit and make new notes']] as const;

function accessChanges(saved: AgentDraft, draft: AgentDraft) {
  const access = (a: AgentDraft) => new Map(a.folders.map(f => [f.path, ACCESS[f.create ? 2 : f.edit ? 1 : 0][1].toLowerCase()]));
  const before = access(saved), after = access(draft), changes: string[] = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const from = before.get(path) ?? 'no access', to = after.get(path) ?? 'no access';
    if (from !== to) changes.push(`${path === '.' ? WHOLE_VAULT : path}: from ${from} to ${to}.`);
  }
  return changes;
}

/** Makes an agent or changes one. What was typed goes straight into the draft, so an update never touches it. */
export class AgentForm extends Pane {
  private draft!: AgentDraft;
  private version!: number;
  private start!: string;
  private waiting: FormDraft[];
  private older?: FormDraft;
  /** The AI and model this form started from. */
  private base?: { ai?: string; model: string };
  private own?: object;
  private stale!: HTMLElement;
  private finished = false;
  private name!: HTMLInputElement;
  private folders!: HTMLElement;
  private whole!: HTMLInputElement;
  private wholeNote!: HTMLElement;
  private some!: HTMLDetailsElement;
  /** The folders he had listed before he chose the whole vault, in case he takes that back. */
  private listed: AgentDraft['folders'] = [];
  private error!: HTMLElement;
  private summary!: HTMLElement;
  private talk?: Describe;
  /** Holds the drafting help, closed until it is asked for. */
  private help?: HTMLDetailsElement;

  constructor(desk: Desk, private place: Place) {
    super(desk);
    const { kind, id } = place, key = `${kind}:${id}`, { forms } = desk.drafts;
    this.waiting = forms.get(key) ?? [];
    forms.set(key, this.waiting);
    this.loadSaved(this.current());
    const closed = this.waiting.pop();
    this.own = closed?.own;
    if (closed?.version === this.version) [this.draft, this.base] = [closed.fields, closed.base];
    else this.older = closed;
    if (kind === 'new' && desk.help) {
      const inUse = () => !!this.el.doc.activeElement?.closest('.modal-container') || this.el.findAll('.crosscheck-form-top, .crosscheck-agent-form').some(part => part.contains(this.el.doc.activeElement));
      this.talk = this.addChild(new Describe(desk, desk.help, { key, own: this.own, draft: () => this.draft, fill: change => this.fill(change), inUse, over: () => this.finished }));
      const { details } = disclosure(this.el, 'Or describe it and let an AI write the draft');
      details.addClass('crosscheck-help');
      details.setAttribute('data-help', '');
      details.append(this.talk.el);
      this.help = details as HTMLDetailsElement;
      this.help.toggleAttribute('open', this.talk.started);
      // What it sends counts as shown only once it can be seen.
      this.help.addEventListener('toggle', () => this.talk?.changed());
    }
    this.register(() => {
      if (this.older) this.waiting.push(this.older);
      if (this.draw()) this.keepEdits();
    });
  }

  private keepEdits() {
    if (JSON.stringify(this.draft) !== this.start) this.waiting.push({ version: this.version, fields: structuredClone(this.draft), base: this.base, own: this.talk?.own ?? this.own });
  }

  private current() { return this.desk.agents.get().agents.find(a => a.id === this.place.id); }

  private loadSaved(from?: AgentView) {
    const { name, job, instructions, ask = '', ai, model, folders, enabled } = from ?? EMPTY;
    this.version = from?.version ?? 0;
    this.draft = { name: this.place.kind === 'copy' ? `${name} copy` : name, job, instructions, ask, ai, model, folders: folders.map(f => ({ ...f })), enabled };
    this.start = JSON.stringify(this.draft);
    this.base = { ai: this.draft.ai, model: this.draft.model };
  }

  onload() { this.render(); }

  /** Puts in what the conversation wrote, or one folder the user pressed there. */
  private fill(change: Parameters<DraftForm['fill']>[0]) {
    const more = () => this.el.find('.crosscheck-agent-form details[data-more]'), open = more().hasAttribute('open') || !!change.instructions || !!change.ask;
    this.draft = structuredClone({ ...this.draft, ...change });
    this.render();
    more().toggleAttribute('open', open);
  }

  private render() {
    const { el, draft, place: { kind } } = this;
    // The conversation stays where it is, or the user would lose his place in it.
    for (const child of [...el.children]) if (child !== this.help) child.remove();
    // Name and role come first, then the drafting help, then the rest.
    const top = createDiv({ cls: 'crosscheck-form-top' });
    el.prepend(createEl('h1', { text: kind === 'edit' ? `Change ${draft.name}` : 'New teammate' }), top);
    const form = el.createDiv({ cls: 'crosscheck-agent-form' });
    for (const part of [top, form]) for (const event of ['input', 'change']) part.addEventListener(event, () => this.talk?.changed());
    if (this.older) {
      const older = this.older;
      const offer = top.createDiv({ cls: 'crosscheck-notice', text: 'An older draft was left in a closed tab. The saved version was loaded instead.' });
      button(offer, { text: 'Open older draft', action: 'open-older', run: () => {
        this.keepEdits();
        this.older = undefined;
        this.version = older.version;
        this.draft = older.fields;
        this.start = '';
        this.base = older.base;
        this.render();
        this.focus();
      } });
    }
    if (kind === 'new') this.starters(top);
    this.name = this.text(top, 'Name', 'Editor', 'name');
    this.text(top, 'Role', 'Keep the plans up to date', 'job');
    form.createEl('h2', { cls: 'crosscheck-section', text: 'Folders' });
    form.createDiv({ cls: 'crosscheck-faint', text: 'It can use only these folders and what is inside them. For each task you still choose the notes it gets.' });
    const all = form.createEl('label', { cls: 'crosscheck-tick' });
    this.whole = all.createEl('input', { type: 'checkbox', attr: { 'data-field': 'whole-vault' } });
    const said = all.createDiv();
    said.createDiv({ text: WHOLE_VAULT });
    said.createDiv({ cls: 'crosscheck-faint', text: 'Everything Crosscheck may use in this vault, also top-level notes and folders you add later. Your note settings and excluded, protected and hidden folders still apply.' });
    this.whole.addEventListener('change', () => this.chooseWhole(this.whole.checked));
    this.folders = form.createDiv({ cls: 'crosscheck-folders' });
    this.wholeNote = form.createDiv({ cls: 'crosscheck-faint', attr: { 'data-whole-note': '' }, text: 'It may add to notes without asking first, and you can undo that. Moves, deletions and removed lines wait for you. New notes go to the top of the vault or beside a note you choose.' });
    const only = disclosure(form, 'Only some folders');
    this.some = only.details as HTMLDetailsElement;
    this.some.setAttribute('data-some', '');
    this.some.toggleAttribute('open', draft.folders.some(f => !f.whole));
    button(only.details, { text: 'Add a folder', icon: 'folder-plus', cls: 'crosscheck-quiet crosscheck-add', action: 'add-folder', run: () => this.addFolder() });
    this.drawFolders();
    const { details, summary } = disclosure(form, 'More');
    details.setAttribute('data-more', '');
    this.summary = summary.createSpan({ cls: 'crosscheck-faint' });
    const more = details.createDiv();
    const what = this.field(more, 'Instructions').createEl('textarea', { attr: { rows: '3', 'data-field': 'instructions', placeholder: 'How it should work, for every task. Keep lines short. Never change a date.' } });
    what.value = draft.instructions;
    what.addEventListener('input', () => { draft.instructions = what.value; this.describe(); this.error.hide(); });
    const when = this.field(more, 'Ask me first when').createEl('textarea', { attr: { rows: '2', 'data-field': 'ask', placeholder: 'A date or a price would change.' } });
    when.value = draft.ask ?? '';
    when.addEventListener('input', () => { draft.ask = when.value; this.describe(); this.error.hide(); });
    more.createDiv({ cls: 'crosscheck-faint', text: 'The AI is asked to, and may not always do it. Moves, deletions and removed lines wait for you whatever is written here.' });
    this.model(more);
    if (kind !== 'new') {
      const box = more.createEl('label', { cls: 'crosscheck-tick' }), on = box.createEl('input', { type: 'checkbox' });
      on.checked = draft.enabled;
      on.addEventListener('change', () => { draft.enabled = on.checked; this.describe(); this.error.hide(); });
      box.createSpan({ text: 'This teammate may be run' });
      if (kind === 'edit') form.createDiv({ cls: 'crosscheck-faint', text: 'If you save a change, what still waits in its earlier runs can only be left out.' });
    }
    more.createDiv({ cls: 'crosscheck-faint', text: 'Teammates run with Codex or Claude, with their tools off. Web search, commands and cloud are not available yet.' });
    this.describe();
    this.stale = form.createDiv({ cls: 'crosscheck-notice', attr: { 'data-stale': '', role: 'status' },
      text: 'This teammate was changed in another tab. Choose Save to review folder access before replacing the saved version.' });
    this.draw();
    this.error = form.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert', tabindex: '-1' } });
    this.error.hide();
    const actions = form.createDiv({ cls: 'crosscheck-actions' });
    button(actions, { text: 'Save', cls: 'crosscheck-main', action: 'save', run: () => this.save() });
    button(actions, { text: 'Cancel', action: 'cancel', run: () => this.leave(kind === 'new' ? undefined : { kind: 'task', id: this.place.id }) });
  }

  /** Fills in only what is empty or still as another starter left it, so nothing typed is lost. No folder, AI or right is touched. */
  private starters(form: HTMLElement) {
    const row = form.createDiv({ cls: 'crosscheck-roles' });
    named(row, 'Start from a role');
    row.setAttr('role', 'group');
    row.createSpan({ cls: 'crosscheck-faint', text: 'Start from a role:' });
    for (const role of STARTERS) button(row, { text: role.name, cls: 'crosscheck-quiet', action: 'starter', run: () => {
      const change: Partial<AgentDraft> = {};
      for (const part of ['name', 'job', 'instructions', 'ask'] as const) {
        const now = this.draft[part]?.trim() ?? '';
        if (!now || STARTERS.some(it => it[part] === now)) change[part] = role[part];
      }
      this.fill(change);
      this.talk?.changed();
      this.el.findAll('[data-action="starter"]').find(el => el.textContent === role.name)?.focus();
    } });
  }

  draw() {
    const saved = this.current();
    this.stale?.toggle(this.place.kind === 'edit' && !!saved && this.version !== saved.version);
    return !this.finished && (this.place.kind === 'new' || !!saved);
  }
  focus() { (this.help?.open ? this.talk! : this.name).focus(); }

  private describe() {
    const { enabled, instructions, ask, model } = this.draft;
    this.summary.setText([!enabled && 'Turned off', instructions.trim() ? 'Has instructions' : 'No instructions', ask?.trim() && 'Asks first', model || 'default model'].filter(Boolean).join(' · '));
  }

  private field(form: HTMLElement, label: string) {
    const box = form.createEl('label', { cls: 'crosscheck-field' });
    box.createSpan({ text: label });
    return box;
  }

  private text(form: HTMLElement, label: string, placeholder: string, part: 'name' | 'job') {
    const el = this.field(form, label).createEl('input', { type: 'text', attr: { placeholder, 'data-field': part, spellcheck: 'true' } });
    el.value = this.draft[part];
    el.addEventListener('input', () => { this.draft[part] = el.value; this.error.hide(); });
    return el;
  }

  private model(form: HTMLElement) {
    const ais = this.desk.agents.get().ais, ai = this.field(form, 'AI').createEl('select', { cls: 'dropdown', attr: { 'data-field': 'ai' } });
    for (const { id, name } of ais) ai.createEl('option', { value: id, text: name });
    ai.value = this.draft.ai ?? 'codex';
    const box = this.field(form, 'Model');
    const draw = () => {
      box.find('select, input')?.remove();
      const id = this.draft.ai ?? 'codex';
      modelField(box, { 'data-field': 'model' }, () => this.draft.model, value => { this.draft.model = value; this.describe(); this.error.hide(); },
        () => this.desk.models(id), 'The default of ' + (ais.find(it => it.id === id)?.name ?? 'the AI'));
    };
    draw();
    // A model belongs to its AI, so another AI starts with its own default.
    ai.addEventListener('change', () => { this.draft.ai = ai.value; this.draft.model = ''; draw(); this.describe(); this.error.hide(); });
  }

  private addFolder() {
    const { folders } = this.draft;
    const refused = new Map<string, string>();
    const free = this.desk.agents.folders((path, reason) => refused.set(path, reason)).filter(path => !folders.some(f => f.path === path));
    if (!free.length && !refused.size) { this.wrong('There is no other folder a teammate may use.'); return; }
    new FolderPicker(this.desk.app, free, refused, path => {
      const reason = refused.get(path);
      if (reason) { this.wrong('Cannot add ' + path + '. ' + reason); return; }
      // One folder and the whole vault are not both a choice: picking a folder takes the tick away.
      if (this.draft.folders.some(f => f.whole)) this.chooseWhole(false);
      // Not the list from before: an answer may have come while the picker was open.
      if (!this.draft.folders.some(f => f.path === path)) this.draft.folders.push({ path, edit: false, create: false });
      this.drawFolders();
      // The picker gives the focus back to the button when it closes.
      this.el.win.setTimeout(() => {
        const { activeElement, body } = this.el.doc;
        if (activeElement === body || activeElement === this.el.find('[data-action="add-folder"]')) this.folders.findAll('select').at(-1)?.focus();
      }, 0);
    }).open();
  }

  /** The whole vault starts as read only. What else it may do, he chooses. */
  private chooseWhole(on: boolean) {
    if (on) {
      this.listed = this.draft.folders.filter(f => !f.whole);
      this.draft.folders = [{ path: '.', edit: false, create: false, whole: true }];
    } else {
      this.draft.folders = [...this.listed, ...this.draft.folders.filter(f => !f.whole && !this.listed.some(old => old.path === f.path))];
    }
    this.some.toggleAttribute('open', !on);
    this.drawFolders();
  }

  private drawFolders() {
    const { folders } = this.draft;
    this.folders.empty();
    this.error?.hide();
    this.talk?.changed();
    const whole = folders.find(f => f.whole);
    this.whole.checked = !!whole;
    this.wholeNote.toggle(!!whole?.edit);
    for (const folder of folders) {
      const row = this.folders.createDiv({ cls: 'crosscheck-folder', attr: { 'data-folder': folder.path } });
      icon(row, 'folder');
      const shown = folder.whole ? WHOLE_VAULT : folder.path;
      row.createSpan({ cls: 'crosscheck-path', text: shown });
      const select = row.createEl('select', { cls: 'dropdown' });
      for (const [value, text] of ACCESS) select.createEl('option', { value, text: value === 'create' ? 'Edit and add notes' : text });
      select.value = folder.create ? 'create' : folder.edit ? 'edit' : 'read';
      select.addEventListener('change', () => { folder.create = select.value === 'create'; folder.edit = select.value !== 'read'; if (folder.whole) this.wholeNote.toggle(folder.edit); this.error.hide(); });
      named(select, `What it may do in ${shown}`);
      // The tick above takes the whole vault away.
      if (folder.whole) continue;
      button(row, { text: '', icon: 'x', cls: 'crosscheck-quiet', label: `Remove ${folder.path}`, run: () => {
        folders.remove(folder);
        this.drawFolders();
        this.el.find('[data-action="add-folder"]')?.focus();
      } });
    }
  }

  private save(confirmed?: string) {
    const { kind, id } = this.place, saved = this.current();
    if (kind === 'edit' && saved && saved.version !== this.version) {
      // A switch in the thread stays, unless the AI or model was also changed here. Saving must not undo it unseen.
      const { base, draft } = this;
      if (base && draft.ai === base.ai && draft.model === base.model && (saved.ai !== base.ai || saved.model !== base.model)) {
        draft.ai = saved.ai;
        draft.model = saved.model;
        this.base = { ai: saved.ai, model: saved.model };
        const more = () => this.el.find('.crosscheck-agent-form details[data-more]'), open = more().hasAttribute('open');
        this.render();
        more().toggleAttribute('open', open);
      }
      // Another save or a change in this form invalidates the confirmation.
      const shown = JSON.stringify([saved.version, this.draft]);
      if (confirmed !== shown) { this.confirmSave(saved, shown); return; }
    }
    const done = this.desk.agents.saveAgent(this.draft, kind === 'edit' ? id : undefined);
    if (done.ok) this.leave({ kind: 'task', id: done.value }); else this.wrong(done.message);
  }

  private confirmSave(saved: AgentView, shown: string) {
    const changes = accessChanges(saved, this.draft), box = this.error;
    box.removeClass('crosscheck-error');
    box.setText('Nothing was saved. Saving anyway replaces the saved version with this form.');
    box.createDiv({ text: changes.length ? 'Folder access would change:' : 'Folder access would stay the same.' });
    if (changes.length) {
      const list = box.createEl('ul');
      for (const text of changes) list.createEl('li', { text });
    }
    const ai = (a: { ai?: string; model: string }) => `${this.desk.agents.get().ais.find(it => it.id === (a.ai ?? 'codex'))?.name ?? a.ai}, ${a.model || 'default model'}`;
    box.createDiv({ text: ai(saved) === ai(this.draft) ? `It would run on ${ai(saved)}, as saved now.` : `The AI would change: from ${ai(saved)} to ${ai(this.draft)}.` });
    if (saved.enabled !== this.draft.enabled) box.createDiv({ text: this.draft.enabled ? 'This would turn the teammate on.' : 'This would turn the teammate off.' });
    box.createDiv({ text: 'Loading the saved version replaces your edits in this tab.' });
    const actions = box.createDiv({ cls: 'crosscheck-actions' });
    button(actions, { text: 'Load the saved version', action: 'load-saved', run: () => {
      this.loadSaved(this.current());
      this.render();
      this.focus();
    } });
    button(actions, { text: 'Save anyway', action: 'save-anyway', run: () => this.save(shown) });
    box.show();
    box.focus();
    box.scrollIntoView({ block: 'nearest' });
  }

  private leave(to?: Place) {
    this.finished = true;
    this.desk.go(to);
  }

  private wrong(message: string) { this.error.addClass('crosscheck-error'); this.error.setText(message); this.error.show(); this.error.scrollIntoView({ block: 'nearest' }); }
}

class FolderPicker extends FuzzySuggestModal<string> {
  constructor(app: App, private folders: string[], private refused: Map<string, string>, private choose: (path: string) => void) {
    super(app);
    this.setPlaceholder('Choose a folder');
  }
  getItems() { return [...this.folders, ...this.refused.keys()]; }
  renderSuggestion(match: FuzzyMatch<string>, el: HTMLElement) {
    super.renderSuggestion(match, el);
    const reason = this.refused.get(match.item);
    if (reason) el.createDiv({ cls: 'suggestion-note', text: 'Unavailable: ' + reason });
  }
  getItemText(path: string) { return path; }
  onChooseItem(path: string) { this.choose(path); }
}
