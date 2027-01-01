import { ItemView, Keymap, type WorkspaceLeaf } from 'obsidian';
import type { Agents } from '../app/agents-contract';
import type { PageSummary, Snapshot, Store, TaskNote } from '../app/store';
import type { Actions } from './actions';
import { AGENTS_ICON } from './agents/view';
import { Row, Rows, arrowKeys, button, fill, named } from './dom';
import { ICON } from './host';
import { noteName } from './names';
import { drawOrphans } from './orphans';

export const LIST_VIEW = 'crosscheck-list';

type Entry = { kind: 'page'; page: PageSummary; note: string } | { kind: 'task'; task: TaskNote; by: string };
const GROUPS = [['needs-you', 'Needs you'], ['running', 'Running'], ['quiet', 'Chats']] as const;
/** With fewer, all of them are in sight anyway. */
const SEARCH_FROM = 6;

export class CrosscheckListView extends ItemView {
  private groups: { id: string; el: HTMLElement; note: HTMLElement; rows: Rows<Entry> }[] = [];
  private empty!: HTMLElement;
  private orphans!: HTMLElement;
  private search!: HTMLInputElement;
  private none!: HTMLElement;

  constructor(leaf: WorkspaceLeaf, private store: Store, private actions: Actions, private agents?: Agents) { super(leaf); }
  getViewType() { return LIST_VIEW; }
  getIcon() { return ICON; }
  getDisplayText() { return 'Crosscheck'; }

  async onOpen() {
    const root = this.contentEl;
    root.addClass('crosscheck-list');
    const bar = root.createDiv({ cls: 'crosscheck-list-bar' });
    button(bar, { text: 'New chat', icon: 'plus', run: event => { void this.actions.newChat(event.currentTarget as HTMLElement); } });
    const { agents } = this;
    if (agents) {
      const open = button(bar, { text: 'Teammates', icon: AGENTS_ICON, action: 'agents', run: () => { void this.actions.openAgents(); } });
      const draw = () => open.toggle(agents.get().on);
      this.register(agents.subscribe(draw));
      draw();
    }
    this.search = root.createEl('input', { cls: 'crosscheck-search', attr: { type: 'search', placeholder: 'Search chats', 'data-cc': 'search', spellcheck: 'false' } });
    named(this.search, 'Search chats by name');
    this.search.addEventListener('input', () => this.filter());
    this.search.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !this.search.value) return;
      event.preventDefault();
      event.stopPropagation();
      this.search.value = '';
      this.filter();
    });
    this.orphans = root.createDiv();
    this.empty = root.createDiv({ cls: 'crosscheck-list-empty' });
    for (const [id, title] of GROUPS) {
      const el = root.createEl('section', { cls: 'crosscheck-list-group', attr: { 'data-group': id } });
      el.createEl('h3', { cls: 'crosscheck-heading', text: title });
      const rows = el.createDiv();
      const note = el.createDiv({ cls: 'crosscheck-list-note', text: 'A task opens as a new chat. Answers are not written back to the task note.' });
      this.groups.push({ id, el, note, rows: this.addChild(new Rows<Entry>(rows, e => e.kind === 'page' ? e.page.path : `task ${e.task.path}`, () => new EntryRow(this.actions))) });
    }
    this.none = root.createDiv({ cls: 'crosscheck-list-none', text: 'No chat has that name.', attr: { role: 'status' } });
    arrowKeys(root);
    this.register(this.store.subscribe(() => this.draw(this.store.get())));
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.mark()));
    this.registerEvent(this.app.workspace.on('layout-change', () => this.mark()));
    this.registerEvent(this.actions.tabs.on('moved', () => this.mark()));
    this.draw(this.store.get());
  }

  private draw({ ready, pages, tasks, providers, orphans }: Snapshot) {
    fill(this.orphans, orphans, () => drawOrphans(this.orphans, orphans, this.store));
    for (const { id, el, note, rows } of this.groups) {
      const entries: Entry[] = pages.filter(p => p.group === id).map(page => ({ kind: 'page', page, note: noteName(page, pages) }));
      const waiting = id === 'needs-you' ? tasks : [];
      entries.push(...waiting.map((task): Entry => ({ kind: 'task', task, by: providers.find(p => p.id === task.provider)?.name ?? task.provider })));
      rows.set(entries);
      note.toggle(waiting.length > 0);
    }
    this.search.toggle(this.search.value !== '' || pages.length + tasks.length >= SEARCH_FROM);
    const none = !pages.length && !tasks.length;
    this.empty.toggle(!ready || none);
    fill(this.empty, [ready, none], () => {
      if (!ready) { this.empty.setText('Looking for your chats'); return; }
      this.empty.createDiv({ text: 'No chats yet. Start one, or look at the sample first.' });
      button(this.empty, { text: 'Open a sample chat', run: () => { void this.actions.sample(); } });
    });
    this.filter();
    this.mark();
  }

  /** Only hides rows: nothing is moved or rebuilt, so the focus stays where it is. */
  private filter() {
    const words = this.search.value.trim().toLocaleLowerCase();
    let found = 0;
    for (const { id, el } of this.groups) {
      // What is running or waits for you is never hidden, also when it starts while something is typed.
      const always = id !== 'quiet';
      let here = 0, shown = 0;
      el.findAll('.crosscheck-entry').forEach(entry => {
        const match = !words || entry.find('.crosscheck-entry-title').textContent!.toLocaleLowerCase().includes(words);
        entry.toggle(match || always);
        if (match) here++;
        if (match || always) shown++;
      });
      el.toggle(shown > 0);
      found += here;
    }
    this.none.toggle(!!words && !found);
  }

  /** Shows which page is in front. */
  private mark() {
    const current = this.actions.current() ?? this.last;
    this.last = current;
    this.contentEl.findAll('[data-page]').forEach(el => {
      const on = el.dataset.page === current;
      el.toggleClass('is-active', on);
      if (on) el.setAttr('aria-current', 'page'); else el.removeAttribute('aria-current');
    });
  }
  /** Kept while the list itself has the focus. */
  private last?: string;
}

class EntryRow extends Row<Entry> {
  readonly el = createEl('button', { cls: 'crosscheck-entry', attr: { type: 'button' } });
  private entry?: Entry;
  constructor(private actions: Actions) { super(); }

  onload() {
    this.el.addEventListener('click', event => {
      if (this.entry?.kind === 'task') void this.actions.startFrom(this.entry.task.path, true);
      else if (this.entry) void this.actions.openPage(this.entry.page.path, Keymap.isModEvent(event));
    });
  }

  draw(entry: Entry) {
    this.entry = entry;
    const task = entry.kind === 'task', title = task ? entry.task.title : entry.page.title, note = task ? '' : entry.note;
    if (task) this.el.dataset.task = entry.task.path; else this.el.dataset.page = entry.page.path;
    fill(this.el, task ? entry : [title, note, entry.page.sample, entry.page.group, entry.page.reason], () => {
      const line = this.el.createSpan({ cls: 'crosscheck-entry-title' });
      line.createSpan({ text: title });
      if (!task && entry.page.sample) line.createSpan({ cls: 'crosscheck-sample', text: 'Sample' });
      if (note) this.el.createSpan({ cls: 'crosscheck-entry-why', text: note });
      const reason = task ? `Task for ${entry.by}` : entry.page.reason;
      if (!reason) return;
      const why = this.el.createSpan({ cls: 'crosscheck-entry-why' });
      if (!task && entry.page.group === 'running') why.createSpan({ cls: 'crosscheck-ring', attr: { 'aria-hidden': 'true' } });
      why.createSpan({ text: reason });
    });
  }
}
