import type { ListGroup, ListRow } from '../context/contract';
import { button, fill } from './dom';

export interface Chips { notes: string[]; memory: string }
/** The memories of a block, without the lines around them. */
export const inside = (block: string) => block.split('\n').slice(1, -1).join('\n');

/** What goes with the question besides the chat, one group for each source. It only draws: every press goes to the group that is there by then. */
export class ContextList {
  readonly el = createDiv({ cls: 'crosscheck-context', attr: { 'data-cc': 'context' } });
  private groups: ListGroup[] = [];
  private memory = '';
  /** Which of the compact line's two details are open. */
  private more = false;
  private memories = false;
  /** What the chips name, and since when. */
  private named = '';
  private since = 0;
  /** `away` is called when the button that had the focus is gone. */
  constructor(private away: () => void, private compact: () => boolean = () => false) {}

  /** The memory block that goes along, for its chip in the compact line. */
  setMemory(block: string) { if (block === this.memory) return; this.memory = block; this.set(this.groups); }

  set(groups: ListGroup[]) {
    this.groups = groups;
    const compact = this.compact();
    const { el } = this, buttons = () => el.findAll('button'), at = buttons().indexOf(el.doc.activeElement as HTMLElement);
    el.toggleClass('is-compact', compact);
    fill(el, [groups, compact, compact && [this.memory, this.more, this.memories]], () => { if (compact) this.line(); else for (const group of groups) this.draw(group); });
    const named = JSON.stringify(this.names());
    if (named !== this.named) { this.named = named; this.since = Date.now(); }
    if (at < 0 || el.contains(el.doc.activeElement)) return;
    const next = buttons()[at] ?? buttons().at(-1);
    if (next) next.focus({ preventScroll: true }); else this.away();
  }

  private names() {
    return { notes: this.groups.flatMap(group => group.rows.filter(row => row.state === 'included').map(row => row.key)).sort(), memory: inside(this.memory) };
  }

  /** What the chips have named for at least this long. Nothing, if they only just came or are not on screen. */
  stood(moment: number): Chips {
    return this.el.isShown() && Date.now() - this.since >= moment ? this.names() : { notes: [], memory: '' };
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

  /** "Using: About me ×  ·  4 left out". Reasons, adding and the rest wait behind "left out". */
  private line() {
    const rows = this.groups.flatMap(group => group.rows.map(row => ({ ...row, group: group.id })));
    const used = rows.filter(row => row.state === 'included'), left = rows.filter(row => row.state === 'left-out');
    const count = this.memory ? this.memory.split('\n').length - 2 : 0;
    const line = this.el.createDiv({ cls: 'crosscheck-using', attr: { role: 'group', 'aria-label': 'What goes with your question' } });
    const find = (group: string, key: string) => () => this.group(group)?.rows.find(it => it.key === key);
    if (used.length || count > 0) line.createSpan({ cls: 'crosscheck-using-label', text: 'Using:' });
    for (const { key, name, group, say, remove } of used) {
      const chip = line.createSpan({ cls: 'crosscheck-using-chip', attr: { 'data-state': 'included', 'data-key': key } }), now = find(group, key);
      const open = this.press(chip, name, () => now()?.open());
      open.setAttr('data-cc', 'context-open');
      if (say) open.title = say;
      if (remove) this.press(chip, '×', () => now()?.remove?.(), `Remove ${name}`).setAttr('data-cc', 'context-remove');
    }
    if (count > 0) {
      const chip = line.createSpan({ cls: 'crosscheck-using-chip' });
      const show = this.press(chip, count === 1 ? '1 memory' : `${count} memories`, () => { this.memories = !this.memories; this.set(this.groups); });
      show.setAttr('data-cc', 'context-memory');
      show.setAttr('aria-expanded', String(this.memories));
    }
    const add = this.groups.flatMap(group => (group.actions ?? []).map((action, i) => ({ ...action, i, group: group.id }))).filter(it => it.label === 'Add a note' || it.label === 'Try again');
    if (left.length) {
      const more = this.press(line, `${left.length} left out`, () => { this.more = !this.more; this.set(this.groups); });
      more.setAttr('data-cc', 'context-more');
      more.setAttr('aria-expanded', String(this.more));
    }
    // No list at all: a quiet way to the reason and the settings, not a paragraph.
    for (const group of this.groups) if (!group.rows.length && group.say && group.actions?.[0]?.label === 'Choose what may be used') {
      const off = this.press(line, 'No notes', () => this.group(group.id)?.actions?.[0]?.run(), `${group.say} Choose what may be used`);
      off.title = group.say;
      off.setAttr('data-cc', 'context-off');
    }
    for (const { group, i, label } of add) this.press(line, label === 'Add a note' ? '+ Add a note' : label, () => this.group(group)?.actions?.[i]?.run()).setAttr('data-cc', `context-action-${i}`);
    if (this.memories && count > 0) this.el.createEl('pre', { cls: 'crosscheck-using-memory', text: inside(this.memory), attr: { tabindex: '0', 'aria-label': 'Memories that go along' } });
    if (!this.more || !left.length) return;
    const all = this.el.createEl('ul', { cls: 'crosscheck-using-left', attr: { 'aria-label': 'Left out' } });
    for (const { key, name, group, reason, say, add: take } of left) {
      const row = all.createEl('li', { attr: { 'data-state': 'left-out', 'data-key': key } }), now = find(group, key), words = row.createDiv();
      this.press(words, name, () => now()?.open()).setAttr('data-cc', 'context-open');
      words.createDiv({ text: say ?? reason });
      if (take) this.press(row, 'Add', () => now()?.add?.(), `Add ${name}`).setAttr('data-cc', 'context-add');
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
