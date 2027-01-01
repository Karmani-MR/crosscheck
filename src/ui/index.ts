import { TFile, type Plugin } from 'obsidian';
import type { Store } from '../app/store';
import type { Agents } from '../app/agents-contract';
import type { Notes } from '../app/notes-contract';
import type { Drafter } from '../app/agent-drafter';
import type { SpeechEngine } from '../voice/engine';
import { Voice } from '../voice/voice';
import { yap } from '../voice/yap';
import { Actions } from './actions';
import type { AgentDrafts } from './agents/desk';
import { AGENTS_VIEW, CrosscheckAgentsView } from './agents/view';
import { ASSISTANT_VIEW, CrosscheckAssistantView } from './assistant-view';
import type { Drafts } from './composer';
import { ICON } from './host';
import { closeSettings } from './note-modals';
import { CrosscheckListView, LIST_VIEW } from './list-view';
import { CrosscheckPageView, PAGE_VIEW } from './page-view';
import { CrosscheckSettings } from './settings';
import { organizeNotes, searchWeb } from './tools';

/** Registers views, commands, the ribbon icon and the settings tab. */
export function registerUi(plugin: Plugin, store: Store, agents?: Agents, engine: SpeechEngine = yap, notes?: Notes, drafter?: Drafter): void {
  // Unsent questions outlive a closed tab, until Obsidian closes.
  const drafts: Drafts = new WeakMap();
  const actions = new Actions(plugin, store, drafts);
  const voice = new Voice(engine);
  plugin.register(() => voice.close());
  // Nothing is unloaded when Obsidian quits, and a recording must not be left behind.
  plugin.registerEvent(plugin.app.workspace.on('quit', () => voice.close()));
  plugin.registerDomEvent(window, 'beforeunload', () => voice.close());
  plugin.registerView(PAGE_VIEW, leaf => new CrosscheckPageView(leaf, store, actions, drafts, voice));
  plugin.registerView(ASSISTANT_VIEW, leaf => new CrosscheckAssistantView(leaf, store, actions, drafts, voice));
  plugin.registerView(LIST_VIEW, leaf => new CrosscheckListView(leaf, store, actions, agents));
  if (agents) {
    const typed: AgentDrafts = { tasks: new Map(), forms: new Map(), wishes: new Map() };
    plugin.registerView(AGENTS_VIEW, leaf => new CrosscheckAgentsView(leaf, agents, typed, () => store.models('codex'), () => actions.openList(), drafter && { store, voice, drafter }));
    plugin.addCommand({ id: 'open-agents', name: 'Open agents (pilot)', checkCallback: checking => {
      const { on } = agents.get();
      if (on && !checking) void actions.openAgents();
      return on;
    } });
  }
  plugin.addSettingTab(new CrosscheckSettings(plugin.app, plugin, store, agents, notes, id => {
    closeSettings(plugin.app);
    void actions.openAgents(id);
  }));
  plugin.addRibbonIcon(ICON, 'Open Crosscheck', () => {
    void actions.openList().then(() => { if (!store.get().pages.length) void actions.openStart(); });
  });

  plugin.addCommand({ id: 'new-page', name: 'New chat', callback: () => { void actions.newChat(); } });
  plugin.addCommand({ id: 'open-assistant', name: 'Open the assistant', callback: () => { void actions.openAssistant(); } });
  plugin.addCommand({ id: 'open-list', name: 'Show my chats', callback: () => { void actions.openList(); } });
  plugin.addCommand({ id: 'open-page', name: 'Open a chat', callback: () => actions.pick() });
  plugin.addCommand({ id: 'organize-notes', name: 'Organize notes', callback: () => organizeNotes(plugin.app, store) });
  plugin.addCommand({ id: 'search-web', name: 'Search the web', callback: () => searchWeb(plugin.app, store) });
  plugin.addCommand({ id: 'sample-page', name: 'Open a sample chat', callback: () => { void actions.sample(); } });
  plugin.addCommand({ id: 'open-note-as-page', name: 'Open this note in Crosscheck', checkCallback: checking => {
    const path = actions.note();
    if (!path || !actions.isPage(path)) return false;
    if (!checking) void actions.openPage(path);
    return true;
  } });
  plugin.registerEvent(plugin.app.workspace.on('file-menu', (menu, file) => {
    if (!(file instanceof TFile) || !actions.isPage(file.path)) return;
    // The menu can stay open while the note gets a new name.
    menu.addItem(item => item.setSection('open').setTitle('Open this note in Crosscheck').setIcon(ICON).onClick(() => { void actions.openPage(file.path); }));
  }));
  plugin.addCommand({ id: 'start-from-note', name: 'Start a chat from this note', checkCallback: checking => {
    const path = actions.note();
    if (!path || actions.current()) return false;
    if (!checking) void actions.startFrom(path);
    return true;
  } });
  plugin.addCommand({ id: 'copy-page', name: 'Copy chat for any AI', checkCallback: checking => {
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
