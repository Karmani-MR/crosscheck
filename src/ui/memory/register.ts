// Shared memory in Obsidian: one book, one wire that chats and agents both ask, and commands. No new panel.
// Everything goes through the one shared notes connector; until it is ready, no memory is used or stored.
import { MarkdownView, Notice, Plugin, TFile, parseYaml, type App } from 'obsidian';
import { sharedFinder, sharedNotes } from '../../app/shared-notes';
import type { LiveStore } from '../../app/live-store';
import { MemoryBook, NOT_MINE, type Context, type DeletedFiles, type PrivateIO, type VaultIO } from '../../memory';
import { memoryReader } from '../../memory/disk';
import { memoryContext } from '../../memory/context-adapter';
import { DEFAULT_MEMORY_SETTINGS, memorySwitch, normalSettings, switchSaver, type MemorySettings } from '../../memory/settings';
import { rememberSelection, writeMemory, type Card } from '../../memory/screens';
import { MemoryWire } from '../../memory/wire';
import { memoryLocked, sameTarget, targetFrom, type RecipientLike } from '../../memory/perplexity';
import { MemoryCardModal, ReapproveModal } from './cards';

const SETTINGS = 'memory-settings.json';
/** For Marc, when the connector isn't ready or a question about exclusions arrived after startup. */
export const MEMORY_NOT_READY = "Memory isn't ready: Crosscheck can't check your notes yet. If a question about exclusions arrived after Obsidian started, answer it or restart Obsidian. No memory is used until then.";

/** The connector, asked fresh on every call, failing closed while there is none. */
function liveContext(app: App): Context {
  const notes = {
    standing: (p: string) => sharedNotes(app)?.standing(p) ?? 'unreadable',
    openForUser: async (p: string) => sharedNotes(app)?.openForUser(p),
    stillForUser: (p: string, print: string) => sharedNotes(app) ? sharedNotes(app)!.stillForUser(p, print) : 'not-ready',
    ensureQuestionsCurrent: () => sharedNotes(app)?.ensureQuestionsCurrent() ?? false,
    refresh: () => { sharedNotes(app)?.refresh(); },
  };
  const finder = { safe: () => sharedFinder(app)?.safe() ?? false };
  return memoryContext(notes as never, finder, { excluded: p => { const s = notes.standing(p); return s !== 'yes' && s !== 'missing'; }, ownerNames: [], parseYaml }) as Context;
}

function privateFiles(plugin: Plugin): PrivateIO {
  const { adapter } = plugin.app.vault, dir = `${plugin.manifest.dir}/memory`;
  return {
    read: async n => (await adapter.exists(`${dir}/${n}`)) ? adapter.read(`${dir}/${n}`) : null,
    write: async (n, t) => { if (!(await adapter.exists(dir))) await adapter.mkdir(dir); await adapter.write(`${dir}/${n}`, t); },
  };
}

/** Where Obsidian's own setting sends deleted files. */
export function trashWhere(app: App): DeletedFiles {
  const o = (app.vault as { getConfig?: (k: string) => unknown }).getConfig?.('trashOption');
  return o === 'local' ? 'local' : o === 'none' ? 'none' : 'system';
}

/** `readSync`: the safe disk reader. Before a write or a trash, the file is read again with it, with no wait in between, and `mine` judges it. */
export function vaultFiles(app: App, readSync?: (p: string) => string | null): VaultIO {
  const { vault } = app, { adapter } = vault;
  const check = (p: string, mine?: (now: string | null) => boolean) => {
    if (!mine) return;
    let now: string | null;
    try { if (!readSync) throw new Error('no disk'); now = readSync(p); } catch { throw new Error(NOT_MINE); }
    if (!mine(now)) throw new Error(NOT_MINE);
  };
  return {
    read: async p => (await adapter.exists(p)) ? adapter.read(p) : null,
    write: async (p, t, mine) => {
      const dir = p.slice(0, p.lastIndexOf('/')); if (dir && !(await adapter.exists(dir))) await adapter.mkdir(dir);
      const f = vault.getAbstractFileByPath(p); if (f && !(f instanceof TFile)) throw new Error(NOT_MINE);
      check(p, mine); await adapter.write(p, t);
    },
    trash: async (p, where, mine) => {
      // Only a file, never a folder put at that name; and only the copy Marc approved, judged right before.
      const f = vault.getAbstractFileByPath(p); if (!f) throw new Error('not found'); if (!(f instanceof TFile)) throw new Error(NOT_MINE);
      check(p, mine); await vault.trash(f, where === 'system');
    },
    list: async f => (await adapter.exists(f)) ? (await adapter.list(f)).files : [],
  };
}

/** The one line in main. */
export function registerMemory(plugin: Plugin, store: LiveStore) {
  const { app } = plugin;
  let gone = false; plugin.register(() => { gone = true; });
  app.workspace.onLayoutReady(async () => {
    try {
      if (gone) return;
      const base = (app.vault.adapter as { getBasePath?: () => string }).getBasePath?.();
      const disk = base ? memoryReader(base) : undefined;
      const readSync = (p: string) => { if (!disk) throw new Error('no disk'); return disk(p); };
      const priv = privateFiles(plugin), ctx = liveContext(app);
      let settings: MemorySettings = DEFAULT_MEMORY_SETTINGS;
      try { const raw = await priv.read(SETTINGS); if (raw) settings = normalSettings(JSON.parse(raw)); } catch { settings = DEFAULT_MEMORY_SETTINGS; }
      const book = await MemoryBook.open({ vault: vaultFiles(app, readSync), priv, vaultPath: (app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? '', chatFolder: store.get().settings.folder, parseYaml });
      const saver = switchSaver(text => priv.write(SETTINGS, text), settings, () => priv.read(SETTINGS));
      // The recipient as saved now, read fresh from this computer's preferences on every call, never kept from when this window opened.
      const recipientNow = (ai: string) => { try { return store.recipient({ provider: ai, model: '' }) as RecipientLike | undefined; } catch { return undefined; } };
      const current = (ai: string) => targetFrom(ai, recipientNow(ai));
      const on = (ai: string) => memorySwitch(saver.get(), ai2 => { try { return store.noteChoices?.about(ai2); } catch { return { program: true }; } }, undefined, current)(ai);
      const about = (ai: string) => { try { return store.noteChoices?.about(ai); } catch { return { program: true }; } };
      const live = () => { const n = sharedNotes(app); return !!n && n.ensureQuestionsCurrent() === true; };
      // Memory notes are read from disk at the last check, like vault context reads notes (no symbolic or hard links), so an edit or a deletion that Obsidian hasn't reported yet still counts.
      if (gone) return;
      // The memory lock with what is saved now, so a yes or a switch takes effect at the next preview and last check.
      const identity = (ai: string) => { const r = recipientNow(ai) as (RecipientLike & { set?: unknown }) | undefined; return JSON.stringify([r?.provider, r?.file, r?.resolvedFile, r?.moved, r?.set, about(ai), saver.get().perplexityMemoryAccepted?.nonce]); };
      const wire = new MemoryWire(book, ctx, on, live, about, readSync, (ai, info) => memoryLocked(ai, info, saver.get(), undefined, current), identity);
      store.memory = wire; store.agents.memory = wire;
      wire.changed = () => store.agents.memoryChanged();
      // Unloaded: nobody keeps asking an old book.
      plugin.register(() => { if (store.memory === wire) store.memory = undefined; if (store.agents.memory === wire) store.agents.memory = undefined; });
      await wire.refresh();
      const ready = () => { if (!sharedNotes(app) || !sharedNotes(app)!.ensureQuestionsCurrent()) { new Notice(MEMORY_NOT_READY); return false; } return true; };
      let first = true;
      const show = (card: Card) => { new MemoryCardModal(app, card, first, () => void wire.refresh()).open(); first = false; };
      plugin.addCommand({ id: 'memory-remember-selection', name: 'Memory: remember selection', callback: async () => {
        if (!ready()) return;
        const view = app.workspace.getActiveViewOfType(MarkdownView), path = view?.file?.path, selection = view?.editor.getSelection() ?? '';
        if (!path) { new Notice('Open a note and select the text to remember first.'); return; }
        const card = await rememberSelection(book, ctx, { selection, path });
        if (typeof card === 'string') new Notice(card); else show(card);
      } });
      plugin.addCommand({ id: 'memory-write', name: 'Memory: write a memory', callback: () => { if (ready()) show(writeMemory(book, ctx)); } });
      plugin.addCommand({ id: 'memory-review', name: 'Memory: review memories', callback: async () => { if (!ready()) return; await wire.refresh(); new ReapproveModal(app, book, ctx, trashWhere(app), () => wire.list(), () => void wire.refresh()).open(); } });
      plugin.addCommand({ id: 'memory-forget', name: 'Memory: forget a memory', callback: async () => {
        // Every memory in the book, also while notes aren't ready and also paused or changed ones: forgetting is always allowed.
        const items = await book.forgetList();
        const { ForgetPicker } = await import('./forget');
        new ForgetPicker(app, book, () => items, () => void wire.refresh(), trashWhere(app)).open();
      } });
      plugin.addCommand({ id: 'memory-ai-switches', name: 'Memory: choose which AIs may get memories', callback: async () => {
        const { MemorySwitchesModal } = await import('./switches');
        new MemorySwitchesModal(app, store, saver.get, (ai: string, value: boolean) => saver.set(ai, value).then(() => wire.refresh()), t => saver.accept(t, () => sameTarget(t, current(t.provider))).then(() => wire.refresh()), current).open();
      } });
      // A deleted or renamed source pauses its memories at once.
      plugin.registerEvent(app.vault.on('delete', f => { void book.sourceRemoved(f.path).then(() => wire.refresh()); }));
      plugin.registerEvent(app.vault.on('rename', (_f, old) => { void book.sourceRemoved(old).then(() => wire.refresh()); }));
      // An edited note, a memory's own or its source, is read again, and plans are made again.
      plugin.registerEvent(app.vault.on('modify', () => { void wire.refresh().then(() => store.agents.memoryChanged()); }));
    } catch { new Notice('Memory could not start, so no memory is used.'); }
  });
}
