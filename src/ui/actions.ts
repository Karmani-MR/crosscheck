import { MarkdownView, Notice, type App, type PaneType, type Plugin } from 'obsidian';
import type { Store } from '../app/store';
import type { Draft } from './composer';
import { LIST_VIEW } from './list-view';
import { NewPageModal, PagePicker, PasteChatModal } from './modals';
import { CrosscheckPageView, PAGE_VIEW } from './page-view';

/** What commands, buttons and lists all do the same way. */
export class Actions {
  private app: App;
  constructor(plugin: Plugin, private store: Store, private drafts: Map<string, Draft>) { this.app = plugin.app; }

  newPage() {
    new NewPageModal(this.app, async input => {
      const made = await this.store.createPage(input);
      if (made.ok) await this.openPage(made.value);
      return made.ok ? '' : made.message;
    }).open();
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
    if (leaf.view instanceof CrosscheckPageView) { leaf.view.focusQuestion(); return leaf.view; }
    return undefined;
  }

  /** The start screen, for when there is no page to open. */
  async openStart() { await this.openPage(''); }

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
    const { provider } = made.value;
    this.drafts.set(made.value.path, { question: task ? 'Do what the goal asks.' : '', provider });
    const view = await this.openPage(made.value.path, 'tab');
    if (task) view?.openPreview();
    new Notice('Page started. Answers stay on it and are not written back to the note.');
  }

  async copy(path: string) {
    const done = await this.store.copyPage(path);
    new Notice(done.ok ? 'Page copied. Paste it into any AI, then use "Paste a chat" to bring the answer back.' : done.message);
  }

  paste(path: string) {
    new PasteChatModal(this.app, async input => {
      const done = await this.store.pasteChat(path, input);
      if (done.ok) (await this.openPage(path))?.goTo(done.value);
      return done.ok ? '' : done.message;
    }).open();
  }

  /** The page in front of the user, whether it shows as a page or as a plain note. */
  current(): string | undefined {
    const view = this.app.workspace.getActiveViewOfType(CrosscheckPageView);
    if (view) return view.path || undefined;
    const path = this.note();
    return this.store.get().pages.find(page => page.path === path)?.path;
  }

  note() { return this.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path; }
}
