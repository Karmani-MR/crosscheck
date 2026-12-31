import { join } from 'node:path';
import type { App, FileSystemAdapter, TextFileView } from 'obsidian';
import { FileGate } from './index';
import { check } from './guard';
import { disconnected, type AgentPolicy } from './permission';
import { sharedNotes } from '../app/shared-notes';

// The public API exposes file access but not template settings. Isolate
// these two plugin-specific shapes and fail closed when their shape changes.
interface Plugins {
  internalPlugins: { plugins: { templates?: { enabled: boolean; instance?: { options?: { folder?: string } } } } };
  plugins: {
    enabledPlugins: Set<string>;
    plugins: Record<string, { settings?: { templates_folder?: string } }>;
  };
}

export function templateFolders(app: App) {
  const { internalPlugins, plugins } = app as App & Plugins;
  const core = internalPlugins.plugins.templates;
  const options = core?.instance?.options;
  const folder = options?.folder;
  const templater = plugins.plugins['templater-obsidian']?.settings?.templates_folder;
  check(!core?.enabled || (options && typeof options === 'object' && !Array.isArray(options) &&
    (folder === undefined || typeof folder === 'string')), 'Cannot verify the Templates folder.');
  check(!plugins.enabledPlugins.has('templater-obsidian') || typeof templater === 'string',
    'Cannot verify the Templater folder.');
  return [folder, templater].filter((s): s is string => !!s);
}

/** What each open editor holds for a note, saved or not. */
export function openTexts(workspace: Pick<App['workspace'], 'activeEditor' | 'iterateAllLeaves'>, path: string, Editor: typeof TextFileView): string[] {
  const texts: string[] = [], active = workspace.activeEditor;
  // A card being edited in a canvas has no tab of its own.
  if (active?.file?.path === path && active.editor) texts.push(active.editor.getValue());
  workspace.iterateAllLeaves(({ view }) => { if (view instanceof Editor && view.file?.path === path) texts.push(view.getViewData()); });
  return texts;
}

export function obsidianFiles(app: App, history: string, localPilot: boolean, protectedPaths: () => string[], policy?: AgentPolicy) {
  const { vault, workspace } = app;
  const adapter = vault.adapter as FileSystemAdapter;
  check(typeof adapter.getBasePath === 'function', 'A desktop filesystem vault is required.');
  const root = adapter.getBasePath();
  function verify(path: string) {
    check(vault.adapter === adapter && adapter.getBasePath() === root && adapter.getFullPath(path) === join(root, path),
      'The vault or its path mapping changed.');
  }
  function file(path: string) {
    verify(path);
    const found = vault.getFileByPath(path);
    check(found && found.path === path, 'Wait for Obsidian to finish indexing the note.');
    return found;
  }
  return new FileGate({
    root, history, localPilot, policy: policy ?? (() => sharedNotes(app) ?? disconnected),
    excluded: () => [vault.configDir, ...templateFolders(app), ...protectedPaths()],
    host: {
      resolvesNote(name, source) {
        const dest = app.metadataCache.getFirstLinkpathDest(name, source);
        return !!dest && dest.extension === 'md' && vault.getFileByPath(dest.path) === dest;
      },
      parseYaml: text => (require('obsidian') as typeof import('obsidian')).parseYaml(text),
      busy(path) {
        verify(path);
        // A card being edited in a canvas has no tab of its own.
        let open = workspace.activeEditor?.file?.path === path;
        const { TextFileView } = require('obsidian') as typeof import('obsidian');
        workspace.iterateAllLeaves(leaf => {
          // Only an editor can hold unsaved text. Sidebar panes, such as Outgoing links, keep naming a note after it is closed.
          // A tab that was not shown yet has no editor so far, only its type.
          if (!(leaf.view instanceof TextFileView) && leaf.view.getViewType() !== 'markdown') return;
          const state = leaf.getViewState().state;
          if (state?.file === path || ('file' in leaf.view && leaf.view.file === vault.getFileByPath(path) &&
            leaf.view.file !== null)) open = true;
        });
        return open;
      },
      drafts(path) {
        verify(path);
        return openTexts(workspace, path, (require('obsidian') as typeof import('obsidian')).TextFileView);
      },
      async process(path, compare) {
        const target = file(path);
        await vault.process(target, data => {
          check(file(path) === target, 'The note moved or was replaced.');
          return compare(data);
        });
      },
      async trash(path, recheck) {
        // Exclusive creates reach the filesystem before the vault watcher.
        for (let i = 0; i < 40 && !vault.getFileByPath(path); i++) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        const target = file(path);
        recheck();
        await vault.trash(target, true);
      },
    },
  });
}
