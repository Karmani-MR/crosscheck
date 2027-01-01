import type { AgentRun, AgentsView, AgentView, Handoff } from '../../app/agents-contract';
import { Row, Rows, button, fill, named } from '../dom';
import { avatar, faceOf, type Face } from './avatar';
import { Composer } from './composer';
import { Pane, type Desk, type Place } from './desk';
import { HandoffCard } from './handoff';
import { type Badge, RUN_STATES, badge, live, owner, section, statusOf, when } from './progress';
import { RunTurn } from './run';

/** The Stop of an agent or a message, which can move to where the Stop of another one was. Turning agents off is in the settings and never waits. */
const STOPS = 'button:is([data-action="stop"], [data-action="stop-agent"])', JUST_MOVED = 700;
const PAGE = 6;

type Item = { id: string; at: number } & ({ run: AgentRun; blocked: boolean; handoff?: never } | { handoff: Handoff; run?: never });

/** The team: who is there and what each is doing, one feed of everything asked, answered and passed on, and the box for the next task. */
export class Overview extends Pane {
  private title: HTMLElement;
  private counts: HTMLElement;
  private people;
  private empty: HTMLElement;
  private agents: Rows<PersonInfo>;
  private archive;
  private past: Rows<PersonInfo>;
  private earlier: HTMLButtonElement;
  private hint: HTMLElement;
  private feed: HTMLElement;
  private items: Rows<Item>;
  private turns = new Set<FeedRow>();
  private composer: Composer;
  /** The one part that scrolls, as in a chat: the roster and the box for the next task stay where they are. */
  private scroller: HTMLElement;
  private pinned = true;
  private limit = PAGE;
  /** Runs that were put in the feed stay in it until the page is left, so nothing above a button goes away. */
  private kept = new Set<string>();
  private seen = false;
  private follow = false;
  private release?: () => void;
  private settle?: number;
  private pending = false;
  private moved = new WeakMap<Element, number>();

  constructor(desk: Desk, chats: () => void) {
    super(desk);
    this.el.addClasses(['crosscheck-desk-list', 'crosscheck-team']);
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

    const head = this.el.createDiv({ cls: 'crosscheck-team-head' });
    const bar = head.createDiv({ cls: 'crosscheck-pane-head' });
    button(bar, { text: 'Chats', icon: 'chevron-left', cls: 'crosscheck-quiet crosscheck-desk-back', run: chats });
    this.title = bar.createEl('h1', { text: 'Teammates', attr: { tabindex: '-1' } });
    button(bar, { text: 'New teammate', icon: 'plus', action: 'new-agent', run: () => desk.go({ kind: 'new', id: '' }) });
    head.createDiv({ cls: 'crosscheck-faint', text: 'Pilot · Use a separate vault that does not sync. Keep a backup.' });
    this.counts = head.createDiv({ cls: 'crosscheck-tally' });

    const roster = this.el.createDiv({ cls: 'crosscheck-roster' });
    this.people = section(roster, 'Your teammates');
    this.agents = this.addChild(new Rows<PersonInfo>(this.people.body, item => item.id, () => new Person(desk)));

    const main = this.el.createDiv({ cls: 'crosscheck-team-main' });
    const scroller = this.scroller = main.createDiv({ cls: 'crosscheck-team-scroll' });
    this.empty = scroller.createDiv({ cls: 'crosscheck-section' });
    this.empty.createEl('h2', { text: 'Give a job once, then run it when you need it' });
    this.empty.createDiv({ text: 'Choose New teammate to get started. You see every line it changes, and can undo it.' });
    this.archive = section(scroller, 'Removed and unknown teammates');
    this.past = this.addChild(new Rows<PersonInfo>(this.archive.body, item => item.id, () => new Person(desk)));
    this.earlier = button(scroller.createDiv({ cls: 'crosscheck-earlier' }), { text: 'Show earlier', cls: 'crosscheck-quiet', action: 'more-runs', run: () => this.more() });
    this.hint = scroller.createDiv({ cls: 'crosscheck-faint crosscheck-feed-hint', text: 'Nothing yet. Write below what you need done; the teammate answers here.' });
    this.feed = scroller.createDiv({ cls: 'crosscheck-feed', attr: { role: 'group', 'aria-label': 'Team messages' } });
    this.items = this.addChild(new Rows<Item>(this.feed, item => item.id, () => {
      const row = new FeedRow(desk, () => this.turns.delete(row));
      this.turns.add(row);
      return row;
    }));
    this.composer = this.addChild(new Composer(desk, () => { this.follow = true; desk.redraw(); }));
    main.append(this.composer.el);

    scroller.addEventListener('scroll', () => { this.pinned = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 60; });
    // The box below grows as a task is checked. Someone at the newest message stays there; its buttons move, so they hold.
    if (typeof ResizeObserver !== 'undefined') {
      const size = new ResizeObserver(() => {
        if (!this.pinned || this.release || !scroller.clientHeight || this.feed.contains(this.el.doc.activeElement)) return;
        const stops = this.stops();
        this.desk.steady(() => { scroller.scrollTop = scroller.scrollHeight; });
        this.watchStops(stops);
      });
      size.observe(scroller);
      this.register(() => size.disconnect());
    }

    this.el.addEventListener('keydown', event => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (!step || event.defaultPrevented || !(event.target as HTMLElement).closest('button')) return;
      const all = this.el.findAll('button:enabled').filter(b => b.isShown());
      const next = all[all.indexOf(event.target as HTMLElement) + step];
      if (next) { event.preventDefault(); next.focus(); }
    });
  }

  focus() { this.title.focus(); }
  get top() { return this.scroller.scrollTop; }
  set top(value: number) { this.scroller.scrollTop = value; }

  pause() {
    this.release?.();
    window.clearTimeout(this.settle);
    this.settle = undefined;
    this.pending = false;
    for (const row of this.turns) row.forget();
  }

  private stops() {
    if (!this.el.isShown()) return new Map<Element, { x: number; y: number }>();
    return new Map(this.el.findAll(STOPS).filter(b => b.isShown()).map(stop => {
      const { x, y } = stop.getBoundingClientRect();
      return [stop as Element, { x, y }];
    }));
  }

  /** Notes which Stop buttons are elsewhere on screen than before this draw, or new there. */
  private watchStops(before: Map<Element, { x: number; y: number }>) {
    for (const [stop, at] of this.stops()) {
      const was = before.get(stop);
      // A few points, as when the clock beside it grows a digit, leave it the same target.
      if (!was || Math.abs(was.x - at.x) > 8 || Math.abs(was.y - at.y) > 8) this.moved.set(stop, performance.now());
    }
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

  /** A control can disappear when a run ends or a card is sent. */
  private rememberFocus() {
    const { doc } = this.el, focused = doc.activeElement;
    if (!focused || !this.el.contains(focused)) return;
    const row = focused.closest<HTMLElement>('.crosscheck-turn, .crosscheck-person, .crosscheck-handoff');
    const place = row?.find('[data-place]')?.dataset.place;
    return () => {
      // Leave a surviving control, or focus moved elsewhere, alone.
      if (doc.activeElement !== doc.body && (doc.activeElement !== focused || focused.getClientRects().length)) return;
      const same = place && this.el.findAll('[data-place]').find(el => el.dataset.place === place && el.isShown());
      (same || this.title).focus({ preventScroll: true });
    };
  }

  private more() {
    const first = this.feed.firstElementChild as HTMLElement | null, top = first?.getBoundingClientRect().top;
    this.limit += PAGE * 2;
    // Asked for, so it does not wait out the pause that follows a press.
    window.clearTimeout(this.settle);
    this.settle = undefined;
    this.pending = false;
    this.desk.redraw();
    const scroll = this.scroller;
    if (first && top !== undefined) scroll.scrollTop += first.getBoundingClientRect().top - top;
    (first?.previousElementSibling as HTMLElement | null)?.focus({ preventScroll: true });
    this.desk.hold();
  }

  private jump() {
    const target = this.feed.findAll('[data-action="review"], .crosscheck-handoff').find(el => el.isShown());
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
    this.desk.hold();
  }

  draw(view: AgentsView) {
    // A new message the user asked for is shown at once; everything else waits while he presses.
    if (!this.follow && (this.release || this.settle !== undefined)) { this.pending = true; return true; }
    const restore = this.rememberFocus(), stops = this.stops();
    const scroll = this.scroller;
    // Follow the newest message only for someone who is already there and not busy with an older one.
    const atEnd = !this.seen || scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 60;
    const reading = this.feed.contains(this.el.doc.activeElement);
    const handoffs = view.handoffs;
    const working = view.runs.filter(live), blocked = !!working.length;
    this.empty.toggle(!view.agents.length);

    view.runs.forEach((run, i) => {
      if (i < this.limit || live(run) || run.changes.some(c => c.state === 'held')) this.kept.add(run.id);
    });
    const shown = view.runs.filter(r => this.kept.has(r.id));
    const items: Item[] = [
      ...shown.map(run => ({ id: 'run:' + run.id, at: run.startedAt, run, blocked })),
      ...handoffs.map(handoff => ({ id: 'handoff:' + handoff.id, at: handoff.madeAt, handoff })),
    ].reverse().sort((a, b) => a.at - b.at);
    this.earlier.parentElement!.toggle(shown.length < view.runs.length);
    this.hint.toggle(!items.length && !!view.agents.length);
    const grew = items.length !== this.feed.childElementCount;
    this.items.set(items);

    const held = view.runs.reduce((n, r) => n + (live(r) ? 0 : r.changes.filter(c => c.state === 'held').length), 0);
    const waits = held + handoffs.length;
    const finished = view.runs.filter(r => r.state === 'done' && !r.changes.some(c => c.state === 'held')).length;
    const failed = view.runs.filter(r => r.state === 'failed' || r.state === 'interrupted').length;
    fill(this.counts, [waits, working.length, finished, failed], () => {
      const tally: [Badge, number, string][] = [['needs', waits, waits === 1 ? 'needs you' : 'need you'], ['working', working.length, 'running'], ['done', finished, 'finished'], ['failed', failed, 'failed']];
      for (const [state, n, words] of tally) {
        if (!n) continue;
        const text = n + ' ' + words;
        if (state === 'needs' && n) badge(button(this.counts, { text, action: 'waiting', run: () => this.jump() }), state);
        else badge(this.counts.createSpan({ text }), state);
      }
    });
    this.counts.toggle(!!view.runs.length);

    this.people.show(view.agents.length);
    const agents = new Map<string, PersonInfo>(view.agents.map(a => [a.id, {
      id: a.id, name: a.name, job: a.problem || a.job, status: statusOf(a), archived: false, agent: a, face: faceOf(view, a.id, a.name),
    }]));
    for (const run of view.runs) {
      const id = owner(run);
      if (!agents.has(id)) agents.set(id, { id, name: run.agent, job: when(run.startedAt), status: 'Archived', archived: true, face: faceOf(view, '', run.agent) });
    }
    const past: PersonInfo[] = [], people: PersonInfo[] = [];
    for (const person of agents.values()) {
      const count = view.runs.filter(r => owner(r) === person.id && !live(r)).reduce((n, r) => n + r.changes.filter(c => c.state === 'held').length, 0)
        + handoffs.filter(h => h.fromAgentId === person.id).length;
      const run = working.find(r => owner(r) === person.id);
      // Newest first, so this is how the last one ended. Turned off and unavailable say more than that.
      const last = view.runs.find(r => owner(r) === person.id);
      const states = [run && (run.stopping ? 'Stopping' : [RUN_STATES[run.state], run.activity].filter(Boolean).join(': ')), count && 'Needs you ' + count];
      person.status = states.filter(Boolean).join(' · ')
        || (last && person.status === 'Idle' ? (last.state === 'done' ? 'Finished' : RUN_STATES[last.state]) + ' · ' + when(last.startedAt, true) : person.status);
      person.run = run;
      person.state = count ? 'needs' : run ? 'working' : last && person.agent?.enabled && !person.agent.problem
        ? last.state === 'done' ? 'done' : last.state === 'stopped' ? 'idle' : 'failed' : 'idle';
      (person.archived ? past : people).push(person);
    }
    // The saved order stays: a row that changes place with every state is hard to press and to follow.
    this.agents.set(people);
    this.archive.show(past.length);
    this.past.set(past);
    this.composer.draw(view);

    restore?.();
    this.watchStops(stops);
    if (scroll.clientHeight && this.el.isShown()) {
      if (this.follow || atEnd && !reading && (grew || !this.seen) && items.length) scroll.scrollTop = scroll.scrollHeight;
      this.seen = true;
      this.follow = false;
    }
    return true;
  }
}

/** One message of the feed: an exchange with an agent, or a handoff that waits to be sent. */
class FeedRow extends Row<Item> {
  readonly el = createDiv({ cls: 'crosscheck-feed-row' });
  private turn?: RunTurn;
  private card?: HandoffCard;

  constructor(private desk: Desk, private left: () => void) { super(); }

  forget() { this.turn?.forget(); }
  gone() { this.left(); }

  draw(item: Item) {
    if (item.handoff) {
      if (!this.card) { this.card = this.addChild(new HandoffCard(this.desk)); this.el.append(this.card.el); }
      this.card.draw(item.handoff);
    } else {
      if (!this.turn) { this.turn = this.addChild(new RunTurn(this.desk, true)); this.el.append(this.turn.el); }
      this.turn.draw({ run: item.run, blocked: item.blocked });
    }
  }
}

interface PersonInfo { id: string; name: string; job: string; status: string; archived: boolean; face: Face; agent?: AgentView; run?: AgentRun; state?: Badge }

/** One agent: what it is doing, and the ways to open it, give it a task or stop it. Nothing here sends anything. */
class Person extends Row<PersonInfo> {
  readonly el = createDiv({ cls: 'crosscheck-agent-line crosscheck-person' });
  private link = button(this.el, { text: '', cls: 'crosscheck-row-link', action: 'prepare', run: () => this.desk.go(this.place) });
  private task = button(this.el, { text: 'New task', icon: 'square-pen', cls: 'crosscheck-quiet', action: 'compose', run: () => this.desk.go({ ...this.place, compose: true }) });
  private stop = button(this.el, { text: 'Stop', icon: 'square', cls: 'crosscheck-quiet', action: 'stop-agent', run: () => {
    if (this.run && !this.run.stopping) this.desk.agents.stop(this.run.id);
  } });
  private place!: Place;
  private run?: AgentRun;
  constructor(private desk: Desk) { super(); }
  draw({ id, name, job, status, archived, agent, run, face, state = 'idle' }: PersonInfo) {
    this.place = { kind: archived ? 'archive' : 'task', id };
    this.run = run;
    this.link.dataset.place = this.place.kind + ':' + id;
    this.el.dataset.state = state;
    fill(this.link, [name, job, status, state, face], () => {
      avatar(this.link.createSpan(), face);
      const info = this.link.createSpan({ cls: 'crosscheck-info' });
      info.createEl('strong', { text: name });
      if (job) info.createSpan({ cls: 'crosscheck-faint crosscheck-job', text: job });
      info.createSpan({ cls: 'crosscheck-agent-time', text: status, attr: { 'data-state': state } });
    });
    this.link.setAttr('title', name + ' · ' + status);
    this.task.toggle(!run && !!agent && !agent.problem);
    named(this.task, 'New task for ' + name);
    this.stop.toggle(!!run);
    this.stop.setAttr('aria-disabled', String(!!run?.stopping));
    named(this.stop, 'Stop ' + name);
  }
}
