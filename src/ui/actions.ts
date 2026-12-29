import { Events, MarkdownView, Notice, type App, type PaneType, type Plugin } from 'obsidian';
import type { Store } from '../app/store';
import { ASSISTANT_VIEW, CrosscheckAssistantView } from './assistant-view';
import type { Drafts } from './composer';
import { AGENTS_VIEW } from './agents/view';
import { tell } from './dom';
import { LIST_VIEW } from './list-view';
import { PagePicker, PasteChatModal } from './modals';
import { CrosscheckPageView, PAGE_VIEW } from './page-view';

/** What commands, buttons and lists all do the same way. */
export class Actions {
  private app: App;
  /** Obsidian says nothing when a tab goes from one chat to another. */
  readonly tabs = new Events();
  constructor(plugin: Plugin, private store: Store, private drafts: Drafts) { this.app = plugin.app; }

  /** `at` is the button that was pressed, if there was one. */
  async newChat(at?: HTMLElement) {
    const made = await this.store.newChat();
    if (made.ok) await this.openPage(made.value); else tell(at, made.message);
  }

  async sample() {
    const made = await this.store.createSample();
    if (made.ok) await this.openPage(made.value); else new Notice(made.message);
  }

  async openPage(path: string, where: PaneType | boolean = false) {
    const { workspace } = this.app;
    // Read from the saved state, because a tab that was never shown has no view yet.
    const open = workspace.getLeavesOfType(PAGE_VIEW);
    const same = where ? undefined : open.find(leaf => leaf.getViewState().state?.path === path);
    const leaf = same ?? (where ? undefined : open.find(leaf => !leaf.getViewState().state?.path)) ?? workspace.getLeaf(where);
    if (!same) await leaf.setViewState({ type: PAGE_VIEW, state: { path }, active: true });
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true });
    // The tab may have moved on while it was being shown.
    if (leaf.view instanceof CrosscheckPageView && leaf.view.path === path) { leaf.view.focusQuestion(); return leaf.view; }
    return undefined;
  }

  /** The panel beside a note. Without a chat to show it opens the one in front, or a new one. */
  async openAssistant(path?: string) {
    const { workspace } = this.app, open = workspace.getLeavesOfType(ASSISTANT_VIEW)[0];
    const shown = open?.getViewState().state?.path as string | undefined;
    // The panel comes back with Obsidian, and its chat may be gone by then.
    path ??= [shown, this.current()].find(it => it && (!this.store.get().ready || this.isPage(it)));
    if (!path) {
      const made = await this.store.newChat();
      if (!made.ok) { new Notice(made.message); return; }
      path = made.value;
    }
    const leaf = await workspace.ensureSideLeaf(ASSISTANT_VIEW, 'right', { active: true, reveal: true, state: { path } });
    if (leaf.view instanceof CrosscheckAssistantView) leaf.view.focusQuestion();
  }

  async newInAssistant(at?: HTMLElement) {
    const made = await this.store.newChat();
    if (made.ok) await this.openAssistant(made.value); else tell(at, made.message);
  }

  /** The start screen, for when there is no chat to open. */
  async openStart() { await this.openPage(''); }

  async openAgents() {
    const { workspace } = this.app, open = workspace.getLeavesOfType(AGENTS_VIEW)[0], leaf = open ?? workspace.getLeaf('tab');
    if (!open) await leaf.setViewState({ type: AGENTS_VIEW, active: true });
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true });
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
  async startFrom(path: string, task = false) {
    const made = await this.store.startFromNote(path);
    if (!made.ok) { new Notice(made.message); return; }
    const { provider } = made.value, file = this.app.vault.getFileByPath(made.value.path);
    if (file) this.drafts.set(file, { question: task ? 'Do what the goal asks.' : '', provider });
    const view = await this.openPage(made.value.path, 'tab');
    if (task) view?.openPreview();
    new Notice('Chat started. Answers stay in it and are not written back to the note.');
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
      const done = await this.store.pasteChat(now(), input);
      if (!done.ok) return done.message;
      // Opening it again would take the place of whatever is in front by now.
      if (this.current() === now()) (await this.openPage(now()))?.goTo(done.value);
      else new Notice(`Added to "${now().split('/').pop()?.replace(/\.md$/, '')}".`);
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
