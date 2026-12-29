import type { AgentView, AgentsView, Plan } from '../../app/agents-contract';
import { button, fill, list, named, plural } from '../dom';
import { ConfirmModal } from '../modals';
import { Pane, type Desk } from './desk';
import { ActionGuard } from './guard';
import { live } from './run';

/** So many notes are listed at once. The field above finds the others. */
const LISTED = 50;
const bare = (path: string) => path.replace(/\.md$/, '');

/** One agent: type a task, choose the notes, look at what is sent, run it. */
export class TaskPane extends Pane {
  private agent?: AgentView;
  private head = this.el.createDiv();
  private task!: HTMLTextAreaElement;
  private search!: HTMLInputElement;
  private notes!: HTMLElement;
  private chosen!: HTMLElement;
  private sent!: HTMLElement;
  private text!: HTMLTextAreaElement;
  private showText!: HTMLButtonElement;
  private start!: HTMLButtonElement;
  private where!: HTMLElement;
  private error!: HTMLElement;
  private readonly draft: { task: string; notes: string[] };
  /** The very plan on screen, or why there is none. */
  private plan?: Plan;
  private problem = '';
  private timer = 0;
  private guard = new ActionGuard(this.el);
  private locked = false;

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

    el.createEl('h3', { cls: 'crosscheck-heading', text: 'Notes it gets' });
    this.chosen = el.createDiv({ cls: 'crosscheck-chosen' });
    this.search = el.createEl('input', { type: 'text', attr: { placeholder: 'Find a note', spellcheck: 'false' } });
    named(this.search, 'Find a note');
    this.search.addEventListener('input', () => this.drawNotes());
    this.notes = el.createDiv({ cls: 'crosscheck-notes' });

    el.createEl('h3', { cls: 'crosscheck-heading', text: 'What is sent' });
    this.sent = el.createDiv({ cls: 'crosscheck-sent' });
    this.showText = button(el, { text: 'Show the exact text', cls: 'crosscheck-text', action: 'show-text', run: () => this.toggleText() });
    this.showText.setAttr('aria-expanded', 'false');
    this.text = el.createEl('textarea', { cls: 'crosscheck-exact-text', attr: { readonly: '', spellcheck: 'false' } });
    named(this.text, 'The exact text');
    this.text.hide();
    this.error = el.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
    const bar = el.createDiv({ cls: 'crosscheck-run-bar' });
    this.where = bar.createDiv({ cls: 'crosscheck-faint' });
    this.start = button(bar, { text: 'Run', icon: 'play', cls: 'crosscheck-main', action: 'run', run: () => this.run() });
    // A note that is open can't be used, so opening or closing one changes what can be sent. So does a note that comes, goes or gets another name.
    const { workspace, vault } = this.desk.app, again = () => this.later();
    this.registerEvent(workspace.on('layout-change', again));
    this.registerEvent(vault.on('create', again));
    this.registerEvent(vault.on('delete', again));
    this.registerEvent(vault.on('rename', again));
    this.register(() => window.clearTimeout(this.timer));
  }

  draw({ agents, adds, where, runs }: AgentsView) {
    const agent = agents.find(a => a.id === this.id);
    if (!agent) return false;
    const changed = JSON.stringify(agent) !== JSON.stringify(this.agent);
    this.agent = agent;
    fill(this.head, agent, () => this.drawHead(agent));
    this.start.lastElementChild!.setText(`Run ${agent.name}`);
    this.where.setText(`${where}. ${adds}`.replace('..', '.'));
    const locked = runs.some(live);
    if (this.locked !== locked) this.guard.hold();
    this.locked = locked;
    if (changed) { this.drawNotes(); this.prepare(); }
    return true;
  }

  // Notes and the agent may have changed while another place was open.
  shown() { this.drawNotes(); this.prepare(); }
  focus() { this.task.focus(); }

  private drawHead(agent: AgentView) {
    const { head, desk, id } = this;
    const row = head.createDiv({ cls: 'crosscheck-pane-head' });
    row.createEl('h2', { text: agent.name });
    const tools = row.createDiv({ cls: 'crosscheck-tools' });
    button(tools, { text: 'Change', cls: 'crosscheck-quiet', action: 'edit', run: () => desk.go({ kind: 'edit', id }) });
    button(tools, { text: 'Duplicate', cls: 'crosscheck-quiet', action: 'copy', run: () => desk.go({ kind: 'copy', id }) });
    button(tools, { text: 'Remove', cls: 'crosscheck-quiet', action: 'remove', run: event => this.remove(agent, event.currentTarget as HTMLElement) });
    if (agent.job) head.createDiv({ text: agent.job });
    const rights = head.createDiv({ cls: 'crosscheck-faint crosscheck-rights' });
    for (const f of agent.folders) rights.createDiv({ text: `${f.path}: ${f.create ? 'read, edit and make new notes' : f.edit ? 'read and edit' : 'read only'}` });
    if (agent.problem) head.createDiv({ cls: 'crosscheck-error', text: agent.problem });
  }

  private drawNotes() {
    const { draft } = this, all = this.desk.agents.notes(this.id), find = this.search.value.trim().toLowerCase();
    const found = all.filter(path => path.toLowerCase().includes(find)), shown = found.slice(0, LISTED);
    fill(this.chosen, draft.notes, () => {
      for (const path of draft.notes) button(this.chosen, { text: bare(path), icon: 'x', cls: 'crosscheck-chip', label: `Take out ${path}`, run: () => { this.choose(path, false); this.search.focus(); } });
    });
    fill(this.notes, [shown, found.length, all.length], () => {
      for (const path of shown) {
        const row = this.notes.createEl('label', { cls: 'crosscheck-tick' }), tick = row.createEl('input', { type: 'checkbox', attr: { 'data-note': path } });
        row.createSpan({ cls: 'crosscheck-path', text: bare(path) });
        tick.addEventListener('change', () => this.choose(path, tick.checked));
      }
      if (!shown.length) this.notes.createDiv({ cls: 'crosscheck-faint', text: all.length ? 'No note has this in its name.' : 'There are no notes in the folders of this agent.' });
      if (found.length > shown.length) this.notes.createDiv({ cls: 'crosscheck-faint', text: `${plural(found.length - shown.length, 'more note')}. Type a name to find them.` });
    });
    for (const tick of this.notes.findAll('input') as HTMLInputElement[]) tick.checked = draft.notes.includes(tick.dataset.note!);
  }

  private choose(path: string, on: boolean) {
    const { notes } = this.draft;
    if (!on) notes.remove(path); else if (!notes.includes(path)) notes.push(path);
    this.drawNotes();
    this.later();
  }

  /** A text that is a moment behind is never on screen as the one that goes out. */
  private later() {
    window.clearTimeout(this.timer);
    this.plan = undefined;
    this.error.setText('');
    this.timer = window.setTimeout(() => this.refresh(), 250);
  }

  /** The vault may have changed on its own, so the place in the list of notes is kept. */
  private refresh() {
    const { notes } = this, top = notes.scrollTop, had = notes.contains(notes.doc.activeElement) && (notes.doc.activeElement as HTMLElement).dataset.note;
    this.drawNotes();
    notes.scrollTop = top;
    if (had && !notes.contains(notes.doc.activeElement)) (notes.findAll('input').find(t => t.dataset.note === had) ?? this.search).focus({ preventScroll: true });
    this.prepare();
  }

  private prepare() {
    window.clearTimeout(this.timer);
    this.timer = 0;
    const { task, notes } = this.draft, made = this.desk.agents.prepare({ agent: this.id, task, notes });
    this.plan = made.ok ? made.value : undefined;
    this.problem = made.ok ? '' : made.message;
    const { plan, problem } = this;
    fill(this.sent, [plan && [plan.files, plan.folders, plan.skipped], problem, !task.trim()], () => {
      const line = (text: string) => { this.sent.createDiv({ text }); };
      if (!plan) { line(task.trim() ? problem : 'Write a task and choose its notes. Then you see here what is sent.'); return; }
      const names = (edit: boolean) => plan.files.filter(f => f.edit === edit).map(f => f.path);
      line(`Your task, the job and instructions of the agent${plan.files.length ? `, and ${plural(plan.files.length, 'whole note')}` : ''}.`);
      if (names(true).length) line(`It may change ${list(names(true))}.`);
      if (names(false).length) line(`It may only read ${list(names(false))}.`);
      if (plan.folders.length) line(`It may make new notes in ${list([...plan.folders])}.`);
      for (const { path, message } of plan.skipped) this.sent.createDiv({ cls: 'crosscheck-skipped', text: `Not sent: ${path}. ${message}` });
    });
    this.showText.toggle(!!plan);
    if (this.text.value !== (plan?.text ?? '')) this.text.value = plan?.text ?? '';
    this.text.toggle(!!plan && this.showText.getAttribute('aria-expanded') === 'true');
    this.guard.hold();
  }

  private toggleText() {
    const open = this.showText.getAttribute('aria-expanded') !== 'true';
    this.showText.setAttr('aria-expanded', String(open));
    this.showText.lastElementChild!.setText(open ? 'Hide the exact text' : 'Show the exact text');
    this.text.toggle(open);
    this.guard.hold();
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
    this.prepare();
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
