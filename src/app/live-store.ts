import { FileSystemAdapter, type TAbstractFile, TextFileView, TFile, TFolder, getLinkpath, normalizePath, type Plugin } from 'obsidian';
import { organizing } from './organize-host';
import { WebSearchMcp, type Transport } from '../web-search';
import { REPLY_SCHEMA, type CheckedReply, type Edit, type NewTurn, type Prepared, type Records, type TurnResult } from '../page/contract';
import { engine } from '../page/engine';
import { noteLine } from '../page/markdown';
import { NEW_CHAT, autoNamed, titleFrom, titleOf, untouched } from '../page/title';
import type { ItemId, Page, ProposalId, RunMark, TurnId } from '../page/model';
import { partText } from '../page/reply';
import { providers } from '../providers';
import { readyFirst } from './order';
import { TEST_PROMPT } from './store';
import { addressed, checkTyped, ownAi, readOwn, type AnyAi, type OwnAi, type OwnSetup } from '../providers/own';
import { answeredBy, looksLikeKey, MAX_MODEL_LENGTH, type Model, type Outcome } from '../providers/types';
import { Leftovers } from '../runtime/leftovers';
import { NO_STORE, type Vault } from '../runtime/key';
import { findProgram, forgetShell } from '../runtime/locate';
import { stopAllNow } from '../runtime/process';
import { check, listModels, modelProblem, run, type RunInput } from '../runtime/run';
import { stay } from '../notice';
import { obsidianFiles, templateFolders } from '../agent-files/obsidian';
import { privateFolder } from './agent-log';
import { firstProfile } from './first-profile';
import { AgentDrafter } from './agent-drafter';
import { AgentRuns } from './agents';
import { Answers, isAnswer } from './answers';
import { crashFile } from './crash-file';
import { asAsked, buildPacket, copyText } from './packet';
import type { Choices } from './note-shelf';
import type { VaultNotes } from './notes';
import { neverWhy } from './notes-words';
import { checkSent, hasMemoryText, MEMORY_CHANGED, withMemory, type MemoryHook, type Prepared as MemoryPrepared, SWITCH_NONE_NOW } from '../memory/wire';
import type { AiInfo } from '../context/locked';
import { checkPerplexityNotes, sentNotes } from './sent-notes';
import { mayNameForDraft, watchNamesForDraft } from './shared-notes';
import type { Ask, LiveRun, Packet, PageSummary, PageView, ProviderView, Organizing, Recipient, Result, Settings, Snapshot, Store, TaskNote } from './store';

const RUN_SECONDS = 600;
const TEST_SECONDS = 120;
const SAMPLE = 'Sample: pick a booking system';
const NOTE_LIMIT = 20000;
/** Changes the plugin may make to one page by itself before the user asks something there again. */
const MAX_AUTOMATIC = 10;
const DEFAULTS: Settings = { folder: 'Crosscheck', answers: 'Crosscheck answers', taskFolder: '', provider: '', mute: false, review: false };
const UNREAD = 'The note could not be read. Try again.';
const CHANGED = 'The note changed at the same moment. Try again.';
const NOT_REVOKED = 'The AI setting was not changed. Check your note permissions and save them again first.';
const needsVerifiedTool = (ask: Ask & { packet: string }) =>
  ask.provider === 'perplexity' && !!(ask.notes?.length || ask.memory || hasMemoryText(ask.packet));
const EMPTY: Page = { title: '', goal: '', sample: false, decisions: [], questions: [], next: [], turns: [] };

/** `typed` are model names that were not in the tool's own list. */
interface Prefs { file?: string; moved?: number; model?: string; answeredAt?: number; typed?: string[]; memory?: boolean; /** Model names from the last check of a service online. */ listed?: string[] }
/** `page` is as it was when asked. `fresh`: this is the first question of a chat nobody has named. `waiting` names the file of its question. `lost`: the note is still there, but that question is not. */
interface Active { file: TFile; mark: RunMark; live: LiveRun; control: AbortController; page: Page; waiting: string; lost: boolean; fresh: boolean }
interface Watcher { path: string; turn: number; changed(view: PageView): void }

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const no = (message: string): { ok: false; message: string } => ({ ok: false, message });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const two = (n: number) => String(n).padStart(2, '0');
const day = (d = new Date()) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const minute = (d = new Date()) => `${day(d)} ${two(d.getHours())}:${two(d.getMinutes())}`;

export class LiveStore implements Store {
  private settings = DEFAULTS;
  private views = new Map<string, ProviderView>();
  private own: OwnAi[] = [];
  private pages = new Map<TFile, PageSummary>();
  private runs = new Set<Active>();
  private watchers = new Set<Watcher>();
  private listeners = new Set<() => void>();
  private modelLists = new Map<string, { loading: Promise<Model[]>; ready?: Model[] }>();
  private probes = new Map<string, number>();
  private automatic = new Map<TFile, number>();
  /** What ended here since the start, by the file of its question, to put it back if an older text of the note is saved over it. */
  private ended = new Map<string, { file: TFile; put: (text: string, records: Records) => Edit<unknown> }>();
  private marking = new Set<TFile>();
  private wakes = new Map<TFile, number>();
  /** The answer files each page points to, and how often it was read. */
  private needs = new Map<TFile, string[]>();
  private reads = new WeakMap<TFile, number>();
  private snapshot!: Snapshot;
  private ready = false;
  private looked = false;
  private queued = false;
  private closed = false;
  private device = '';
  private leftovers: Leftovers;
  /** Apart from the chats: only its file gate writes to notes, and only while the user has it on. */
  readonly agents: AgentRuns;
  /** Set once by main.ts, before anything else can ask for it. */
  notes?: VaultNotes;
  noteChoices?: Choices;
  /** Shared memory, once it is set up. Chats and agents ask the same one. */
  memory?: MemoryHook;
  /** True only once memory has verified that this added AI's permission is off on disk. */
  revokeOwnMemory?: (id: string) => Promise<boolean>;
  freshProfile = false;
  memoryDefaults?: { setupOffer(): string | undefined; enableDefaults(offer: string): Result<void> | Promise<Result<void>> };
  defaultsChanged() { this.emit(); }
  contextNotice = '';
  private settingUp = false;
  private contextSet = false;

  contextOffer() {
    if (this.closed || this.freshProfile || this.settingUp || this.contextSet || this.contextNotice || !this.ready) return;
    try {
      const notes = this.notes?.wholeVaultOffer?.(), memory = this.memoryDefaults?.setupOffer();
      if (notes && memory) return JSON.stringify([notes, memory]);
    } catch { /* Unknown choices cannot be filled in. */ }
    return;
  }

  async enableContext(shown: string): Promise<Result<void>> {
    const memory = this.memoryDefaults;
    if (!shown || !memory || !this.notes?.enableWholeVault || this.contextOffer() !== shown)
      return no('Your settings changed. Check them again before turning on context.');
    this.settingUp = true;
    this.emit();
    try {
      const [noteOffer, memoryOffer] = JSON.parse(shown);
      const result = this.notes.enableWholeVault(noteOffer);
      if (!result.ok) return no('Notes could not be enabled. Memory was not changed. Check your settings.');
      this.contextNotice = 'Notes setup finished. Check Settings to confirm memory access.';
      const enabled = await memory.enableDefaults(memoryOffer);
      if (!enabled.ok) return no(this.contextNotice);
      this.contextSet = true;
      this.contextNotice = '';
      return ok(undefined);
    } catch { return no('Setup could not be verified. Check notes and memory in Settings.'); }
    finally { this.settingUp = false; this.emit(); }
  }

  startContext() {
    if (!this.freshProfile) return;
    const start = () => {
      // The internal flag precedes the public snapshot by one microtask.
      // The offer reads the snapshot; do not consume the one startup try early.
      if (!this.get().ready || this.closed) return;
      stop();
      const offer = this.notes?.wholeVaultOffer?.();
      if (!offer || !this.notes?.enableWholeVault?.(offer).ok)
        this.contextNotice = 'Whole-vault notes could not be enabled. Check Notes for AIs in Settings.';
      this.emit();
    };
    const stop = this.subscribe(start);
    this.plugin.register(stop);
    start();
  }
  readonly drafter: AgentDrafter;
  private answers: Answers;
  /** Names of notes being made. Obsidian would write a second one over the first. */
  private taken = new Set<string>();
  /** Two quick presses on New chat ask for the same one. */
  private making?: Promise<Result<string>>;

  constructor(private plugin: Plugin) {
    const adapter = this.app.vault.adapter;
    this.leftovers = new Leftovers(crashFile(plugin.manifest.id, adapter instanceof FileSystemAdapter ? adapter.getBasePath() : ''));
    const answers = () => this.settings.answers.trim() || DEFAULTS.answers;
    this.answers = new Answers(this.app.vault, answers);
    this.agents = new AgentRuns({
      folder: make => {
        const problem = !(adapter instanceof FileSystemAdapter) ? 'Teammates need a vault on this computer.' : process.platform === 'win32' ? 'Teammates do not work on Windows yet.' : '';
        if (problem && make) throw new Error(problem);
        return problem ? '' : privateFolder((adapter as FileSystemAdapter).getBasePath(), make);
      },
      gate: history => {
        // Asked first, because reading the history without it would mark cut-off changes as uncertain for good.
        templateFolders(this.app);
        return obsidianFiles(this.app, history, true, () => [answers()]);
      },
      tool: ai => this.local<Prefs>(`provider-${ai}`)?.file ?? '',
      ask: input => this.ask(input),
      tree: () => {
        const folders: string[] = [], notes: string[] = [];
        for (const file of this.app.vault.getAllLoadedFiles()) {
          if (file instanceof TFolder) { if (!file.isRoot()) folders.push(file.path); }
          else if (file instanceof TFile && file.extension === 'md') notes.push(file.path);
        }
        return { folders, notes };
      },
      closed: () => this.closed,
    });
    this.drafter = new AgentDrafter({
      ai: id => { const provider = this.provider(id); return provider && { provider, file: this.prefs(provider).file, model: this.prefs(provider).model ?? '' }; },
      ask: input => this.ask(input), explain, closed: () => this.closed, runs: this.agents,
      // Without the connector, no name goes.
      mayName: (folder, ai, model) => mayNameForDraft(this.plugin.app, folder, ai, model, 'draft'),
      watchNames: (ai, model) => watchNamesForDraft(this.plugin.app, ai, model, 'draft'),
    });
  }

  private get app() { return this.plugin.app; }

  /** False when the plugin was turned off before this was done. */
  async start(): Promise<boolean> {
    const { vault, metadataCache, workspace } = this.app;
    this.plugin.registerEvent(workspace.on('quit', () => this.stop_()));
    this.plugin.registerDomEvent(window, 'beforeunload', () => this.stop_());
    this.plugin.register(() => this.stop_());
    const data = await this.plugin.loadData() as Partial<Settings> | null;
    this.settings = { ...DEFAULTS, ...data };
    this.freshProfile = vault.adapter instanceof FileSystemAdapter && process.platform !== 'win32'
      && firstProfile(vault.adapter.getBasePath(), this.plugin.manifest.dir ?? '', data, key => this.local(key), providers.map(p => p.id));
    this.device = this.local<string>('device') ?? '';
    if (!this.device) {
      this.device = Math.random().toString(36).slice(2, 8);
      this.saveLocal('device', this.device);
    }
    this.own = readOwn(this.local('own-ais'));
    for (const provider of this.all) this.show(provider, 'checking', 'Looking for it...');
    this.refreshSnapshot();
    await this.leftovers.clean();
    if (this.closed) return false;

    this.plugin.registerEvent(metadataCache.on('changed', (file, text) => { void this.read(file, text); }));
    // Links are indexed after 'changed', and decide which task notes were already started.
    this.plugin.registerEvent(metadataCache.on('resolved', () => this.emit()));
    this.plugin.registerEvent(vault.on('delete', file => {
      if (!(file instanceof TFile)) return;
      this.pages.delete(file);
      this.needs.delete(file);
      window.clearTimeout(this.wakes.get(file));
      this.wakes.delete(file);
      this.tellWatchers(file.path);
      this.emit();
      this.arrived(file);
    }));
    // An answer file can arrive after the note that points to it, or be changed by hand.
    this.plugin.registerEvent(vault.on('create', file => this.arrived(file)));
    this.plugin.registerEvent(vault.on('modify', file => this.arrived(file)));
    this.plugin.registerEvent(vault.on('rename', (file, before) => {
      if (!(file instanceof TFile)) return;
      for (const watcher of this.watchers) if (watcher.path === before) watcher.path = file.path;
      void this.read(file);
      this.arrived(file, before);
    }));
    workspace.onLayoutReady(async () => {
      await Promise.all(vault.getMarkdownFiles().filter(file => this.isPage(file)).map(file => this.read(file)));
      this.ready = true;
      this.emit();
      // Not earlier: until the other plugins are loaded, the gate cannot tell which folders hold templates.
      if (!this.closed) this.agents.start();
    });
    return true;
  }

  /** The turn stays "waiting" in the note and is marked interrupted on the next start. */
  private stop_() {
    this.closed = true;
    for (const timer of this.wakes.values()) window.clearTimeout(timer);
    stopAllNow();
  }

  get() { return this.snapshot; }

  subscribe(changed: () => void) {
    this.listeners.add(changed);
    if (!this.looked) {
      this.looked = true;
      for (const provider of this.all) void this.look(provider);
    }
    return () => { this.listeners.delete(changed); };
  }

  watch(path: string, changed: (view: PageView) => void) {
    const watcher: Watcher = { path, turn: 0, changed };
    this.watchers.add(watcher);
    changed({ path, status: 'loading', why: '', page: null, run: null });
    void this.tell(watcher);
    return () => { this.watchers.delete(watcher); };
  }

  // Pages

  newChat(): Promise<Result<string>> {
    return this.making ??= this.emptyChat().finally(() => { this.making = undefined; });
  }

  /** The one that is still untouched, so that nobody ends up with a row of empty notes. */
  private async emptyChat(): Promise<Result<string>> {
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (!autoNamed(file.basename) || this.runOn(file)) continue;
      const text = await this.contents(file, true), parsed = text === undefined ? undefined : engine.parse(text);
      // It may have been given a question or another name while it was read.
      if (parsed?.ok && untouched(parsed.page) && !this.runOn(file) && this.file(file.path) === file && autoNamed(file.basename)) return ok(file.path);
    }
    return this.createPage({ title: NEW_CHAT, goal: '' });
  }

  async createPage({ title, goal, from }: { title: string; goal: string; from?: string }): Promise<Result<string>> {
    const name = title.trim();
    try {
      const made = engine.create({ title: name, goal: goal.trim(), date: day(), from });
      if (made.record) await this.answers.save(made.record);
      const file = await this.newNote(name, () => made.text);
      await this.read(file);
      return ok(file.path);
    } catch (error) { return no(`The chat could not be created. ${reason(error)}`); }
  }

  /** Built with the same edits as a real page, so the sample cannot drift from the format. The note is written once, when it is complete. */
  async createSample(): Promise<Result<string>> {
    const records = new Map<string, string>();
    let { text } = engine.create({ title: SAMPLE, goal: 'Choose how a small kayak rental shop takes bookings before spring.', date: day(), sample: true });
    const step = <T>(edit: Edit<T>): T => {
      if (!edit.ok) throw new Error(edit.why);
      if (edit.record) records.set(edit.record.name, edit.record.body);
      const done = engine.apply(text, edit, edit.record);
      if (!done.ok) throw new Error(done.why);
      text = done.text;
      return edit.value;
    };
    const turn = (by: string, question: string, reply: object) => {
      const asked: NewTurn = { by, at: minute(), question }, mark: RunMark = { device: this.device, until: new Date().toISOString() };
      const id = step(engine.begin(text, asked, mark, records)), now = engine.parse(text, records);
      return step(engine.finish(text, id, asked, { state: 'answered', answer: engine.readReply(JSON.stringify(reply), now.ok ? now.page : EMPTY) }, mark, records)).proposals;
    };
    try {
      const first = turn('Codex (sample)', 'What is the quickest way to take bookings online?', {
        reply: 'A hosted booking calendar is quickest. It needs no server, and the free plan should be enough for twelve kayaks.\n\nBefore choosing one, check whether you want to take deposits.',
        proposals: [
          { kind: 'decide', target: null, text: 'Use a hosted calendar on its free plan', source: null, restsOn: [] },
          { kind: 'next', target: null, text: 'Move the paper bookings for April into the calendar', source: null, restsOn: [] },
        ],
      });
      for (const id of first) step(engine.settle(text, id, { accept: true }, records));
      turn('Perplexity (sample)', 'Check this. We want a deposit for morning trips.', {
        reply: 'One decision does not hold. In this made-up example, the free plan cannot take deposits, so morning trips could not be secured.',
        proposals: [
          { kind: 'challenge', target: 'd1', text: 'The free plan cannot take deposits', source: 'https://example.com/plans', restsOn: [] },
          { kind: 'open', target: null, text: 'Is a deposit worth paying for the larger plan?', source: null, restsOn: [] },
        ],
      });
      for (const name of engine.parse(text).names) await this.answers.save({ name, body: records.get(name)! });
      const file = await this.newNote(SAMPLE, () => text);
      await this.read(file);
      return ok(file.path);
    } catch (error) { return no(`The sample could not be created. ${reason(error)}`); }
  }

  async startFromNote(path: string): Promise<Result<{ path: string; provider?: string }>> {
    const note = this.file(path);
    if (!note) return no('That note no longer exists.');
    const text = await this.contents(note);
    if (text === undefined) return no(UNREAD);
    const body = text.replace(/^\uFEFF?---\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?:\r?\n|$)/, '').trim();
    const link = this.linkTo(note, normalizePath(`${this.settings.folder.trim()}/page.md`));
    const goal = body.length > NOTE_LIMIT ? `${body.slice(0, NOTE_LIMIT)}\n\n(The rest of the note was left out.)` : body;
    const made = await this.createPage({ title: note.basename, goal, from: link });
    return made.ok ? ok({ path: made.value, provider: this.addressee(note)?.id }) : made;
  }

  // Asking

  /** What was handed over, by chat and turn, for as long as Obsidian runs. It holds note text, so it is never saved. */
  private handed = new WeakMap<TFile, Map<TurnId, { at: string; question: string; text: string }>>();
  sentText(path: string, { id, at, question }: { id: TurnId; at: string; question: string }) {
    const file = this.file(path), sent = file && this.handed.get(file)?.get(id);
    return sent && sent.at === at && sent.question === question ? sent.text : undefined;
  }

  async preview(ask: Ask): Promise<Result<Packet>> {
    const file = this.file(ask.path), provider = this.provider(ask.provider);
    if (!file) return no('This chat no longer exists.');
    if (!provider) return no('Choose an AI first.');
    const raw = await this.contents(file, true);
    if (raw === undefined) return no(UNREAD);
    const { parsed } = await this.parse(raw, true);
    if (!parsed.ok) return no(parsed.why);
    const added = await sentNotes(this.notes, ask, provider.id, file);
    if (!added.ok) return added;
    await this.memory?.refresh();
    const mem = this.memoryFor(ask.question, provider.id, ask.model);
    return ok(buildPacket({ page: parsed.page, question: ask.question, structure: provider.structure, context: withMemory(added.value.context, mem) }));
  }

  /** Loaded only when asked for. Tests set `webTransport` to a stand-in, so no real service is asked. */
  webTransport?: Transport;
  webSearch() { return new WebSearchMcp({ transport: this.webTransport }); }
  get organizing(): Organizing {
    return organizing(this.app, () => this.settings, {
      list: () => this.get().providers.filter(p => !['missing', 'bad-setting', 'signed-out', 'broken'].includes(p.state)).map(({ id, name }) => ({ id, name })),
      ai: id => { const provider = this.provider(id); return provider && { provider, file: this.prefs(provider).file, model: this.prefs(provider).model ?? '' }; },
      ask: input => this.ask(input), explain,
    });
  }

  memoryNote(ai: string, model: string): string {
    try {
      const provider = this.provider(ai);
      const inUse = !!this.memory?.list?.().length;
      if (!provider || !this.memory?.explain || !(inUse || this.memory.held?.())) return '';
      let info: AiInfo;
      try { info = { ...this.noteChoices?.about(ai), model }; } catch { info = { program: true, model }; }
      const { gets, why } = this.memory.explain(ai, info, provider.name);
      // The last one paused or forgotten: what earlier answers say about it still goes.
      return gets && !inUse ? SWITCH_NONE_NOW : why;
    } catch { return ''; }
  }

  /** The one memory function, for this AI and model. A lock that can't be read counts as locked. */
  memoryFor(question: string, ai: string, model: string): MemoryPrepared {
    let info: AiInfo;
    try { info = { ...this.noteChoices?.about(ai), model }; } catch { info = { program: true, model }; }
    return this.memory?.prepare({ question, ai, info }) ?? { block: '', picked: [], lead: (l: string | undefined) => l, still: () => '' };
  }

  recipient({ provider: id, model }: Pick<Ask, 'provider' | 'model'>): Recipient | undefined {
    const ai = this.provider(id);
    if (!ai) return;
    const { file = '', model: set = '', memory = false, moved = 0 } = this.prefs(ai);
    if (!Number.isSafeInteger(moved) || moved < 0) return;
    const view = this.views.get(id);
    const resolvedFile = view?.file === file ? view.resolvedFile : undefined;
    return { provider: id, name: ai.name, model: ai.model === 'none' ? '' : model.trim(), set, file, resolvedFile, memory, moved, where: ai.where, own: ai.kind === 'built-in' ? undefined : ai.setup, ai };
  }

  async send(input: Ask & { packet: string; seen?: boolean; chips?: boolean; flagged?: boolean }, to: Recipient): Promise<Result<TurnId>> {
    const file = this.file(input.path), provider = this.provider(input.provider);
    const ask = { ...input, notes: input.notes?.slice(), model: to.model };
    if (!file) return no('This chat no longer exists.');
    if (!provider) return no('Choose an AI first.');
    if (!ask.question.trim()) return no('Write a question first.');
    if (!ask.packet.trim()) return no('There is no text to send. Show the text and look at it again.');
    if (provider.id === 'perplexity' && ask.model.length > MAX_MODEL_LENGTH) return no('That Perplexity model ID is too long.');
    const problem = modelProblem(provider, ask.model);
    if (problem) return no(problem);
    if (this.closed) return no('Crosscheck is closing.');
    if (this.runOn(file)) return no('This chat is already waiting for an answer.');
    // Who gets the text is settled at the press. Nothing below may read it again to send, only to see that it is still so.
    const bound = needsVerifiedTool(ask);
    if (bound && !to.resolvedFile) return no('Check Perplexity in settings before sending notes or memories. Nothing was sent.');
    let { set } = to;
    const moved = () => {
      const now = this.recipient(ask);
      return now?.ai === to.ai && now.file === to.file && now.moved === to.moved && (!bound || now.resolvedFile === to.resolvedFile) && now.set === set && now.memory === to.memory ? ''
        : `The settings of ${to.name} changed after you pressed Send, so your question was not sent.`;
    };
    const early = moved();
    if (early) return no(early);
    const added = await sentNotes(this.notes, ask, provider.id, file);
    if (!added.ok) return added;
    // Memory as it is now, not as it was shown: the text must hold exactly this block, seen, or none.
    const mem = this.memoryFor(ask.question, provider.id, ask.model);
    // Right before the text leaves: everything again (switch, lock, model, exclusions, records, block text), waiting for nothing.
    // Right before the text leaves, whenever the text holds anything like a memory: everything again, waiting for nothing.
    const memStill = () => {
      if (!hasMemoryText(ask.packet)) return '';
      const again = this.memoryFor(ask.question, provider.id, ask.model);
      return again.block === mem.block ? again.still() : MEMORY_CHANGED;
    };
    // Asked before the question is saved, after that, and by the runtime right before the text leaves. Nothing is waited for between the last time and that.
    const stopped = () => moved() || ask.still?.() || added.value.still() || memStill();
    if (this.closed) return no('Crosscheck is closing.');
    if (this.runOn(file)) return no('This chat is already waiting for an answer.');

    const control = new AbortController();
    const live: LiveRun = { turn: 't0', provider: provider.id, model: ask.model, startedAt: Date.now(), timeoutSeconds: RUN_SECONDS, activity: '', stopping: false };
    // Claimed before the first wait, so a double click cannot start two runs.
    const mark: RunMark = { device: this.device, until: new Date(Date.now() + (RUN_SECONDS + 60) * 1000).toISOString() };
    const active: Active = { file, mark, live, control, page: EMPTY, waiting: '', lost: false, fresh: false };
    this.runs.add(active);
    // Never wait for a menu to send a question.
    const model = this.modelLists.get(provider.id)?.ready?.find(m => m.id === ask.model)?.called ?? ask.model;
    const turn: NewTurn = { by: provider.name, model: model || undefined, at: minute(), question: ask.question.trim() };
    const begun = await this.edit(ask.path, (text, records) => {
      const why = stopped(), parsed = engine.parse(text, records);
      if (why) return { ok: false, why };
      if (!parsed.ok) return parsed;
      const built = buildPacket({ page: parsed.page, question: ask.question, structure: provider.structure, context: withMemory(added.value.context, mem) });
      const noteWhy = checkPerplexityNotes(ask, built.text, built.memory);
      if (noteWhy) return { ok: false, why: noteWhy };
      // The memory block at its own slot: exactly today's, seen, or none from Crosscheck.
      const memWhy = checkSent(ask.packet, built.text, mem, !!(ask.seen || ask.chips));
      if (memWhy) return { ok: false, why: memWhy };
      // What he saw before the last message was edited or lost does not count, even if he saw all of it.
      if (built.mustShow && (!ask.seen || ask.flagged === false)) return { ok: false, why: 'The last message was edited or its turn cannot be read. Look at the text of this one first.' };
      turn.question = asAsked(ask.question, built.text, ask.packet);
      const edit = engine.begin(text, turn, mark, records);
      if (edit.ok) Object.assign(active, { page: parsed.page, waiting: edit.record?.name ?? '', fresh: untouched(parsed.page) && autoNamed(file.basename) });
      return edit;
    });
    if (!begun.ok) {
      this.runs.delete(active);
      this.changed(file);
      return begun;
    }
    live.turn = begun.value;
    this.automatic.delete(file);
    this.changed(file);
    let why = stopped();
    if (!why) {
      this.savePrefs(provider, { model: set = to.model });
      void this.setSettings({ provider: provider.id });
      // The title goes out with every later message, so it must not bring back what the user took out of this one.
      if (active.fresh && ask.packet.includes(ask.question.trim())) await this.nameChat(file, ask.question);
      why = stopped();
    }
    // The question is in the note by now, so the note says that it was not sent.
    if (why) { await this.finishRun(active, provider, to, turn, ask, () => why, why); return no(why); }
    const handed = this.handed.get(file) ?? new Map<TurnId, { at: string; question: string; text: string }>();
    // As it reads back from the note, which trims it.
    this.handed.set(file, handed.set(begun.value, { at: turn.at, question: turn.question, text: ask.packet }));
    void this.finishRun(active, provider, to, turn, ask, stopped);
    return begun;
  }

  /** From its first words, in the note and as its file name. Whatever goes wrong here, the chat only keeps the name it had. */
  private async nameChat(file: TFile, words: string) {
    const title = titleFrom(words);
    if (!title || title === NEW_CHAT) return;
    try {
      const named = await this.quiet(file.path, text => autoNamed(file.basename) ? engine.name(text, title) : { ok: false, why: '' });
      // Someone who has linked to it knows it by its name, and Obsidian would stop to ask about the links.
      const { resolvedLinks } = this.app.metadataCache;
      if (!named.ok || Object.values(resolvedLinks).some(links => links[file.path])) return;
      const path = await this.freePath(title, file.parent?.path);
      try { if (autoNamed(file.basename) && this.file(file.path) === file) await this.app.fileManager.renameFile(file, path); }
      finally { this.taken.delete(path); }
    } catch (error) { console.warn('Crosscheck could not rename a chat.', error); }
  }

  /** `unsent`: why nobody is asked after all. */
  private async finishRun(active: Active, provider: AnyAi, { file: tool, resolvedFile, memory }: Recipient, turn: NewTurn, ask: Ask & { packet: string }, stopped: () => string, unsent = '') {
    if (this.closed) return;
    const { live, mark, control } = active;
    // A tool can name what it is doing thousands of times a second.
    let due = 0;
    const outcome: Outcome = unsent ? { status: 'failed', message: unsent, partial: '', mayStillBeRunning: false } : await this.ask({
      provider, prompt: ask.packet, schema: REPLY_SCHEMA, model: ask.model || undefined, memory, file: tool,
      expectedFile: needsVerifiedTool(ask) ? resolvedFile ?? '' : undefined,
      timeoutSeconds: RUN_SECONDS, signal: control.signal, stillAllowed: () => stopped() || undefined,
      onEvent: event => {
        if (event.type !== 'activity') return;
        live.activity = event.label;
        due ||= window.setTimeout(() => { due = 0; this.changed(active.file); }, 200);
      },
    });
    window.clearTimeout(due);
    // The app is closing. Killing the tool looks like a failure, but the next start will call it interrupted.
    if (this.closed) return;

    // The page, or everything in it, may have been replaced while this ran. The answer goes only where its question still waits.
    const { path } = active.file;
    const put = (text: string, records: Records) => {
      const parsed = engine.parse(text, records);
      if (!holds(text, active)) return { ok: false as const, why: 'Its question is no longer waiting there.' };
      return engine.finish(text, live.turn, turn, result(provider, outcome, parsed.ok ? parsed.page : EMPTY, ask.model), mark, records, active.waiting);
    };
    const saved = await this.edit(path, put);
    if (saved.ok) this.ended.set(active.waiting, { file: active.file, put });
    else await this.rescue(active, saved.message, turn, provider, outcome);
    this.runs.delete(active);
    if (!unsent) this.learn(provider, tool, outcome, active.page);
    this.emit();
    const now = this.file(path);
    if (now) await this.read(now); else this.changed(active.file);
  }

  /** An error of our own, such as a temporary folder that cannot be made, is an outcome like any other. */
  private ask(input: RunInput) {
    return run({ ...input, leftovers: this.leftovers, vault: this.vault })
      .catch((error): Outcome => ({ status: 'failed', message: `Something went wrong. ${reason(error)}`, partial: '', mayStillBeRunning: false }));
  }

  /** The page is gone or cannot be written. What arrived is kept in a new page of its own, with the question. */
  private async rescue({ file: page, page: asked }: Active, why: string, turn: NewTurn, provider: AnyAi, outcome: Outcome) {
    const kept = result(provider, outcome, asked, turn.model);
    const doubt = outcome.status !== 'answered' && outcome.mayStillBeRunning;
    if (kept.state !== 'answered' && !kept.partial && !doubt) return;
    if (kept.state === 'answered') kept.answer = apart(kept.answer, asked);
    const here = this.file(page.path) === page;
    const goal = here ? `This answer could not be added to that chat. ${why}`
      : `The chat for this answer was deleted or replaced before it arrived. It was called "${page.basename}".`;
    let saved = '';
    try {
      const { basename } = await this.newNote(`Answer from ${provider.name} ${turn.at.replace(':', '.')}`, async (path, title) => {
        const made = engine.rescue({ title, goal, date: day(), ...(here ? { from: this.linkTo(page, path) } : {}) }, turn, kept);
        saved = this.answers.path((await this.answers.save(made.record)).name);
        if (made.exact) await this.answers.save(made.exact);
        return made.text;
      });
      stay(() => `${provider.name}'s answer could not go into its chat. It is in "${basename}".`);
    } catch (error) {
      stay(() => saved
        ? `${provider.name}'s answer to a question on "${page.basename}" is in the file "${saved}", but no chat could be made for it. ${reason(error)}`
        : `${provider.name} replied to a question on "${page.basename}", but the reply could not be saved. ${reason(error)}`);
    }
  }

  stop(path: string) {
    const file = this.file(path);
    this.halt((file && this.runOn(file)) ?? this.orphans().find(run => run.file.path === path));
  }

  stopOrphan(id: string) { this.halt(this.orphans().find(run => run.mark.until === id)); }

  private halt(active?: Active) {
    if (!active || active.live.stopping) return;
    active.live.stopping = true;
    active.control.abort();
    this.changed(active.file);
    this.emit();
  }

  /** By file, not path, so renaming a page during a run is harmless. */
  private runOn(file: TFile) { return [...this.runs].find(run => run.file === file && !run.lost); }

  /** Runs whose page was deleted or replaced, or lost the question. */
  private orphans() { return [...this.runs].filter(run => run.lost || this.file(run.file.path) !== run.file); }

  // Settling

  settle(path: string, id: ProposalId, choice: { accept: true; text?: string } | { accept: false }, seen: string, about: string): Promise<Result> {
    return this.quiet(path, (text, records) => unlessChanged(text, records, id, seen, () => engine.settle(text, id, choice, records), about));
  }
  answerChallenge(path: string, id: ProposalId, answer: 'keep' | 'reopen', seen: string, about: string): Promise<Result<{ flagged: ItemId[] }>> {
    return this.edit(path, (text, records) => unlessChanged(text, records, id, seen, () => engine.answerChallenge(text, id, answer, records), about));
  }
  stillHolds(path: string, item: ItemId, seen: string): Promise<Result> {
    return this.quiet(path, (text, records) => unlessChanged(text, records, item, seen, () => engine.stillHolds(text, item)));
  }

  // In and out

  async copyPage(path: string): Promise<Result> {
    const file = this.file(path);
    if (!file) return no('This chat no longer exists.');
    const raw = await this.contents(file, true);
    if (raw === undefined) return no(UNREAD);
    const { parsed } = await this.parse(raw, true);
    try { await activeWindow.navigator.clipboard.writeText(copyText(parsed.ok ? parsed.page : null, raw)); }
    catch { return no('The clipboard is not available.'); }
    return ok(undefined);
  }

  async pasteChat(path: string, { from, chat }: { from: string; chat: string }): Promise<Result<TurnId>> {
    if (!chat.trim()) return no('Paste some text first.');
    const file = this.file(path);
    let fresh = false;
    const pasted = await this.edit(path, (text, records) => {
      const parsed = engine.parse(text, records);
      fresh = parsed.ok && !!file && untouched(parsed.page) && autoNamed(file.basename);
      return engine.paste(text, { from: from.trim() || 'another chat', at: minute(), chat }, records);
    });
    // Copied chats often start with the name of whoever spoke first.
    if (pasted.ok && file && fresh) await this.nameChat(file, chat.replace(/^\s*(?:you said|you|user|me):\s*/i, ''));
    return pasted;
  }

  openNote(path: string, line?: number) {
    const file = this.file(path);
    if (file) void this.app.workspace.getLeaf('tab').openFile(file, line === undefined ? {} : { eState: { line } });
  }

  // Providers and settings

  async checkProvider(id: string) {
    const provider = this.provider(id);
    if (provider && !this.closed && this.views.get(id)?.state !== 'testing') await this.look(provider, true);
  }

  /** Obsidian's key storage, where it exists and says that it encrypts. Otherwise a key would be plain text on disk. */
  private get vault(): Vault | undefined {
    const storage = (this.app as { secretStorage?: { isEncryptionAvailable?(): boolean; getSecret(id: string): string | null } }).secretStorage;
    try { return storage?.isEncryptionAvailable?.() === true ? { get: name => storage.getSecret(name) } : undefined; } catch { return undefined; }
  }
  get keysAreSafe() { return !!this.vault; }

  /** `pressed`: the user asked for it, so a service online may be contacted. */
  private async look(provider: AnyAi, pressed = false) {
    const newest = this.probe(provider);
    // It may have been installed since the login shell was asked.
    if (['missing', 'broken'].includes(this.views.get(provider.id)?.state ?? '')) forgetShell();
    this.modelLists.delete(provider.id);
    this.show(provider, 'checking', 'Looking for it...');
    const file = this.prefs(provider).file ?? '';
    const health = await check(provider, file, undefined, pressed ? { vault: this.vault } : undefined);
    if (!newest() || this.closed || file !== (this.prefs(provider).file ?? '')) return;
    const verified = health.state === 'signed-in' && health.resolvedFile || null;
    if (provider.kind === 'built-in' && provider.manualCheck && 'models' in health && health.models) {
      this.modelLists.set(provider.id, { loading: Promise.resolve(health.models), ready: health.models });
    }
    if ('models' in health && health.models && provider.kind === 'server' && provider.key) this.savePrefs(provider, { listed: health.models.map(m => m.id).slice(0, 1000) });
    const { answeredAt } = this.prefs(provider);
    if ((health.state === 'signed-in' || (provider.kind !== 'built-in' && health.state === 'unknown')) && answeredAt) this.show(provider, 'answered', `Last answered ${minute(new Date(answeredAt))}.`, verified);
    else this.show(provider, health.state, health.message, verified);
  }

  async testProvider(id: string) {
    const provider = this.provider(id);
    if (!provider || this.closed || this.views.get(id)?.state === 'testing') return;
    this.probe(provider);
    this.show(provider, 'testing', 'Waiting for an answer...');
    const { file, model, memory } = this.prefs(provider);
    this.learn(provider, file, await this.ask({
      provider, prompt: TEST_PROMPT, model: model || undefined, memory, file,
      timeoutSeconds: TEST_SECONDS,
    }));
  }

  /** Checks and tests can overlap. Only the one started last may say how a tool is doing. */
  private probe({ id }: AnyAi) {
    const mine = (this.probes.get(id) ?? 0) + 1;
    this.probes.set(id, mine);
    return () => this.probes.get(id) === mine;
  }

  /** Every run is evidence of whether a tool works, but only at the path it ran from. */
  private learn(provider: AnyAi, file: string | undefined, outcome: Outcome, asked = EMPTY) {
    if (this.closed || (this.prefs(provider).file ?? '') !== (file ?? '')) return;
    this.probe(provider);
    // An empty reply in the right format is not proof that the tool works.
    const read = result(provider, outcome, asked);
    if (outcome.status === 'answered' && read.state === 'failed') this.show(provider, 'failed', read.message);
    else if (outcome.status === 'answered') {
      const now = Date.now();
      this.savePrefs(provider, { answeredAt: now });
      this.show(provider, 'answered', `Last answered ${minute(new Date(now))}.`);
    } else if (outcome.status === 'missing' || outcome.status === 'signed-out') this.show(provider, outcome.status, outcome.message);
    else if (outcome.status !== 'stopped' && !outcome.notSent) this.show(provider, 'failed', explain(outcome));
    else void this.look(provider);
  }

  models(id: string): Promise<Model[]> {
    const provider = this.provider(id);
    if (!provider) return Promise.resolve([]);
    let list = this.modelLists.get(id);
    if (!list) {
      // Restoring a chat redraws the picker. That is not permission to start a manual-check CLI.
      const models = provider.kind === 'built-in' && provider.manualCheck ? Promise.resolve<Model[]>([]) : listModels(provider, this.prefs(provider).file);
      const loading = models.then(found => {
        return [...found, ...(this.prefs(provider).listed ?? []).map(id => ({ id, name: id }))];
      }, () => []);
      this.modelLists.set(id, list = { loading });
      void loading.then(found => {
        const current = this.modelLists.get(id);
        if (current?.loading !== loading) return;
        if (found.length) current.ready = found;
        else this.modelLists.delete(id); // Asking may only have failed this once.
      });
    }
    // Names typed before are offered again.
    return list.loading.then(found => [...found, ...(this.prefs(provider).typed ?? []).filter(id => !found.some(m => m.id === id)).map(id => ({ id, name: id }))]);
  }

  private async remember(provider: AnyAi, model: string) {
    if (modelProblem(provider, model) || (await this.models(provider.id)).some(m => m.id === model) || !this.provider(provider.id)) return;
    this.savePrefs(provider, { typed: [...this.prefs(provider).typed ?? [], model].slice(-10) });
  }

  setProvider(id: string, change: { file?: string; model?: string; memory?: boolean }) {
    if (looksLikeKey(change.file ?? '') || looksLikeKey(change.model ?? '')) { stay(() => 'This looks like a key. Nothing was saved.'); return; }
    const provider = this.provider(id);
    if (!provider) return;
    if (change.model) void this.remember(provider, change.model);
    const moved = change.file !== undefined && change.file.trim() !== (this.prefs(provider).file ?? '');
    this.savePrefs(provider, { ...change, ...(change.file === undefined ? {} : { file: change.file.trim() }), ...(moved ? { answeredAt: undefined } : {}) });
    if (moved || change.model !== undefined) this.notes?.touch();
    if (moved) { this.agents.changed(); void this.look(provider); }
    else { const view = this.views.get(id)!; this.show(provider, view.state, view.message); }
  }

  async saveOwn(setup: OwnSetup, model: string, id?: string): Promise<Result<string>> {
    const before = id === undefined ? undefined : this.own.find(ai => ai.id === id);
    if (id !== undefined && !before) return no('This AI was removed.');
    if (before && this.busy(before)) return no(`${before.name} is still answering. Wait, or stop it first.`);
    const checked = checkTyped(setup, this.own, before);
    if (!checked.ok) return checked;
    const now = checked.value;
    if (now.kind === 'online' && 'secret' in now.key && !this.vault) return no(NO_STORE);
    if (now.kind === 'program') {
      const file = await findProgram(now.file);
      // The next try reads the terminal's PATH again.
      if (!file) forgetShell();
      if (!file) return no(now.file.trim() ? 'No program that can run was found there. Type its full path.' : 'Type the path to the program.');
      now.file = file;
    }
    const ai = ownAi(before?.id ?? `own-${[...crypto.getRandomValues(new Uint8Array(4))].map(n => n.toString(16).padStart(2, '0')).join('')}`, now);
    const name = model.trim();
    if (name && ai.model === 'none') return no('Put {model} in the arguments where the model name belongs, or leave the model empty.');
    if (name && modelProblem(ai, name)) return no(modelProblem(ai, name));
    // While the program was looked for, it may have been asked something, removed, or given a twin.
    if (this.closed || (before && (!this.own.includes(before) || this.busy(before))) || this.own.some(it => it !== before && it.name.toLowerCase() === ai.name.toLowerCase())) return no('Something changed at the same moment. Try again.');
    const saved = await this.writeOwn(ai, before, name);
    if (!saved.ok) return saved;
    void this.look(ai);
    this.notes?.touch();
    return ok(ai.id);
  }

  /** A null model removes the AI. Both actions must account for every saved row, even ones readOwn rejected. */
  private async writeOwn(ai: OwnAi, before: OwnAi | undefined, name: string | null): Promise<Result> {
    const prefsKey = `provider-${ai.id}`;
    const rows = (all: OwnAi[]) => all.map(({ id, setup }) => ({ id, setup }));
    let oldList: unknown, oldPrefs: Prefs | null;
    try {
      oldList = this.local('own-ais') ?? null;
      oldPrefs = this.local<Prefs>(prefsKey) ?? null;
      if (JSON.stringify(oldList ?? []) !== JSON.stringify(rows(this.own)))
        return no('The saved AI list changed or contains settings Crosscheck cannot read. Check it before trying again.');
    } catch { return no('Could not read the saved AI settings. Nothing was changed.'); }
    if (before && (JSON.stringify(before.setup) !== JSON.stringify(ai.setup) || (oldPrefs?.model ?? '') !== name)) {
      const revoke = name === null || JSON.stringify(before.setup) !== JSON.stringify(ai.setup) || !!neverWhy({ id: ai.id, name: ai.name, own: ai.setup }, name);
      if (revoke) {
        const off = this.revokeOwnMemory;
        const failed = 'Could not verify that memory access is off. The AI was not changed.';
        try {
          if (!off || await off(ai.id) !== true || this.revokeOwnMemory !== off) return no(failed);
          // The settings dialog and other windows can still act while memory is saving.
          // Never replace a later edit, or publish over a new run or a different plugin session.
          if (this.closed || !this.own.includes(before) || this.busy(before)
            || JSON.stringify(rows(this.own)) !== JSON.stringify(oldList)
            || JSON.stringify(this.local('own-ais') ?? null) !== JSON.stringify(oldList)
            || JSON.stringify(this.local(prefsKey) ?? null) !== JSON.stringify(oldPrefs))
            return no('The AI changed while memory access was being turned off. Check its settings and try again.');
        } catch { return no(failed); }
      }
      if (this.notes?.beforeProvider(ai.id, revoke) === false) return no(NOT_REVOKED);
    }
    const next = name === null ? this.own.filter(it => it !== ai) :
      before ? this.own.map(it => it === before ? ai : it) : [...this.own, ai];
    // Write the destination last. A failed first write must never publish a new address.
    // Note permissions revoked above stay revoked, including on rollback.
    const changes: [string, unknown, unknown][] = [
      [prefsKey, oldPrefs, name === null ? null : { ...oldPrefs, model: name, answeredAt: undefined, listed: undefined }],
      ['own-ais', oldList, rows(next)],
    ];
    const matches = (key: string, value: unknown) => JSON.stringify(this.local(key) ?? null) === JSON.stringify(value);
    let attempted = 0;
    try {
      for (const [key, previous, value] of changes) {
        if (!matches(key, previous)) throw new Error();
        attempted++;
        this.saveLocal(key, value);
        if (!matches(key, value)) throw new Error();
      }
      // A second window may have changed the first slot while the second was written.
      if (!changes.every(([key, , value]) => matches(key, value))) throw new Error();
    } catch {
      let restored = true;
      for (const [key, previous, value] of changes.slice(0, attempted).reverse()) {
        // No atomic compare-and-swap here. Leave unexpected data alone, even if we cannot read it.
        try {
          const current = JSON.stringify(this.local(key) ?? null);
          if (current === JSON.stringify(previous)) continue;
          // An empty object is an incomplete write: neither a list nor any saved preferences.
          if (current !== JSON.stringify(value) && current !== '{}') { restored = false; continue; }
        } catch { restored = false; continue; }
        try { this.saveLocal(key, previous); } catch { /* A write can throw after it took effect. */ }
        try { if (!matches(key, previous)) restored = false; } catch { restored = false; }
      }
      return no(restored ? 'Could not save the AI settings. Check local storage and try again.' :
        'Could not verify or restore the AI settings. Check local storage and the saved AI before using it.');
    }
    this.own = next;
    return ok(undefined);
  }

  async removeOwn(id: string): Promise<Result> {
    const ai = this.own.find(it => it.id === id);
    if (!ai) return ok(undefined);
    if (this.busy(ai)) return no(`${ai.name} is still answering. Wait, or stop it first.`);
    const saved = await this.writeOwn(ai, ai, null);
    if (!saved.ok) return saved;
    this.notes?.touch();
    // A check of it may still be under way.
    this.probe(ai);
    this.views.delete(id);
    this.modelLists.delete(id);
    this.emit();
    return ok(undefined);
  }

  private busy({ id }: AnyAi) { return this.views.get(id)?.state === 'testing' || [...this.runs].some(run => run.live.provider === id); }

  async setSettings(change: Partial<Settings>) {
    this.settings = { ...this.settings, ...change };
    this.emit();
    if (change.folder !== undefined || change.answers !== undefined) this.notes?.touch();
    await this.plugin.saveData(this.settings);
  }

  private show(provider: AnyAi, state: ProviderView['state'], message: string, verified?: string | null) {
    const { file = '', model = '', answeredAt, memory = false } = this.prefs(provider);
    const { id, name, where, limits, adds, model: modelUse } = provider;
    // A redraw or test is not a new verification. A failed check or a different setting clears the old one.
    const prior = this.views.get(id);
    const resolvedFile = verified === undefined && prior?.file === file ? prior.resolvedFile : verified ?? undefined;
    const { signInCommand, installUrl } = provider.kind === 'built-in' ? provider : { signInCommand: '', installUrl: '' };
    this.views.set(id, {
      id, name, where, limits, modelUse, signInCommand, installUrl, state, message, answeredAt, file, resolvedFile, model,
      ...(provider.kind === 'built-in' ? { memory: { ...provider.memory, used: memory }, adds: memory ? `${adds} It may also use its own memory, which Crosscheck cannot show.` : adds } : { own: provider.setup, adds }),
    });
    this.emit();
  }

  /** Program paths differ per computer, so they stay out of data.json, which may sync. */
  private prefs(provider: AnyAi) { return this.local<Prefs>(`provider-${provider.id}`) ?? {}; }
  private savePrefs(provider: AnyAi, change: Prefs, checked = false) {
    const before = this.prefs(provider), next = { ...before, ...change };
    if ((before.file ?? '') !== (next.file ?? '')) {
      const n = before.moved === undefined ? 0 : before.moved;
      if (!Number.isSafeInteger(n) || n < 0 || n >= Number.MAX_SAFE_INTEGER) { stay(() => NOT_REVOKED); return; }
      next.moved = n + 1;
    }
    // Notifications are batched: two changes in one turn can look like none.
    if (!checked && ((before.model ?? '') !== (next.model ?? '') || (before.file ?? '') !== (next.file ?? ''))) {
      const revoke = (provider.id === 'perplexity' && (before.file ?? '') !== (next.file ?? '')) ||
        !!neverWhy({ id: provider.id, name: provider.name, own: provider.kind === 'built-in' ? undefined : provider.setup }, next.model);
      if (this.notes?.beforeProvider(provider.id, revoke) === false) { stay(() => NOT_REVOKED); return; }
    }
    this.saveLocal(`provider-${provider.id}`, next);
  }
  private local<T>(key: string) { return this.app.loadLocalStorage(`${this.plugin.manifest.id}-${key}`) as T | null; }
  private saveLocal(key: string, value: unknown) { this.app.saveLocalStorage(`${this.plugin.manifest.id}-${key}`, value); }

  // Reading

  /** The built-in ones first, so an added one never takes the place of one. */
  private get all(): AnyAi[] { return [...providers, ...this.own]; }
  private provider(id: string) { return this.all.find(p => p.id === id); }
  private file(path: string) { const found = this.app.vault.getAbstractFileByPath(path); return found instanceof TFile ? found : undefined; }
  private isPage(file: TFile) { return this.app.metadataCache.getFileCache(file)?.frontmatter?.crosscheck !== undefined; }

  /** Undefined when the file is gone or moved at this very moment. Both raise an event, and that reads again. */
  private async contents(file: TFile, fresh = false) {
    try { return await (fresh ? this.app.vault.read(file) : this.app.vault.cachedRead(file)); } catch { return undefined; }
  }

  private async parse(text: string, fresh = false) {
    const records = await this.answers.load(engine.parse(text).names, fresh);
    return { records, parsed: engine.parse(text, records) };
  }

  private arrived(file: TAbstractFile, before = file.path) {
    const names = [file.name, before.slice(before.lastIndexOf('/') + 1)].filter(isAnswer);
    if (!names.length || !(file instanceof TFile)) return;
    for (const [page, needs] of this.needs) if (needs.some(name => names.includes(name))) void this.read(page);
  }

  /** Reads a note that changed, updates the list and tells open views. */
  private async read(file: TFile, text?: string) {
    if (file.extension !== 'md') { if (this.pages.delete(file)) this.emit(); this.needs.delete(file); return; }
    if (text === undefined && !this.file(file.path)) return;
    const turn = (this.reads.get(file) ?? 0) + 1;
    this.reads.set(file, turn);
    text ??= await this.contents(file);
    if (text === undefined || this.file(file.path) !== file) return;
    const active = this.runOn(file);
    // `text` can be older than the question, so only the note as it is now counts.
    if (active && active.live.turn !== 't0' && !holds(text, active)) {
      text = await this.contents(file, true);
      if (text === undefined) return;
      active.lost = !holds(text, active);
    }
    const { parsed } = await this.parse(text);
    // A later read has newer text, and files are read in no fixed order.
    if (this.reads.get(file) !== turn || this.file(file.path) !== file) return;
    this.needs.set(file, parsed.names);
    if (parsed.ok) this.reattach(file, parsed.page);
    if (!parsed.ok && parsed.reason === 'not-ours') { this.pages.delete(file); this.needs.delete(file); }
    else {
      this.pages.set(file, this.summary(file, parsed.ok ? parsed.page : null));
      if (parsed.ok) { await this.markInterrupted(file, parsed.page); this.wakeFor(file, parsed.page); }
    }
    this.tellWatchers(file.path);
    this.emit();
  }

  /** A sync tool or an undo can put a page back. If it still holds the waiting turn, its run goes on there. */
  private reattach(file: TFile, page: Page) {
    if (this.runOn(file)) return;
    const active = this.orphans().find(run => carries(page, run));
    if (active) Object.assign(active, { file, lost: false });
  }

  /**
   * A waiting turn nobody is running. If it ended here, Obsidian saved what the user was typing at the same instant,
   * without the answer, or the user pressed undo: the answer goes back. If this device started it before, the app must
   * have closed. Otherwise another computer may still be on it until time is up.
   */
  private async markInterrupted(file: TFile, page: Page) {
    if (this.runOn(file) || this.closed || this.marking.has(file)) return;
    // Writing one causes another read. Two at once would only get in each other's way.
    this.marking.add(file);
    for (const turn of page.turns) {
      const written = () => this.automatic.get(file) ?? 0;
      if (written() >= MAX_AUTOMATIC) break;
      // A turn whose file is missing or damaged is left exactly as it is.
      if (turn.state !== 'waiting' || !turn.run || turn.missing || turn.damaged) continue;
      if (turn.run.device !== this.device && Date.now() < Date.parse(turn.run.until)) continue;
      const cloud = providers.find(p => p.name === turn.by && p.runsIn === 'cloud');
      const marked = await this.edit(file.path, (text, records) => {
        const now = engine.parse(text, records);
        // It may have been answered or started again since it was read.
        if (this.runOn(file) || written() >= MAX_AUTOMATIC || !now.ok || !now.page.turns.some(t => t.id === turn.id && t.state === 'waiting' && t.file === turn.file)) return { ok: false, why: '' };
        const ended = turn.file && this.ended.get(turn.file);
        const marked = ended && ended.file === file ? ended.put(text, records) : engine.finish(text, turn.id, { by: turn.by, model: turn.model, at: turn.at, question: turn.question }, {
          state: 'interrupted', partial: '',
          message: `This run ended before its answer was saved here, for example because Obsidian closed. Nothing was sent again.${cloud ? ` ${turn.by} may have finished it online, so look there before asking again. ${cloud.lookThere ?? ''}`.trimEnd() : ''}`,
        }, turn.run, records, turn.file);
        // Writing here causes another read. If the turn were still waiting then, this would never end.
        const after = marked.ok && engine.parse(marked.text);
        const waiting = (p: Page) => p.turns.filter(t => t.state === 'waiting').length;
        const over = after && after.ok && after.page.turns.length === now.page.turns.length && waiting(after.page) < waiting(now.page);
        if (!over) return { ok: false, why: '' };
        return marked;
      });
      if (marked.ok) this.automatic.set(file, written() + 1);
    }
    this.marking.delete(file);
  }

  /** Another computer's run can time out while nothing here changes. */
  private wakeFor(file: TFile, page: Page) {
    window.clearTimeout(this.wakes.get(file));
    this.wakes.delete(file);
    const ends = page.turns.filter(t => t.state === 'waiting' && t.run).map(t => Date.parse(t.run!.until) - Date.now()).filter(ms => ms > 0);
    const soonest = Math.min(...ends);
    if (this.closed || !ends.length || soonest > 24 * 3600 * 1000) return;
    this.wakes.set(file, window.setTimeout(() => { void this.read(file); }, soonest + 1000));
  }

  private summary(file: TFile, page: Page | null): PageSummary {
    const base = { path: file.path, title: titleOf(page, file.basename), sample: page?.sample ?? false, changed: file.stat.mtime };
    const active = this.runOn(file);
    if (active) return { ...base, group: 'running', reason: `${this.provider(active.live.provider)?.name} is working` };
    if (!page) return { ...base, group: 'needs-you', reason: 'This chat cannot be read' };
    const last = page.turns.at(-1);
    const challenged = page.decisions.filter(d => d.state === 'challenged').length;
    const flagged = [...page.decisions, ...page.questions, ...page.next].filter(item => item.checkAgain.length).length;
    // Only the newest answer counts, so proposals the user ignored do not nag for ever.
    const proposals = last?.proposals.filter(p => p.state === 'pending' && p.kind !== 'challenge').length ?? 0;
    const why = [
      challenged && plural(challenged, 'challenge'), flagged && `${flagged} to check again`, proposals && plural(proposals, 'proposal'),
      last?.damaged ? 'Damaged turn' : last?.missing ? 'Answer not on this device yet' : last?.state === 'interrupted' ? 'Interrupted' : last?.state === 'failed' && 'No answer',
    ].filter(Boolean);
    if (why.length) return { ...base, group: 'needs-you', reason: why.join(', ') };
    if (last?.state === 'waiting') return { ...base, group: 'running', reason: 'May be running on another computer' };
    return { ...base, group: 'quiet', reason: '' };
  }

  private tellWatchers(path: string) { for (const watcher of this.watchers) if (watcher.path === path) void this.tell(watcher); }

  private async tell(watcher: Watcher) {
    const { path } = watcher, file = this.file(path), turn = ++watcher.turn;
    let view: PageView = { path, status: 'missing', why: 'This chat was deleted or moved.', page: null, run: null };
    if (file) {
      const text = await this.contents(file);
      if (text === undefined) return;
      const { parsed } = await this.parse(text);
      const live = this.runOn(file)?.live;
      view = { path: file.path, status: parsed.ok ? 'ready' : 'unreadable', why: parsed.ok ? '' : parsed.why, page: parsed.ok ? parsed.page : null, run: live ? { ...live } : null };
    }
    if (this.watchers.has(watcher) && watcher.turn === turn && watcher.path === view.path) watcher.changed(view);
  }

  /** For changes in a run, which are not in the note. */
  private changed(file: TFile) { this.tellWatchers(file.path); void this.read(file); }

  // Writing

  /** Has Obsidian first save what is being typed in the note. Its own save at the same instant as ours would put the older text back, or move the cursor. */
  private async saveOpen(file: TFile) {
    const open: TextFileView[] = [];
    this.app.workspace.iterateAllLeaves(({ view }) => { if (view instanceof TextFileView && view.file === file) open.push(view); });
    // If that fails, Obsidian says so itself and keeps the text in the editor.
    for (const view of open) await view.save().catch(() => {});
  }

  /**
   * The only way a page is changed: one small edit. The answer file is written and read back first,
   * and the note changes only if it is still the text the edit was made for.
   */
  private async edit<T>(path: string, act: (text: string, records: Records) => Edit<T>): Promise<Result<T>> {
    const file = this.file(path);
    if (!file) return no('This chat no longer exists.');
    const gone: Edit<T> = { ok: false, why: 'This chat was deleted or replaced.' };
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        await this.saveOpen(file);
        const text = await this.app.vault.read(file);
        const { records } = await this.parse(text, true);
        const edit = act(text, records);
        if (!edit.ok) return no(edit.why);
        const written = edit.record && await this.answers.save(edit.record);
        let done: Edit<T> | undefined, now = text;
        await this.app.vault.process(file, current => {
          now = current;
          // Another note may have taken its place while this waited its turn.
          done = this.file(file.path) === file ? engine.apply(current, edit as Prepared<T>, written) : gone;
          return done.ok ? done.text : current;
        });
        if (done?.ok) return ok(edit.value);
        if (now === text) return no(done?.why ?? 'The chat could not be read.');
      }
    } catch (error) { return no(this.file(file.path) === file ? `The chat could not be saved. ${reason(error)}` : gone.why); }
    return no(CHANGED);
  }

  private async quiet(path: string, act: (text: string, records: Records) => Edit<unknown>): Promise<Result> {
    const done = await this.edit(path, act);
    return done.ok ? ok(undefined) : done;
  }

  private async newNote(name: string, text: (path: string, title: string) => string | Promise<string>): Promise<TFile> {
    const path = await this.freePath(name);
    try { return await this.app.vault.create(path, await text(path, path.slice(path.lastIndexOf('/') + 1, -3))); }
    finally { this.taken.delete(path); }
  }

  /** A name no other note has. A second note of the same name could take over the user's [[links]] to the first. */
  private async freePath(title: string, within = this.settings.folder) {
    const folder = normalizePath(within.trim() || '/');
    // Obsidian would write the note and then never list it.
    if (folder.split('/').some(part => part.startsWith('.'))) throw new Error('The chat folder cannot be a hidden folder. Change it in the settings.');
    const made = () => folder === '/' || this.app.vault.getAbstractFileByPath(folder) instanceof TFolder;
    if (!made()) await this.app.vault.createFolder(folder).catch(error => { if (!made()) throw error; });
    const name = title.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 100).trim() || 'Untitled chat';
    for (let i = 1; ; i++) {
      const free = `${name}${i > 1 ? ` ${i}` : ''}`, path = normalizePath(`${folder}/${free}.md`);
      if (this.taken.has(path)) continue;
      this.taken.add(path);
      if (!this.app.metadataCache.getFirstLinkpathDest(free, '') && !await this.app.vault.adapter.exists(path)) return path;
      this.taken.delete(path);
    }
  }

  /** A note's name can come from a web page. One with signs that could run something in this note is written as plain words. */
  private linkTo(note: TFile, from: string) {
    // These three cannot do that inside a link, and are common in names.
    const name = note.path.replace(/[_@!]/g, '-');
    return noteLine(name, true) === name ? this.app.fileManager.generateMarkdownLink(note, from) : noteLine(note.basename, true);
  }

  // Task notes

  private addressee(file: TFile) {
    return addressed(String(this.app.metadataCache.getFileCache(file)?.frontmatter?.to ?? ''), this.own);
  }

  /** Pending notes no page has been started from yet. The "From" line at the top of a page's goal is the record. */
  private tasks(): TaskNote[] {
    if (!this.settings.taskFolder.trim()) return [];
    const folder = normalizePath(this.settings.taskFolder.trim()), inside = folder === '/' ? '' : `${folder}/`;
    const { metadataCache, vault } = this.app;
    const started = new Set([...this.pages.keys()].map(page => this.startedFrom(page)));
    return vault.getMarkdownFiles()
      .filter(file => file.path.startsWith(inside) && !started.has(file.path) && this.addressee(file)
        && String(metadataCache.getFileCache(file)?.frontmatter?.status ?? '').trim().toLowerCase() === 'pending')
      .map(file => ({ path: file.path, title: file.basename, provider: this.addressee(file)!.id }));
  }

  /** Any other link in a page says nothing about where it came from. */
  private startedFrom(page: TFile) {
    const { links = [], sections = [], headings = [] } = this.app.metadataCache.getFileCache(page) ?? {};
    const goal = headings.find(h => h.level === 2 && h.heading === 'Goal')?.position.start.line;
    const top = goal === undefined ? undefined : sections.find(s => s.position.start.line > goal)?.position.start.line;
    const from = links.find(({ position: { start } }) => start.line === top && start.col === 'From '.length);
    return from && this.app.metadataCache.getFirstLinkpathDest(getLinkpath(from.link), page.path)?.path;
  }

  private refreshSnapshot() {
    this.snapshot = {
      ready: this.ready, providers: readyFirst(this.all.map(p => this.views.get(p.id)!)), tasks: this.tasks(), settings: this.settings,
      orphans: this.orphans().map(({ file, mark, live }) => ({ id: mark.until, path: file.path, title: file.basename, provider: this.provider(live.provider)!.name, stopping: live.stopping })),
      pages: [...this.pages.values()].sort((a, b) => b.changed - a.changed),
    };
  }

  /** Several changes in one go cause one redraw. */
  private emit() {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      this.refreshSnapshot();
      for (const listener of [...this.listeners]) listener();
    });
  }
}

/** Whether this page holds the very question that run is for. The name of its file is unique to the run. */
const carries = (page: Page, { live, waiting }: Active) =>
  page.turns.some(t => t.state === 'waiting' && t.id === live.turn && t.file === waiting);

/** The same for text that may not be readable as a page. */
const holds = (text: string, active: Active) => {
  const parsed = engine.parse(text);
  return parsed.ok ? carries(parsed.page, active) : !!active.waiting && text.includes(active.waiting);
};

/** The note can change between what the user saw and the click. The same ID may then stand for something else. */
function unlessChanged<T>(text: string, records: Records, id: ItemId | ProposalId, seen: string, act: () => Edit<T>, about?: string): Edit<T> {
  const parsed = engine.parse(text, records);
  if (!parsed.ok) return act();
  const { decisions, questions, next, turns } = parsed.page;
  const found = [...decisions, ...questions, ...next, ...turns.flatMap(t => t.proposals)].find(it => it.id === id);
  // A proposal is about a decision or question, and its answer lands there.
  const target = found && 'target' in found ? [...decisions, ...questions].find(it => it.id === found.target)?.text ?? '' : '';
  return found && (found.text !== seen || (about !== undefined && target !== about)) ? { ok: false, why: 'This changed in the note just now. Look at it again.' } : act();
}

/** For a note that does not have the items an answer speaks of: what it says about them, in words. Long quotes are shortened, so they cannot take the room the answer needs. */
function apart(answer: CheckedReply, page: Page): CheckedReply {
  const items = [...page.decisions, ...page.questions, ...page.next];
  const quote = (text: string) => text.length > 300 ? `"${text.slice(0, 300)}" (shortened)` : `"${text}"`;
  const called = (id: ItemId) => `${id} ${quote(items.find(item => item.id === id)?.text ?? '')}`;
  const comments = [...answer.comments];
  for (const { kind, target, text, source, restsOn } of answer.proposals) {
    if (target) comments.push(`${kind === 'challenge' ? 'Challenge to' : 'Answer to'} ${called(target)}: ${text}${source ? ` (source given by the model, not checked: ${source})` : ''}`);
    if (restsOn.length) comments.push(`${quote(text)} rests on ${restsOn.map(called).join(', ')}`);
  }
  return { ...answer, comments, proposals: answer.proposals.filter(p => !p.target).map(p => ({ ...p, restsOn: [] })) };
}

const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

function explain(outcome: Exclude<Outcome, { status: 'answered' }>) {
  return outcome.mayStillBeRunning
    ? `${outcome.message.replace(/[^.!?]$/, '$&.')} It may still be working in the cloud${outcome.session?.url ? `: ${outcome.session.url}` : ''}. Check there before asking again.${outcome.session?.shortLived ? ' The session is deleted after a day.' : ''}`
    : outcome.message;
}

function result(provider: AnyAi, outcome: Outcome, page: Page, sent = ''): TurnResult {
  if (outcome.status === 'answered') {
    const answer = engine.readReply(outcome.text, page);
    if (answer.reply.trim() || answer.proposals.length || answer.comments.length) return { state: 'answered', ...outcome.model && { model: answeredBy(sent, outcome.model) }, answer: outcome.doubt ? { ...answer, comments: [...answer.comments, outcome.doubt] } : answer };
    return { state: 'failed', message: `${provider.name} finished without an answer.`, partial: '' };
  }
  // "You stopped it" is only said when it is known to have stopped.
  return { state: outcome.status === 'stopped' && !outcome.mayStillBeRunning ? 'stopped' : 'failed', message: explain(outcome), partial: partText(outcome.partial) };
}
