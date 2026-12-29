import type { Plugin } from 'obsidian';
import type { Store } from '../app/store';
import { Actions } from './actions';
import type { Draft } from './composer';
import { ICON } from './host';
import { CrosscheckListView, LIST_VIEW } from './list-view';
import { CrosscheckPageView, PAGE_VIEW } from './page-view';
import { CrosscheckSettings } from './settings';

/** Registers views, commands, the ribbon icon and the settings tab. */
export function registerUi(plugin: Plugin, store: Store): void {
  // Unsent questions outlive a closed tab, until Obsidian closes.
  const drafts = new Map<string, Draft>();
  // They follow a renamed note, whether it is open or not.
  plugin.registerEvent(plugin.app.vault.on('rename', (file, before) => {
    const draft = drafts.get(before);
    if (!draft) return;
    drafts.delete(before);
    drafts.set(file.path, draft);
  }));
  const actions = new Actions(plugin, store, drafts);
  plugin.registerView(PAGE_VIEW, leaf => new CrosscheckPageView(leaf, store, actions, drafts));
  plugin.registerView(LIST_VIEW, leaf => new CrosscheckListView(leaf, store, actions));
  plugin.addSettingTab(new CrosscheckSettings(plugin.app, plugin, store));
  plugin.addRibbonIcon(ICON, 'Open Crosscheck', () => {
    void actions.openList().then(() => { if (!store.get().pages.length) void actions.openStart(); });
  });

  plugin.addCommand({ id: 'new-page', name: 'New page', callback: () => actions.newPage() });
  plugin.addCommand({ id: 'open-list', name: 'Show my pages', callback: () => { void actions.openList(); } });
  plugin.addCommand({ id: 'open-page', name: 'Open a page', callback: () => actions.pick() });
  plugin.addCommand({ id: 'sample-page', name: 'Open a sample page', callback: () => { void actions.sample(); } });
  plugin.addCommand({ id: 'start-from-note', name: 'Start a page from this note', checkCallback: checking => {
    const path = actions.note();
    if (!path || actions.current()) return false;
    if (!checking) void actions.startFrom(path);
    return true;
  } });
  plugin.addCommand({ id: 'copy-page', name: 'Copy page for any AI', checkCallback: checking => {
    const path = actions.current();
    if (path && !checking) void actions.copy(path);
    return !!path;
  } });
  plugin.addCommand({ id: 'paste-chat', name: 'Paste a chat', checkCallback: checking => {
    const path = actions.current();
    if (path && !checking) actions.paste(path);
    return !!path;
  } });
}
