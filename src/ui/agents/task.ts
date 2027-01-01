import { setIcon } from 'obsidian';
import { HELD } from './guard';
import type { AgentRun, AgentView, AgentsView, EarlierMessage, Plan } from '../../app/agents-contract';
import { WHOLE_VAULT } from '../../app/agents-contract';
import { notesReading } from '../../app/shared-notes';
import type { Review } from '../../agent-files';
import { safePath } from '../../agent-files/permission';
import { markedText } from '../../hidden';
import { looksSecret } from '../composer';
import { button, fill, list, named, plural } from '../dom';
import { caughtUp } from './caught-up';
import { ConfirmModal } from '../modals';
import { Pane, type Desk, type TaskDraft } from './desk';
import { earlierChoices } from './earlier';
import { ExactText, explainMarks } from './exact';
import { icon, live } from './progress';

const LISTED = 50;

function noteName(row: HTMLElement, path: string) {
  const slash = path.lastIndexOf('/');
  const name = row.createSpan({ cls: 'crosscheck-path' });
  name.createSpan({ text: path.slice(slash + 1).replace(/\.md$/, '') });
  // A note at the top has no slash: -1 would cut the last letter off its name and show that as a folder.
  name.createSpan({ cls: 'crosscheck-faint', text: slash < 0 ? '' : path.slice(0, slash) });
  return name;
}

/**
 * One draft for each agent in a tab, so the team box and the agent's thread show the same words and notes.
 * As in draftFor, only a closed tab lends its draft to another.
 */
const inTab = new WeakMap<Desk, Map<string, { draft: TaskDraft; panes: number }>>();

/** The draft and the exact plan are both local to this tab. */
export class TaskPane extends Pane {
  /** The name of the agent's AI. */
  private ai = '';
  private agent?: AgentView;
  private task!: HTMLTextAreaElement;
  private search!: HTMLInputElement;
  private picker!: HTMLElement;
  private add!: HTMLButtonElement;
  private notes!: HTMLElement;
  private chosen!: HTMLElement;
  private sent!: HTMLElement;
  private exact!: ExactText;
  private start!: HTMLButtonElement;
  private where!: HTMLElement;
  private warning!: HTMLElement;
  private busy!: HTMLElement;
  private error!: HTMLElement;
  private bar!: HTMLElement;
  /** In the team feed: what goes, in one line. The rest is under Details. */
  private brief?: HTMLElement;
  private fine = '';
  private readonly draft: TaskDraft;
  private history = '';
  /** Consent is local to this task and this open tab. Never save it with the draft. */
  private addBack: { run: string; changed: string }[] = [];
  private plan?: Plan;
  /** The text the last check came to. Another one must be read before it can be run. */
  private planned?: string;
  /** The words and notes the last check was made of. */
  private prepared?: string;
  private added: Review[] = [];
  /** What the last press on Run only warned about. It covers that one pending send: used up by it, dropped when it changes. */
  private warned = '';
  private problem = '';
  private timer = 0;
  /** Draws again, and so holds the buttons and asks for a new look at a changed text, as after typing. */
  private readonly behind = caughtUp(() => notesReading(this.desk.app), () => this.refresh());

  /** `team`: the box at the bottom of the team feed, which stays there after a task is sent. */
  constructor(desk: Desk, private id: string, private tools: HTMLElement, private menu: HTMLElement, private team?: { sent(): void }) {
    super(desk);
    this.el.removeClass('crosscheck-pane');
    this.el.addClass('crosscheck-next-task');
    this.draft = this.sharedDraft(desk, id);
  }

  private sharedDraft(desk: Desk, id: string) {
    const here = inTab.get(desk) ?? new Map<string, { draft: TaskDraft; panes: number }>();
    inTab.set(desk, here);
    let held = here.get(id);
    if (!held) here.set(id, held = { draft: desk.drafts.tasks.get(id)?.pop() ?? { task: '', notes: [] }, panes: 0 });
    held.panes++;
    this.register(() => {
      if (--held.panes) return;
      here.delete(id);
      const { draft } = held;
      if (!desk.agents.get().agents.some(a => a.id === id) || (!draft.task && !draft.notes.length && !draft.earlier && !draft.pending)) return;
      desk.drafts.tasks.set(id, [...desk.drafts.tasks.get(id) ?? [], structuredClone(draft)]);
    });
    return held.draft;
  }

  private inputs() { return JSON.stringify([this.draft.task, this.draft.notes, this.draft.earlier]); }

  /** Words or notes changed in the other box for this agent: show them here, and ask for a new look. */
  private takeIn() {
    if (this.timer || this.prepared === undefined || this.inputs() === this.prepared) return false;
    if (this.task.value !== this.draft.task) {
      this.task.value = this.draft.task;
      this.added = [];
      this.unsay();
    }
    return true;
  }

  onload() {
    const { el, draft } = this;
    const input = el.createDiv({ cls: 'crosscheck-task-input' });
    const field = input.createEl('label', { cls: 'crosscheck-field' });
    field.createSpan({ text: 'Next task', cls: this.team ? 'crosscheck-unseen' : '' });
    el.toggleClass('crosscheck-team-task', !!this.team);
    this.task = field.createEl('textarea', { attr: { rows: '3', 'data-field': 'task', placeholder: this.team ? 'Give a task. Type @ to pick a teammate.' : 'Add an owner to each open point and make a handoff note.' } });
    this.task.value = draft.task;
    this.task.addEventListener('input', () => { draft.task = this.task.value; this.touched(); this.quiet(); this.added = []; this.unsay(); this.later(); });
    this.quiet();

    const files = input.createDiv({ cls: 'crosscheck-task-files' });
    this.chosen = files.createDiv({ cls: 'crosscheck-chosen' });
    this.add = button(files, { text: 'Add notes', icon: 'plus', cls: 'crosscheck-quiet', action: 'add-notes', run: () => this.togglePicker() });
    this.add.setAttr('aria-expanded', 'false');
    this.picker = el.createDiv({ cls: 'crosscheck-picker' });
    this.picker.hide();
    this.search = this.picker.createEl('input', { type: 'text', attr: { placeholder: 'Find a note', spellcheck: 'false' } });
    named(this.search, 'Find a note');
    this.search.addEventListener('input', () => this.drawNotes());
    this.notes = this.picker.createDiv({ cls: 'crosscheck-notes' });
    this.picker.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); this.togglePicker(); }
    });

    const box = el.createDiv({ cls: 'crosscheck-plan' });
    if (this.team) {
      const line = box.createDiv({ cls: 'crosscheck-brief' });
      this.brief = line.createSpan({ cls: 'crosscheck-faint' });
      const more = button(line, { text: 'Details', cls: 'crosscheck-text', action: 'details', run: () => this.details(more.getAttribute('aria-expanded') !== 'true') });
      more.setAttr('aria-expanded', 'false');
    }
    this.sent = box.createDiv({ cls: 'crosscheck-sent' });
    const bar = createDiv({ cls: 'crosscheck-run-bar' });
    const info = bar.createDiv({ cls: 'crosscheck-faint' });
    this.where = info.createDiv({ cls: 'crosscheck-fine' });
    this.warning = info.createDiv({ cls: 'crosscheck-fine', text: 'Earlier replies can quote notes or memory you did not choose this time.' });
    this.start = button(bar, { text: 'Run', icon: 'play', cls: 'crosscheck-main', action: 'run', run: () => this.run(), refused: () => this.held() });
    this.start.addEventListener(HELD, () => this.held());
    this.start.dataset.run = '';
    this.exact = new ExactText(box, info, this.start, () => this.desk.hold(), () => !!this.desk.help?.store.get().settings.review);
    const size = new ResizeObserver(() => this.exact.resized());
    size.observe(el);
    this.register(() => { size.disconnect(); this.exact.seen.stop(); });
    this.error = box.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
    this.busy = box.createDiv({ cls: 'crosscheck-notice', attr: { role: 'status' } });
    box.append(bar);
    // In the team box the bar stays at the bottom. What a press on Run has to say goes with it, not behind it.
    if (this.team) bar.prepend(this.error);
    this.bar = bar;

    // A note open in another tab can't be used, even if it hasn't changed.
    const { workspace, vault } = this.desk.app, again = () => this.later();
    this.registerEvent(workspace.on('layout-change', again));
    this.registerEvent(vault.on('create', again));
    this.registerEvent(vault.on('modify', () => {
      if (this.plan?.earlier.length || this.plan?.omitted.length) again();
    }));
    this.registerEvent(vault.on('delete', again));
    this.registerEvent(vault.on('rename', again));
    this.register(() => { window.clearTimeout(this.timer); this.behind.stop(); });
  }

  draw({ agents, ais, runs, most }: AgentsView) {
    const agent = agents.find(a => a.id === this.id);
    if (!agent) return false;
    const changed = JSON.stringify(agent) !== JSON.stringify(this.agent);
    // A warning was about one send to one AI. After a switch or a save the next press is a first press again.
    if (this.agent && (agent.ai !== this.agent.ai || agent.model !== this.agent.model || agent.version !== this.agent.version)) this.unsay();
    this.agent = agent;
    fill(this.tools, agent, () => this.drawTools(agent));
    const ai = ais.find(it => it.id === agent.ai)!;
    this.ai = ai.name;
    this.where.setText(ai.where + ' · ' + ai.name + ', ' + (agent.model || 'default model'));
    const { working, own, full } = this.others(runs, most);
    fill(this.busy, [working.map(r => r.id), own?.id, full], () => {
      if (!working.length) return;
      this.busy.createSpan({ text: own ? own.agent + ' is working. You can prepare its next task, and run it when this run ends.'
        : full ? most + ' teammates are working, the most at once. You can prepare this task and run it when one ends.'
          : working.map(r => r.agent).join(', ') + (working.length === 1 ? ' is working.' : ' are working.') + ' This teammate can run at the same time.' });
      const other = working.find(r => r !== own);
      if (!own && other) button(this.busy, { text: 'Open run', cls: 'crosscheck-text', action: 'open-live', run: () => this.desk.go({ kind: 'run', id: other.id }) });
    });
    this.busy.toggle(!!working.length);
    const history = JSON.stringify(runs.filter(r => r.agentId === this.id).map(r => [r.id, r.state, r.version, r.leftOut]));
    const elsewhere = this.takeIn();
    if (changed || elsewhere || history !== this.history) {
      this.history = history;
      this.settled(runs);
      this.refresh();
    }
    // The setting can be turned while this tab is open.
    this.exact.label();
    this.start.disabled = !!own || full || !this.plan;
    return true;
  }

  /** The runs going on, and whether they stop this agent from starting one. The same for every place that sets Run. */
  private others(runs: AgentRun[], most: number) {
    const working = runs.filter(live);
    return { working, own: working.find(r => r.agentId === this.id), full: working.length >= most };
  }

  private details(open: boolean) {
    this.el.toggleClass('show-details', open);
    this.el.find('[data-action="details"]').setAttr('aria-expanded', String(open));
    this.desk.hold();
  }

  shown() { this.refresh(); }
  focus() { this.task.focus(); }
  get text() { return this.draft.task; }
  setText(text: string) {
    if (text === this.draft.task && text === this.task.value) return;
    this.task.value = this.draft.task = text;
    this.touched();
    this.quiet();
    this.added = [];
    this.unsay();
    this.refresh();
  }
  /** Takes back what was said about the last press, and with it a confirmation that waited for a second one. */
  private unsay() { this.clear(); this.warned = ''; }
  /** Empties the line about the last press and puts it back where it stands. */
  private clear() {
    this.error.setText('');
    if (!this.team) this.bar.before(this.error);
  }

  /** In the team feed, nothing about what would be sent is shown until there is something to send. */
  /** Words touched since a run started are the next task, even when they read the same. */
  private touched() { for (const item of this.draft.pending ?? []) delete item.task; }

  private quiet() { this.el.toggleClass('is-empty', !this.draft.task.trim()); }

  /** Never hide a missing-note warning on the strength of a reply, proposal or older deletion. */
  private settled(runs: AgentRun[]) {
    const { draft } = this;
    if (!draft.pending) return;
    draft.pending = draft.pending.filter(item => {
      const run = runs.find(r => r.id === item.id);
      if (!run) return false;
      if (live(run)) return true;
      // It worked: the same words are not left to be run again by accident. A run that failed or was stopped keeps them.
      if ((run.state === 'done' || run.state === 'needs-you') && draft.task === item.task) {
        this.task.value = draft.task = '';
        this.quiet();
      }
      delete item.task;
      item.notes = item.notes.filter(path => {
        const change = run.changes.find(c => c.kind === 'delete' && c.steps[0]?.path === path);
        if (change?.state === 'applied' && change.steps[0]?.state === 'done') draft.notes.remove(path);
        return change?.state === 'held';
      });
      return item.notes.length > 0;
    });
    if (!draft.pending.length) delete draft.pending;
  }

  private drawTools(agent: AgentView) {
    const { tools, menu, desk, id } = this;
    menu.empty();
    const toggle = button(menu, { text: '', icon: 'ellipsis', cls: 'crosscheck-quiet', action: 'agent-tools', run: () => {
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttr('aria-expanded', String(open));
      tools.toggle(open);
      if (open) tools.scrollIntoView({ block: 'nearest' });
      this.desk.hold();
    } });
    named(toggle, 'Teammate settings and folder access');
    toggle.setAttr('aria-expanded', 'false');
    tools.hide();
    for (const f of agent.folders) tools.createDiv({ cls: 'crosscheck-faint', text: (f.whole ? WHOLE_VAULT : f.path) + ': ' + (f.create ? 'read, edit and make new notes' : f.edit ? 'read and edit' : 'read only') });
    const actions = tools.createDiv({ cls: 'crosscheck-actions' });
    button(actions, { text: 'Change', action: 'edit', run: () => desk.go({ kind: 'edit', id }) });
    button(actions, { text: 'Duplicate', action: 'copy', run: () => desk.go({ kind: 'copy', id }) });
    button(actions, { text: 'Remove', cls: 'crosscheck-quiet', action: 'remove', run: event => this.remove(agent, event.currentTarget as HTMLElement) });
  }

  private togglePicker() {
    const open = this.add.getAttribute('aria-expanded') !== 'true';
    this.add.setAttr('aria-expanded', String(open));
    this.add.lastElementChild!.setText(open ? 'Close the list' : 'Add notes');
    setIcon(this.add.find('.crosscheck-icon'), open ? 'x' : 'plus');
    this.picker.toggle(open);
    this.desk.hold();
    if (open) { this.drawNotes(); this.search.focus(); }
    else this.add.focus();
  }

  private drawNotes() {
    const { draft, plan } = this;
    fill(this.chosen, [draft.notes, plan?.files, plan?.skipped], () => {
      for (const path of draft.notes) {
        const row = this.chosen.createDiv({ cls: 'crosscheck-pick', attr: { 'data-chosen': path } });
        // The plan has the path without a likely key in it.
        const shown = safePath(path), skipped = plan?.skipped.find(s => s.path === shown), file = plan?.files.find(f => f.path === shown);
        icon(row, skipped ? 'circle-alert' : 'file-text');
        const name = noteName(row, path);
        if (skipped) name.createSpan({ cls: 'crosscheck-skipped', text: 'Not sent: ' + path + '. ' + skipped.message });
        if (skipped?.review) this.offer(row, path, skipped.review);
        if (file) row.createSpan({ cls: 'crosscheck-faint', text: file.edit ? 'Can edit' : 'Read only' + (file.reason ? ': ' + file.reason : '') });
        const remove = button(row, { text: '', icon: 'x', cls: 'crosscheck-quiet', action: 'take-out', run: () => {
          this.added = [];
          draft.notes.remove(path);
          for (const item of draft.pending ?? []) item.notes.remove(path);
          this.refresh();
          this.add.focus();
        } });
        named(remove, 'Take out ' + path);
      }
    });
    if (this.add.getAttribute('aria-expanded') !== 'true') return;
    const all = this.desk.agents.notes(this.id), query = this.search.value.trim().toLowerCase();
    const found = all.filter(path => !draft.notes.includes(path) && path.toLowerCase().includes(query)), shown = found.slice(0, LISTED);
    // An empty list can also mean that no note may go at all. Say that, and not that there are none.
    const off = all.length ? '' : this.desk.agents.notesOff(this.id);
    fill(this.notes, [shown, found.length, all.length, query, off], () => {
      for (const path of shown) {
        const add = button(this.notes, { text: '', icon: 'plus', cls: 'crosscheck-quiet', run: () => {
          if (!draft.notes.includes(path)) draft.notes.push(path);
          this.search.value = '';
          this.refresh();
          this.search.focus();
          this.desk.say('Added ' + path);
        } });
        add.dataset.note = path;
        noteName(add, path);
      }
      if (!shown.length) this.notes.createDiv({ cls: 'crosscheck-faint', text: off || (!all.length ? 'There are no notes in the folders of this teammate.' : query ? 'No other note has this in its name.' : 'All available notes are selected.') });
      if (found.length > shown.length) this.notes.createDiv({ cls: 'crosscheck-faint', text: plural(found.length - shown.length, 'more note') + '. Type a name to find them.' });
    });
  }

  /** Its text is shown only after the gate agreed, and it goes along only after it was shown. For one run. */
  private offer(row: HTMLElement, path: string, review: Review) {
    const current = () => this.plan?.skipped.some(s => s.review === review);
    const again = () => { this.refresh(); this.error.setText('This note or its permissions changed. Check it again.'); };
    const show = button(row, { text: 'Check this note', cls: 'crosscheck-text', action: 'check-note', run: async () => {
      show.disabled = true;
      const opened = await this.desk.agents.openReview(review);
      // This row was drawn again meanwhile, with a button of its own.
      if (!show.isConnected) return;
      if (!opened || !current()) return again();
      show.hide();
      const body = row.createEl('textarea', { cls: 'crosscheck-exact-text', attr: { readonly: '', spellcheck: 'false' } });
      body.value = markedText(review.text);
      named(body, path);
      body.focus();
      button(row, { text: 'Add for this run', cls: 'crosscheck-text', action: 'add-note', run: () => {
        if (!current()) return again();
        this.added.push(review);
        this.refresh();
        this.add.focus();
      } });
    } });
    named(show, 'Check ' + path);
  }

  /** A text that is a moment behind is never on screen as the one that goes out. */
  private later() {
    window.clearTimeout(this.timer);
    // The vault can report a change after a refused Run. Do not lose the explanation.
    this.plan = undefined;
    this.start.disabled = true;
    this.timer = window.setTimeout(() => this.refresh(), 250);
  }

  private refresh() {
    const { notes, chosen } = this, top = notes.scrollTop, held = notes.doc.activeElement as HTMLElement | null;
    const add = held?.dataset.note, remove = held?.closest<HTMLElement>('[data-chosen]')?.dataset.chosen;
    this.desk.steady(() => {
      this.prepare();
      this.drawNotes();
      notes.scrollTop = top;
    }, () => {
      const changed = this.plan?.text !== this.planned;
      this.planned = this.plan?.text;
      return changed && this.el.isShown();
    });
    // Restore only a button that this refresh removed, never another tab's focus.
    if (!held || held.isConnected || notes.doc.activeElement !== notes.doc.body) return;
    if (add) (notes.findAll('button').find(b => b.dataset.note === add) ?? this.search).focus({ preventScroll: true });
    if (remove) (chosen.findAll('[data-chosen]').find(r => r.dataset.chosen === remove)?.find('button') ?? this.add).focus({ preventScroll: true });
  }

  private chooseEarlier(run?: AgentRun, restore?: EarlierMessage) {
    if (!this.plan) return;
    const ids = this.plan.earlier.map(e => e.run);
    this.unsay();
    if (!run) {
      this.draft.earlier = [];
      this.addBack = [];
    } else {
      const out = !restore && !run.leftOut && ids.includes(run.id);
      const temporary = this.addBack.some(e => e.run === run.id);
      this.addBack = this.addBack.filter(e => e.run !== run.id);
      if (restore) this.addBack.push({ run: run.id, changed: restore.changed });
      this.draft.earlier = ids.filter(id => id !== run.id);
      if (!out || temporary) this.draft.earlier.push(run.id);
      if ((out && !temporary) || run.leftOut) {
        const saved = this.desk.agents.keepOut(run.id, out);
        if (!saved.ok) this.error.setText(saved.message);
      }
    }
    this.refresh();
    if (restore) {
      const entry = this.plan?.earlier.find(e => e.run === restore.run && e.included && e.changed === restore.changed);
      if (entry) this.exact.open(entry);
      else this.error.setText('This message could not be added back. Check the list again.');
    }
  }

  private prepare() {
    window.clearTimeout(this.timer);
    this.timer = 0;
    const { task, notes } = this.draft;
    this.prepared = this.inputs();
    const earlier = this.draft.earlier ?? (task.trim() ? this.desk.agents.latest(this.id) : []);
    const made = this.desk.agents.prepare({ agent: this.id, task, notes, earlier, addBack: this.addBack, added: this.added });
    this.plan = made.ok ? made.value : undefined;
    this.problem = made.ok ? '' : made.message;
    if (this.warned && this.warned !== JSON.stringify([this.plan?.text, task])) this.warned = '';
    const { plan, problem } = this, view = this.desk.agents.get(), { runs, most } = view, adds = view.ais.find(it => it.id === view.agents.find(a => a.id === this.id)?.ai)?.adds ?? '', { own, full } = this.others(runs, most);
    this.quiet();
    this.start.disabled = !!own || full || !plan;
    // An added reply may be waiting for room. Never renew consent when the note changes again.
    this.addBack = this.addBack.filter(added => plan?.earlier.some(e => e.run === added.run && (!e.changed || e.changed === added.changed)));
    this.warning.toggle(!!plan?.earlier.some(e => e.reply));
    if (this.brief) {
      const count = plan?.earlier.filter(e => e.included).length;
      this.brief.setText(plan ? 'Sends ' + list(['your task', ...plan.files.length ? [plural(plan.files.length, 'note')] : [],
        ...plan.memories.length ? [plural(plan.memories.length, 'memory', 'memories')] : [],
        ...count ? [plural(count, 'earlier message') + (plan.earlier.some(e => e.included && e.reply) ? ' (may quote notes or memory)' : '')] : []]) + ' to ' + this.ai + '.' : '');
      this.brief.parentElement!.toggle(!!plan);
      this.el.toggleClass('has-plan', !!plan);
      // Memories, marks and a note that stays behind are read before Run, so they open the rest by themselves.
      const fine = JSON.stringify([plan?.memories, plan?.invisible, plan?.skipped.map(s => s.path)]);
      if (plan && fine !== this.fine) {
        this.fine = fine;
        if (plan.memories.length || plan.invisible.length || plan.skipped.length) this.details(true);
      }
    }
    fill(this.sent, [plan && [plan.files, plan.folders, plan.skipped, plan.invisible, plan.earlier, plan.omitted, plan.noChanges, plan.memories], this.history, problem, adds, !task.trim()], () => {
      if (!plan) {
        const why = this.sent.createDiv({ text: task.trim() ? problem : 'Write a task. Choose the notes it needs, if any.' });
        why.createDiv({ cls: 'crosscheck-faint', text: adds });
        return;
      }
      const line = (label: string, value: string, hint: string) => {
        this.sent.createEl('strong', { text: label });
        const details = this.sent.createDiv({ text: value });
        details.createDiv({ cls: 'crosscheck-faint', text: hint });
        return details;
      };
      const read = plan.files.filter(f => !f.edit).map(f => f.path);
      const count = plan.earlier.filter(e => e.included).length;
      const sends = line('Sends', 'Your task, ' + (plan.files.length ? plural(plan.files.length, plan.files.some(f => f.reason) ? 'note' : 'whole note') : 'no notes') + ' and ' +
        (count ? plural(count, 'earlier message') : 'no earlier messages') + ' to ' + this.ai + '.',
        'Also sent: the teammate’s name, role, instructions and “ask me first” text' + (plan.folders.length ? ', and the names of destination folders' : '') + '. ' + adds);
      explainMarks(sends, plan);
      // Every memory that goes, word for word, here in the summary: it is read before Run, not somewhere down in the text.
      if (plan.memories.length) {
        const m = line('Memories', `${plan.memories.length === 1 ? '1 memory goes' : `${plan.memories.length} memories go`} with this task, exactly as written here:`, `You approved these in Crosscheck. Turn memory off for ${this.ai}, or forget one, to leave it out.`);
        const ul = m.createEl('ul', { attr: { 'data-cc': 'agent-memories' } });
        for (const line of plan.memories) ul.createEl('li', { text: line.replace(/^-\s*/, '') });
      }
      earlierChoices(sends, plan, runs.filter(r => r.agentId === this.id && !live(r)),
        (run, restore) => this.chooseEarlier(run, restore), entry => { if (this.plan) this.exact.open(entry); }, () => this.desk.hold());
      const edits = plan.files.filter(f => f.edit).map(f => f.path);
      const changes = [edits.length && 'It may change ' + list(edits) + '.', plan.folders.length && 'It may make new notes in ' + list([...plan.folders]) + '.'].filter(Boolean);
      line('May change', [plan.noChanges || changes.join(' '), read.length && 'It may only read ' + list(read) + '.'].filter(Boolean).join(' '),
        changes.length ? 'It can do this without asking first. Moves, deletions, removed lines and anything unclear wait for you.' : 'It cannot make new notes.');
    });
    this.exact.draw(plan, this.agent!, task, notes);
    this.behind.check();
  }

  /** A press that ran nothing says so beside Run, and it stays: a notice is soon gone. What already says why is left. */
  private held() {
    // With the box empty there is nothing that did not run: a press right after a run must not read as if that one failed.
    if (!this.draft.task.trim() || this.error.getText()) return;
    // On the teammate's own page nothing stands under Run, so a line there moves no button from under the pointer.
    if (!this.team) this.bar.after(this.error);
    this.error.setText('Nothing was run, because this had only just changed. Press Run again.');
    this.desk.hold();
    this.error.scrollIntoView({ block: 'nearest' });
  }

  private run() {
    this.clear();
    if (this.timer || this.inputs() !== this.prepared) {
      this.takeIn();
      this.refresh();
      this.error.setText(this.problem || 'The text changed just now. Check it, then run it.');
      return;
    }
    const { plan } = this;
    if (!plan) { this.error.setText(this.problem); if (!this.draft.task.trim()) this.task.focus(); return; }
    if (!this.exact.checked(plan) || this.stops(plan)) return;
    const done = this.desk.agents.run(plan);
    this.added = [];
    if (done.ok) {
      const notes = plan.files.filter(file => file.edit).map(file => file.path);
      // The team box is emptied below. The teammate's own box keeps the words until the run has worked.
      if (notes.length || !this.team) (this.draft.pending ??= []).push({ id: done.value, notes, ...!this.team && { task: this.draft.task } });
      delete this.draft.earlier;
      this.prepared = this.inputs();
      this.addBack = [];
      this.exact.reset();
      this.unsay();
      if (!this.team) { this.desk.go({ kind: 'run', id: done.value }); return; }
      this.setText('');
      this.team.sent();
      return;
    }
    // The plan may be used up or out of date, so what is on screen is made again.
    this.refresh();
    this.error.setText(done.message);
    if (this.plan && this.plan.text !== plan.text) this.exact.open();
    this.error.scrollIntoView({ block: 'nearest' });
  }

  /** As in chat: with review off, one press still stops once for a likely password or characters that do not show. */
  private stops(plan: Plan) {
    if (this.desk.help?.store.get().settings.review) return false;
    const reasons = [looksSecret(this.draft.task) && 'Your task looks like it holds a password or key.',
      plan.invisible.length && 'The text holds characters that do not show.'].filter(Boolean);
    const state = JSON.stringify([plan.text, this.draft.task]);
    const confirmed = this.warned === state;
    this.warned = '';
    if (!reasons.length || confirmed) return false;
    this.warned = state;
    this.error.setText(`Nothing was run yet. ${reasons.join(' ')} Press Run again to run it.`);
    // A second press right away is no answer to a sentence that just appeared.
    this.desk.hold();
    this.error.scrollIntoView({ block: 'nearest' });
    return true;
  }

  private remove({ name }: AgentView, at: HTMLElement) {
    const { desk, id } = this;
    let removed = false;
    new ConfirmModal(desk.app, at, {
      title: `Remove ${name}?`, text: 'Its earlier runs stay, and you can still undo them. What still waits in them can then only be left out.', action: 'Remove',
      run: async () => {
        const done = desk.agents.removeAgent(id);
        if (!done.ok) return done.message;
        desk.drafts.tasks.delete(id);
        removed = true;
        return '';
      },
      // The button that had the focus is gone.
      closed: () => { if (removed) desk.go(); },
    }).open();
  }
}
