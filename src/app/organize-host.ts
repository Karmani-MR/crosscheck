// The Obsidian side of organizing notes: which notes may be changed, and the one write or rename.
// Everything is local. No name, preview or result from here goes to an AI or a service.
import { closeSync, constants, fsyncSync, ftruncateSync, linkSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseYaml, TextFileView, TFolder, type App, type FileSystemAdapter } from 'obsidian';
import { check, Guard } from '../agent-files/guard';
import { Organization, type OrganizationHost, type OrganizationPreview, type OrganizationReceipt } from '../agent-files/organize';
import { templateFolders } from '../agent-files/obsidian';
import { sharedNotes } from './shared-notes';
import type { OrganizeDone, Organizing, OrganizeProposal, Result, Settings } from './store';

const NOT_READY = "Crosscheck can't check your exclusions yet, so it changes no note. Choose which notes AIs may use in Crosscheck's settings, then try again.";
const FAILED = 'That did not work, and nothing more is done. Check the note before you try again.';
/** Only Crosscheck's own sentences are shown: a disk error can hold a full path. */
const why = (error: unknown) => error instanceof Error && !(error as { code?: unknown }).code && !/[\\/]/.test(error.message) ? error.message : FAILED;

export function organizing(app: App, settings: () => Settings): Organizing {
  const adapter = app.vault.adapter as FileSystemAdapter;
  const root = () => { check(typeof adapter.getBasePath === 'function', 'Organizing needs a vault on this computer.'); return adapter.getBasePath(); };
  /** Crosscheck's own folders and the settings and templates folders stay as they are. */
  const kept = () => [app.vault.configDir, ...templateFolders(app), settings().folder, settings().answers].filter(p => p.trim());
  const standing = (path: string) => sharedNotes(app)?.standing(path) ?? 'unreadable';
  const inVault = (path: string) => !kept().some(folder => path === folder || path.startsWith(`${folder}/`));
  /** `folder` only says AIs may not read it, which changes nothing here. An exclusion or anything unknown is a no. */
  const may = (path: string, access: 'edit' | 'destination' | 'link') => {
    if (!inVault(path)) return false;
    const now = standing(path.endsWith('.md') ? path : `${path}/x.md`);
    return now === 'yes' || now === 'folder' || (access !== 'link' && now === 'missing');
  };
  const busy = (path: string) => {
    let open = app.workspace.activeEditor?.file?.path === path;
    app.workspace.iterateAllLeaves(leaf => {
      // A tab that was not shown yet has no editor so far, only its type.
      if (!(leaf.view instanceof TextFileView) && leaf.view.getViewType() !== 'markdown') return;
      if (leaf.getViewState().state?.file === path || (leaf.view as { file?: { path: string } | null }).file?.path === path) open = true;
    });
    return open;
  };
  const host: OrganizationHost = {
    revision: () => JSON.stringify([root(), kept()]),
    allowed: may,
    busy,
    resolves: (source, link) => app.metadataCache.getFirstLinkpathDest(link, source)?.path,
    parseYaml: text => parseYaml(text),
    // Check, write and report in one synchronous step, so nothing else in Obsidian runs in between.
    async process(path, compare, committed) {
      const full = join(root(), path), next = compare(readFileSync(full, 'utf8'));
      const file = openSync(full, constants.O_WRONLY | constants.O_NOFOLLOW);
      try { ftruncateSync(file, 0); writeFileSync(file, next); fsyncSync(file); } finally { closeSync(file); }
      committed();
    },
    // A hard link refuses a name that is taken, which a plain rename would replace. Links in other notes are not rewritten.
    async renameExclusive(from, to, verify, committed) {
      const old = join(root(), from), next = join(root(), to);
      verify();
      linkSync(old, next);
      try { unlinkSync(old); } catch (error) { unlinkSync(next); throw error; }
      committed();
    },
  };
  const ready = () => { const now = standing('x.md'); return now === 'yes' || now === 'folder' || now === 'missing' || now === 'excluded'; };

  return {
    choices() {
      if (!ready()) return { ok: false, message: NOT_READY };
      try {
        const notes = app.vault.getMarkdownFiles().map(f => f.path).filter(p => may(p, 'link')).sort((a, b) => a.localeCompare(b));
        const folders = app.vault.getAllLoadedFiles().filter((f): f is TFolder => f instanceof TFolder && !f.isRoot()).map(f => f.path).filter(p => may(p, 'destination')).sort((a, b) => a.localeCompare(b));
        return { ok: true, value: { notes, folders } };
      } catch (error) { return { ok: false, message: why(error) }; }
    },
    propose({ kind, note, value }): Result<OrganizeProposal> {
      try {
        if (!ready()) return { ok: false, message: NOT_READY };
        if (busy(note)) return { ok: false, message: 'That note is open. Close its tab first: Crosscheck does not change a note you may be typing in.' };
        const organization = new Organization(new Guard(root(), kept), host, kind === 'link' ? [note, value] : [note], kind === 'move' ? [value] : []);
        const { notes, folders } = organization.choices(), id = (path: string) => notes.find(n => n.path === path)!.id;
        const view = organization.preview(kind === 'move' ? { kind, note: id(note), folder: folders[0]!.id }
          : kind === 'rename' ? { kind, note: id(note), name: /\.md$/i.test(value) ? value : `${value}.md` }
          : kind === 'tag' ? { kind, note: id(note), tag: value.replace(/^#/, '') }
          : { kind, note: id(note), target: id(value) });
        return { ok: true, value: {
          view,
          dismiss: () => organization.dismiss(),
          async approve(shown: OrganizationPreview): Promise<Result<OrganizeDone>> {
            let receipt: OrganizationReceipt;
            try { receipt = await organization.approve(shown); } catch (error) { return { ok: false, message: why(error) }; }
            return { ok: true, value: { view: receipt.change, async undo(): Promise<Result> {
              try { await organization.undo(receipt); return { ok: true, value: undefined }; } catch (error) { return { ok: false, message: why(error) }; }
            } } };
          },
        } };
      } catch (error) { return { ok: false, message: why(error) }; }
    },
  };
}
