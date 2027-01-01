// The Obsidian side of organizing notes: which notes may be changed, and the one write or rename.
// Everything here is local. Only organize-suggest.ts can send names, after they were shown and he pressed Send.
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { getLinkpath, parseYaml, TextFileView, TFolder, type App, type FileSystemAdapter } from 'obsidian';
import { check, Guard, protectedKey, visibleFold } from '../agent-files/guard';
import { Kept, Organization, type OrganizationHost, type OrganizationPreview, type OrganizationReceipt } from '../agent-files/organize';
import { templateFolders } from '../agent-files/obsidian';
import { moveNote, replaceNote, restoreNotes } from '../agent-files/safe-write';
import { privateFolder, privatePath } from './agent-log';
import { suggester, type SuggestAround } from './organize-suggest';
import { sharedFinder, sharedNotes } from './shared-notes';
import type { OrganizeDone, Organizing, OrganizeProposal, Result, Settings } from './store';

const NOT_READY = "Crosscheck can't check your exclusions yet, so it changes no note. Choose which notes AIs may use in Crosscheck's settings, then try again.";
const FAILED = 'That did not work, and nothing more is done. Check the note before you try again.';
const UNSURE = "Crosscheck can't check your exclusions right now, so nothing was changed. Look at Crosscheck's note settings, then try again.";
/** Only Crosscheck's own sentences are shown: a disk error can hold a full path. */
// `Kept` words are all our own, and may say where a copy is.
const why = (error: unknown) => error instanceof Kept || error instanceof Error && !(error as { code?: unknown }).code && !/[\\/]/.test(error.message) ? error.message : FAILED;

const COPIES = 'undo-copies';

/** Gives back notes an interrupted Undo left without their name. Returns what to tell the user. */
export function recoverOrganizing(app: App): string[] {
  const adapter = app.vault.adapter as FileSystemAdapter;
  if (typeof adapter.getBasePath !== 'function') return [];
  const root = adapter.getBasePath(), folder = privateFolder(root, false);
  if (!folder) return [];
  const { restored, failed } = restoreNotes(join(folder, COPIES), root);
  return [...restored.map(name => `Crosscheck gave the note ${name} its name back after an Undo was interrupted. Check it: the tag or link is still on it.`), ...failed];
}

export function organizing(app: App, settings: () => Settings, ai?: Omit<SuggestAround, 'app' | 'listed'>): Organizing {
  const adapter = app.vault.adapter as FileSystemAdapter;
  const root = () => { check(typeof adapter.getBasePath === 'function', 'Organizing needs a vault on this computer.'); return adapter.getBasePath(); };
  /** Crosscheck's own folders and the settings and templates folders stay as they are. */
  const kept = () => [app.vault.configDir, ...templateFolders(app), settings().folder, settings().answers].filter(p => p.trim());
  const standing = (path: string) => sharedNotes(app)?.standing(path) ?? 'unreadable';
  // Compared as the disk may compare them: on many, capitals make no other folder.
  const inVault = (path: string) => { const key = visibleFold(path); return !kept().map(protectedKey).some(folder => key === folder || key.startsWith(`${folder}/`)); };
  /** The disk itself, right now: an excluded folder that was moved outside Obsidian counts as unknown until he has answered. */
  const sure = () => {
    try {
      const notes = sharedNotes(app);
      notes?.refresh();
      return !!notes && notes.ensureQuestionsCurrent() && sharedFinder(app)?.safe() === true;
    } catch { return false; }
  };
  /** `folder` only says AIs may not read it, which changes nothing here. An exclusion or anything unknown is a no. */
  const listed = (path: string, access: 'edit' | 'destination' | 'link') => {
    if (!inVault(path)) return false;
    const now = standing(path.endsWith('.md') ? path : `${path}/x.md`);
    return now === 'yes' || now === 'folder' || (access !== 'link' && now === 'missing');
  };
  const may = (path: string, access: 'edit' | 'destination' | 'link') => sure() && listed(path, access);
  const busy = (path: string) => {
    let open = app.workspace.activeEditor?.file?.path === path;
    app.workspace.iterateAllLeaves(leaf => {
      // A tab that was not shown yet has no editor so far, only its type.
      if (!(leaf.view instanceof TextFileView) && leaf.view.getViewType() !== 'markdown') return;
      if (leaf.getViewState().state?.file === path || (leaf.view as { file?: { path: string } | null }).file?.path === path) open = true;
    });
    return open;
  };
  /** The copy the last write kept, which only an Undo of a tag or link does. */
  let copied: { at: string; outside: boolean } | undefined;
  /** Outside the vault, so that it is not synced with it. Empty if there is no such place, then the copy stays beside the note. */
  const keepIn = () => {
    try {
      const folder = join(privateFolder(root()), COPIES);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const real = realpathSync.native(folder);
      return real.startsWith(realpathSync.native(root()) + sep) ? '' : real;
    } catch { return ''; }
  };
  const host: OrganizationHost = {
    revision: () => JSON.stringify([root(), kept()]),
    allowed: may,
    busy,
    resolves: (source, link) => app.metadataCache.getFirstLinkpathDest(link, source)?.path,
    parseYaml: text => parseYaml(text),
    // Check, write and report in one synchronous step, so nothing else in Obsidian runs in between.
    async process(path, compare, committed) {
      check(may(path, 'edit'), UNSURE);
      const full = join(root(), path), current = readFileSync(full, 'utf8');
      const undone = replaceNote(full, current, compare(current), sure, undefined, keepIn);
      copied = undone && { at: undone.copy, outside: undone.outside };
      committed(undone?.made);
    },
    // A hard link refuses a name that is taken, which a plain rename would replace. Links in other notes are not rewritten.
    async renameExclusive(from, to, verify, committed) {
      verify();
      moveNote(join(root(), from), join(root(), to));
      committed();
    },
  };
  const ready = () => { if (!sure()) return false; const now = standing('x.md'); return now === 'yes' || now === 'folder' || now === 'missing' || now === 'excluded'; };

  const folderPart = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
  /** A name a note had, or has: still one to list. Its folder is asked too, as the note may be gone from there. */
  const nameable = (path: string) => listed(path, 'destination') && (!path.includes('/') || listed(folderPart(path).slice(0, -1), 'destination'));
  const folderName = (path: string) => folderPart(path).slice(0, -1) || 'the top of the vault';
  /** Links that would stop pointing at this note, from what Obsidian has read. Notes that are not listed here are only counted. */
  function breaking(from: string, to: string) {
    const name = (path: string) => path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    // By name alone a link still finds a moved note, unless another note has that name too.
    const byName = name(from) === name(to) && !app.vault.getMarkdownFiles().some(f => f.path !== from && name(f.path) === name(from));
    const notes: { path: string; count: number }[] = [];
    let total = 0, unlisted = 0;
    for (const [source, targets] of Object.entries(app.metadataCache.resolvedLinks)) {
      if (!targets[from] || source === from) continue;
      const file = app.vault.getFileByPath(source), cache = file && app.metadataCache.getFileCache(file);
      const links = [...cache?.links ?? [], ...cache?.embeds ?? [], ...cache?.frontmatterLinks ?? []]
        .map(it => getLinkpath(it.link)).filter(link => app.metadataCache.getFirstLinkpathDest(link, source)?.path === from);
      const count = !links.length ? targets[from] : links.filter(link => !byName || link.includes('/')).length;
      if (!count) continue;
      total += count;
      if (listed(source, 'link')) notes.push({ path: source, count }); else unlisted += count;
    }
    return { total, unlisted, notes: notes.sort((a, b) => a.path.localeCompare(b.path)) };
  }

  /** The one test of it, so that what is said beside a suggestion and what the preview shows agree. */
  const isNew = (folder: string) => { try { return !existsSync(join(root(), folder)); } catch { return false; } };
  const local: Organizing = {
    isNew,
    choices() {
      if (!ready()) return { ok: false, message: NOT_READY };
      try {
        const notes = app.vault.getMarkdownFiles().map(f => f.path).filter(p => listed(p, 'link')).sort((a, b) => a.localeCompare(b));
        const folders = app.vault.getAllLoadedFiles().filter((f): f is TFolder => f instanceof TFolder && !f.isRoot()).map(f => f.path).filter(p => listed(p, 'destination')).sort((a, b) => a.localeCompare(b));
        return { ok: true, value: { notes, folders } };
      } catch (error) { return { ok: false, message: why(error) }; }
    },
    propose({ kind, note, value }): Result<OrganizeProposal> {
      try {
        if (!ready()) return { ok: false, message: sharedNotes(app) ? UNSURE : NOT_READY };
        if (busy(note)) return { ok: false, message: 'That note is open. Close its tab first: Crosscheck does not change a note you may be typing in.' };
        // A folder that is not there yet is made when the move is approved.
        const creating = kind === 'move' && isNew(value) ? value : undefined;
        const organization = new Organization(new Guard(root(), kept), host, kind === 'link' ? [note, value] : [note], kind === 'move' && !creating ? [value] : [], creating);
        const { notes, folders } = organization.choices(), id = (path: string) => notes.find(n => n.path === path)!.id;
        const view = organization.preview(kind === 'move' ? { kind, note: id(note), folder: folders[0]!.id }
          : kind === 'rename' ? { kind, note: id(note), name: /\.md$/i.test(value) ? value : `${value}.md` }
          : kind === 'tag' ? { kind, note: id(note), tag: value.replace(/^#/, '') }
          : { kind, note: id(note), target: id(value) });
        const moves = view.from !== view.to;
        const opens = moves && sharedNotes(app)?.readable(view.from) === false && sharedNotes(app)?.readable(view.to) === true;
        return { ok: true, value: {
          view,
          ...moves && { links: breaking(view.from, view.to) },
          ...moves && folderPart(view.from) !== folderPart(view.to) && { access: opens
            ? `This changes what AIs may read. They may not read notes in ${folderName(view.from)}, but may read them in ${folderName(view.to)}: after this move, an AI you allowed to read notes can read this one.`
            : 'What an AI or teammate may read goes by folder, so this move can change which of them can read this note.' },
          dismiss: () => organization.dismiss(),
          async approve(shown: OrganizationPreview): Promise<Result<OrganizeDone>> {
            let receipt: OrganizationReceipt;
            try { receipt = await organization.approve(shown); } catch (error) { return { ok: false, message: why(error) }; }
            return { ok: true, value: { view: receipt.change, copies: keepIn() && join(privatePath(root()), COPIES), shows: () => sure() && nameable(view.from) && nameable(view.to), async undo(): Promise<Result<typeof copied> & { again?: boolean; folder?: { folder: string; removed: boolean } }> {
              try { copied = undefined; const folder = await organization.undo(receipt); return { ok: true, value: copied, ...folder && { folder } }; } catch (error) { return { ok: false, message: why(error), again: organization.canUndo(receipt) }; }
            } } };
          },
        } };
      } catch (error) { return { ok: false, message: why(error) }; }
    },
  };
  return ai ? { ...local, ai: suggester({ ...ai, app, listed: () => local.choices() }) } : local;
}
