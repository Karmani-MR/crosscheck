import path from 'node:path';
import { FileSystemAdapter, TFile, TFolder, type Plugin } from 'obsidian';
import { NotesConnector, type Rules } from '../context/connector';
import { Finder, diskLook, diskReader, type Bounds } from '../context/index';
import { diskEmpty, diskHoldsOnly, diskStamp, withRaw } from '../context/raw';
import { noteLists } from './note-lists';

/** What he chose. The two lists of the finder are added here, so that nobody else has to keep them. */
export type Choices = Omit<Rules, 'bounds' | 'unread' | 'current'> & { bounds(): Omit<Bounds, 'open' | 'missing'> | undefined };

/**
 * Joins the finder and the connector to this vault. The only place where they are made, because both need the same shelf, and where the vault's events
 * are passed on, because each has to reach the connector first. Call it once, when Obsidian has loaded the vault's list.
 */
export function openNotes(plugin: Plugin, choices: Choices, parseYaml: (text: string) => unknown) {
  const { vault, metadataCache } = plugin.app, { adapter } = vault;
  if (!(adapter instanceof FileSystemAdapter)) throw new Error('Notes can only be used from a vault on this computer.');
  const root = adapter.getBasePath(), all = () => vault.getAllLoadedFiles();
  let version = 0;
  const shelf = withRaw({
    notes: () => all().filter(file => file instanceof TFile && isNote(file.path)).map(file => file.path),
    folders: () => all().filter(file => file instanceof TFolder && !file.isRoot()).map(file => file.path),
    links: path => metadataCache.resolvedLinks[path] ?? {},
    read: diskReader(root),
    gone: diskLook(root),
    stamp: diskStamp(root),
    empty: diskEmpty(root),
    holdsOnly: diskHoldsOnly(root),
    // Counted and never compared, so that a path that is back again is noticed too.
    version: () => version,
  });
  const lists = noteLists(plugin.app, path.join(root, plugin.manifest.dir ?? `${vault.configDir}/plugins/${plugin.manifest.id}`)), rules: Rules = {
    current: lists.current,
    // The lists stand in the config folder, whatever its name is, so it is always left out.
    bounds: () => { const bounds = choices.bounds(); return bounds && { ...bounds, fixed: [...bounds.fixed, vault.configDir], ...lists.read(bounds.excluded) }; },
    about: ai => choices.about(ai), allowed: ai => choices.allowed(ai), always: () => choices.always(), version: () => choices.version(), unread: () => lists.unread(),
  };
  const finder = new Finder(shelf, { parseYaml, save: next => { lists.save(next); } }), notes = new NotesConnector(finder, shelf, rules, parseYaml);
  const changed = (path: string) => { if (isNote(path)) notes.changed(path); };
  plugin.registerEvent(vault.on('rename', (file, from) => {
    version++;
    if (file instanceof TFolder || isNote(from) || isNote(file.path)) notes.renamed(from, file.path);
    changed(from);
    changed(file.path);
  }));
  // Folders too: when another program renames an excluded one, the last thing Obsidian says is that the old folder is gone, and the question has to show that.
  for (const what of ['create', 'delete'] as const) plugin.registerEvent(vault.on(what as 'create', file => { version++; if (file instanceof TFolder || isNote(file.path)) notes.changed(file.path); }));
  plugin.registerEvent(vault.on('modify', file => { changed(file.path); }));
  plugin.register(() => { finder.close(); });
  notes.refresh();
  return { finder, notes, version: () => version };
}

const isNote = (path: string) => /\.md$/i.test(path);
