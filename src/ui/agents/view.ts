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
  private active?: string;

  constructor(leaf: WorkspaceLeaf, readonly agents: Agents, readonly drafts: AgentDrafts, readonly models: Desk['models'], private chats: () => void) { super(leaf); }
  getViewType() { return AGENTS_VIEW; }
  getIcon() { return AGENTS_ICON; }
  getDisplayText() { return 'Agents'; }

  async onOpen() {
    const root = this.contentEl;
    root.addClasses(['crosscheck-view', 'crosscheck-clean']);
    this.offScreen = root.createDiv({ cls: 'crosscheck-start' });
    this.frame = root.createDiv({ cls: 'crosscheck-desk' });
    this.guard = new ActionGuard(this.frame);
    const sheet = this.frame.createDiv({ cls: 'crosscheck-sheet' });
    this.problems = sheet.createDiv();
    this.overview = this.addChild(new Overview(this, this.chats));
    sheet.append(this.overview.el);
    this.main = sheet.createDiv({ cls: 'crosscheck-desk-main' });
    this.back = button(this.main, { text: 'Agents', icon: 'chevron-left', action: 'back', cls: 'crosscheck-quiet crosscheck-desk-back', run: () => this.go() });
    this.status = root.createDiv({ cls: 'crosscheck-live', attr: { 'aria-live': 'polite' } });
    this.register(this.agents.subscribe(() => this.draw()));
    this.draw();
  }

  say(message: string) { this.status.setText(message); }
  hold() { this.guard.hold(); }

  go(place?: Place) {
    const target = place?.kind === 'run' ? place.id : undefined;
    if (target) {
      const view = this.agents.get(), run = view.runs.find(r => r.id === target);
      if (!run) return;
      place = { kind: view.agents.some(a => a.id === run.agentId) ? 'task' : 'archive', id: owner(run) };
    }
    if (!this.place && place) {
      this.scroll = this.frame.scrollTop;
      this.from = this.overview.el.findAll('button').find(b => b === this.frame.doc.activeElement);
    }
    this.place = place;
    this.draw();
    if (!this.place) {
      this.frame.scrollTop = this.scroll;
      if (this.from?.isConnected && this.from.isShown()) this.from.focus();
      else this.overview.focus();
      return;
    }
    this.frame.scrollTop = 0;
    const pane = this.panes.get(keyOf(this.place));
    if (pane instanceof ThreadPane) { pane.open(target); return; }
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
    if (!view.on) { this.overview.pause(); return; }
    const previous = this.active && view.runs.find(r => r.id === this.active);
    this.active = view.runs.find(live)?.id;
    const hadStop = this.frame.doc.activeElement?.getAttribute('data-action') === 'stop' && this.frame.contains(this.frame.doc.activeElement);
    const problems = [view.problem, ...view.historyProblems].filter(Boolean);
    fill(this.problems, problems, () => { for (const text of problems) this.problems.createDiv({ cls: 'crosscheck-error crosscheck-desk-problem', text }); });
    this.arrange(view);
    this.hold();
    if (previous && !live(previous)) {
      this.say(`${previous.agent}: ${RUN_STATES[previous.state]}. ${previous.message}`);
      if (hadStop && !this.place) this.overview.focus();
    }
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
