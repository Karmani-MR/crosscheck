import { FileSystemAdapter, TFile, TFolder, type Plugin } from 'obsidian';
import { NotesConnector, type Rules } from '../context/connector';
import { Finder, diskLook, diskReader, type Saved } from '../context/index';
import { diskStamp, withRaw } from '../context/raw';

type Options = { parseYaml: (text: string) => unknown; save(lists: Saved): void | Promise<void> };

/**
 * Joins the finder and the connector to this vault. The only place where they are made, because both need the same shelf, and where the vault's events
 * are passed on, because each has to reach the connector first. Call it once, when Obsidian has loaded the vault's list.
 */
export function openNotes(plugin: Plugin, rules: Rules, options: Options) {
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
    // Counted and never compared, so that a path that is back again is noticed too.
    version: () => version,
  });
  const finder = new Finder(shelf, options), notes = new NotesConnector(finder, shelf, rules, options.parseYaml);
  const changed = (path: string) => { if (isNote(path)) notes.changed(path); };
  plugin.registerEvent(vault.on('rename', (file, from) => {
    version++;
    if (file instanceof TFolder || isNote(from) || isNote(file.path)) notes.renamed(from, file.path);
    changed(from);
    changed(file.path);
  }));
  plugin.registerEvent(vault.on('create', file => { version++; changed(file.path); }));
  plugin.registerEvent(vault.on('delete', file => { version++; changed(file.path); }));
  plugin.registerEvent(vault.on('modify', file => { changed(file.path); }));
  plugin.register(() => { finder.close(); });
  notes.refresh();
  return { finder, notes, version: () => version };
}

const isNote = (path: string) => /\.md$/i.test(path);
