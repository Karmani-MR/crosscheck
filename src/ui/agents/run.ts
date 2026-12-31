import { markedText } from '../../hidden';
import type { AgentRun } from '../../app/agents-contract';
import { Row, Rows, button, fill, named } from '../dom';
import { avatar, faceOf } from './avatar';
import type { Desk } from './desk';
import { handoffForm } from './handoff';
import { BLOCKED, Progress, RUN_STATES, icon, live, owner, when } from './progress';
import { Waiting } from './waiting';
import { ChangeCard, type Shown } from './review';
import { RunActions, lock } from './run-actions';

export interface Turn { run: AgentRun; blocked: boolean }
/** A longer task or passed-on text starts folded. All of it is one press away. */
const LONG = 600;

/**
 * One exchange, as messages: what was asked or passed on, what the agent answered, and what it changed.
 * This run's controls always act on the version shown, never the latest run by this agent.
 */
export class RunTurn extends Row<Turn> {
  readonly el = createEl('article', { cls: 'crosscheck-turn', attr: { tabindex: '-1' } });
  private asked = this.el.createDiv({ cls: 'crosscheck-asked' });
  private from = this.asked.createDiv({ cls: 'crosscheck-asked-by' });
  private task = this.asked.createDiv({ cls: 'crosscheck-bubble' });
  private answer = this.el.createDiv({ cls: 'crosscheck-message' });
  private face = this.answer.createSpan();
  private said = this.answer.createDiv({ cls: 'crosscheck-said' });
  private by = this.said.createDiv({ cls: 'crosscheck-author' });
  private reply = this.said.createDiv({ cls: 'crosscheck-agent-reply' });
  private sent = this.said.createDiv();
  private running = this.said.createDiv({ cls: 'crosscheck-turn-running' });
  private progress?: Progress;
  private written?: HTMLElement;
  // Changes come before the outcome: its words can grow by a line after a press, and must not move the next Approve.
  private waits = this.said.createDiv({ cls: 'crosscheck-waits' });
  private cards = this.said.createDiv({ cls: 'crosscheck-cards' });
  private bar = this.said.createDiv({ cls: 'crosscheck-outcome-bar' });
  private result = this.bar.createDiv({ cls: 'crosscheck-outcome' });
  private pass = button(this.bar, { text: 'Hand off', icon: 'forward', cls: 'crosscheck-quiet', action: 'hand-off', run: () => this.handOff() });
  private undo = button(this.bar, { text: 'Undo run', icon: 'undo-2', cls: 'crosscheck-quiet', action: 'undo-run', run: e => {
    this.actions.undo(this.run, e.currentTarget as HTMLElement);
  } });
  /** After a failure, for example when an account has reached its limit. It opens the choice and sends nothing. */
  private other = button(this.bar, { text: 'Switch AI', icon: 'repeat', cls: 'crosscheck-quiet', action: 'switch-after-failure', run: () => {
    this.el.dispatchEvent(new CustomEvent('crosscheck-switch', { bubbles: true, detail: this.run }));
  } });
  private form = this.said.createDiv({ cls: 'crosscheck-handoff-form' });
  private notice = this.said.createDiv({ cls: 'crosscheck-faint', text: BLOCKED });
  private actions: RunActions;
  private waiting = this.addChild(new Rows<Shown>(this.waits, s => String(s.index), () => new Waiting(this.desk, this.actions)));
  private notes = this.addChild(new Rows<Shown>(this.cards, s => String(s.index), () => new ChangeCard(this.desk, this.actions)));
  private run!: AgentRun;

  /** `team`: in the feed of all agents, where each message has its own Stop and leads to the agent's own thread. */
  constructor(private desk: Desk, private team = false) {
    super();
    this.actions = new RunActions(desk, this.said, () => this.next());
    this.closeForm();
  }

  /** A receipt keeps its room only until the page is left. */
  forget() { this.actions.cards.clear(); }

  draw({ run, blocked }: Turn) {
    this.run = run;
    this.el.dataset.turn = run.id;
    const view = this.desk.agents.get();
    this.drawAsked(run);
    fill(this.face, faceOf(view, run.agentId, run.agent), () => avatar(this.face, faceOf(view, run.agentId, run.agent)));
    fill(this.by, [run.agent, run.startedAt, run.by, run.model], () => {
      if (this.team) {
        const name = button(this.by, { text: run.agent, cls: 'crosscheck-name', run: () => this.desk.go({ kind: 'run', id: run.id }) });
        name.dataset.place = 'run:' + run.id;
        name.setAttr('title', 'Open the thread of ' + run.agent);
      } else this.by.createEl('strong', { text: run.agent });
      this.by.createSpan({ cls: 'crosscheck-faint', text: [when(run.startedAt, this.team), run.by, run.model || 'default model'].join(' · ') });
    });
    // An answer is not a receipt. Never render its links, or let it replace the recorded outcome.
    this.reply.toggle(!!run.reply);
    fill(this.reply, run.reply, () => this.reply.setText(run.reply));
    const sent = this.desk.agents.sentText(run.id);
    fill(this.sent, sent, () => {
      if (!sent) return;
      const all = this.sent.createEl('details', { cls: 'crosscheck-everything' });
      all.createEl('summary', { text: 'See exactly what was sent' });
      const text = all.createDiv({ cls: 'crosscheck-handoff-text', attr: { tabindex: '0', role: 'document' } });
      // As before a run, characters that do not show are marked.
      text.setText(markedText(sent));
      named(text, 'The exact text sent to ' + run.agent);
      all.addEventListener('toggle', () => this.desk.hold());
    });
    const working = live(run);
    this.running.toggle(working);
    this.el.toggleClass('is-working', working);
    if (this.team) {
      this.progress ??= this.addChild(new Progress(this.running, this.desk));
      this.progress.draw(working ? run : undefined, view.seconds);
    }
    if (working) {
      this.bar.hide();
      this.closeForm();
      this.written ??= this.running.createDiv({ cls: 'crosscheck-faint' });
      const written = this.written;
      fill(written, [run.written, run.stopping, run.state], () => {
        for (const path of run.written) written.createDiv({ text: 'Written: ' + path });
        if (run.stopping && run.state === 'changing') written.createDiv({ text: 'A change already under way may finish.' });
      });
      this.notice.hide();
      this.waiting.set([]);
      this.notes.set([]);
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
    const passable = !!run.reply && view.agents.some(a => a.id !== run.agentId && a.enabled && !a.problem);
    this.pass.toggle(passable);
    if (!passable) this.closeForm();
    const switchable = !this.team && run.state === 'failed' && view.agents.some(a => a.id === run.agentId);
    this.other.toggle(switchable);
    this.notice.toggle(blocked && (run.changes.some(c => c.state === 'held') || undoable));
    const failed = run.state !== 'done' && run.state !== 'needs-you';
    // He stopped it himself: a quiet line, not an alarm.
    this.el.toggleClass('is-failed', failed && run.state !== 'stopped');
    this.el.toggleClass('is-stopped', run.state === 'stopped');
    const message = run.message || 'No record of changes.';
    this.result.setText(failed ? RUN_STATES[run.state] + '. ' + message : message);
    // Move only the outcome in reading order. Undo stays with the notes, below the reply.
    // Never above a change that waits, or its receipt: the words would move its buttons.
    const first = !!run.reply && !this.waits.childElementCount && (failed || run.changes.some(c => ['conflict', 'left-out', 'stopped', 'interrupted'].includes(c.state)));
    if (first && this.result.parentElement !== this.said) this.by.after(this.result);
    if (!first && this.result.parentElement !== this.bar) this.bar.prepend(this.result);
    this.bar.toggle(!first || undoable || passable || switchable);
  }

  private drawAsked(run: AgentRun) {
    const passed = run.handoff, view = this.desk.agents.get();
    const source = passed && view.runs.find(r => r.id === passed.run);
    // A handed run whose passed reply can't be read any more has no words. Who passed to whom still shows.
    this.asked.toggle(!!run.task || !!passed);
    this.task.toggle(!!run.task);
    this.asked.toggleClass('is-passed', !!passed);
    fill(this.from, [run.agent, source && owner(source), passed?.agent], () => {
      if (passed) {
        avatar(this.from.createSpan(), faceOf(view, source ? source.agentId : '', passed.agent));
        this.from.createSpan({ text: passed.agent });
        icon(this.from, 'arrow-right');
        this.from.createSpan({ text: run.agent });
      } else this.from.createSpan({ text: 'You to ' + run.agent });
    });
    // After a question, the reply that went along is part of the message too.
    const along = run.task && source && source.reply && source.reply !== run.task ? source.reply : '';
    fill(this.task, [run.task, along], () => {
      const whole = along ? run.task + '\n\n' + along : run.task;
      // In the feed, marks that can't be seen are shown, as in every list of tasks.
      const text = this.task.createDiv({ cls: 'crosscheck-bubble-text', text: this.team ? markedText(whole) : whole });
      if ((run.task + along).length <= LONG) return;
      text.addClass('is-folded');
      const more = button(this.task, { text: 'Show all', cls: 'crosscheck-text', run: () => {
        const open = more.getAttribute('aria-expanded') !== 'true';
        more.setAttr('aria-expanded', String(open));
        more.lastElementChild!.setText(open ? 'Show less' : 'Show all');
        text.toggleClass('is-folded', !open);
        this.desk.hold();
      } });
      more.setAttr('aria-expanded', 'false');
    });
  }

  private closeForm() {
    this.pass.setAttr('aria-expanded', 'false');
    this.form.empty();
    this.form.hide();
  }

  private handOff() {
    const open = this.pass.getAttribute('aria-expanded') !== 'true';
    this.pass.setAttr('aria-expanded', String(open));
    this.form.empty();
    this.form.toggle(open);
    if (open) {
      named(this.form.createDiv({ cls: 'crosscheck-faint', text: 'Nothing is sent until you press Send on the next card.' }), 'Hand off');
      handoffForm(this.form, this.desk, this.run, id => {
        this.closeForm();
        this.desk.say('Ready below. Nothing is sent until you press Send.');
        const card = this.el.closest('.crosscheck-desk')?.querySelectorAll<HTMLElement>(`[data-handoff="${id}"]`);
        const shown = [...card ?? []].find(el => el.isShown());
        shown?.focus({ preventScroll: true });
        shown?.scrollIntoView({ block: 'start' });
      });
      this.form.find('button')?.focus();
    }
    this.desk.hold();
  }

  private next() {
    const target = this.waits.findAll('[data-state="held"]').find(el => el.isShown()) ?? this.waits.find('.crosscheck-pending:not(.crosscheck-receipt)') ?? this.el;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
}
