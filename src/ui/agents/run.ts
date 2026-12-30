import type { AgentRun } from '../../app/agents-contract';
import { Row, Rows, button, fill } from '../dom';
import type { Desk } from './desk';
import { BLOCKED, RUN_STATES, live, when } from './progress';
import { Waiting } from './overview';
import { ChangeCard, type Shown } from './review';
import { RunActions, lock } from './run-actions';

interface Turn { run: AgentRun; blocked: boolean }

/** This run's controls always act on the version shown, never the latest run by this agent. */
export class RunTurn extends Row<Turn> {
  readonly el = createEl('article', { cls: 'crosscheck-turn', attr: { tabindex: '-1' } });
  private task = this.el.createDiv({ cls: 'crosscheck-bubble' });
  private by = this.el.createDiv({ cls: 'crosscheck-author' });
  private reply = this.el.createDiv({ cls: 'crosscheck-agent-reply' });
  private running = this.el.createDiv();
  private bar = this.el.createDiv({ cls: 'crosscheck-outcome-bar' });
  private result = this.bar.createDiv({ cls: 'crosscheck-outcome' });
  private undo = button(this.bar, { text: 'Undo run', icon: 'undo-2', cls: 'crosscheck-quiet', action: 'undo-run', run: e => {
    this.actions.undo(this.run, e.currentTarget as HTMLElement);
  } });
  private notice = this.el.createDiv({ cls: 'crosscheck-faint', text: BLOCKED });
  private actions: RunActions;
  private waits = this.el.createDiv();
  private waiting = this.addChild(new Rows<Shown>(this.waits, s => String(s.index), () => new Waiting(this.desk, this.actions, true)));
  private notes = this.addChild(new Rows<Shown>(this.el.createDiv(), s => String(s.index), () => new ChangeCard(this.desk, this.actions)));
  private run!: AgentRun;

  constructor(private desk: Desk) {
    super();
    this.actions = new RunActions(desk, this.el, () => this.next());
  }

  draw({ run, blocked }: Turn) {
    this.run = run;
    this.el.dataset.turn = run.id;
    this.task.toggle(!!run.task);
    fill(this.task, run.task, () => this.task.setText(run.task));
    fill(this.by, [run.agent, run.startedAt, run.model], () => {
      this.by.createEl('strong', { text: run.agent });
      this.by.createSpan({ cls: 'crosscheck-faint', text: [when(run.startedAt), run.model || 'Default model'].join(' · ') });
    });
    // An answer is not a receipt. Never render its links, or let it replace the recorded outcome.
    this.reply.toggle(!!run.reply);
    fill(this.reply, run.reply, () => this.reply.setText(run.reply));
    this.running.toggle(live(run));
    if (live(run)) {
      this.bar.hide();
      fill(this.running, [run.written, run.stopping, run.state], () => {
        for (const path of run.written) this.running.createDiv({ text: 'Written: ' + path });
        if (run.stopping && run.state === 'changing') this.running.createDiv({ text: 'A change already under way may finish.' });
      });
      this.notice.hide();
      return;
    }

    const waiting: Shown[] = [], notes: Shown[] = [];
    run.changes.forEach((c, index) => {
      const space = this.actions.height(run, index);
      if (c.state === 'held' || space) waiting.push({ run, index, blocked, space });
      if (c.state !== 'held') notes.push({ run, index, blocked });
    });
    this.waiting.set(waiting);
    this.notes.set(notes);
    const undoable = run.changes.some(c => c.canUndo);
    this.undo.toggle(undoable);
    lock(this.undo, blocked);
    this.notice.toggle(blocked && (run.changes.some(c => c.state === 'held') || undoable));
    const failed = run.state !== 'done' && run.state !== 'needs-you';
    const message = run.message || 'No record of changes.';
    this.result.setText(failed ? RUN_STATES[run.state] + '. ' + message : message);
    // Move only the outcome in reading order. Undo stays with the notes, below the reply.
    const first = !!run.reply && (failed || run.changes.some(c => ['conflict', 'left-out', 'stopped', 'interrupted'].includes(c.state)));
    if (first && this.result.parentElement !== this.el) this.by.before(this.result);
    if (!first && this.result.parentElement !== this.bar) this.bar.prepend(this.result);
    this.bar.toggle(!first || undoable);
  }

  private next() {
    const target = this.waits.findAll('[data-state="held"]').find(el => el.isShown()) ?? this.waits.find('.crosscheck-pending:not(.crosscheck-receipt)') ?? this.el;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
}
