import type { AgentRun, AgentsView, AgentView } from '../../app/agents-contract';
import { Row, Rows, button, fill, named } from '../dom';
import { Pane, type Desk } from './desk';
import { BLOCKED, Progress, RUN_STATES, icon, live, section, when } from './progress';
import { RunActions, lock } from './run-actions';
import { ChangeCard, labelOf, pathOf, type Shown } from './review';

interface Past { run: AgentRun; blocked: boolean }

export class Overview extends Pane {
  private title: HTMLElement;
  private running: HTMLElement;
  private progress: Progress;
  private needs;
  private notice: HTMLElement;
  private finished;
  private people;
  private empty: HTMLElement;
  private waiting: Rows<Shown>;
  private history: Rows<Past>;
  private agents: Rows<{ agent: AgentView; blocked: boolean }>;
  private more: HTMLButtonElement;
  private count = 2;
  private actions: RunActions;

  constructor(desk: Desk, chats: () => void) {
    super(desk);
    this.el.addClass('crosscheck-desk-list');
    button(this.el, { text: 'Chats', icon: 'chevron-left', cls: 'crosscheck-quiet crosscheck-desk-back', run: chats });
    const bar = this.el.createDiv({ cls: 'crosscheck-pane-head' });
    this.title = bar.createEl('h1', { text: 'Agents', attr: { tabindex: '-1' } });
    button(bar, { text: 'New agent', icon: 'plus', action: 'new-agent', run: () => desk.go({ kind: 'new', id: '' }) });
    this.el.createDiv({ cls: 'crosscheck-faint', text: 'Pilot · Use a separate vault that does not sync. Keep a backup.' });
    this.actions = new RunActions(desk, this.el, () => this.focus());
    this.empty = this.el.createDiv({ cls: 'crosscheck-section' });
    this.empty.createEl('h2', { text: 'Give a job once, then run it when you need it' });
    this.empty.createDiv({ text: 'Choose New agent to get started. An agent gets a task and the notes you choose. It changes them without asking about each step. You see every line it changed and can undo it. Moves, deletions and removed lines wait for you.' });
    this.running = section(this.el, 'Running now').el;
    this.progress = this.addChild(new Progress(this.running, desk, true));
    this.needs = section(this.el, 'Needs you');
    this.waiting = this.addChild(new Rows<Shown>(this.needs.body, item => item.run.id + ':' + item.index, () => new Waiting(desk, this.actions)));
    this.notice = this.el.createDiv({ cls: 'crosscheck-faint crosscheck-blocked', text: BLOCKED });
    this.finished = section(this.el, 'Finished');
    this.history = this.addChild(new Rows<Past>(this.finished.body, item => item.run.id, () => new Finished(desk, this.actions)));
    this.more = button(this.finished.el, { text: 'Show more', cls: 'crosscheck-quiet crosscheck-more', action: 'more-runs', run: () => {
      const before = this.count, view = desk.agents.get();
      this.count = this.more.getAttribute('aria-expanded') === 'true' ? 2 : before + 20;
      this.draw(view);
      if (this.count > before) this.finished.body.findAll('[data-place]')[before]?.focus();
    } });
    this.people = section(this.el, 'Your agents');
    this.agents = this.addChild(new Rows<{ agent: AgentView; blocked: boolean }>(this.people.body, item => item.agent.id, () => new Person(desk)));
    this.el.addEventListener('keydown', event => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (!step || !(event.target as HTMLElement).closest('button')) return;
      const all = this.el.findAll('button:enabled').filter(b => b.isShown());
      const next = all[all.indexOf(event.target as HTMLElement) + step];
      if (next) { event.preventDefault(); next.focus(); }
    });
  }

  focus() { this.title.focus(); }

  pause() { this.progress.pause(); }

  draw(view: AgentsView) {
    const active = view.runs.find(live), blocked = !!active;
    const held: Shown[] = [], finished: Past[] = [];
    for (const run of view.runs) {
      if (live(run)) continue;
      const before = held.length;
      run.changes.forEach((c, index) => { if (c.state === 'held') held.push({ run, index, blocked }); });
      if (before === held.length) finished.push({ run, blocked });
    }
    this.empty.toggle(!view.agents.length);
    this.running.toggle(blocked);
    this.progress.draw(active, view.seconds);
    this.needs.show(held.length);
    this.waiting.set(held);
    this.notice.toggle(blocked && !!(held.length || finished.some(r => r.run.changes.some(c => c.canUndo))));
    this.finished.show(finished.length);
    this.history.set(finished.slice(0, this.count));
    const left = finished.length - this.count;
    this.more.toggle(finished.length > 2);
    this.more.setAttr('aria-expanded', String(left <= 0));
    this.more.lastElementChild!.setText(left > 0 ? 'Show ' + Math.min(left, 20) + ' more' : 'Show less');
    this.people.show(view.agents.length);
    this.agents.set(view.agents.map(agent => ({ agent, blocked })));
    return true;
  }
}

function link(row: HTMLElement, desk: Desk, run: AgentRun, mark: string, description: string, past = false) {
  const open = button(row, { text: '', cls: 'crosscheck-row-link', run: () => desk.go({ kind: 'run', id: run.id }) });
  open.dataset.place = 'run:' + run.id;
  icon(open, mark);
  const info = open.createSpan({ cls: 'crosscheck-info' });
  info.createEl('strong', { text: run.agent });
  info.createSpan({ cls: 'crosscheck-faint', text: description });
  if (past) {
    const date = open.createSpan({ cls: 'crosscheck-agent-time' });
    date.createSpan({ cls: 'crosscheck-unseen', text: 'Started ' });
    date.appendText(when(run.startedAt, true));
  }
}

class Waiting extends Row<Shown> {
  readonly el = createDiv({ cls: 'crosscheck-pending' });
  private line = this.el.createDiv({ cls: 'crosscheck-agent-line' });
  private info = this.el.createDiv({ cls: 'crosscheck-faint' });
  private card?: ChangeCard;
  private item!: Shown;

  constructor(private desk: Desk, private actions: RunActions) { super(); }

  draw(item: Shown) {
    this.item = item;
    const { run, index } = item;
    const change = run.changes[index]!;
    fill(this.line, [run.id, index, pathOf(change), change.kind], () => {
      link(this.line, this.desk, run, 'circle-alert', labelOf(change) + ' ' + pathOf(change));
      const review = button(this.line, { text: 'Review', action: 'review', run: () => {
        const open = review.getAttribute('aria-expanded') !== 'true';
        review.setAttr('aria-expanded', String(open));
        review.lastElementChild!.setText(open ? 'Close' : 'Review');
        if (!this.card) {
          this.card = this.addChild(new ChangeCard(this.desk, this.actions));
          this.el.append(this.card.el);
        }
        this.card.draw(this.item);
        this.card.el.toggle(open);
      } });
      review.setAttr('aria-expanded', 'false');
    });
    const warning = run.state === 'interrupted' || run.changes.some(c => ['conflict', 'stopped', 'interrupted'].includes(c.state));
    this.info.setText([warning && run.message, run.noApproval].filter(Boolean).join(' '));
    this.info.toggle(warning || !!run.noApproval);
    this.card?.draw(item);
  }
}

class Finished extends Row<Past> {
  readonly el = createDiv({ cls: 'crosscheck-agent-line crosscheck-past' });
  private undo?: HTMLButtonElement;
  constructor(private desk: Desk, private actions: RunActions) { super(); }

  draw({ run, blocked }: Past) {
    fill(this.el, [run.version, run.state, run.message], () => {
      const [first] = run.changes;
      const undone = run.changes.some(c => c.state === 'undone');
      const issue = run.changes.some(c => ['conflict', 'interrupted', 'stopped'].includes(c.state));
      const mark = run.state === 'stopped' ? 'circle-stop' : issue || run.state !== 'done' ? 'circle-alert' : undone ? 'undo-2' : 'check';
      const description = run.state !== 'done' ? RUN_STATES[run.state] + ' · ' + run.message
        : first?.state === 'applied' && run.changes.length === 1 ? labelOf(first) + ' ' + pathOf(first) : run.message || 'No record of changes.';
      link(this.el, this.desk, run, mark, description, true);
      this.undo = undefined;
      if (run.changes.some(c => c.canUndo)) {
        this.undo = button(this.el, { text: 'Undo', icon: 'undo-2', cls: 'crosscheck-quiet', action: 'undo-run', run: e => this.actions.undo(run, e.currentTarget as HTMLElement) });
        named(this.undo, 'Undo the whole run: ' + run.agent + ' · ' + when(run.startedAt));
      } else button(this.el, { text: 'Details', cls: 'crosscheck-quiet', run: () => this.desk.go({ kind: 'run', id: run.id }) });
    });
    if (this.undo) lock(this.undo, blocked);
  }
}

class Person extends Row<{ agent: AgentView; blocked: boolean }> {
  readonly el = createDiv({ cls: 'crosscheck-agent-line crosscheck-person' });
  constructor(private desk: Desk) { super(); }
  draw({ agent, blocked }: { agent: AgentView; blocked: boolean }) {
    const { id, name, job, problem } = agent;
    fill(this.el, [name, job, problem, blocked], () => {
      icon(this.el, 'bot');
      const info = this.el.createDiv({ cls: 'crosscheck-info' });
      info.createEl('strong', { text: name });
      info.createDiv({ cls: 'crosscheck-faint', text: problem || job });
      const actions = this.el.createDiv({ cls: 'crosscheck-row-actions' });
      const text = blocked || problem ? 'Prepare' : 'Run';
      const task = button(actions, { text, action: 'prepare', run: () => this.desk.go({ kind: 'task', id }) });
      task.dataset.place = 'task:' + id;
      named(task, text + ' ' + name);
      const edit = button(actions, { text: '', icon: 'pencil', cls: 'crosscheck-quiet', action: 'edit', run: () => this.desk.go({ kind: 'edit', id }) });
      named(edit, 'Change ' + name);
    });
  }
}
