import type { AgentChange, AgentRun, AgentsView, AgentView } from '../../app/agents-contract';
import { markedText } from '../../hidden';
import { Row, Rows, button, fill, named } from '../dom';
import { Pane, type Desk, type Place } from './desk';
import { BLOCKED, Progress, RUN_STATES, badge, type Badge, icon, live, owner, runDetails, section, statusOf, taskTitle, when } from './progress';
import { RunActions, lock } from './run-actions';
import { ChangeCard, labelOf, pathOf, receipt, type Shown } from './review';

/** The Stop of a row, which can move to where the Stop of another row was. Turning agents off is in the settings and never waits. */
const STOPS = 'button:is([data-action="stop"], [data-action="stop-agent"])', JUST_MOVED = 700;

interface Past { run: AgentRun; blocked: boolean; space?: never }
const summary = (run: AgentRun) => run.message.replace(/(?:It|Each) says why below\./g, 'Open the run to see why.');

/** Count the full history but don't mount every row when the desk opens. */
function page<T extends Past | Shown>(desk: Desk, group: ReturnType<typeof section>, rows: Rows<T>, first: number, action: string) {
  let limit = first, all: T[] = [];
  const more = button(group.el, { text: 'Show more', cls: 'crosscheck-quiet crosscheck-more', action, run: () => {
    const before = limit;
    limit = limit >= all.length ? first : limit + 20;
    draw(all);
    desk.hold();
    if (limit > before) group.body.findAll('[data-place]')[before]?.focus();
  } });
  function draw(items: T[]) {
    all = items;
    const settled = all.filter(s => s.space).length;
    group.show(all.length - settled, settled);
    rows.set(all.slice(0, limit));
    const left = all.length - limit;
    more.toggle(all.length > first);
    more.setAttr('aria-expanded', String(left <= 0));
    more.lastElementChild!.setText(left > 0 ? 'Show ' + Math.min(left, 20) + ' more' : 'Show less');
  }
  return draw;
}

export class Overview extends Pane {
  private title: HTMLElement;
  private counts: HTMLElement;
  private running: HTMLElement;
  private lines: Rows<{ run: AgentRun; seconds: number }>;
  private notice: HTMLElement;
  private people;
  private empty: HTMLElement;
  private waiting: (items: Shown[]) => void;
  private history: (items: Past[]) => void;
  private agents: Rows<PersonInfo>;
  private archive;
  private past: Rows<PersonInfo>;
  private actions: RunActions;
  private release?: () => void;
  private settle?: number;
  private pending = false;
  private places?: Map<Element, { x: number; y: number }>;
  private moved = new WeakMap<Element, number>();

  constructor(desk: Desk, chats: () => void) {
    super(desk);
    this.el.addClass('crosscheck-desk-list');
    // Even a disabled Undo can be under the pointer when a run ends.
    this.el.addEventListener('pointerdown', () => this.pressed(), true);
    this.el.addEventListener('click', event => {
      const stop = (event.target as Element).closest<HTMLButtonElement>(STOPS);
      // Another row can have slid under the pointer just as he pressed. A key press stays with the row that has the focus.
      if (stop && event.detail && performance.now() - (this.moved.get(stop) ?? -JUST_MOVED) < JUST_MOVED) {
        event.preventDefault();
        event.stopImmediatePropagation();
        desk.say('The list just moved, so nothing was stopped. Press Stop again.');
        return;
      }
      if ((event.target as Element).closest('button')) this.waitForReading();
    }, true);
    this.register(() => this.pause());
    button(this.el, { text: 'Chats', icon: 'chevron-left', cls: 'crosscheck-quiet crosscheck-desk-back', run: chats });
    const bar = this.el.createDiv({ cls: 'crosscheck-pane-head' });
    this.title = bar.createEl('h1', { text: 'Agents', attr: { tabindex: '-1' } });
    button(bar, { text: 'New agent', icon: 'plus', action: 'new-agent', run: () => desk.go({ kind: 'new', id: '' }) });
    this.el.createDiv({ cls: 'crosscheck-faint', text: 'Pilot · Use a separate vault that does not sync. Keep a backup.' });
    this.counts = this.el.createDiv({ cls: 'crosscheck-tally' });
    this.actions = new RunActions(desk, this.el, () => {
      const next = this.el.find('.crosscheck-change[data-state="held"]') ?? this.title;
      next.focus({ preventScroll: true });
    });
    this.empty = this.el.createDiv({ cls: 'crosscheck-section' });
    this.empty.createEl('h2', { text: 'Give a job once, then run it when you need it' });
    this.empty.createDiv({ text: 'Choose New agent to get started. An agent gets a task and the notes you choose. It changes them without asking about each step. You see every line it changed and can undo it. Moves, deletions and removed lines wait for you.' });
    const needs = section(this.el, 'Needs you', 'needs');
    const waiting = this.addChild(new Rows<Shown>(needs.body, item => item.run.id + ':' + item.index, () => new Waiting(desk, this.actions)));
    this.waiting = page(desk, needs, waiting, 4, 'more-waiting');
    this.notice = this.el.createDiv({ cls: 'crosscheck-faint crosscheck-blocked', text: BLOCKED });
    const running = section(this.el, 'Running now', 'working');
    this.running = running.el;
    this.lines = this.addChild(new Rows<{ run: AgentRun; seconds: number }>(running.body, item => item.run.id, () => new Running(desk)));
    this.people = section(this.el, 'Your agents');
    this.agents = this.addChild(new Rows<PersonInfo>(this.people.body, item => item.id, () => new Person(desk)));
    const finished = section(this.el, 'Finished');
    const history = this.addChild(new Rows<Past>(finished.body, item => item.run.id, () => new Finished(desk, this.actions)));
    this.history = page(desk, finished, history, 2, 'more-runs');
    this.archive = section(this.el, 'Removed and unknown agents');
    this.past = this.addChild(new Rows<PersonInfo>(this.archive.body, item => item.id, () => new Person(desk)));
    this.el.addEventListener('keydown', event => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (!step || !(event.target as HTMLElement).closest('button')) return;
      const all = this.el.findAll('button:enabled').filter(b => b.isShown());
      const next = all[all.indexOf(event.target as HTMLElement) + step];
      if (next) { event.preventDefault(); next.focus(); }
    });
  }

  focus() { this.title.focus(); }

  pause() {
    this.release?.();
    window.clearTimeout(this.settle);
    this.settle = undefined;
    this.pending = false;
    this.places = undefined;
    this.lines.set([]);
    this.actions.cards.clear();
  }

  /** Notes which Stop buttons of rows are in another place than at the last draw, or new there. Not on the first draw of the list. */
  private watchStops() {
    if (!this.el.isShown()) { this.places = undefined; return; }
    // From the top of the list, so that scrolling is not taken for a row that moved.
    const top = (this.el.parentElement ?? this.el).getBoundingClientRect(), now = new Map<Element, { x: number; y: number }>();
    for (const stop of this.el.findAll(STOPS).filter(b => b.isShown())) {
      const box = stop.getBoundingClientRect(), at = { x: box.x - top.x, y: box.y - top.y }, was = this.places?.get(stop);
      // A few points, as when the clock beside it grows a digit, leave it the same target.
      if (this.places && (!was || Math.abs(was.x - at.x) > 8 || Math.abs(was.y - at.y) > 8)) this.moved.set(stop, performance.now());
      now.set(stop, at);
    }
    this.places = now;
  }

  private pressed() {
    this.release?.();
    const { doc, win } = this.el;
    const release = this.release = () => {
      doc.removeEventListener('pointerup', release, true);
      doc.removeEventListener('pointercancel', release, true);
      win.removeEventListener('blur', release);
      this.release = undefined;
      this.waitForReading();
    };
    doc.addEventListener('pointerup', release, true);
    doc.addEventListener('pointercancel', release, true);
    win.addEventListener('blur', release);
  }

  /** Delay only the layout, not the controls or the work. Stop still acts immediately. */
  private waitForReading() {
    window.clearTimeout(this.settle);
    this.settle = window.setTimeout(() => {
      this.settle = undefined;
      if (!this.pending || this.release) return;
      this.pending = false;
      this.desk.redraw();
    }, 500);
  }

  /** A control can disappear, a run can move sections, or a row can fall off the page. */
  private rememberFocus() {
    const { doc } = this.el, focused = doc.activeElement;
    if (!focused || !this.el.contains(focused)) return;
    const row = focused.closest<HTMLElement>('.crosscheck-pending, .crosscheck-past, .crosscheck-live-row, .crosscheck-person');
    const place = row?.find('[data-place]')?.dataset.place;
    const group = row?.parentElement, slot = group && row ? Array.from(group.children).indexOf(row) : -1;
    return () => {
      // Leave a surviving control, or focus moved elsewhere, alone.
      if (doc.activeElement !== doc.body && (doc.activeElement !== focused || focused.getClientRects().length)) return;
      const same = place && this.el.findAll('[data-place]').find(el => el.dataset.place === place && el.isShown());
      const next = group?.children[slot]?.querySelector<HTMLElement>('[data-place]');
      (same || (next?.isShown() ? next : this.title)).focus({ preventScroll: true });
    };
  }

  draw(view: AgentsView) {
    if (this.release || this.settle !== undefined) { this.pending = true; return true; }
    const restore = this.rememberFocus();
    const working = view.runs.filter(live), blocked = !!working.length;
    const held: Shown[] = [], finished: Past[] = [];
    for (const run of view.runs) {
      if (live(run)) continue;
      run.changes.forEach((c, index) => {
        const space = this.actions.height(run, index);
        if (c.state === 'held' || space) held.push({ run, index, blocked, space });
      });
      if (!run.changes.some(c => c.state === 'held')) finished.push({ run, blocked });
    }
    this.empty.toggle(!view.agents.length);
    this.running.toggle(blocked);
    // The one that started first stays on top, so a new run does not move the Stop under the pointer.
    this.lines.set([...working].reverse().map(run => ({ run, seconds: view.seconds })));
    this.waiting(held);
    this.notice.toggle(blocked && !!(held.length || finished.some(r => r.run.changes.some(c => c.canUndo))));
    this.history(finished);
    const waits = held.filter(item => !item.space).length;
    fill(this.counts, [waits, working.length, finished.length], () => {
      const tally: [Badge, number, string][] = [['needs', waits, waits === 1 ? 'needs you' : 'need you'], ['working', working.length, 'running'], ['done', finished.length, 'finished']];
      for (const [state, n, words] of tally) badge(this.counts.createSpan({ text: n + ' ' + words }), n ? state : 'idle');
    });
    this.counts.toggle(!!view.runs.length);
    this.people.show(view.agents.length);
    const agents = new Map<string, PersonInfo>(view.agents.map(a => [a.id, {
      id: a.id, name: a.name, job: a.problem || a.job, status: statusOf(a), archived: false, agent: a,
    }]));
    for (const run of view.runs) {
      const id = owner(run);
      if (!agents.has(id)) agents.set(id, { id, name: run.agent, job: when(run.startedAt), status: 'Archived', archived: true });
    }
    const counts = new Map<string, number>();
    for (const item of held) if (!item.space) {
      const id = owner(item.run);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const past: PersonInfo[] = [], people: PersonInfo[] = [];
    for (const person of agents.values()) {
      const count = counts.get(person.id);
      const run = working.find(r => owner(r) === person.id);
      // Newest first, so this is how the last one ended. Turned off and unavailable say more than that.
      const last = view.runs.find(r => owner(r) === person.id);
      const states = [run && (run.stopping ? 'Stopping' : [RUN_STATES[run.state], run.activity].filter(Boolean).join(': ')), count && 'Needs you ' + count];
      person.status = states.filter(Boolean).join(' · ')
        || (last && person.status === 'Idle' ? (last.state === 'done' ? 'Finished' : RUN_STATES[last.state]) + ' · ' + when(last.startedAt, true) : person.status);
      person.run = run;
      person.state = count ? 'needs' : run ? 'working' : last && person.agent?.enabled && !person.agent.problem
        ? last.state === 'done' ? 'done' : 'failed' : 'idle';
      (person.archived ? past : people).push(person);
    }
    // Most urgent first. Within a group the saved order stays.
    const rank: Record<Badge, number> = { needs: 0, working: 1, failed: 2, done: 2, idle: 3 };
    people.sort((a, b) => rank[a.state!] - rank[b.state!]);
    this.agents.set(people);
    this.archive.show(past.length);
    this.past.set(past);
    restore?.();
    this.watchStops();
    return true;
  }
}

function link(row: HTMLElement, desk: Desk, run: AgentRun, mark: string, description: string) {
  const open = button(row, { text: '', cls: 'crosscheck-row-link', run: () => desk.go({ kind: 'run', id: run.id }) });
  open.dataset.place = 'run:' + run.id;
  icon(open, mark);
  const info = open.createSpan({ cls: 'crosscheck-info' });
  taskTitle(info.createEl('strong'), run.task);
  info.createSpan({ cls: 'crosscheck-faint', text: runDetails(run, description) });
  return info;
}

/** The first line a waiting change would take away or add, as it is. Review shows all of them. */
function preview(change: AgentChange) {
  const before = change.steps.map(s => s.before).find(t => t !== null)?.split('\n') ?? [];
  const after = change.steps.map(s => s.after).find(t => t !== null)?.split('\n') ?? [];
  if (change.kind === 'move') return '';
  const gone = before.find(line => line.trim() && !after.includes(line)), added = after.find(line => line.trim() && !before.includes(line));
  return markedText(gone !== undefined ? 'Removes: ' + gone.trim() : added !== undefined ? 'Adds: ' + added.trim() : '');
}

export class Waiting extends Row<Shown> {
  readonly el = createDiv({ cls: 'crosscheck-pending' });
  private line = this.el.createDiv({ cls: 'crosscheck-agent-line' });
  private info = this.el.createDiv({ cls: 'crosscheck-faint' });
  private card?: ChangeCard;
  private item!: Shown;

  constructor(private desk: Desk, private actions: RunActions, private inThread = false) { super(); }

  draw(item: Shown) {
    this.item = item;
    const { run, index } = item;
    this.el.dataset.pending = String(index);
    if (item.space) { receipt(this.el, item, this.actions); return; }
    const change = run.changes[index]!;
    fill(this.line, [run.id, index, pathOf(change), change.kind], () => {
      const label = labelOf(change) + ' ' + pathOf(change);
      if (this.inThread) {
        icon(this.line, 'circle-alert');
        this.line.createSpan({ cls: 'crosscheck-info', text: label });
      } else {
        const what = preview(change);
        const info = link(this.line, this.desk, run, 'circle-alert', label);
        if (what) info.createSpan({ cls: 'crosscheck-preview', text: what });
      }
      const review = button(this.line, { text: 'Review', action: 'review', run: () => {
        const open = review.getAttribute('aria-expanded') !== 'true';
        review.setAttr('aria-expanded', String(open));
        review.lastElementChild!.setText(open ? 'Close' : 'Review');
        if (!this.card) {
          this.card = this.addChild(new ChangeCard(this.desk, this.actions));
          this.el.append(this.card.el);
        }
        this.card.draw(this.item);
        this.card.el.toggle(open);
        this.desk.hold();
      } });
      review.setAttr('aria-expanded', 'false');
    });
    const warning = !this.inThread && (run.state === 'interrupted' || run.changes.some(c => ['conflict', 'stopped', 'interrupted'].includes(c.state)));
    this.info.setText([warning && summary(run), run.noApproval].filter(Boolean).join(' '));
    this.info.toggle(warning || !!run.noApproval);
    this.card?.draw(item);
  }
}

class Finished extends Row<Past> {
  readonly el = createDiv({ cls: 'crosscheck-agent-line crosscheck-past' });
  private undo?: HTMLButtonElement;
  constructor(private desk: Desk, private actions: RunActions) { super(); }

  draw({ run, blocked }: Past) {
    fill(this.el, [run.version, run.state, run.message, when(run.startedAt, true)], () => {
      const undone = run.changes.some(c => c.state === 'undone');
      const issue = run.changes.some(c => ['conflict', 'interrupted', 'stopped'].includes(c.state));
      const mark = run.state === 'stopped' ? 'circle-stop' : issue || run.state !== 'done' ? 'circle-alert' : undone ? 'undo-2' : 'check';
      const description = run.state !== 'done' ? RUN_STATES[run.state] + ' · ' + summary(run)
        : summary(run) || 'No record of changes.';
      const info = link(this.el, this.desk, run, mark, description);
      const files = run.changes.filter(c => c.state === 'applied').map(c => markedText(pathOf(c)));
      if (files.length) info.createSpan({ cls: 'crosscheck-files', text: 'Files changed: ' + files.join(', ') });
      this.undo = undefined;
      if (run.changes.some(c => c.canUndo)) {
        this.undo = button(this.el, { text: 'Undo run', icon: 'undo-2', cls: 'crosscheck-quiet', action: 'undo-run', run: e => this.actions.undo(run, e.currentTarget as HTMLElement) });
        named(this.undo, 'Undo the whole run: ' + run.agent + ' · ' + when(run.startedAt));
      } else button(this.el, { text: 'Details', cls: 'crosscheck-quiet', run: () => this.desk.go({ kind: 'run', id: run.id }) });
    });
    if (this.undo) {
      lock(this.undo, blocked);
      this.undo.setAttr('aria-description', blocked ? 'Available when no agent is working.' : '');
      this.undo.lastElementChild!.setText(blocked ? 'Undo when no agent works' : 'Undo run');
    }
  }
}

class Running extends Row<{ run: AgentRun; seconds: number }> {
  readonly el = createDiv({ cls: 'crosscheck-live-row' });
  private progress?: Progress;
  constructor(private desk: Desk) { super(); }

  draw({ run, seconds }: { run: AgentRun; seconds: number }) {
    this.progress ??= this.addChild(new Progress(this.el, this.desk, true));
    this.progress.draw(run, seconds);
  }
}

interface PersonInfo { id: string; name: string; job: string; status: string; archived: boolean; agent?: AgentView; run?: AgentRun; state?: Badge }

/** One agent: what it is doing, and the ways to open it, give it a task or stop it. Nothing here sends anything. */
class Person extends Row<PersonInfo> {
  readonly el = createDiv({ cls: 'crosscheck-agent-line crosscheck-person' });
  private link = button(this.el, { text: '', cls: 'crosscheck-row-link', action: 'prepare', run: () => this.desk.go(this.place) });
  private task = button(this.el, { text: 'New task', cls: 'crosscheck-quiet', action: 'compose', run: () => this.desk.go({ ...this.place, compose: true }) });
  private stop = button(this.el, { text: 'Stop', cls: 'crosscheck-quiet', action: 'stop-agent', run: () => {
    if (this.run && !this.run.stopping) this.desk.agents.stop(this.run.id);
  } });
  private place!: Place;
  private run?: AgentRun;
  constructor(private desk: Desk) { super(); }
  draw({ id, name, job, status, archived, agent, run, state = 'idle' }: PersonInfo) {
    this.place = { kind: archived ? 'archive' : 'task', id };
    this.run = run;
    this.link.dataset.place = this.place.kind + ':' + id;
    this.el.dataset.state = state;
    fill(this.link, [name, job, status, state], () => {
      icon(this.link, archived ? 'archive' : 'bot');
      const info = this.link.createSpan({ cls: 'crosscheck-info' });
      info.createEl('strong', { text: name });
      if (job) info.createSpan({ cls: 'crosscheck-faint', text: job });
      badge(this.link.createSpan({ cls: 'crosscheck-agent-time', text: status }), state);
      icon(this.link, 'chevron-right');
    });
    this.task.toggle(!run && !!agent && !agent.problem);
    named(this.task, 'New task for ' + name);
    this.stop.toggle(!!run);
    this.stop.setAttr('aria-disabled', String(!!run?.stopping));
    named(this.stop, 'Stop ' + name);
  }
}
