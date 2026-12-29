import { ItemView, type WorkspaceLeaf } from 'obsidian';
import type { Agents, AgentsView } from '../../app/agents-contract';
import { Row, Rows, arrowKeys, button, fill } from '../dom';
import type { AgentDrafts, Desk, Pane, Place } from './desk';
import { AgentForm } from './form';
import { RUN_STATES, RunPane, live, when } from './run';
import { TaskPane } from './task';

export const AGENTS_VIEW = 'crosscheck-agents';
export const AGENTS_ICON = 'bot';

interface Entry { place: Place; title: string; why: string; working: boolean }

/** The list of agents and runs, and one of them open beside it. */
export class CrosscheckAgentsView extends ItemView implements Desk {
  private offScreen!: HTMLElement;
  private frame!: HTMLElement;
  private problems!: HTMLElement;
  private main!: HTMLElement;
  private none!: HTMLElement;
  private live!: HTMLElement;
  private lists: { el: HTMLElement; rows: Rows<Entry> }[] = [];
  private panes = new Map<string, Pane>();
  private place?: Place;

  constructor(leaf: WorkspaceLeaf, readonly agents: Agents, readonly drafts: AgentDrafts) { super(leaf); }
  getViewType() { return AGENTS_VIEW; }
  getIcon() { return AGENTS_ICON; }
  getDisplayText() { return 'Agents'; }

  async onOpen() {
    const root = this.contentEl;
    root.addClass('crosscheck-view');
    this.offScreen = root.createDiv({ cls: 'crosscheck-start' });
    this.frame = root.createDiv({ cls: 'crosscheck-desk' });
    const nav = this.frame.createEl('nav', { cls: 'crosscheck-list crosscheck-desk-list' });
    const bar = nav.createDiv({ cls: 'crosscheck-list-bar' });
    button(bar, { text: 'New agent', icon: 'plus', action: 'new-agent', run: () => this.go({ kind: 'new', id: '' }) });
    this.problems = nav.createDiv();
    for (const title of ['Agents', 'Runs']) {
      const el = nav.createEl('section', { cls: 'crosscheck-list-group' });
      el.createEl('h3', { cls: 'crosscheck-heading', text: title });
      this.lists.push({ el, rows: this.addChild(new Rows<Entry>(el.createDiv(), e => `${e.place.kind}:${e.place.id}`, () => new EntryRow(this))) });
    }
    arrowKeys(nav);
    this.main = this.frame.createDiv({ cls: 'crosscheck-desk-main' });
    button(this.main, { text: 'All agents', icon: 'arrow-left', cls: 'crosscheck-quiet crosscheck-desk-back', run: () => { this.frame.removeClass('is-open'); this.toList(); } });
    this.none = this.main.createDiv({ cls: 'crosscheck-pane' });
    this.none.createEl('h2', { text: 'Give a job once, then run it when you need it' });
    this.none.createDiv({ text: 'An agent gets a task and the notes you choose. It changes them without asking about each step. You see every line it changed and can undo it. Moves, deletions and removed lines wait for you.' });
    button(this.none.createDiv({ cls: 'crosscheck-actions' }), { text: 'New agent', cls: 'crosscheck-main', run: () => this.go({ kind: 'new', id: '' }) });
    this.live = root.createDiv({ cls: 'crosscheck-live', attr: { 'aria-live': 'polite' } });
    this.register(this.agents.subscribe(() => this.draw()));
    this.draw();
  }

  private toList() { (this.frame.find('.crosscheck-desk-list .is-active') ?? this.frame.find('.crosscheck-desk-list button')).focus(); }
  say(message: string) { this.live.setText(message); }

  go(place?: Place) {
    this.place = place;
    this.frame.toggleClass('is-open', !!place);
    this.draw();
    // Forms that were saved or left start afresh next time.
    for (const [key, pane] of this.panes) if (pane instanceof AgentForm && !this.drafts.forms.has(key)) this.drop(key);
    // A narrow tab shows the list now.
    if (!this.main.isShown()) { this.toList(); return; }
    if (!this.place) { this.none.find('button').focus(); return; }
    const pane = this.panes.get(keyOf(this.place));
    pane?.shown();
    pane?.focus();
  }

  private draw() {
    const view = this.agents.get();
    this.offScreen.toggle(!view.on);
    this.frame.toggle(view.on);
    fill(this.offScreen, !view.on && view.problem, () => {
      if (view.on) return;
      const box = this.offScreen.createDiv({ cls: 'crosscheck-start-box' });
      box.createEl('h2', { text: 'Agents are a pilot, and turned off' });
      box.createDiv({ text: 'Turn them on in the settings of Crosscheck, under "Agents (pilot)". Use a separate vault that is not synced.' });
      if (view.problem) box.createDiv({ cls: 'crosscheck-error', text: view.problem });
    });
    if (!view.on) return;
    fill(this.problems, view.historyProblems, () => { for (const text of view.historyProblems) this.problems.createDiv({ cls: 'crosscheck-error crosscheck-desk-problem', text }); });
    const entries: Entry[][] = [
      view.agents.map(a => ({ place: { kind: 'task', id: a.id }, title: a.name, why: a.problem || a.job, working: false })),
      view.runs.map(r => ({ place: { kind: 'run', id: r.id }, title: r.task.split('\n')[0] || 'A run', why: `${r.agent} · ${RUN_STATES[r.state]} · ${when(r.startedAt)}`, working: live(r) })),
    ];
    this.lists.forEach(({ el, rows }, i) => { rows.set(entries[i]!); el.toggle(entries[i]!.length > 0); });
    this.arrange(view);
  }

  // Obsidian has an `open` of its own on every view.
  /** Keeps the place that is open, or finds another when it is gone. */
  private arrange(view: AgentsView) {
    for (const [key, pane] of this.panes) if (!pane.draw(view)) this.drop(key);
    if (this.place && !this.make(this.place, view)) this.place = undefined;
    if (!this.place) {
      const run = view.runs.find(live), agent = view.agents[0];
      const best: Place | undefined = run ? { kind: 'run', id: run.id } : agent && { kind: 'task', id: agent.id };
      if (best && this.make(best, view)) this.place = best;
    }
    const key = this.place && keyOf(this.place);
    for (const [name, pane] of this.panes) pane.el.toggle(name === key);
    this.none.toggle(!this.place);
    for (const el of this.frame.findAll('[data-place]')) {
      const on = el.dataset.place === key;
      el.toggleClass('is-active', on);
      if (on) el.setAttr('aria-current', 'true'); else el.removeAttribute('aria-current');
    }
  }

  private make(place: Place, view: AgentsView) {
    const key = keyOf(place), known = this.panes.get(key);
    if (known) return true;
    const pane = place.kind === 'run' ? new RunPane(this, place.id) : place.kind === 'task' ? new TaskPane(this, place.id) : new AgentForm(this, place);
    this.addChild(pane);
    this.main.append(pane.el);
    this.panes.set(key, pane);
    if (pane.draw(view)) return true;
    this.drop(key);
    return false;
  }

  private drop(key: string) {
    const pane = this.panes.get(key);
    if (!pane) return;
    this.panes.delete(key);
    this.removeChild(pane);
    pane.el.remove();
  }
}

const keyOf = ({ kind, id }: Place) => `${kind}:${id}`;

class EntryRow extends Row<Entry> {
  readonly el = createEl('button', { cls: 'crosscheck-entry', attr: { type: 'button' } });
  private place?: Place;
  constructor(private desk: Desk) { super(); }
  onload() { this.el.addEventListener('click', () => { if (this.place) this.desk.go(this.place); }); }
  draw(entry: Entry) {
    this.place = entry.place;
    this.el.dataset.place = keyOf(entry.place);
    fill(this.el, entry, () => {
      this.el.createSpan({ cls: 'crosscheck-entry-title', text: entry.title });
      if (!entry.why) return;
      const why = this.el.createSpan({ cls: 'crosscheck-entry-why' });
      if (entry.working) why.createSpan({ cls: 'crosscheck-ring', attr: { 'aria-hidden': 'true' } });
      why.createSpan({ text: entry.why });
    });
  }
}
