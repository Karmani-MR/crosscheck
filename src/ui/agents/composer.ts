import { Component } from 'obsidian';
import type { AgentsView, AgentView } from '../../app/agents-contract';
import { button, fill } from '../dom';
import { avatar, faceOf } from './avatar';
import type { Desk } from './desk';
import { TaskPane } from './task';

const usable = (agent: AgentView) => agent.enabled && !agent.problem;
/** `@Name ` at the start. The longest name first, so `@Notes helper` is not read as `@Notes`. */
function mention(text: string, agents: AgentView[]) {
  if (!text.startsWith('@')) return;
  const lower = text.toLowerCase();
  const agent = [...agents].sort((a, b) => b.name.length - a.name.length)
    .find(a => lower.startsWith('@' + a.name.toLowerCase()) && /^\s/.test(text.slice(a.name.length + 1)));
  return agent && { agent, rest: text.slice(agent.name.length + 1).replace(/^\s+/, '') };
}

/**
 * The box at the bottom of the team feed. One task box per agent, so each keeps its own words, notes and checked text,
 * and everything that goes out is shown by the same task box as in the agent's thread.
 */
export class Composer extends Component {
  readonly el = createDiv({ cls: 'crosscheck-composer-box' });
  private to = this.el.createDiv({ cls: 'crosscheck-chips', attr: { role: 'group', 'aria-label': 'Send to' } });
  private suggest = this.el.createDiv({ cls: 'crosscheck-suggest', attr: { role: 'group', 'aria-label': 'Teammates' } });
  private box = this.el.createDiv();
  private panes = new Map<string, TaskPane>();
  private current = '';
  private view?: AgentsView;

  constructor(private desk: Desk, private sent: () => void) {
    super();
    this.suggest.hide();
    this.el.addEventListener('input', event => {
      if ((event.target as HTMLElement).dataset.field === 'task') this.typed();
    });
    this.el.addEventListener('keydown', event => {
      if (event.key === 'Escape' && this.suggest.isShown()) { event.preventDefault(); this.suggest.hide(); this.pane?.focus(); }
      if (event.key === 'ArrowDown' && this.suggest.isShown() && (event.target as HTMLElement).dataset.field === 'task') {
        event.preventDefault();
        this.suggest.find('button')?.focus();
      }
    });
  }

  private get pane() { return this.panes.get(this.current); }

  draw(view: AgentsView) {
    this.view = view;
    this.el.toggle(!!view.agents.length);
    for (const [id, pane] of this.panes) {
      if (view.agents.some(a => a.id === id)) continue;
      this.panes.delete(id);
      this.removeChild(pane);
      pane.el.remove();
    }
    if (!view.agents.some(a => a.id === this.current)) {
      const typed = view.agents.find(a => this.desk.drafts.tasks.get(a.id)?.some(d => d.task.trim()));
      this.current = (typed ?? view.agents.find(usable) ?? view.agents[0])?.id ?? '';
    }
    fill(this.to, [view.agents.map(a => [a.id, a.name, usable(a)]), this.current], () => {
      this.to.createSpan({ cls: 'crosscheck-faint', text: 'To' });
      for (const agent of view.agents) {
        const chip = button(this.to, { text: '', cls: 'crosscheck-chip', action: 'to', run: () => {
          this.choose(agent.id);
          this.to.find(`[data-agent="${agent.id}"]`)?.focus();
        } });
        chip.dataset.agent = agent.id;
        chip.setAttr('aria-pressed', String(agent.id === this.current));
        avatar(chip.createSpan(), faceOf(view, agent.id, agent.name));
        chip.createSpan({ text: agent.name });
      }
    });
    if (this.current) this.show(view);
  }

  private show(view: AgentsView) {
    let pane = this.pane;
    if (!pane) {
      // Permissions and the agent's menu are in its own thread; here they stay out of sight.
      pane = this.addChild(new TaskPane(this.desk, this.current, createDiv(), createDiv(), { sent: this.sent }));
      this.panes.set(this.current, pane);
      this.box.append(pane.el);
    }
    for (const [id, other] of this.panes) other.el.toggle(id === this.current);
    pane.draw(view);
  }

  /** The words come along, unless the other agent already has some of its own. Nothing typed is thrown away. */
  private choose(id: string, text?: string) {
    const view = this.view!, from = this.pane;
    const words = text ?? from?.text ?? '';
    if (id === this.current) { if (text !== undefined) from?.setText(text); return; }
    this.current = id;
    this.draw(view);
    const to = this.pane!;
    if (words) {
      if (!to.text.trim()) { to.setText(words); from?.setText(''); }
      else if (text !== undefined) to.setText(to.text + '\n' + words);
    }
    // "@Name " has done its work and does not stay behind, with or without words after it.
    if (text !== undefined) from?.setText('');
    this.desk.hold();
  }

  private typed() {
    const view = this.view!, text = this.pane?.text ?? '';
    const found = mention(text, view.agents);
    if (found) {
      this.suggest.hide();
      this.choose(found.agent.id, found.rest);
      this.pane!.focus();
      this.desk.say('To ' + found.agent.name);
      return;
    }
    const part = /^@([^\n]*)$/.exec(text)?.[1]?.toLowerCase();
    const matches = part === undefined ? [] : view.agents.filter(a => a.name.toLowerCase().startsWith(part));
    this.suggest.toggle(!!matches.length);
    this.suggest.empty();
    for (const agent of matches) {
      const pick = button(this.suggest, { text: '', cls: 'crosscheck-quiet', action: 'mention', run: () => {
        this.suggest.hide();
        // Only the "@part" goes, from the box it was typed in. The picked agent keeps its own words.
        this.pane!.setText('');
        this.choose(agent.id, '');
        this.pane!.focus();
        this.desk.say('To ' + agent.name);
      } });
      avatar(pick.createSpan(), faceOf(view, agent.id, agent.name));
      pick.createSpan({ text: agent.name });
    }
  }
}
