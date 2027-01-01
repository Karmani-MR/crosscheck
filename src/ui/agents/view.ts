import { ItemView, type WorkspaceLeaf } from 'obsidian';
import type { Agents, AgentsView } from '../../app/agents-contract';
import { button, fill } from '../dom';
import type { AgentDrafts, Desk, Pane, Place } from './desk';
import { AgentForm } from './form';
import { ActionGuard } from './guard';
import { Overview } from './overview';
import { ThreadPane } from './thread';
import { live, owner, RUN_STATES } from './progress';

export const AGENTS_VIEW = 'crosscheck-agents';
export const AGENTS_ICON = 'bot';

export class CrosscheckAgentsView extends ItemView implements Desk {
  private offScreen!: HTMLElement;
  private frame!: HTMLElement;
  private guard!: ActionGuard;
  private problems!: HTMLElement;
  private main!: HTMLElement;
  private back!: HTMLElement;
  private overview!: Overview;
  private status!: HTMLElement;
  private panes = new Map<string, Pane>();
  private place?: Place;
  private from?: HTMLElement;
  private scroll = 0;
  private running: string[] = [];
  /** What the actions on screen stand for: a press begun for one state must not count for another. */
  private stands = '';

  constructor(leaf: WorkspaceLeaf, readonly agents: Agents, readonly drafts: AgentDrafts, readonly models: Desk['models'], private chats: () => void, readonly help?: Desk['help']) { super(leaf); }
  getViewType() { return AGENTS_VIEW; }
  getIcon() { return AGENTS_ICON; }
  getDisplayText() { return 'Teammates'; }

  async onOpen() {
    const root = this.contentEl;
    root.addClasses(['crosscheck-view', 'crosscheck-clean']);
    this.offScreen = root.createDiv({ cls: 'crosscheck-start' });
    this.frame = root.createDiv({ cls: 'crosscheck-desk' });
    this.guard = new ActionGuard(this.frame, message => this.say(message));
    const sheet = this.frame.createDiv({ cls: 'crosscheck-sheet' });
    this.problems = sheet.createDiv();
    this.overview = this.addChild(new Overview(this, this.chats));
    sheet.append(this.overview.el);
    this.main = sheet.createDiv({ cls: 'crosscheck-desk-main' });
    this.back = button(this.main, { text: 'Teammates', icon: 'chevron-left', action: 'back', cls: 'crosscheck-quiet crosscheck-desk-back', run: () => this.go() });
    this.status = root.createDiv({ cls: 'crosscheck-live', attr: { 'aria-live': 'polite' } });
    this.register(this.agents.subscribe(() => this.draw()));
    const { help } = this;
    if (help) {
      let review = help.store.get().settings.review;
      this.register(help.store.subscribe(() => {
        const now = help.store.get().settings.review;
        if (now !== review) { review = now; this.draw(); }
      }));
    }
    this.draw();
  }

  say(message: string) { this.status.setText(message); }
  hold() { this.guard.hold(); }
  steady(work: () => void, changed = () => false) { this.guard.steady(work, changed); }
  redraw() { this.draw(); }

  go(place?: Place) {
    const target = place?.kind === 'run' ? place.id : undefined;
    if (target) {
      const view = this.agents.get(), run = view.runs.find(r => r.id === target);
      if (!run) return;
      place = { kind: view.agents.some(a => a.id === run.agentId) ? 'task' : 'archive', id: owner(run) };
    }
    if (!this.place && place) {
      this.scroll = this.overview.top;
      this.from = this.overview.el.findAll('button').find(b => b === this.frame.doc.activeElement);
    }
    this.place = place;
    this.draw();
    if (!this.place) {
      this.overview.top = this.scroll;
      if (this.from?.isConnected && this.from.isShown()) this.from.focus();
      else this.overview.focus();
      return;
    }
    this.frame.scrollTop = 0;
    const pane = this.panes.get(keyOf(this.place));
    if (pane instanceof ThreadPane) { pane.open(target, this.place.compose); return; }
    pane?.shown();
    pane?.focus();
  }

  private draw() {
    // Not the activity, the clock or the notes written so far: those change all the time while an agent works.
    this.steady(() => this.paint(), () => {
      const view = this.agents.get(), { on, agents, runs, most } = view, before = this.stands;
      this.stands = JSON.stringify([on, this.place, agents, most, runs.map(r => [r.id, r.state, r.version, r.leftOut]), view.handoffs.map(h => [h.id, h.problem])]);
      return this.stands !== before;
    });
  }

  private paint() {
    const view = this.agents.get();
    this.offScreen.toggle(!view.on);
    this.frame.toggle(view.on);
    fill(this.offScreen, !view.on && view.problem, () => {
      if (view.on) return;
      const box = this.offScreen.createDiv({ cls: 'crosscheck-start-box' });
      box.createEl('h2', { text: 'Teammates are a pilot, and turned off' });
      box.createDiv({ text: 'Turn them on in the settings of Crosscheck, under "Teammates (pilot)". Use a separate vault that is not synced.' });
      if (view.problem) box.createDiv({ cls: 'crosscheck-error', text: view.problem });
    });
    if (!view.on) { this.overview.pause(); return; }
    const over = view.runs.filter(r => this.running.includes(r.id) && !live(r));
    this.running = view.runs.filter(live).map(r => r.id);
    const problems = [view.problem, ...view.historyProblems].filter(Boolean);
    fill(this.problems, problems, () => { for (const text of problems) this.problems.createDiv({ cls: 'crosscheck-error crosscheck-desk-problem', text }); });
    this.arrange(view);
    if (over.length) this.say(over.map(r => `${r.agent}: ${RUN_STATES[r.state]}. ${r.message}`).join(' '));
  }

  private arrange(view: AgentsView) {
    // Keep this tab's task draft, but not the diff of every run ever opened.
    const here = this.place && keyOf(this.place);
    for (const [key, pane] of this.panes) {
      if (pane instanceof ThreadPane && key !== here) {
        pane.pause();
        if (pane.archived || !view.agents.some(a => a.id === pane.id)) this.drop(key);
      } else if (!pane.draw(view)) this.drop(key);
    }
    if (this.place && !this.make(this.place, view)) this.place = undefined;
    for (const [key, pane] of this.panes) pane.el.toggle(!!this.place && key === here);
    this.main.toggle(!!this.place);
    this.frame.toggleClass('is-team', !this.place);
    this.back.toggle(this.place?.kind !== 'task' && this.place?.kind !== 'archive');
    this.overview.el.toggle(!this.place);
    if (!this.place) this.overview.draw(view);
    else this.overview.pause();
  }

  private make(place: Place, view: AgentsView) {
    const key = keyOf(place), known = this.panes.get(key);
    if (known) return true;
    const pane = place.kind === 'archive' || place.kind === 'task' ? new ThreadPane(this, place.id, place.kind === 'archive') : new AgentForm(this, place);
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
