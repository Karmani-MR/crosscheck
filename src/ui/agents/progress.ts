import { Component, setIcon } from 'obsidian';
import type { AgentRun, AgentsView, AgentView } from '../../app/agents-contract';
import { markedText } from '../../hidden';
import { button, fill, plural } from '../dom';
import type { Desk } from './desk';

export const RUN_STATES: Record<AgentRun['state'], string> = {
  working: 'Working', changing: 'Changing notes', done: 'Done', 'needs-you': 'Needs you', stopped: 'Stopped', failed: 'Failed', interrupted: 'Cut off',
};
export const live = (run: AgentRun) => run.state === 'working' || run.state === 'changing';
export const owner = (run: AgentRun) => run.agentId || 'receipt:' + run.id;
export function statusOf(agent?: AgentView) {
  return !agent ? 'Archived' : !agent.enabled ? 'Turned off' : agent.problem ? 'Unavailable' : 'Idle';
}
const format = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const time = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
export const when = (at: number, short = false) => short && new Date().toDateString() === new Date(at).toDateString() ? time.format(at) : format.format(at);

/** Only the first line takes space. Screen readers get the whole task. */
export function taskTitle(title: HTMLElement, task: string) {
  fill(title, task, () => {
    const text = markedText(task) || 'Task not recorded';
    const first = text.split(/\r?\n/, 1)[0]!;
    title.addClass('crosscheck-task-title');
    title.appendText(first);
    if (first.length < text.length) title.createSpan({ cls: 'crosscheck-unseen', text: ' ' + text.slice(first.length).trimStart() });
  });
}

export const runDetails = (run: AgentRun, outcome: string) =>
  [markedText(run.agent), when(run.startedAt, true), markedText(outcome)].join(' · ');

/** One set of status marks, for the counts at the top, the section headings and the agent rows. */
export type Badge = 'needs' | 'working' | 'done' | 'failed' | 'idle';
export function badge(el: HTMLElement, state: Badge) {
  el.addClass('crosscheck-badge');
  el.dataset.state = state;
}

export function icon(parent: HTMLElement, name: string) {
  const el = parent.createSpan({ cls: 'crosscheck-icon', attr: { 'aria-hidden': 'true' } });
  setIcon(el, name);
  return el;
}

export function disclosure(parent: HTMLElement, text: string) {
  const details = parent.createEl('details', { cls: 'crosscheck-disclosure' });
  const summary = details.createEl('summary');
  icon(summary, 'chevron-right');
  summary.createSpan({ text });
  return { details, summary };
}

export function section(parent: HTMLElement, text: string, state?: Badge) {
  const el = parent.createEl('section', { cls: 'crosscheck-section' });
  const heading = el.createEl('h2', { text });
  const count = heading.createSpan({ cls: 'crosscheck-count' });
  if (state) badge(count, state);
  const body = el.createDiv();
  return { el, body, show(n: number, settled = 0) {
    el.toggle(n + settled > 0);
    heading.firstChild!.nodeValue = !n && settled ? 'Reviewed' : text;
    count.setText(String(n || settled));
  } };
}

export const BLOCKED = 'Review now. Approve, leave out or undo when no teammate is working.';

export class Progress extends Component {
  private row: HTMLElement;
  private name: HTMLElement;
  private what: HTMLElement;
  private elapsed: HTMLElement;
  private hint: HTMLElement;
  private stop: HTMLButtonElement;
  private run?: AgentRun;
  private clear?: () => void;

  constructor(parent: HTMLElement, private desk: Desk, private overview = false) {
    super();
    this.row = parent.createDiv({ cls: 'crosscheck-agent-line crosscheck-running' });
    const link = overview ? button(this.row, { text: '', run: () => { if (this.run) desk.go({ kind: 'run', id: this.run.id }); } }) : this.row.createDiv();
    link.addClass('crosscheck-row-link');
    icon(link, 'loader-circle');
    const info = link.createSpan({ cls: 'crosscheck-info' });
    this.name = info.createEl('strong');
    this.what = info.createSpan({ cls: 'crosscheck-faint' });
    const actions = this.row.createDiv({ cls: 'crosscheck-row-actions' });
    this.hint = actions.createSpan({ cls: 'crosscheck-unseen' });
    this.elapsed = actions.createSpan({ cls: 'crosscheck-elapsed' });
    this.stop = button(actions, { text: 'Stop', action: 'stop', run: () => {
      if (this.run && !this.run.stopping) this.desk.agents.stop(this.run.id);
    } });
  }

  onload() {
    this.register(this.row.onWindowMigrated(() => { this.clear?.(); if (this.run) this.clock(); }));
    this.register(() => this.pause());
  }

  draw(run: AgentRun | undefined, seconds: AgentsView['seconds']) {
    this.run = run;
    if (!run) { this.pause(); return; }
    if (this.overview) this.row.firstElementChild!.setAttribute('data-place', 'run:' + run.id);
    const activity = run.stopping ? 'Stopping' : run.activity || RUN_STATES[run.state];
    if (this.overview) taskTitle(this.name, run.task);
    else this.name.setText(activity);
    if (this.overview) fill(this.what, [run.id, activity, run.written, run.stopping], () => {
      this.what.appendText(runDetails(run, activity));
      if (run.state === 'changing') for (const path of run.written) this.what.createDiv({ text: 'Written: ' + path });
      if (run.stopping && run.state === 'changing') this.what.createDiv({ text: 'A change already under way may finish.' });
    });
    this.hint.setText(`Time so far. It gives up after ${plural(seconds / 60, 'minute')}.`);
    this.stop.setAttr('aria-disabled', String(run.stopping));
    this.stop.lastElementChild!.setText(run.stopping ? 'Stopping' : 'Stop');
    this.tick();
    if (!this.clear) this.clock();
  }

  pause() { this.clear?.(); this.clear = undefined; this.run = undefined; }

  private clock() {
    const win = this.row.win, id = win.setInterval(() => this.tick(), 1000);
    this.clear = () => win.clearInterval(id);
  }

  private tick() {
    if (!this.run) return;
    const seconds = Math.max(0, Math.floor((Date.now() - this.run.startedAt) / 1000));
    this.elapsed.setText(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`);
  }
}
