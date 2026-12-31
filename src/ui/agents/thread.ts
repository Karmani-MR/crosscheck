import type { AgentsView, Handoff } from '../../app/agents-contract';
import { Rows, button, fill } from '../dom';
import { Pane, type Desk } from './desk';
import { AiSwitch } from './switch';
import { avatar, faceOf } from './avatar';
import { HandoffCard } from './handoff';
import { live, owner, Progress, statusOf } from './progress';
import { RunTurn } from './run';
import { TaskPane } from './task';

const PAGE = 8;

/** Only the prepared plan says which of these turns go to the agent again. */
export class ThreadPane extends Pane {
  private top = this.el.createDiv({ cls: 'crosscheck-thread-top' });
  private nav = this.top.createEl('nav', { cls: 'crosscheck-thread-nav' });
  private running = this.top.createDiv();
  private progress = this.addChild(new Progress(this.running, this.desk));
  private header = this.el.createDiv({ cls: 'crosscheck-pane-head' });
  private face = this.header.createSpan();
  private title = this.header.createEl('h1', { attr: { tabindex: '-1' } });
  private status = this.header.createDiv({ cls: 'crosscheck-thread-status' });
  private job = this.el.createDiv({ cls: 'crosscheck-faint' });
  private switcher?: AiSwitch;
  private tools = this.el.createDiv({ cls: 'crosscheck-rights' });
  private problem = this.el.createDiv({ cls: 'crosscheck-error' });
  private earlier = button(this.el.createDiv({ cls: 'crosscheck-earlier' }), {
    text: 'Show earlier tasks', cls: 'crosscheck-quiet', action: 'earlier', run: () => this.more(),
  });
  private list = this.el.createDiv();
  private rows = this.addChild(new Rows<{ run: AgentsView['runs'][number]; blocked: boolean }>(
    this.list, item => item.run.id, () => new RunTurn(this.desk)));
  private passing = this.addChild(new Rows<Handoff>(this.el.createDiv({ cls: 'crosscheck-handoffs' }), h => h.id, () => new HandoffCard(this.desk)));
  private task?: TaskPane;
  private limit = PAGE;
  private first?: string;

  constructor(desk: Desk, readonly id: string, readonly archived: boolean) {
    super(desk);
    this.el.addClass('crosscheck-agent-thread');
    button(this.nav, { text: 'Teammates', icon: 'chevron-left', action: 'back', cls: 'crosscheck-quiet', run: () => desk.go() });
    if (!archived) {
      this.switcher = this.addChild(new AiSwitch(desk, id));
      this.job.after(this.switcher.el);
      this.el.addEventListener('crosscheck-switch', event => {
        const run = (event as CustomEvent<AgentsView['runs'][number]>).detail;
        // Ready to run again on the other AI. What is typed in the box is never replaced.
        if (run.task && !run.handoff && !this.task!.text.trim()) this.task!.setText(run.task);
        this.switcher!.open();
      });
      button(this.nav, { text: 'Next task', icon: 'arrow-down', action: 'next-task', cls: 'crosscheck-quiet', run: () => {
        this.task!.focus();
        this.task!.el.scrollIntoView({ block: 'start' });
        this.desk.hold();
      } });
      this.task = this.addChild(new TaskPane(desk, id, this.tools, this.nav.createDiv()));
      this.el.append(this.task.el);
    }
  }

  pause() {
    this.progress.pause();
    if (!this.first) return;
    this.rows.set([]);
    this.first = undefined;
    this.limit = PAGE;
  }

  draw(view: AgentsView) {
    const agent = view.agents.find(a => a.id === this.id);
    const runs = view.runs.filter(r => owner(r) === this.id);
    if (this.archived ? !runs.length : !agent) return false;
    const active = this.el.doc.activeElement;
    const anchor = active && this.task?.el.contains(active) ? active : this.el.find('button:hover');
    const top = anchor?.getBoundingClientRect().top;
    this.title.setText(agent?.name ?? runs[0]!.agent);
    const face = faceOf(view, this.id, agent?.name ?? runs[0]!.agent);
    fill(this.face, face, () => avatar(this.face, face));
    this.job.setText(agent?.job ?? (runs[0]!.agentId ? 'This teammate was removed. Its earlier runs are still here.' : 'The task record is missing. Only the changes are available.'));
    this.problem.setText(agent?.problem ?? '');
    this.problem.toggle(!!agent?.problem);
    const current = runs.find(live);
    const stopping = this.running.contains(active);
    this.running.toggle(!!current);
    this.el.toggleClass('is-running', !!current);
    this.progress.draw(current, view.seconds);
    if (stopping && !current) this.focus();
    const waits = runs.filter(r => r.changes.some(c => c.state === 'held'));
    const count = waits.reduce((n, r) => n + r.changes.filter(c => c.state === 'held').length, 0);
    fill(this.status, [current?.id, current?.state, count, waits.at(-1)?.id, agent?.enabled, agent?.problem], () => {
      if (count) button(this.status, { text: 'Needs you ' + count, icon: 'circle-alert', action: 'waiting', cls: 'crosscheck-quiet', run: () => this.jump(waits.at(-1)!.id, true) });
      if (!current && !count) this.status.setText(statusOf(agent));
    });
    // A new result must not evict an older task while it is being read.
    const first = this.first;
    if (first) this.limit = Math.max(this.limit, runs.findIndex(r => r.id === first) + 1);
    const shown = runs.slice(0, this.limit).reverse();
    this.first = shown[0]?.id;
    this.earlier.parentElement!.toggle(runs.length > shown.length);
    const blocked = view.runs.some(live);
    this.rows.set(shown.map(run => ({ run, blocked })));
    this.passing.set(view.handoffs.filter(h => h.fromAgentId === this.id || h.to === this.id));
    this.switcher?.draw(view);
    this.task?.draw(view);
    // Stop and Undo run stay connected when hidden. Their zero position is not a scroll target.
    if (anchor?.getClientRects().length && top !== undefined && this.el.isShown()) {
      const scroll = this.el.closest<HTMLElement>('.crosscheck-desk')!;
      scroll.scrollTop += anchor.getBoundingClientRect().top - top;
    }
    return true;
  }

  focus() { this.title.focus({ preventScroll: true }); }

  /** With `compose`, at the box for the next task, where its text is checked before it can run. */
  open(target?: string, compose = false) {
    this.task?.shown();
    if (compose && this.task) {
      this.task.focus();
      this.task.el.scrollIntoView({ block: 'start' });
      this.desk.hold();
      return;
    }
    const turns = this.list.findAll('[data-turn]');
    const last = target ?? turns.at(-1)?.dataset.turn;
    if (last) this.jump(last);
    else this.task?.focus();
    this.desk.hold();
  }

  private jump(id: string, pending = false) {
    const view = this.desk.agents.get();
    const index = view.runs.filter(r => owner(r) === this.id).findIndex(r => r.id === id);
    if (index >= this.limit) { this.limit = index + 1; this.draw(view); }
    const turn = this.list.findAll('[data-turn]').find(el => el.dataset.turn === id);
    if (!turn) return;
    const to = pending ? turn.find('[data-action="review"]') ?? turn : turn;
    to.focus({ preventScroll: true });
    to.scrollIntoView({ block: 'start' });
    this.desk.hold();
  }

  private more() {
    const first = this.list.find('[data-turn]');
    const before = first?.getBoundingClientRect().top;
    this.limit += PAGE;
    this.draw(this.desk.agents.get());
    if (first && before !== undefined) {
      const scroll = this.el.closest<HTMLElement>('.crosscheck-desk')!;
      scroll.scrollTop += first.getBoundingClientRect().top - before;
      (first.previousElementSibling as HTMLElement | null)?.focus({ preventScroll: true });
    }
    this.desk.hold();
  }
}
