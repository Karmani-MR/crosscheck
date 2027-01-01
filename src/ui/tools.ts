import type { App } from 'obsidian';
import type { Store } from '../app/store';
import { button } from './dom';
import { OrganizeModal } from './organize-modal';
import { WebSearchModal } from './web-search-modal';

export const organizeNotes = (app: App, store: Store, wish = '') => { if (store.organizing) new OrganizeModal(app, store.organizing, wish).open(); };
export const searchWeb = (app: App, store: Store) => { if (store.webSearch) new WebSearchModal(app, store.webSearch()).open(); };

/** What stands in the question box of the chat whose header this is. */
const typed = (header: HTMLElement) => header.closest('.workspace-leaf-content')?.querySelector<HTMLTextAreaElement>('[data-cc="question"]')?.value.trim() ?? '';

/** The two buttons in a chat's header. */
export function toolButtons(parent: HTMLElement, app: App, store: Store) {
  if (store.organizing) button(parent, { text: '', icon: 'folder-tree', cls: 'crosscheck-quiet', label: 'Organize notes', run: () => organizeNotes(app, store, typed(parent)) }).dataset.cc = 'organize';
  if (store.webSearch) button(parent, { text: '', icon: 'globe', cls: 'crosscheck-quiet', label: 'Search the web', run: () => searchWeb(app, store) }).dataset.cc = 'web-search';
}
