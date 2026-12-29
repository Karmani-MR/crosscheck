import { setIcon } from 'obsidian';
import type { AgentView, AgentsView, Plan } from '../../app/agents-contract';
import { button, fill, list, named, plural } from '../dom';
import { ConfirmModal } from '../modals';
import { Pane, type Desk } from './desk';
import { icon, live } from './progress';

const LISTED = 50;

function noteName(row: HTMLElement, path: string) {
  const slash = path.lastIndexOf('/');
  const name = row.createSpan({ cls: 'crosscheck-path' });
  name.createSpan({ text: path.slice(slash + 1).replace(/\.md$/, '') });
  name.createSpan({ cls: 'crosscheck-faint', text: path.slice(0, slash) });
  return name;
}

/** The draft and the exact plan are both local to this tab. */
export class TaskPane extends Pane {
  private agent?: AgentView;
  private head = this.el.createDiv();
  private task!: HTMLTextAreaElement;
  private count!: HTMLElement;
  private search!: HTMLInputElement;
  private picker!: HTMLElement;
  private add!: HTMLButtonElement;
  private notes!: HTMLElement;
  private chosen!: HTMLElement;
  private sent!: HTMLElement;
  private text!: HTMLTextAreaElement;
  private showText!: HTMLButtonElement;
  private start!: HTMLButtonElement;
  private where!: HTMLElement;
  private busy!: HTMLElement;
  private error!: HTMLElement;
  private readonly draft: { task: string; notes: string[] };
  private plan?: Plan;
  private problem = '';
  private timer = 0;

  constructor(desk: Desk, private id: string) {
    super(desk);
    this.draft = this.draftFor(desk.drafts.tasks, id, { task: '', notes: [] }, () => desk.agents.get().agents.some(a => a.id === id));
  }

  onload() {
    const { el, draft } = this;
    const field = el.createEl('label', { cls: 'crosscheck-field' });
    field.createSpan({ text: 'Task' });
    this.task = field.createEl('textarea', { attr: { rows: '3', 'data-field': 'task', placeholder: 'Add an owner to each open point and make a handoff note.' } });
    this.task.value = draft.task;
    this.task.addEventListener('input', () => { draft.task = this.task.value; this.later(); });

    this.count = el.createEl('h2', { cls: 'crosscheck-section', text: 'Notes' }).createSpan({ cls: 'crosscheck-count' });
    this.chosen = el.createDiv({ cls: 'crosscheck-chosen' });
    this.add = button(el, { text: 'Add notes', icon: 'plus', cls: 'crosscheck-quiet crosscheck-add', action: 'add-notes', run: () => this.togglePicker() });
    this.add.setAttr('aria-expanded', 'false');
    this.picker = el.createDiv({ cls: 'crosscheck-picker' });
    this.picker.hide();
    this.search = this.picker.createEl('input', { type: 'text', attr: { placeholder: 'Find a note', spellcheck: 'false' } });
    named(this.search, 'Find a note');
    this.search.addEventListener('input', () => this.drawNotes());
    this.notes = this.picker.createDiv({ cls: 'crosscheck-notes' });
    this.picker.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); this.togglePicker(); }
    });

    const box = el.createDiv({ cls: 'crosscheck-plan' });
    this.sent = box.createDiv({ cls: 'crosscheck-sent' });
    this.showText = button(box, { text: 'Show the exact text', icon: 'chevron-right', cls: 'crosscheck-quiet crosscheck-add', action: 'show-text', run: () => this.toggleText() });
    this.showText.setAttr('aria-expanded', 'false');
    this.text = box.createEl('textarea', { cls: 'crosscheck-exact-text', attr: { readonly: '', spellcheck: 'false' } });
    named(this.text, 'The exact text');
    this.text.hide();
    this.error = box.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
    this.busy = box.createDiv({ cls: 'crosscheck-notice', attr: { role: 'status' } });
    const bar = box.createDiv({ cls: 'crosscheck-run-bar' });
    this.start = button(bar, { text: 'Run', icon: 'play', cls: 'crosscheck-main', action: 'run', run: () => this.run() });
    this.where = bar.createDiv({ cls: 'crosscheck-faint' });

    // A note open in another tab can't be used, even if it hasn't changed.
    const { workspace, vault } = this.desk.app, again = () => this.later();
    this.registerEvent(workspace.on('layout-change', again));
    this.registerEvent(vault.on('create', again));
    this.registerEvent(vault.on('delete', again));
    this.registerEvent(vault.on('rename', again));
    this.register(() => window.clearTimeout(this.timer));
  }

  draw({ agents, where, runs }: AgentsView) {
    const agent = agents.find(a => a.id === this.id);
    if (!agent) return false;
    const changed = JSON.stringify(agent) !== JSON.stringify(this.agent);
    this.agent = agent;
    fill(this.head, agent, () => this.drawHead(agent));
    this.start.lastElementChild!.setText('Run ' + agent.name);
    this.where.setText(where + ' · Codex, ' + (agent.model || 'default model'));
    const active = runs.find(live);
    fill(this.busy, active?.id, () => {
      if (!active) return;
      this.busy.createSpan({ text: 'An agent is working. You can prepare this task, but only one run can start at a time.' });
      button(this.busy, { text: 'Open its run', cls: 'crosscheck-text', action: 'open-live', run: () => this.desk.go({ kind: 'run', id: active.id }) });
    });
    this.busy.toggle(!!active);
    if (changed) this.refresh();
    this.start.disabled = !!active || !this.plan;
    return true;
  }

  shown() { this.refresh(); }
  focus() { this.task.focus(); }

  private drawHead(agent: AgentView) {
    const { head, desk, id } = this;
    const row = head.createDiv({ cls: 'crosscheck-pane-head' });
    row.createEl('h1', { text: agent.name });
    const toggle = button(row, { text: '', icon: 'ellipsis', cls: 'crosscheck-quiet', action: 'agent-tools', run: () => {
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttr('aria-expanded', String(open));
      tools.toggle(open);
      this.desk.hold();
    } });
    named(toggle, 'Agent settings and folder access');
    toggle.setAttr('aria-expanded', 'false');
    if (agent.job) head.createDiv({ cls: 'crosscheck-faint', text: agent.job });
    const tools = head.createDiv({ cls: 'crosscheck-rights' });
    tools.hide();
    for (const f of agent.folders) tools.createDiv({ cls: 'crosscheck-faint', text: f.path + ': ' + (f.create ? 'read, edit and make new notes' : f.edit ? 'read and edit' : 'read only') });
    const actions = tools.createDiv({ cls: 'crosscheck-actions' });
    button(actions, { text: 'Change', action: 'edit', run: () => desk.go({ kind: 'edit', id }) });
    button(actions, { text: 'Duplicate', action: 'copy', run: () => desk.go({ kind: 'copy', id }) });
    button(actions, { text: 'Remove', cls: 'crosscheck-quiet', action: 'remove', run: event => this.remove(agent, event.currentTarget as HTMLElement) });
    if (agent.problem) head.createDiv({ cls: 'crosscheck-error', text: agent.problem });
  }

  private togglePicker() {
    const open = this.add.getAttribute('aria-expanded') !== 'true';
    this.add.setAttr('aria-expanded', String(open));
    this.add.lastElementChild!.setText(open ? 'Close the list' : 'Add notes');
    setIcon(this.add.find('.crosscheck-icon'), open ? 'x' : 'plus');
    this.picker.toggle(open);
    this.desk.hold();
    if (open) { this.drawNotes(); this.search.focus(); }
    else this.add.focus();
  }

  private drawNotes() {
    const { draft, plan } = this;
    this.count.setText(String(draft.notes.length));
    fill(this.chosen, [draft.notes, plan?.files, plan?.skipped], () => {
      for (const path of draft.notes) {
        const row = this.chosen.createDiv({ cls: 'crosscheck-pick', attr: { 'data-chosen': path } });
        const skipped = plan?.skipped.find(s => s.path === path), file = plan?.files.find(f => f.path === path);
        icon(row, skipped ? 'circle-alert' : 'file-text');
        const name = noteName(row, path);
        if (skipped) name.createSpan({ cls: 'crosscheck-skipped', text: 'Not sent: ' + path + '. ' + skipped.message });
        if (file) row.createSpan({ cls: 'crosscheck-faint', text: file.edit ? 'Can edit' : 'Read only' });
        const remove = button(row, { text: '', icon: 'x', cls: 'crosscheck-quiet', action: 'take-out', run: () => {
          draft.notes.remove(path);
          this.refresh();
          this.add.focus();
        } });
        named(remove, 'Take out ' + path);
      }
    });
    if (this.add.getAttribute('aria-expanded') !== 'true') return;
    const all = this.desk.agents.notes(this.id), query = this.search.value.trim().toLowerCase();
    const found = all.filter(path => !draft.notes.includes(path) && path.toLowerCase().includes(query)), shown = found.slice(0, LISTED);
    fill(this.notes, [shown, found.length, all.length, query], () => {
      for (const path of shown) {
        const add = button(this.notes, { text: '', icon: 'plus', cls: 'crosscheck-quiet', run: () => {
          if (!draft.notes.includes(path)) draft.notes.push(path);
          this.search.value = '';
          this.refresh();
          this.search.focus();
          this.desk.say('Added ' + path);
        } });
        add.dataset.note = path;
        noteName(add, path);
      }
      if (!shown.length) this.notes.createDiv({ cls: 'crosscheck-faint', text: !all.length ? 'There are no notes in the folders of this agent.' : query ? 'No other note has this in its name.' : 'All available notes are selected.' });
      if (found.length > shown.length) this.notes.createDiv({ cls: 'crosscheck-faint', text: plural(found.length - shown.length, 'more note') + '. Type a name to find them.' });
    });
  }

  private later() {
    window.clearTimeout(this.timer);
    this.plan = undefined;
    this.start.disabled = true;
    this.error.setText('');
    this.timer = window.setTimeout(() => this.refresh(), 250);
  }

  private refresh() {
    const { notes, chosen } = this, top = notes.scrollTop, held = notes.doc.activeElement as HTMLElement | null;
    const add = held?.dataset.note, remove = held?.closest<HTMLElement>('[data-chosen]')?.dataset.chosen;
    this.prepare();
    this.drawNotes();
    notes.scrollTop = top;
    // Restore only a button that this refresh removed, never another tab's focus.
    if (!held || held.isConnected || notes.doc.activeElement !== notes.doc.body) return;
    if (add) (notes.findAll('button').find(b => b.dataset.note === add) ?? this.search).focus({ preventScroll: true });
    if (remove) (chosen.findAll('[data-chosen]').find(r => r.dataset.chosen === remove)?.find('button') ?? this.add).focus({ preventScroll: true });
  }

  private prepare() {
    window.clearTimeout(this.timer);
    this.timer = 0;
    const { task, notes } = this.draft, made = this.desk.agents.prepare({ agent: this.id, task, notes });
    this.plan = made.ok ? made.value : undefined;
    this.problem = made.ok ? '' : made.message;
    const { plan, problem } = this, { adds, runs } = this.desk.agents.get();
    this.start.disabled = !plan || runs.some(live);
    fill(this.sent, [plan && [plan.files, plan.folders, plan.skipped], problem, adds, !task.trim()], () => {
      if (!plan) {
        const why = this.sent.createDiv({ text: task.trim() ? problem : 'Write a task. Choose the notes it needs, if any.' });
        why.createDiv({ cls: 'crosscheck-faint', text: adds });
        return;
      }
      const line = (label: string, value: string, hint: string) => {
        this.sent.createEl('strong', { text: label });
        const details = this.sent.createDiv({ text: value });
        details.createDiv({ cls: 'crosscheck-faint', text: hint });
      };
      const read = plan.files.filter(f => !f.edit).map(f => f.path);
      line('Sends', 'Your task' + (plan.files.length ? ' and ' + plural(plan.files.length, 'whole note') : ' and no notes') + ' to Codex.',
        'Also the agent’s name, job and instructions' + (plan.folders.length ? ', and the names of destination folders' : '') + '. ' + adds);
      const edits = plan.files.filter(f => f.edit).map(f => f.path);
      const changes = [edits.length && 'It may change ' + list(edits) + '.', plan.folders.length && 'It may make new notes in ' + list([...plan.folders]) + '.'].filter(Boolean);
      line('May change', [changes.join(' ') || 'Nothing.', read.length && 'It may only read ' + list(read) + '.'].filter(Boolean).join(' '),
        changes.length ? 'It can do this without asking first. Moves, deletions, removed lines and anything unclear wait for you.' : 'It cannot make new notes.');
    });
    this.showText.toggle(!!plan);
    if (this.text.value !== (plan?.text ?? '')) this.text.value = plan?.text ?? '';
    this.text.toggle(!!plan && this.showText.getAttribute('aria-expanded') === 'true');
    if (this.el.isShown()) this.desk.hold();
  }

  private toggleText() {
    const open = this.showText.getAttribute('aria-expanded') !== 'true';
    this.showText.setAttr('aria-expanded', String(open));
    this.showText.lastElementChild!.setText(open ? 'Hide the exact text' : 'Show the exact text');
    this.text.toggle(open);
    this.desk.hold();
  }

  private run() {
    if (this.timer) {
      this.refresh();
      this.error.setText(this.problem || 'The text changed just now. Check it, then run it.');
      return;
    }
    const { plan } = this;
    if (!plan) { this.error.setText(this.problem); if (!this.draft.task.trim()) this.task.focus(); return; }
    const done = this.desk.agents.run(plan);
    if (done.ok) { this.error.setText(''); this.desk.go({ kind: 'run', id: done.value }); return; }
    // The plan may be used up or out of date, so what is on screen is made again.
    this.refresh();
    this.error.setText(done.message);
  }

  private remove({ name }: AgentView, at: HTMLElement) {
    const { desk, id } = this;
    let removed = false;
    new ConfirmModal(desk.app, at, {
      title: `Remove ${name}?`, text: 'Its earlier runs stay, and you can still undo them. What still waits in them can then only be left out.', action: 'Remove',
      run: async () => {
        const done = desk.agents.removeAgent(id);
        if (!done.ok) return done.message;
        desk.drafts.tasks.delete(id);
        removed = true;
        return '';
      },
      // The button that had the focus is gone.
      closed: () => { if (removed) desk.go(); },
    }).open();
  }
}
