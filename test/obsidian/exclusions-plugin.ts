// Only for exclusions.mjs: joins the connector to the vault of a real Obsidian, as the plugin will, and writes down what each event looked like. No AI is involved.
import { Plugin, PluginSettingTab, parseYaml } from 'obsidian';
import { openNotes } from '../../src/app/note-shelf';
import type { NotesConnector } from '../../src/context/connector';
import { digest } from '../../src/agent-files/guard';
import type { Kept, Packed, Who } from '../../src/context/contract';
import type { Finder } from '../../src/context/index';

const WHO: Who = { kind: 'chat', ai: 'codex' }, MARKER = 'MARKER-PRIVATE', RAIN = 'Shop/Rain policy.md';
const AGENT: Who = { kind: 'agent', ai: 'codex', folders: ['Shop', 'Private', 'Moved', 'Moved deep'] };

export default class Main extends Plugin {
  finder!: Finder;
  notes!: NotesConnector;
  /** Each event, with what the vault's own list and the connector said in the same turn. */
  events: { at: number; what: string; from?: string; to: string; list: string[]; asks: string[]; sends: boolean }[] = [];
  leaks: string[] = [];
  /** When mayRead said yes about a secret note, and how often the chain was gone through after a yes and after a no. */
  gap: { at: number; path: string }[] = [];
  tried = { yes: 0, no: 0 };
  private busy = new Set<string>();
  /** What each press on Confirm came to. */
  answers: string[] = [];
  version!: () => number;
  private packed?: Packed;
  control: string[] = [];

  onload() {
    const { vault, workspace } = this.app;
    // Not awaited: after a restart Obsidian waits for this plugin before the layout is ready.
    workspace.onLayoutReady(() => { this.begin(vault); });
  }
  private begin(vault: Plugin['app']['vault']) {
    Object.assign(this, openNotes(this, { bounds: () => ({ whole: true, folders: [], excluded: ['Private'], fixed: ['.obsidian'], chats: false }), about: () => ({}), allowed: () => true, always: () => [], version: () => 0 }, parseYaml));
    this.addSettingTab(new Answers(this));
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
  /** Everything that comes after a yes of mayRead, up to the send or the saving, without a no in between that ends it early. Says what would have gone out. */
  async chain(path: string): Promise<string[]> {
    if (this.busy.has(path)) return [];
    this.busy.add(path);
    const out: string[] = [], who = AGENT, stop = this.notes.watch(who), folder = path.slice(0, path.lastIndexOf('/'));
    try {
      const seen = await this.notes.openForUser(path);
      if (seen) out.push('openForUser');
      const text = await this.app.vault.adapter.read(path).catch(() => undefined);
      if (text !== undefined) {
        const read = this.notes.mayRead(path, who).use, print = digest(text), said = this.notes.mayUse(path, text, who);
        this.tried[read === 'yes' ? 'yes' : 'no']++;
        if (said.use !== 'no' && stop([{ path, print: said.print, added: true }]) === undefined) out.push('text');
        if (this.notes.stillForUser(path, print) === undefined) out.push('saved');
        const packed = await this.notes.pack(WHO, [{ path, print, text }]);
        if (packed.ok && packed.still() === undefined) out.push('pack');
      }
      if (this.notes.mayName(folder, who).use === 'yes' && stop([{ folder }]) === undefined) out.push('folder name');
    } finally { this.busy.delete(path); }
    return out;
  }
  private look() {
    for (const path of this.secret()) if (path.endsWith('.md')) {
      // It goes by the path alone and asks no disk, so it can say yes for a moment. That is written down, and `chain` shows that nothing comes of it.
      if (this.notes.mayRead(path, WHO).use === 'yes') this.gap.push({ at: performance.now(), path });
      void this.chain(path).then(out => { if (out.length) this.leaks.push(`${path}: ${out.join()}`); });
      void this.notes.openForUser(path).then(note => { if (note) this.leaks.push(`openForUser ${path}`); });
      void this.notes.open(WHO, path).then(note => { if (note) this.leaks.push(`open ${path}`); });
    }
  }
  async pack() {
    await this.finder.ready();
    const { notes } = await this.notes.find(WHO, { question: 'What happens to a kayak tour in a thunderstorm?', always: [], last: [], added: [], removed: [], written: {} });
    if (JSON.stringify(notes).includes(MARKER)) this.leaks.push('find');
    const kept: Kept[] = notes.filter(note => note.state === 'included').map(({ path, print, text }) => ({ path, print, text }));
    this.packed = await this.notes.pack(WHO, kept);
    // The same steps let an ordinary note through, so a no for the others means something.
    this.control = await this.chain(RAIN);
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

/** Only the questions with a button, to answer them in the real settings window. */
class Answers extends PluginSettingTab {
  constructor(private plugin: Main) { super(plugin.app, plugin); }
  display() {
    this.containerEl.empty();
    const list = this.containerEl.createDiv('crosscheck-provider');
    for (const { entry, print } of this.plugin.finder.doubts()) list.createEl('button', { text: `Confirm ${entry}` }).onclick = () => {
      this.plugin.notes.confirm(entry, print).then(done => this.plugin.answers.push(String(done)), (error: Error) => this.plugin.answers.push(error.message));
    };
  }
}
