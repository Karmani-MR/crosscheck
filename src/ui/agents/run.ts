import type { AgentChange, AgentRun, AgentsView } from '../../app/agents-contract';
import type { Result } from '../../app/store';
import { Row, Rows, button, fill, plural } from '../dom';
import { ConfirmModal } from '../modals';
import { Pane, type Desk } from './desk';
import { ActionGuard } from './guard';
import { compare, gather, reveal, type Line } from './lines';

export const RUN_STATES: Record<AgentRun['state'], string> = {
  working: 'Working', changing: 'Changing notes', done: 'Done', 'needs-you': 'Needs you', stopped: 'Stopped', failed: 'Failed', interrupted: 'Cut off',
};
export const live = (run: AgentRun) => run.state === 'working' || run.state === 'changing';
export const when = (at: number) => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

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

/** One run: watch it, stop it, and look at every line it changed. The same for a run from an earlier session. */
export class RunPane extends Pane {
  private run?: AgentRun;
  private title = this.el.createDiv({ cls: 'crosscheck-pane-head' }).createEl('h2', { attr: { tabindex: '-1' } });
  private about = this.el.createDiv({ cls: 'crosscheck-faint' });
  private task = this.el.createDiv({ cls: 'crosscheck-question crosscheck-plain' });
  private progress = this.el.createDiv({ cls: 'crosscheck-run' });
  private written = this.el.createDiv({ cls: 'crosscheck-faint' });
  private result = this.el.createDiv({ cls: 'crosscheck-result' });
  private elapsed?: HTMLElement;
  private groups = this.el.createDiv();
  private did = this.group('What happened');
  private waits = this.group('Needs you');
  private drawn = '';
  private locked = false;
  private guard = new ActionGuard(this.el);
  private reviewed = new Set<number>();
  /** What went wrong with the last press, by change. The whole run is -1. */
  private wrong = new Map<number, string>();
  private busy = false;
  private stopClock?: () => void;

  constructor(desk: Desk, private id: string) { super(desk); }

  onload() {
    this.startClock();
    this.register(this.el.onWindowMigrated(() => this.startClock()));
    this.register(() => this.stopClock?.());
  }

  private group(title: string) {
    const el = this.groups.createEl('section', { cls: 'crosscheck-changes' });
    const heading = el.createEl('h3', { cls: 'crosscheck-heading', text: title });
    const note = el.createDiv({ cls: 'crosscheck-faint' });
    return { el, heading, note, rows: this.addChild(new Rows<Shown>(el.createDiv(), s => String(s.index), () => new ChangeCard(this))) };
  }

  draw({ runs, seconds }: AgentsView) {
    const run = runs.find(r => r.id === this.id), had = this.run, doc = this.el.doc;
    if (!run) return false;
    this.run = run;
    this.locked = runs.some(live);
    const inStop = !!this.progress.contains(doc.activeElement);
    this.title.setText(run.agent);
    this.about.setText([RUN_STATES[run.state], when(run.startedAt), run.model || 'Default model'].join(' · '));
    this.about.dataset.state = run.state;
    this.task.setText(run.task);
    this.task.toggle(!!run.task);
    this.progress.toggle(live(run));
    fill(this.progress, live(run) && [run.state, run.activity, run.stopping], () => {
      if (!live(run)) return;
      this.progress.createSpan({ cls: 'crosscheck-ring', attr: { 'aria-hidden': 'true' } });
      const words = this.progress.createDiv({ cls: 'crosscheck-run-words' });
      words.createSpan({ cls: 'crosscheck-by', text: run.stopping ? 'Stopping' : RUN_STATES[run.state] });
      if (run.activity && !run.stopping) words.createSpan({ cls: 'crosscheck-activity', text: run.activity });
      this.elapsed = this.progress.createSpan({ cls: 'crosscheck-elapsed', attr: { 'aria-label': `Time so far. It gives up after ${plural(seconds / 60, 'minute')}.` } });
      const stop = button(this.progress, { text: 'Stop', action: 'stop', run: () => this.desk.agents.stop(this.id) });
      if (run.stopping) stop.setAttr('aria-disabled', 'true');
      if (inStop) stop.focus();
    });
    this.tick();
    this.written.toggle(run.state === 'changing' && run.written.length > 0);
    fill(this.written, run.written, () => { for (const path of run.written) this.written.createDiv({ text: `Written: ${path}` }); });
    if (!live(run)) this.drawResult(run);
    this.result.toggle(!live(run));
    this.groups.toggle(!live(run));
    if (had && live(had) && !live(run)) this.desk.say(`${run.agent}: ${RUN_STATES[run.state]}. ${run.message}`);
    if (inStop && !live(run)) this.title.focus();
    return true;
  }

  private drawResult(run: AgentRun) {
    // Comparing every note again for each update of another run would be wasted.
    const now = JSON.stringify([run.version, run.state, run.message, run.noApproval, this.locked, [...this.wrong]]);
    if (now === this.drawn) return;
    this.drawn = now;
    const shown = run.changes.map((change, index): Shown => ({ change, index, version: run.version, noApproval: run.noApproval, wrong: this.wrong.get(index) ?? '' }));
    const waiting = shown.filter(s => s.change.state === 'held'), rest = shown.filter(s => s.change.state !== 'held');
    // Keep a decided card in its original group. Moving it above the group moves every other button.
    for (const { index } of waiting) this.reviewed.add(index);
    const earlier = rest.filter(s => !this.reviewed.has(s.index));
    const undoable = run.changes.filter(c => c.canUndo), wrong = this.wrong.get(-1);
    fill(this.result, [run.message, undoable.length, waiting.length, rest.length > 0, run.version, wrong], () => {
      this.result.createDiv({ text: run.message });
      const actions = this.result.createDiv({ cls: 'crosscheck-actions' });
      if (this.reviewed.size) actions.style.minHeight = 'var(--input-height)';
      if (waiting.length && rest.length) button(actions, { text: `Look at what waits (${waiting.length})`, action: 'waiting', cls: 'crosscheck-main', run: () => this.next(-1, true) });
      if (undoable.length) button(actions, { text: 'Undo the whole run', icon: 'undo-2', action: 'undo-run', run: event => this.undoRun(run, event.currentTarget as HTMLElement) });
      if (wrong) this.result.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' }, text: wrong });
    });
    this.did.rows.set(earlier);
    this.did.el.toggle(earlier.length > 0);
    this.waits.rows.set(shown.filter(s => this.reviewed.has(s.index)));
    this.waits.el.toggle(this.reviewed.size > 0);
    this.waits.heading.setText(waiting.length ? 'Needs you' : 'Reviewed');
    this.waits.note.setText(run.noApproval);
    this.waits.note.toggle(!!run.noApproval && waiting.length > 0);
    this.guard.hold();
  }

  shown() { this.guard.hold(); }
  focus() { this.title.focus(); }

  // What a card asks for. The run and the change are the ones that were on screen when it was pressed.

  approve({ version, index }: Shown, allow: string[]) { void this.press(index, 'Approved.', () => this.desk.agents.approve(this.id, version, index, allow)); }
  leaveOut({ version, index }: Shown) { void this.press(index, 'Left out.', () => this.desk.agents.leaveOut(this.id, version, index)); }
  undo({ version, index, change }: Shown, at: HTMLElement) {
    const work = (trash: boolean) => this.press(index, 'Undone.', () => this.desk.agents.undo(this.id, version, { change: index, trash }));
    if (change.trashes.length) this.confirm(at, 'Undo this file?', 'The agent made this note, so Undo moves it to the trash:', change.trashes, '', () => work(true)); else void work(false);
  }

  private undoRun(run: AgentRun, at: HTMLElement) {
    const trashes = run.changes.flatMap(c => c.trashes), waiting = run.changes.filter(c => c.state === 'held').length;
    const work = () => this.press(-1, 'Undone.', () => this.desk.agents.undo(this.id, run.version, { trash: trashes.length > 0 }));
    if (!trashes.length && !waiting) { void work(); return; }
    this.confirm(at, 'Undo the whole run?', trashes.length ? 'The agent made these notes, so Undo moves them to the trash:' : '', trashes,
      waiting ? `${plural(waiting, 'change')} that still ${waiting === 1 ? 'waits' : 'wait'} for you will be canceled.` : '', work);
  }

  private confirm(at: HTMLElement, title: string, text: string, items: string[], more: string, work: () => Promise<string>) {
    const modal = new ConfirmModal(this.desk.app, at, { title, text, items, more, action: 'Undo', run: async () => { await work(); return ''; },
      closed: () => { this.guard.hold(); this.land(-1); } });
    modal.open();
    new ActionGuard(modal.modalEl).hold();
  }

  /** Does one thing at a time, says how it went and never leaves the focus nowhere. */
  private async press(index: number, done: string, work: () => Promise<Result>) {
    if (this.busy) return '';
    this.busy = true;
    this.wrong.clear();
    const result = await work();
    this.busy = false;
    if (!result.ok) this.wrong.set(index, result.message);
    this.desk.say(result.ok ? done : result.message);
    if (this.run) this.drawResult(this.run);
    this.land(index);
    return result.ok ? '' : result.message;
  }

  /** The button that was pressed may be gone. */
  private land(index: number) {
    const { activeElement, body } = this.el.doc;
    if (this.el.isShown() && (!activeElement || activeElement === body)) this.next(index);
  }

  /** To the next change that waits, or the first one, or the top. */
  private next(after: number, scroll = false) {
    const cards = this.waits.el.findAll('[data-state="held"]');
    const to = cards.find(c => Number(c.dataset.change) > after) ?? cards[0];
    const target = to ?? this.el.find(`[data-change="${after}"]`) ?? this.title;
    target.focus({ preventScroll: true });
    if (scroll) { target.scrollIntoView({ block: 'start' }); this.guard.hold(); }
  }

  private startClock() {
    this.stopClock?.();
    const { win } = this.el, id = win.setInterval(() => this.tick(), 1000);
    this.stopClock = () => win.clearInterval(id);
  }

  private tick() {
    if (!this.run || !live(this.run) || !this.elapsed) return;
    const seconds = Math.max(0, Math.floor((Date.now() - this.run.startedAt) / 1000));
    this.elapsed.setText(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`);
  }
}

interface Shown { change: AgentChange; index: number; version: string; noApproval: string; wrong: string }

class ChangeCard extends Row<Shown> {
  readonly el = createEl('article', { cls: 'crosscheck-change', attr: { tabindex: '-1' } });
  private shown!: Shown;
  constructor(private pane: RunPane) { super(); }

  draw(shown: Shown) {
    if (this.shown && this.shown.change.state !== shown.change.state && this.el.isShown()) {
      this.el.style.minHeight = this.el.getBoundingClientRect().height + 'px';
    }
    this.shown = shown;
    const { change, noApproval, wrong } = shown;
    this.el.dataset.change = String(shown.index);
    this.el.dataset.state = change.state;
    // The version is not in here, so a tick stays when another change is settled.
    fill(this.el, [change, noApproval, wrong], () => this.build(change, noApproval, wrong));
  }

  private build(change: AgentChange, noApproval: string, wrong: string) {
    const { el, pane } = this, { kind, steps, message } = change, held = change.state === 'held', [first, second] = steps;
    // A move first writes the new place, then clears the old one.
    const path = kind === 'move' && second ? `${second.path} to ${first!.path}` : first?.path ?? '';
    const head = el.createDiv({ cls: 'crosscheck-change-head' }), words = head.createDiv({ cls: 'crosscheck-change-words' });
    const label = labelOf(change);
    words.createSpan({ cls: 'crosscheck-change-state', text: label });
    words.createSpan({ cls: 'crosscheck-path', text: path });
    el.setAttr('aria-label', path ? `${label}: ${path}` : label);
    // Lines that are not in the note, or not any more, look quiet.
    el.dataset.quiet = String(!held && !steps.some(s => ['done', 'writing', 'undoing', 'uncertain'].includes(s.state)));
    if (change.canUndo) button(head, { text: 'Undo this file', action: 'undo', run: event => pane.undo(this.shown, event.currentTarget as HTMLElement) });
    if (message) el.createDiv({ cls: 'crosscheck-change-why', text: message });
    // For a move or a deletion the label already says the only reason.
    if (held && (kind === 'append' || kind === 'replace' || kind === 'create' || change.reasons.length > 1)) for (const reason of change.reasons) el.createDiv({ cls: 'crosscheck-change-why', text: reason });
    if (wrong && wrong !== message) el.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' }, text: wrong });

    // The label says it all for one step, unless that step was cut off.
    const plain = steps.length === 1 && !['uncertain', 'writing', 'undoing'].includes(first!.state);
    for (const step of steps) {
      if (!plain) el.createDiv({ cls: 'crosscheck-step', text: `${step.path}: ${held ? 'waits' : STEPS[step.state]}` });
      drawLines(el, step.before, step.after, () => pane.shown());
    }
    if (!held) return;
    const allow = noApproval ? [] : change.allowProperties.map(name => {
      const row = el.createEl('label', { cls: 'crosscheck-tick' }), tick = row.createEl('input', { type: 'checkbox', attr: { 'data-allow': name } });
      row.createSpan({ text: `Always allow this property: ${name}` });
      return { name, tick };
    });
    const actions = el.createDiv({ cls: 'crosscheck-actions' });
    if (!noApproval) button(actions, { text: 'Approve', cls: 'crosscheck-main', action: 'approve', run: () => pane.approve(this.shown, allow.filter(a => a.tick.checked).map(a => a.name)) });
    button(actions, { text: 'Leave out', action: 'leave-out', run: () => pane.leaveOut(this.shown) });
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
