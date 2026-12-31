import type { ListGroup, ListRow } from '../context/contract';
import { button, fill } from './dom';

/** What goes with the question besides the chat, one group for each source. It only draws: every press goes to the group that is there by then. */
export class ContextList {
  readonly el = createDiv({ cls: 'crosscheck-context', attr: { 'data-cc': 'context' } });
  private groups: ListGroup[] = [];
  /** `away` is called when the button that had the focus is gone. */
  constructor(private away: () => void) {}

  set(groups: ListGroup[]) {
    this.groups = groups;
    const { el } = this, buttons = () => el.findAll('button'), at = buttons().indexOf(el.doc.activeElement as HTMLElement);
    fill(el, groups, () => { for (const group of groups) this.draw(group); });
    if (at < 0 || el.contains(el.doc.activeElement)) return;
    const next = buttons()[at] ?? buttons().at(-1);
    if (next) next.focus({ preventScroll: true }); else this.away();
  }

  private draw({ id, label, rows, say, actions = [] }: ListGroup) {
    const box = this.el.createDiv({ cls: 'crosscheck-context-group', attr: { role: 'group', 'aria-label': label, 'data-group': id } });
    const head = box.createDiv({ cls: 'crosscheck-context-head' }), count = rows.filter(row => row.state === 'included').length;
    head.createSpan({ cls: 'crosscheck-context-label', text: count ? `${label} · ${count}` : label });
    if (say) head.createSpan({ text: say, attr: { 'data-cc': 'context-say' } });
    actions.forEach((action, i) => this.press(head, action.label, () => this.group(id)?.actions?.[i]?.run()).setAttr('data-cc', `context-action-${i}`));
    for (const [state, title] of [['included', 'Goes with your question'], ['left-out', 'Left out']] as const) this.part(box, id, title, rows.filter(row => row.state === state));
  }

  private part(box: HTMLElement, id: string, title: string, rows: ListRow[]) {
    if (!rows.length) return;
    box.createDiv({ cls: 'crosscheck-context-part', text: title });
    const all = box.createEl('ul', { attr: { 'aria-label': title } });
    for (const { key, name, reason, state, say, remove, add } of rows) {
      const row = all.createEl('li', { attr: { 'data-state': state, 'data-key': key } }), now = () => this.group(id)?.rows.find(it => it.key === key);
      const words = row.createDiv();
      this.press(words, name, () => now()?.open()).setAttr('data-cc', 'context-open');
      words.createDiv({ text: say ?? reason });
      if (remove) this.press(row, 'Remove', () => now()?.remove?.(), `Remove ${name}`).setAttr('data-cc', 'context-remove');
      if (add) this.press(row, 'Add', () => now()?.add?.(), `Add ${name}`).setAttr('data-cc', 'context-add');
    }
  }

  private group(id: string) { return this.groups.find(it => it.id === id); }

  /** A click leaves the cursor in the question. */
  private press(parent: HTMLElement, text: string, run: () => void, label?: string) {
    const el = button(parent, { text, label, cls: 'crosscheck-text', once: true, run });
    el.addEventListener('mousedown', event => event.preventDefault());
    return el;
  }
}
