import type { AgentChange, AgentRun } from '../../app/agents-contract';
import { Row, button, fill, named } from '../dom';
import type { Desk } from './desk';
import { icon } from './progress';
import { RunActions, lock } from './run-actions';
import { compare, gather, reveal, type Line } from './lines';

const DONE = { append: 'Changed', replace: 'Changed', create: 'Created', move: 'Moved', delete: 'Moved to the trash' };
const WAITS = { append: 'Wants to change', replace: 'Wants to change', create: 'Wants to create', move: 'Wants to move', delete: 'Wants to move to the trash' };
const NOT_DONE: Partial<Record<AgentChange['state'], string>> = { ready: 'Not started', conflict: 'Skipped', stopped: 'Not done', undone: 'Undone', interrupted: 'Cut off', 'left-out': 'Left out' };
const STEPS: Record<AgentChange['steps'][number]['state'], string> = {
  planned: 'not done', writing: 'cut off', done: 'done', undoing: 'cut off while undoing', undone: 'undone', conflict: 'skipped', uncertain: 'not certain, check this note',
};

export function pathOf({ kind, steps: [first, second] }: AgentChange) {
  return kind === 'move' && second ? second.path + ' to ' + first!.path : first?.path ?? '';
}

export function labelOf({ kind, state, steps }: AgentChange) {
  if (state === 'held') return WAITS[kind];
  if (state === 'applied') return DONE[kind];
  // Undo could not do its work, so what the agent did still stands.
  if ((state === 'conflict' || state === 'stopped') && steps.length && steps.every(s => s.state === 'done')) return `${DONE[kind]}, not undone`;
  return steps.some(s => s.state === 'done') ? 'Partly done' : NOT_DONE[state] ?? state;
}

export interface Shown { run: AgentRun; index: number; blocked: boolean; space?: number }

export function receipt(el: HTMLElement, { run, index, space }: Shown, actions: RunActions) {
  const change = run.changes[index]!;
  actions.cards.set(run.id + ':' + index, el);
  el.removeAttribute('data-change');
  el.removeAttribute('data-state');
  el.addClass('crosscheck-receipt');
  el.style.height = space + 'px';
  fill(el, [change.state, change.message], () => {
    el.createEl('strong', { text: change.state === 'applied' ? 'Approved' : labelOf(change) });
    el.createDiv({ text: pathOf(change) });
    if (change.message) el.createDiv({ text: change.message });
  });
}

export class ChangeCard extends Row<Shown> {
  readonly el = createEl('article', { cls: 'crosscheck-change', attr: { tabindex: '-1' } });
  private shown!: Shown;
  private version?: string;
  private controls: HTMLButtonElement[] = [];

  constructor(private desk: Desk, private actions: RunActions) { super(); }

  draw(item: Shown) {
    const { run, index, blocked } = item;
    if (item.space) { receipt(this.el, item, this.actions); return; }
    const change = run.changes[index]!;
    if (change.state === 'held') this.actions.cards.set(run.id + ':' + index, this.el);
    const refresh = this.version !== run.version || this.shown?.run.noApproval !== run.noApproval;
    const expanded = refresh && !!this.el.find('[data-action="expand"][aria-expanded="true"]');
    if (expanded && this.el.isShown()) this.el.style.minHeight = this.el.getBoundingClientRect().height + 'px';
    this.shown = item;
    if (refresh) {
      this.version = run.version;
      this.el.dataset.change = String(index);
      this.el.dataset.state = change.state;
      // Updating an unrelated entry must not clear a checked property.
      fill(this.el, [change, run.noApproval], () => {
        this.controls = [];
        if (change.state === 'held') this.review(change, run.noApproval);
        else this.note(change, expanded);
      });
    }
    for (const b of this.controls) lock(b, blocked);
  }

  private review(change: AgentChange, noApproval: string) {
    const head = this.el.createDiv({ cls: 'crosscheck-change-head' });
    icon(head, 'circle-alert');
    head.createEl('strong', { text: labelOf(change) + ' ' + pathOf(change) });
    const why = this.el.createDiv({ cls: 'crosscheck-change-why' });
    if (change.message) why.createDiv({ text: change.message });
    for (const reason of change.reasons) why.createDiv({ text: reason });
    if (noApproval) why.createDiv({ text: noApproval });
    this.lines(this.el, change);
    const allow = noApproval ? [] : change.allowProperties.map(name => {
      const row = this.el.createEl('label', { cls: 'crosscheck-tick' });
      const tick = row.createEl('input', { type: 'checkbox', attr: { 'data-allow': name } });
      row.createSpan({ text: 'Always allow this property in this vault: ' }).createEl('strong', { text: name });
      return { name, tick };
    });
    const bar = this.el.createDiv({ cls: 'crosscheck-actions' });
    if (!noApproval) this.controls.push(button(bar, { text: 'Approve', action: 'approve', run: e => {
      const { run, index } = this.shown;
      const properties = allow.filter(a => a.tick.checked).map(a => a.name);
      void this.actions.press('Approved.', () => this.desk.agents.approve(run.id, run.version, index, properties), e.currentTarget as HTMLElement);
    } }));
    this.controls.push(button(bar, { text: 'Leave out', action: 'leave-out', run: e => {
      const { run, index } = this.shown;
      void this.actions.press('Left out.', () => this.desk.agents.leaveOut(run.id, run.version, index), e.currentTarget as HTMLElement);
    } }));
  }

  private note(change: AgentChange, expanded: boolean) {
    const { el } = this, path = pathOf(change);
    const head = el.createDiv({ cls: 'crosscheck-note-head' });
    // A skipped request on a read-only note has a reason, but no diff to open.
    if (!change.steps.length) {
      head.setText(change.message || labelOf(change));
      return;
    }
    const details = el.createDiv();
    details.hide();
    const fold = button(head, { text: path || 'Details', icon: 'chevron-right', action: 'expand', cls: 'crosscheck-quiet', run: () => {
      const open = fold.getAttribute('aria-expanded') !== 'true';
      fold.setAttr('aria-expanded', String(open));
      details.toggle(open);
      if (!open) el.style.minHeight = '';
      if (!open || details.childElementCount) { this.desk.hold(); return; }
      this.lines(details, change, showSteps);
      if (change.canUndo) {
        const undo = button(details, { text: 'Undo this note', icon: 'undo-2', cls: 'crosscheck-quiet', action: 'undo', run: e => {
          const { run, index } = this.shown;
          this.actions.undo(run, e.currentTarget as HTMLElement, index);
        } });
        named(undo, 'Undo this note: ' + path);
        lock(undo, this.shown.blocked);
        this.controls.push(undo);
      }
      this.desk.hold();
    } });
    fold.setAttr('aria-expanded', 'false');
    head.createSpan({ cls: 'crosscheck-faint', text: labelOf(change) });
    if (change.message) head.after(createDiv({ cls: 'crosscheck-change-why', text: change.message }));
    const showSteps = change.steps.some(s => ['writing', 'undoing', 'uncertain'].includes(s.state)) ||
      (change.steps.length > 1 && !['applied', 'undone', 'left-out'].includes(change.state));
    if (showSteps) {
      const status = createDiv({ cls: 'crosscheck-step' });
      for (const s of change.steps) status.createDiv({ text: s.path + ': ' + STEPS[s.state] });
      head.after(status);
    }
    if (change.steps.some(s => s.state === 'uncertain')) head.after(createDiv({ cls: 'crosscheck-error', text: 'Not certain. Check this note.' }));
    if (expanded) fold.click();
    el.dataset.quiet = String(!change.steps.some(s => ['done', 'writing', 'undoing', 'uncertain'].includes(s.state)));
  }

  private lines(box: HTMLElement, change: AgentChange, shown = false) {
    for (const step of change.steps) {
      if (change.steps.length > 1 || !shown && ['uncertain', 'writing', 'undoing'].includes(step.state)) {
        box.createDiv({ cls: 'crosscheck-step', text: step.path + ': ' + (change.state === 'held' ? 'waits' : STEPS[step.state]) });
      }
      drawLines(box, step.before, step.after, () => this.desk.hold());
    }
  }
}

const SIGNS = { same: ['', ''], added: ['+', 'Added: '], removed: ['\u2212', 'Removed: '] } as const;

/** Every added and removed line as plain text. Unchanged lines far from a change can be opened. */
function drawLines(parent: HTMLElement, before: string | null, after: string | null, moved: () => void) {
  const el = parent.createDiv({ cls: 'crosscheck-diff' }), lines = compare(before, after);
  // Said only where it tells lines apart.
  const mixed = new Set(lines.map(l => l.end).filter(Boolean)).size > 1;
  const draw = (line: Line) => {
    const row = createDiv({ cls: 'crosscheck-diff-line', attr: { 'data-line': line.kind } }), [sign, word] = SIGNS[line.kind];
    row.createSpan({ cls: 'crosscheck-diff-sign', text: sign, attr: { 'aria-hidden': 'true' } });
    if (word) row.createSpan({ cls: 'crosscheck-unseen', text: word });
    const text = row.createSpan({ cls: 'crosscheck-diff-text' });
    const [from, till] = line.mark ?? [0, 0];
    const part = (to: HTMLElement, value: string) => {
      for (const { text, code } of reveal(value)) if (code) to.createSpan({ cls: 'crosscheck-code-point', text: code, attr: { title: 'A character that does not show' } }); else to.appendText(text);
    };
    part(text, line.text.slice(0, from));
    if (till > from) part(text.createEl('mark'), line.text.slice(from, till));
    const rest = line.text.slice(till), tail = line.kind === 'same' ? '' : /[ \t]*$/.exec(rest)![0];
    part(text, rest.slice(0, rest.length - tail.length));
    if (tail) text.createSpan({ cls: 'crosscheck-diff-space', text: tail });
    if (mixed && line.end && line.kind !== 'same') text.createSpan({ cls: 'crosscheck-code-point', text: line.end === '\n' ? 'LF' : 'CRLF', attr: { title: 'The line break of this line' } });
    return row;
  };
  for (const item of gather(lines)) {
    if (!Array.isArray(item)) { el.append(draw(item)); continue; }
    const more = button(el, { text: `Show ${item.length} unchanged lines`, icon: 'unfold-vertical', cls: 'crosscheck-diff-more', run: () => {
      const rows = item.map(draw);
      rows[0]!.setAttr('tabindex', '-1');
      more.replaceWith(...rows);
      moved();
      rows[0]!.focus();
    } });
  }
  const note = (text: string) => { el.createDiv({ cls: 'crosscheck-diff-note', text }); };
  if (!lines.length) note('The note is empty.');
  const ends = (text: string) => text.endsWith('\n');
  if (before && after && ends(before) !== ends(after)) note(ends(after) ? 'With a line break at the end, which was not there before.' : 'Without the line break that was at the end.');
}
