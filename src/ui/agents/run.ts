import type { AgentRun, AgentsView } from '../../app/agents-contract';
import { Rows, button, fill } from '../dom';
import { Pane, type Desk } from './desk';
import { BLOCKED, Progress, RUN_STATES, disclosure, live, section, when } from './progress';
import { ChangeCard, type Shown } from './review';
import { RunActions, lock } from './run-actions';

export class RunPane extends Pane {
  private title = this.el.createEl('h1', { attr: { tabindex: '-1' } });
  private about = this.el.createDiv({ cls: 'crosscheck-faint' });
  private actions = new RunActions(this.desk, this.el, () => this.next());
  private running = section(this.el, 'Running now').el;
  private progress = this.addChild(new Progress(this.running, this.desk));
  private waits = this.group('Needs you');
  private notice = this.el.createDiv({ cls: 'crosscheck-faint crosscheck-blocked', text: BLOCKED });
  private notes = this.group('Notes');
  private undo = button(this.notes.el, { text: 'Undo the whole run', icon: 'undo-2', cls: 'crosscheck-quiet', action: 'undo-run', run: e => {
    if (this.run) this.actions.undo(this.run, e.currentTarget as HTMLElement);
  } });
  private result = this.el.createDiv({ cls: 'crosscheck-result' });
  private details = disclosure(this.el, 'Run details').details;
  private info: HTMLElement;
  private run?: AgentRun;

  constructor(desk: Desk, private id: string) {
    super(desk);
    this.details.addClass('crosscheck-audit');
    this.info = this.details.createDiv();
    this.waits.show(0);
    this.notes.show(0);
  }

  private group(title: string) {
    const group = section(this.el, title);
    const rows = this.addChild(new Rows<Shown>(group.body, s => String(s.index), () => new ChangeCard(this.desk, this.actions)));
    return { ...group, rows };
  }

  draw(view: AgentsView) {
    const run = view.runs.find(r => r.id === this.id);
    if (!run) return false;
    const stopping = this.running.contains(this.el.doc.activeElement);
    this.run = run;
    this.title.setText(run.agent);
    this.about.setText(['Started ' + when(run.startedAt), 'Codex', run.model || 'Default model'].join(' · '));
    this.running.toggle(live(run));
    this.progress.draw(live(run) ? run : undefined, view.seconds);
    this.details.toggle(!live(run) && !!run.task);
    this.result.toggle(!live(run));
    if (live(run)) { this.notice.hide(); return true; }

    const blocked = view.runs.some(live);
    const waiting: Shown[] = [], rest: Shown[] = [];
    run.changes.forEach((c, index) => {
      const space = this.actions.height(run, index);
      if (c.state === 'held' || space) waiting.push({ run, index, blocked, space });
      if (c.state !== 'held') rest.push({ run, index, blocked });
    });
    const pending = waiting.filter(s => !s.space).length;
    this.waits.show(pending, waiting.length - pending);
    this.waits.rows.set(waiting);
    this.notes.show(rest.length);
    this.notes.rows.set(rest);
    const undoable = run.changes.some(c => c.canUndo);
    this.undo.toggle(undoable);
    lock(this.undo, blocked);
    this.notice.toggle(blocked && (!!pending || undoable));

    const failed = run.state !== 'done' && run.state !== 'needs-you';
    if (failed) this.running.after(this.result);
    const warning = failed || run.changes.some(c => ['interrupted', 'conflict', 'stopped', 'undone', 'left-out'].includes(c.state));
    fill(this.result, [warning, run.message, run.state], () => {
      if (failed) this.result.createEl('h2', { text: RUN_STATES[run.state] });
      if (warning || !run.changes.length) this.result.createDiv({ text: run.message || 'No record of changes.' });
    });
    fill(this.info, [run.task, run.message, warning], () => {
      this.info.createDiv({ cls: 'crosscheck-plain', text: run.task });
      if (!warning && run.changes.length) this.info.createDiv({ cls: 'crosscheck-faint', text: run.message });
    });
    if (stopping) this.focus();
    return true;
  }

  focus() { this.title.focus(); }

  private next() {
    const first = this.waits.el.find('[data-change]');
    if (!first) { this.title.focus({ preventScroll: true }); return; }
    first.focus({ preventScroll: true });
  }
}
