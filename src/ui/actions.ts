import { Events, MarkdownView, Notice, type App, type PaneType, type Plugin } from 'obsidian';
import type { Result, Store } from '../app/store';
import { ASSISTANT_VIEW, CrosscheckAssistantView } from './assistant-view';
import type { Drafts } from './composer';
import { AGENTS_VIEW, CrosscheckAgentsView } from './agents/view';
import { button, tell, Watch } from './dom';
import { LIST_VIEW } from './list-view';
import { PagePicker, PasteChatModal } from './modals';
import { CrosscheckPageView, PAGE_VIEW } from './page-view';

/** `free` is false once the user does something while it opens. The focus stays with him then. */
type Open = (path: string, free?: () => boolean) => Promise<unknown>;
const always = () => true;

/** What commands, buttons and lists all do the same way. */
export class Actions {
  private app: App;
  /** Obsidian says nothing when a tab goes from one chat to another. */
  readonly tabs = new Events();
  /** Notices about chats that were not opened. One goes away when its chat is opened in any other way. */
  private offers = new Map<string, Notice>();
  private newest = 0;
  constructor(plugin: Plugin, private store: Store, private drafts: Drafts) { this.app = plugin.app; }

  /** `at` is the button that was pressed, if there was one. */
  newChat(at?: HTMLElement) { return this.empty((path, free) => this.openPage(path, false, free), at); }
  newInAssistant(at?: HTMLElement) { return this.empty((path, free) => this.openAssistant(path, free), at); }
  sample() { return this.create(() => this.store.createSample(), (path, free) => this.openPage(path, false, free)); }

  /** Two presses in a row make one chat, and the last one opens it. */
  private empty(open: Open, at?: HTMLElement) {
    const turn = ++this.newest;
    return this.create(() => this.store.newChat(), open, at, () => turn === this.newest);
  }

  /** Opens a chat once it is saved. If the user has moved on by then, it is only offered. */
  private async create(make: () => Promise<Result<string>>, open: Open, at?: HTMLElement, wanted = () => true) {
    const user = new Watch(this.app);
    try {
      const made = await make();
      if (!wanted()) return;
      const moved = user.movedOn();
      // On a button he has left, he would not see it.
      if (!made.ok) tell(moved ? undefined : at, made.message);
      else if (!moved) await open(made.value, user.untouched());
      else if (this.current() !== made.value) this.offer(made.value, open);
    } finally { user.stop(); }
  }

  private offer(path: string, open: Open) {
    // It can get a new name while the notice is there.
    const file = this.app.vault.getFileByPath(path), words = createFragment(), box = words.createDiv({ cls: 'crosscheck-offer' });
    box.createDiv({ text: `"${file?.basename ?? path}" is ready. It is in your list of chats.` });
    // Only the button opens it. A click on the rest of a notice is how people get rid of one.
    button(box, { text: 'Open the chat', run: () => { void open(file?.path ?? path); } });
    this.offers.get(path)?.hide();
    const notice = new Notice(words, 15000);
    this.offers.set(path, notice);
    // He may be typing, so a click on it leaves the cursor where it is.
    notice.containerEl.addEventListener('mousedown', event => event.preventDefault());
  }

  async openPage(path: string, where: PaneType | boolean = false, free = always) {
    const { workspace } = this.app;
    this.offers.get(path)?.hide();
    // Read from the saved state, because a tab that was never shown has no view yet.
    const open = workspace.getLeavesOfType(PAGE_VIEW);
    const same = where ? undefined : open.find(leaf => leaf.getViewState().state?.path === path);
    const leaf = same ?? (where ? undefined : open.find(leaf => !leaf.getViewState().state?.path)) ?? workspace.getLeaf(where);
    if (!same) await leaf.setViewState({ type: PAGE_VIEW, state: { path } });
    if (!free()) return undefined;
    await workspace.revealLeaf(leaf);
    if (!free()) return undefined;
    workspace.setActiveLeaf(leaf, { focus: true });
    // The tab may have moved on while it was being shown.
    if (leaf.view instanceof CrosscheckPageView && leaf.view.path === path) { leaf.view.focusQuestion(); return leaf.view; }
    return undefined;
  }

  /** The panel beside a note. Without a chat to show it opens the one in front, or a new one. */
  async openAssistant(path?: string, free = always) {
    const { workspace } = this.app, open = workspace.getLeavesOfType(ASSISTANT_VIEW)[0];
    const shown = open?.getViewState().state?.path as string | undefined;
    // The panel comes back with Obsidian, and its chat may be gone by then.
    path ??= [shown, this.current()].find(it => it && (!this.store.get().ready || this.isPage(it)));
    if (!path) { await this.newInAssistant(); return; }
    this.offers.get(path)?.hide();
    const leaf = await workspace.ensureSideLeaf(ASSISTANT_VIEW, 'right', { reveal: true, state: { path } });
    if (!free()) return;
    workspace.setActiveLeaf(leaf, { focus: true });
    if (leaf.view instanceof CrosscheckAssistantView) leaf.view.focusQuestion();
  }

  /** The start screen, for when there is no chat to open. */
  async openStart() { await this.openPage(''); }

  async openAgents(id?: string) {
    const { workspace } = this.app, open = workspace.getLeavesOfType(AGENTS_VIEW)[0], leaf = open ?? workspace.getLeaf('tab');
    if (!open) await leaf.setViewState({ type: AGENTS_VIEW, active: true });
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true });
    // With an id, its thread, where a task is typed. Without one, a tab that was already open goes back to all agents. Nothing is prepared or run.
    if (leaf.view instanceof CrosscheckAgentsView && (id || open)) leaf.view.go(id ? { kind: 'task', id } : undefined);
  }

  async openList() {
    const leaf = await this.app.workspace.ensureSideLeaf(LIST_VIEW, 'left', { active: true, reveal: true });
    leaf.view.containerEl.querySelector<HTMLElement>('.crosscheck-list button')?.focus();
  }

  pick() {
    const { pages } = this.store.get(), current = this.current();
    // From the plain note, the page wanted is almost always that one.
    if (current && !this.app.workspace.getActiveViewOfType(CrosscheckPageView)) void this.openPage(current);
    else if (!pages.length) void this.openStart();
    else new PagePicker(this.app, pages, path => { void this.openPage(path); }).open();
  }

  /** `task` notes come with a question, so one click after the preview is enough. */
  startFrom(path: string, task = false) {
    return this.create(async () => {
      const made = await this.store.startFromNote(path);
      if (!made.ok) return made;
      const { provider } = made.value, file = this.app.vault.getFileByPath(made.value.path);
      if (file) this.drafts.set(file, { question: task ? 'Do what the goal asks.' : '', provider });
      return { ok: true, value: made.value.path };
    }, async (made, free) => {
      const view = await this.openPage(made, 'tab', free);
      if (task) view?.openPreview();
      new Notice('Chat started. Answers stay in it and are not written back to the note.');
    });
  }

  async copy(path: string, at?: HTMLElement) {
    const view = this.app.workspace.getActiveViewOfType(CrosscheckPageView);
    // Nothing can be pasted into a chat that can't be read.
    const back = view?.path === path && view.readable ? ', then use "Paste a chat" to bring the answer back' : '';
    const done = await this.store.copyPage(path);
    if (done.ok) tell(at, 'Chat copied.', `Chat copied. Paste it into any AI${back}.`); else tell(at, done.message);
  }

  paste(path: string, at?: HTMLElement) {
    // The dialog can stay open while the note gets a new name.
    const { vault } = this.app, file = vault.getFileByPath(path), now = () => file?.path ?? path;
    new PasteChatModal(this.app, at, async input => {
      if (vault.getFileByPath(now()) !== file) return 'This chat was deleted or replaced while you were here. Nothing was added.';
      const user = new Watch(this.app);
      try {
        const done = await this.store.pasteChat(now(), input);
        if (!done.ok) return done.message;
        // Opening it again would take the place of whatever is in front by now, and the focus from what he is typing.
        if (this.current() === now() && !user.movedOn()) (await this.openPage(now(), false, user.untouched()))?.goTo(done.value);
        else new Notice(`Added to "${now().split('/').pop()?.replace(/\.md$/, '')}".`);
      } finally { user.stop(); }
      return '';
    }).open();
  }

  /** The page in front of the user, whether it shows as a page or as a plain note. */
  current(): string | undefined {
    const view = this.app.workspace.getActiveViewOfType(CrosscheckPageView);
    if (view) return view.path || undefined;
    const path = this.note();
    return path && this.isPage(path) ? path : undefined;
  }

  isPage(path: string) { return this.store.get().pages.some(page => page.path === path); }

  note() { return this.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path; }
}
