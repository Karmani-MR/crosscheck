import type { AgentsView } from '../../app/agents-contract';
import { arrowKeys, button } from '../dom';
import { Pane, type Desk } from './desk';

export class Overview extends Pane {
  private title: HTMLElement;
  private list = createDiv();

  constructor(desk: Desk, chats: () => void) {
    super(desk);
    this.el.addClass('crosscheck-desk-list');
    button(this.el, { text: 'Chats', icon: 'chevron-left', cls: 'crosscheck-quiet crosscheck-desk-back', run: chats });
    const bar = this.el.createDiv({ cls: 'crosscheck-pane-head' });
    this.title = bar.createEl('h1', { text: 'Agents', attr: { tabindex: '-1' } });
    button(bar, { text: 'New agent', icon: 'plus', action: 'new-agent', run: () => desk.go({ kind: 'new', id: '' }) });
    this.el.createDiv({ cls: 'crosscheck-faint', text: 'Pilot · Use a separate vault that does not sync. Keep a backup.' });
    this.el.append(this.list);
    arrowKeys(this.el);
  }

  focus() { this.title.focus(); }

  draw(view: AgentsView) {
    this.list.empty();
    for (const a of view.agents) button(this.list, { text: a.name, run: () => this.desk.go({ kind: 'task', id: a.id }) });
    for (const r of view.runs) button(this.list, { text: r.agent + ' · ' + r.task, run: () => this.desk.go({ kind: 'run', id: r.id }) });
    return true;
  }
}
