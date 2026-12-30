// Only for exclusions.mjs: joins the connector to the vault of a real Obsidian, as the plugin will, and writes down what each event looked like. No AI is involved.
import { Plugin, parseYaml } from 'obsidian';
import { openNotes } from '../../src/app/note-shelf';
import type { NotesConnector } from '../../src/context/connector';
import type { Kept, Packed, Who } from '../../src/context/contract';
import type { Finder, Saved } from '../../src/context/index';

const WHO: Who = { kind: 'chat', ai: 'codex' }, MARKER = 'MARKER-PRIVATE';

export default class extends Plugin {
  finder!: Finder;
  notes!: NotesConnector;
  /** Each event, with what the vault's own list and the connector said in the same turn. */
  events: { at: number; what: string; from?: string; to: string; list: string[]; asks: string[]; sends: boolean }[] = [];
  leaks: string[] = [];
  version!: () => number;
  private packed?: Packed;

  async onload() {
    const { vault, workspace } = this.app;
    await new Promise<void>(done => { workspace.onLayoutReady(done); });
    const saved: Saved = { open: [], missing: [] };
    Object.assign(this, openNotes(this, { bounds: () => ({ whole: true, folders: [], excluded: ['Private'], fixed: ['.obsidian'], chats: false, ...saved }), about: () => ({}), allowed: () => true, always: () => [], version: () => 0 }, { parseYaml, save: lists => { Object.assign(saved, lists); } }));
    // These come after the connector's own.
    const told = (what: string, to: string, from?: string) => {
      this.events.push({ at: performance.now(), what, from, to, list: this.secret(), asks: this.asks(), sends: this.sends() });
      this.look();
    };
    this.registerEvent(vault.on('rename', (file, from) => told('rename', file.path, from)));
    for (const what of ['create', 'delete', 'modify'] as const) this.registerEvent(vault.on(what as 'create', file => told(what, file.path)));
  }

  asks() { return this.finder.doubts().map(({ entry, why, now }) => `${entry}: ${why} ${now.join(', ')}`); }
  /** The paths the vault lists for the made-up secret notes and their folders now. */
  secret() { return this.app.vault.getAllLoadedFiles().map(file => file.path).filter(path => /Secret|Deep|Private|Moved/.test(path)).sort(); }
  /** What is packed now can go. */
  sends() { return this.packed?.ok === true && this.packed.still() === undefined; }
  private look() {
    for (const path of this.secret()) if (path.endsWith('.md')) {
      if (this.notes.mayRead(path, WHO).use === 'yes') this.leaks.push(`mayRead ${path}`);
      void this.notes.open(WHO, path).then(note => { if (note) this.leaks.push(`open ${path}`); });
    }
  }
  async pack() {
    await this.finder.ready();
    const { notes } = await this.notes.find(WHO, { question: 'What happens to a kayak tour in a thunderstorm?', always: [], last: [], added: [], removed: [], written: {} });
    if (JSON.stringify(notes).includes(MARKER)) this.leaks.push('find');
    const kept: Kept[] = notes.filter(note => note.state === 'included').map(({ path, print, text }) => ({ path, print, text }));
    this.packed = await this.notes.pack(WHO, kept);
    return this.packed.ok ? this.packed.notes.length : 0;
  }
  /** Looks again and again without waiting for an event. */
  async watch(ms: number) {
    const seen: string[] = [], from = performance.now(), all = () => this.app.vault.getAllLoadedFiles().map(file => file.path).join('\n');
    let list = all(), version = this.version();
    while (performance.now() - from < ms) {
      this.look();
      const [paths, count] = [all(), this.version()];
      if (paths !== list && count === version) this.leaks.push('the list changed and version() did not');
      [list, version] = [paths, count];
      const now = `asks ${this.asks().join('; ') || 'nothing'}, ${this.sends() ? 'sends' : 'sends nothing'}, lists ${this.secret().join(', ')}`;
      if (seen.at(-1) !== now) seen.push(now);
      await new Promise(done => setTimeout(done, 1));
    }
    return seen;
  }
}
