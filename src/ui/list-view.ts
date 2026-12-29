import { ItemView, Keymap, type WorkspaceLeaf } from 'obsidian';
import type { PageSummary, Snapshot, Store, TaskNote } from '../app/store';
import { plain } from '../page/markdown';
import type { Actions } from './actions';
import { Row, Rows, button, fill } from './dom';
import { ICON } from './host';
import { drawOrphans } from './orphans';

export const LIST_VIEW = 'crosscheck-list';

type Entry = { kind: 'page'; page: PageSummary } | { kind: 'task'; task: TaskNote; by: string };
const GROUPS = [['needs-you', 'Needs you'], ['running', 'Running'], ['quiet', 'Quiet']] as const;

export class CrosscheckListView extends ItemView {
  private groups: { id: string; el: HTMLElement; note: HTMLElement; rows: Rows<Entry> }[] = [];
  private empty!: HTMLElement;
  private orphans!: HTMLElement;

  constructor(leaf: WorkspaceLeaf, private store: Store, private actions: Actions) { super(leaf); }
  getViewType() { return LIST_VIEW; }
  getIcon() { return ICON; }
  getDisplayText() { return 'Crosscheck'; }

  async onOpen() {
    const root = this.contentEl;
    root.addClass('crosscheck-list');
    const bar = root.createDiv({ cls: 'crosscheck-list-bar' });
    button(bar, { text: 'New page', icon: 'plus', run: () => this.actions.newPage() });
    this.orphans = root.createDiv();
    this.empty = root.createDiv({ cls: 'crosscheck-list-empty' });
    for (const [id, title] of GROUPS) {
      const el = root.createEl('section', { cls: 'crosscheck-list-group', attr: { 'data-group': id } });
      el.createEl('h3', { cls: 'crosscheck-heading', text: title });
      const rows = el.createDiv();
      const note = el.createDiv({ cls: 'crosscheck-list-note', text: 'A task opens as a new page. Answers are not written back to the task note.' });
      this.groups.push({ id, el, note, rows: this.addChild(new Rows<Entry>(rows, e => e.kind === 'page' ? e.page.path : `task ${e.task.path}`, () => new EntryRow(this.actions))) });
    }
    this.registerDomEvent(root, 'keydown', event => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (!step) return;
      const all = root.findAll('button').filter(el => el.isShown()), next = all[all.indexOf(event.target as HTMLElement) + step];
      if (!next) return;
      event.preventDefault();
      next.focus();
    });
    this.register(this.store.subscribe(() => this.draw(this.store.get())));
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.mark()));
    this.registerEvent(this.app.workspace.on('layout-change', () => this.mark()));
    this.draw(this.store.get());
  }

  private draw({ ready, pages, tasks, providers, orphans }: Snapshot) {
    fill(this.orphans, orphans, () => drawOrphans(this.orphans, orphans, this.store));
    for (const { id, el, note, rows } of this.groups) {
      const entries: Entry[] = pages.filter(p => p.group === id).map(page => ({ kind: 'page', page }));
      const waiting = id === 'needs-you' ? tasks : [];
      entries.push(...waiting.map((task): Entry => ({ kind: 'task', task, by: providers.find(p => p.id === task.provider)?.name ?? task.provider })));
      rows.set(entries);
      note.toggle(waiting.length > 0);
      el.toggle(entries.length > 0);
    }
    const none = !pages.length && !tasks.length;
    this.empty.toggle(!ready || none);
    fill(this.empty, [ready, none], () => {
      if (!ready) { this.empty.setText('Looking for your pages'); return; }
      this.empty.createDiv({ text: 'No pages yet. Make one for a piece of work, or look at the sample first.' });
      button(this.empty, { text: 'Open a sample page', run: () => { void this.actions.sample(); } });
    });
    this.mark();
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
    const task = entry.kind === 'task', title = task ? entry.task.title : plain(entry.page.title);
    if (task) this.el.dataset.task = entry.task.path; else this.el.dataset.page = entry.page.path;
    fill(this.el, task ? entry : [title, entry.page.sample, entry.page.group, entry.page.reason], () => {
      const line = this.el.createSpan({ cls: 'crosscheck-entry-title' });
      line.createSpan({ text: title });
      if (!task && entry.page.sample) line.createSpan({ cls: 'crosscheck-sample', text: 'Sample' });
      const reason = task ? `Task for ${entry.by}` : entry.page.reason;
      if (!reason) return;
      const why = this.el.createSpan({ cls: 'crosscheck-entry-why' });
      if (!task && entry.page.group === 'running') why.createSpan({ cls: 'crosscheck-ring', attr: { 'aria-hidden': 'true' } });
      why.createSpan({ text: reason });
    });
  }
}
