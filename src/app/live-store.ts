import { FileSystemAdapter, Notice, TFile, TFolder, normalizePath, type Plugin } from 'obsidian';
import { REPLY_SCHEMA, type CheckedReply, type Edit, type NewTurn, type TurnResult } from '../page/contract';
import { engine } from '../page/engine';
import { plain } from '../page/markdown';
import type { ItemId, Page, ProposalId, RunMark, TurnId } from '../page/model';
import { providers } from '../providers';
import type { Outcome, Provider } from '../providers/types';
import { Leftovers } from '../runtime/leftovers';
import { forgetShellPath } from '../runtime/locate';
import { stopAllNow } from '../runtime/process';
import { check, listModels, run } from '../runtime/run';
import { crashFile } from './crash-file';
import { asAsked, buildPacket, copyText } from './packet';
import type { Ask, LiveRun, ModelChoice, Packet, PageSummary, PageView, ProviderView, Result, Settings, Snapshot, Store, TaskNote } from './store';

const RUN_SECONDS = 600;
const TEST_SECONDS = 120;
const NOTE_LIMIT = 20000;
/** Changes the plugin may make to one page by itself before the user asks something there again. */
const MAX_AUTOMATIC = 10;
const DEFAULTS: Settings = { folder: 'Crosscheck', taskFolder: '', provider: '' };
const UNREAD = 'The note could not be read. Try again.';
const EMPTY: Page = { title: '', goal: '', sample: false, decisions: [], questions: [], next: [], turns: [] };

interface Prefs { file?: string; model?: string; answeredAt?: number }
/** `page` is as it was when asked. `lost`: the file is still there, but its waiting question is not. */
interface Active { file: TFile; mark: RunMark; live: LiveRun; control: AbortController; page: Page; lost: boolean }
interface Watcher { path: string; changed(view: PageView): void }

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const no = (message: string): { ok: false; message: string } => ({ ok: false, message });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const two = (n: number) => String(n).padStart(2, '0');
const day = (d = new Date()) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const minute = (d = new Date()) => `${day(d)} ${two(d.getHours())}:${two(d.getMinutes())}`;

export class LiveStore implements Store {
  private settings = DEFAULTS;
  private views = new Map<string, ProviderView>();
  private pages = new Map<TFile, PageSummary>();
  private runs = new Set<Active>();
  private watchers = new Set<Watcher>();
  private listeners = new Set<() => void>();
  private modelLists = new Map<string, Promise<ModelChoice[]>>();
  private probes = new Map<string, number>();
  private automatic = new Map<TFile, number>();
  private wakes = new Map<TFile, number>();
  private snapshot!: Snapshot;
  private ready = false;
  private looked = false;
  private queued = false;
  private closed = false;
  private device = '';
  private leftovers: Leftovers;

  constructor(private plugin: Plugin) {
    const adapter = this.app.vault.adapter;
    this.leftovers = new Leftovers(crashFile(plugin.manifest.id, adapter instanceof FileSystemAdapter ? adapter.getBasePath() : ''));
  }

  private get app() { return this.plugin.app; }

  /** False when the plugin was turned off before this was done. */
  async start(): Promise<boolean> {
    const { vault, metadataCache, workspace } = this.app;
    this.plugin.registerEvent(workspace.on('quit', () => this.stop_()));
    this.plugin.registerDomEvent(window, 'beforeunload', () => this.stop_());
    this.plugin.register(() => this.stop_());
    this.settings = { ...DEFAULTS, ...await this.plugin.loadData() as Partial<Settings> | null };
    this.device = this.local<string>('device') ?? '';
    if (!this.device) {
      this.device = Math.random().toString(36).slice(2, 8);
      this.saveLocal('device', this.device);
    }
    for (const provider of providers) this.show(provider, 'checking', 'Looking for it...');
    this.refreshSnapshot();
    await this.leftovers.clean();
    if (this.closed) return false;

    this.plugin.registerEvent(metadataCache.on('changed', (file, text) => { void this.read(file, text); }));
    // Links are indexed after 'changed', and decide which task notes were already started.
    this.plugin.registerEvent(metadataCache.on('resolved', () => this.emit()));
    this.plugin.registerEvent(vault.on('delete', file => {
      if (!(file instanceof TFile)) return;
      this.pages.delete(file);
      this.tellWatchers(file.path);
      this.emit();
    }));
    this.plugin.registerEvent(vault.on('rename', (file, before) => {
      if (!(file instanceof TFile)) return;
      for (const watcher of this.watchers) if (watcher.path === before) watcher.path = file.path;
      void this.read(file);
    }));
    workspace.onLayoutReady(async () => {
      await Promise.all(vault.getMarkdownFiles().filter(file => this.isPage(file)).map(file => this.read(file)));
      this.ready = true;
      this.emit();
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
      for (const provider of providers) void this.checkProvider(provider.id);
    }
    return () => { this.listeners.delete(changed); };
  }

  watch(path: string, changed: (view: PageView) => void) {
    const watcher: Watcher = { path, changed };
    this.watchers.add(watcher);
    changed({ path, status: 'loading', why: '', page: null, run: null });
    void this.tell(watcher);
    return () => { this.watchers.delete(watcher); };
  }

  // Pages

  async createPage({ title, goal }: { title: string; goal: string }, sample = false): Promise<Result<string>> {
    const name = title.trim();
    if (!name) return no('Give the page a title first.');
    try {
      const path = await this.freePath(name);
      const file = await this.app.vault.create(path, engine.create({ title: name, goal: goal.trim(), date: day(), sample }));
      await this.read(file);
      return ok(file.path);
    } catch (error) { return no(`The page could not be created. ${reason(error)}`); }
  }

  /** Built with the same edits as a real page, so the sample cannot drift from the format. */
  async createSample(): Promise<Result<string>> {
    const made = await this.createPage({ title: 'Sample: pick a booking system', goal: 'Choose how a small kayak rental shop takes bookings before spring.' }, true);
    if (!made.ok) return made;
    const path = made.value;
    const turn = async (by: string, question: string, reply: object) => {
      const asked: NewTurn = { by, at: minute(), question };
      return this.edit(path, text => {
        const begun = engine.begin(text, asked, { device: this.device, until: new Date().toISOString() });
        if (!begun.ok) return begun;
        const parsed = engine.parse(begun.text);
        return engine.finish(begun.text, begun.value, asked, { state: 'answered', answer: engine.readReply(JSON.stringify(reply), parsed.ok ? parsed.page : EMPTY) });
      });
    };
    const first = await turn('Codex (sample)', 'What is the quickest way to take bookings online?', {
      reply: 'A hosted booking calendar is quickest. It needs no server, and the free plan should be enough for twelve kayaks.\n\nBefore choosing one, check whether you want to take deposits.',
      proposals: [
        { kind: 'decide', target: null, text: 'Use a hosted calendar on its free plan', source: null, restsOn: [] },
        { kind: 'next', target: null, text: 'Move the paper bookings for April into the calendar', source: null, restsOn: [] },
      ],
    });
    if (!first.ok) return first;
    const [decide, next] = first.value.proposals;
    if (decide) await this.settle(path, decide, { accept: true }, 'Use a hosted calendar on its free plan');
    if (next) await this.settle(path, next, { accept: true }, 'Move the paper bookings for April into the calendar');
    const second = await turn('Perplexity (sample)', 'Check this. We want a deposit for morning trips.', {
      reply: 'One decision does not hold. In this made-up example, the free plan cannot take deposits, so morning trips could not be secured.',
      proposals: [
        { kind: 'challenge', target: 'd1', text: 'The free plan cannot take deposits', source: 'https://example.com/plans', restsOn: [] },
        { kind: 'open', target: null, text: 'Is a deposit worth paying for the larger plan?', source: null, restsOn: [] },
      ],
    });
    return second.ok ? ok(path) : second;
  }

  async startFromNote(path: string): Promise<Result<{ path: string; provider?: string }>> {
    const note = this.file(path);
    if (!note) return no('That note no longer exists.');
    const text = await this.contents(note);
    if (text === undefined) return no(UNREAD);
    const body = text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '').trim();
    const link = this.app.fileManager.generateMarkdownLink(note, normalizePath(`${this.settings.folder}/page.md`));
    const goal = `From ${link}\n\n${body.length > NOTE_LIMIT ? `${body.slice(0, NOTE_LIMIT)}\n\n(The rest of the note was left out.)` : body}`;
    const made = await this.createPage({ title: note.basename, goal });
    return made.ok ? ok({ path: made.value, provider: this.addressee(note)?.id }) : made;
  }

  // Asking

  async preview(ask: Ask): Promise<Result<Packet>> {
    const file = this.file(ask.path), provider = this.provider(ask.provider);
    if (!file) return no('This page no longer exists.');
    if (!provider) return no('Choose an AI first.');
    const raw = await this.contents(file, true);
    if (raw === undefined) return no(UNREAD);
    const parsed = engine.parse(raw);
    if (!parsed.ok) return no(parsed.why);
    return ok(buildPacket({ page: parsed.page, question: ask.question, structure: provider.structure }));
  }

  async send(ask: Ask & { packet: string; seen?: boolean }): Promise<Result<TurnId>> {
    const file = this.file(ask.path), provider = this.provider(ask.provider);
    if (!file) return no('This page no longer exists.');
    if (!provider) return no('Choose an AI first.');
    if (!ask.question.trim()) return no('Write a question first.');
    if (this.closed) return no('Crosscheck is closing.');
    if (this.runOn(file)) return no('This page is already waiting for an answer.');

    const control = new AbortController();
    const live: LiveRun = { turn: 't0', provider: provider.id, model: ask.model, startedAt: Date.now(), timeoutSeconds: RUN_SECONDS, activity: '', stopping: false };
    // Claimed before the first wait, so a double click cannot start two runs.
    const mark: RunMark = { device: this.device, until: new Date(Date.now() + (RUN_SECONDS + 60) * 1000).toISOString() };
    const active: Active = { file, mark, live, control, page: EMPTY, lost: false };
    this.runs.add(active);
    const turn: NewTurn = { by: provider.name, model: ask.model || undefined, at: minute(), question: ask.question.trim() };
    const begun = await this.edit(ask.path, text => {
      const parsed = engine.parse(text);
      if (!parsed.ok) return parsed;
      active.page = parsed.page;
      const built = buildPacket({ page: parsed.page, question: ask.question, structure: provider.structure });
      if (built.mustShow && !ask.seen) return { ok: false, why: 'The last message was edited or its turn is damaged. Look at the text of this one first.' };
      turn.question = asAsked(ask.question, built.text, ask.packet);
      return engine.begin(text, turn, mark);
    });
    if (!begun.ok) {
      this.runs.delete(active);
      this.changed(file);
      return begun;
    }
    live.turn = begun.value;
    this.automatic.delete(file);
    this.changed(file);
    this.savePrefs(provider, { model: ask.model });
    void this.setSettings({ provider: provider.id });
    void this.finishRun(active, provider, turn, ask);
    return begun;
  }

  private async finishRun(active: Active, provider: Provider, turn: NewTurn, ask: Ask & { packet: string }) {
    if (this.closed) return;
    const { live, mark, control } = active;
    const tool = this.prefs(provider).file;
    const outcome = await run({
      provider, prompt: ask.packet, schema: REPLY_SCHEMA, model: ask.model || undefined, file: tool,
      timeoutSeconds: RUN_SECONDS, signal: control.signal, leftovers: this.leftovers,
      onEvent: event => { if (event.type === 'activity' && live.activity !== event.label) { live.activity = event.label; this.changed(active.file); } },
    }).catch((error): Outcome => ({ status: 'failed', message: `Something went wrong. ${reason(error)}`, partial: '', mayStillBeRunning: false }));
    // The app is closing. Killing the tool looks like a failure, but the next start will call it interrupted.
    if (this.closed) return;

    // The page, or everything in it, may have been replaced while this ran. The answer goes only where its question still waits.
    const { path } = active.file;
    const saved = await this.edit(path, text => {
      const parsed = engine.parse(text);
      if (!holds(text, active)) return { ok: false, why: 'Its question is no longer waiting there.' };
      return engine.finish(text, live.turn, turn, result(provider, outcome, parsed.ok ? parsed.page : EMPTY), mark);
    });
    if (!saved.ok) await this.rescue(active, saved.message, turn, provider, outcome);
    this.runs.delete(active);
    this.learn(provider, tool, outcome, active.page);
    const now = this.file(path);
    if (now) await this.read(now); else this.changed(active.file);
  }

  /** The page is gone or cannot be written. What arrived is kept in a new page of its own, with the question. */
  private async rescue({ file: page, page: asked }: Active, why: string, turn: NewTurn, provider: Provider, outcome: Outcome) {
    const kept = result(provider, outcome, asked);
    const doubt = outcome.status !== 'answered' && outcome.mayStillBeRunning;
    if (kept.state !== 'answered' && !kept.partial && !doubt) return;
    if (kept.state === 'answered') kept.answer = apart(kept.answer, asked);
    const goal = this.file(page.path) === page
      ? `This answer could not be added to [[${this.app.metadataCache.fileToLinktext(page, '')}]]. ${why}`
      : `The page for this answer was deleted or replaced before it arrived. It was called "${page.basename}".`;
    try {
      const path = await this.freePath(`Answer from ${provider.name} ${turn.at.replace(':', '.')}`);
      const title = path.slice(path.lastIndexOf('/') + 1, -3);
      const made = engine.finish(engine.create({ title, goal, date: day() }), 't1', turn, kept);
      if (!made.ok) throw new Error(made.why);
      await this.app.vault.create(path, made.text);
      new Notice(`${provider.name}'s answer could not go into its page. It is in "${title}".`, 0);
    } catch (error) { new Notice(`${provider.name} replied to a question on "${page.basename}", but the reply could not be saved. ${reason(error)}`, 0); }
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

  settle(path: string, id: ProposalId, choice: { accept: true; text?: string } | { accept: false }, seen: string): Promise<Result> {
    return this.quiet(path, text => unlessChanged(text, id, seen, () => engine.settle(text, id, choice)));
  }
  answerChallenge(path: string, id: ProposalId, answer: 'keep' | 'reopen', seen: string): Promise<Result<{ flagged: ItemId[] }>> {
    return this.edit(path, text => unlessChanged(text, id, seen, () => engine.answerChallenge(text, id, answer)));
  }
  stillHolds(path: string, item: ItemId, seen: string): Promise<Result> {
    return this.quiet(path, text => unlessChanged(text, item, seen, () => engine.stillHolds(text, item)));
  }

  // In and out

  async copyPage(path: string): Promise<Result> {
    const file = this.file(path);
    if (!file) return no('This page no longer exists.');
    const raw = await this.contents(file, true);
    if (raw === undefined) return no(UNREAD);
    const parsed = engine.parse(raw);
    try { await navigator.clipboard.writeText(copyText(parsed.ok ? parsed.page : null, raw)); }
    catch { return no('The clipboard is not available.'); }
    return ok(undefined);
  }

  pasteChat(path: string, { from, chat }: { from: string; chat: string }): Promise<Result<TurnId>> {
    if (!chat.trim()) return Promise.resolve(no('Paste some text first.'));
    return this.edit(path, text => engine.paste(text, { from: from.trim() || 'another chat', at: minute(), chat }));
  }

  openNote(path: string, line?: number) {
    const file = this.file(path);
    if (file) void this.app.workspace.getLeaf('tab').openFile(file, line === undefined ? {} : { eState: { line } });
  }

  // Providers and settings

  async checkProvider(id: string) {
    const provider = this.provider(id);
    if (provider && !this.closed && this.views.get(id)?.state !== 'testing') await this.look(provider);
  }

  private async look(provider: Provider) {
    const newest = this.probe(provider);
    this.show(provider, 'checking', 'Looking for it...');
    forgetShellPath();
    this.modelLists.delete(provider.id);
    const health = await check(provider, this.prefs(provider).file);
    if (!newest() || this.closed) return;
    const { answeredAt } = this.prefs(provider);
    if (health.state === 'signed-in' && answeredAt) this.show(provider, 'answered', `Last answered ${minute(new Date(answeredAt))}.`);
    else this.show(provider, health.state, health.message);
  }

  async testProvider(id: string) {
    const provider = this.provider(id);
    if (!provider || this.closed || this.views.get(id)?.state === 'testing') return;
    this.probe(provider);
    this.show(provider, 'testing', 'Waiting for an answer...');
    const { file, model } = this.prefs(provider);
    this.learn(provider, file, await run({
      provider, prompt: 'Reply with the single word: ready', model: model || undefined, file,
      timeoutSeconds: TEST_SECONDS, leftovers: this.leftovers,
    }));
  }

  /** Checks and tests can overlap. Only the one started last may say how a tool is doing. */
  private probe({ id }: Provider) {
    const mine = (this.probes.get(id) ?? 0) + 1;
    this.probes.set(id, mine);
    return () => this.probes.get(id) === mine;
  }

  /** Every run is evidence of whether a tool works, but only at the path it ran from. */
  private learn(provider: Provider, file: string | undefined, outcome: Outcome, asked = EMPTY) {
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
    else if (outcome.status !== 'stopped') this.show(provider, 'failed', explain(outcome));
    else void this.checkProvider(provider.id);
  }

  models(id: string): Promise<ModelChoice[]> {
    const provider = this.provider(id);
    if (!provider) return Promise.resolve([]);
    let list = this.modelLists.get(id);
    if (!list) this.modelLists.set(id, list = listModels(provider, this.prefs(provider).file).then(found => [...found], () => []));
    return list;
  }

  setProvider(id: string, change: { file?: string; model?: string }) {
    const provider = this.provider(id);
    if (!provider) return;
    const moved = change.file !== undefined && change.file.trim() !== (this.prefs(provider).file ?? '');
    this.savePrefs(provider, { ...change, ...(change.file === undefined ? {} : { file: change.file.trim() }), ...(moved ? { answeredAt: undefined } : {}) });
    if (moved) void this.look(provider);
    else { const view = this.views.get(id)!; this.show(provider, view.state, view.message); }
  }

  async setSettings(change: Partial<Settings>) {
    this.settings = { ...this.settings, ...change };
    this.emit();
    await this.plugin.saveData(this.settings);
  }

  private show(provider: Provider, state: ProviderView['state'], message: string) {
    const { file = '', model = '', answeredAt } = this.prefs(provider);
    const { id, name, signInCommand, installUrl, runsIn } = provider;
    this.views.set(id, { id, name, signInCommand, installUrl, runsIn, state, message, answeredAt, file, model, readOnly: provider.readOnly === 'enforced' });
    this.emit();
  }

  /** Program paths differ per computer, so they stay out of data.json, which may sync. */
  private prefs(provider: Provider) { return this.local<Prefs>(`provider-${provider.id}`) ?? {}; }
  private savePrefs(provider: Provider, change: Prefs) { this.saveLocal(`provider-${provider.id}`, { ...this.prefs(provider), ...change }); }
  private local<T>(key: string) { return this.app.loadLocalStorage(`${this.plugin.manifest.id}-${key}`) as T | null; }
  private saveLocal(key: string, value: unknown) { this.app.saveLocalStorage(`${this.plugin.manifest.id}-${key}`, value); }

  // Reading

  private provider(id: string) { return providers.find(p => p.id === id); }
  private file(path: string) { const found = this.app.vault.getAbstractFileByPath(path); return found instanceof TFile ? found : undefined; }
  private isPage(file: TFile) { return this.app.metadataCache.getFileCache(file)?.frontmatter?.crosscheck !== undefined; }

  /** Undefined when the file is gone or moved at this very moment. Both raise an event, and that reads again. */
  private async contents(file: TFile, fresh = false) {
    try { return await (fresh ? this.app.vault.read(file) : this.app.vault.cachedRead(file)); } catch { return undefined; }
  }

  /** Reads a note that changed, updates the list and tells open views. */
  private async read(file: TFile, text?: string) {
    if (file.extension !== 'md') return;
    const watched = [...this.watchers].some(w => w.path === file.path);
    if (text === undefined && !this.file(file.path)) return;
    text ??= await this.contents(file);
    if (text === undefined || this.file(file.path) !== file) return;
    const active = this.runOn(file);
    // `text` can be older than the question, so only the note as it is now counts.
    if (active && active.live.turn !== 't0' && !holds(text, active)) {
      text = await this.contents(file, true);
      if (text === undefined) return;
      active.lost = !holds(text, active);
    }
    const parsed = engine.parse(text);
    if (parsed.ok) this.reattach(file, parsed.page);
    if (!parsed.ok && parsed.reason === 'not-ours') this.pages.delete(file);
    else {
      this.pages.set(file, this.summary(file, parsed.ok ? parsed.page : null));
      if (parsed.ok) { await this.markInterrupted(file, parsed.page); this.wakeFor(file, parsed.page); }
    }
    if (watched) this.tellWatchers(file.path);
    this.emit();
  }

  /** A sync tool or an undo can put a page back. If it still holds the waiting turn, its run goes on there. */
  private reattach(file: TFile, page: Page) {
    if (this.runOn(file)) return;
    const active = this.orphans().find(run => carries(page, run));
    if (active) Object.assign(active, { file, lost: false });
  }

  /**
   * A waiting turn nobody is running. If this device started it, the app must
   * have closed. Otherwise another computer may still be on it until time is up.
   */
  private async markInterrupted(file: TFile, page: Page) {
    if (this.runOn(file) || this.closed) return;
    for (const turn of page.turns) {
      const written = () => this.automatic.get(file) ?? 0;
      if (written() >= MAX_AUTOMATIC) return;
      // A damaged turn is left exactly as it is.
      if (turn.state !== 'waiting' || !turn.run || turn.damaged) continue;
      if (turn.run.device !== this.device && Date.now() < Date.parse(turn.run.until)) continue;
      const cloud = providers.find(p => p.name === turn.by)?.runsIn === 'cloud';
      await this.edit(file.path, text => {
        const now = engine.parse(text);
        // It may have been answered or started again since it was read.
        if (this.runOn(file) || written() >= MAX_AUTOMATIC || !now.ok || !now.page.turns.some(t => t.id === turn.id && t.state === 'waiting')) return { ok: false, why: '' };
        const marked = engine.finish(text, turn.id, { by: turn.by, model: turn.model, at: turn.at, question: turn.question }, {
          state: 'interrupted', partial: '',
          message: `This run ended before its answer reached this page, for example because Obsidian closed. Nothing was sent again.${cloud ? ` ${turn.by} may have finished it online, so look there before asking again.` : ''}`,
        }, turn.run);
        // Writing here causes another read. If the turn were still waiting then, this would never end.
        const after = marked.ok && engine.parse(marked.text);
        const waiting = (p: Page) => p.turns.filter(t => t.state === 'waiting').length;
        const ended = after && after.ok && after.page.turns.length === now.page.turns.length && waiting(after.page) < waiting(now.page);
        if (!ended) return { ok: false, why: '' };
        this.automatic.set(file, written() + 1);
        return marked;
      });
    }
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
    const base = { path: file.path, title: page?.title || file.basename, sample: page?.sample ?? false, changed: file.stat.mtime };
    const active = this.runOn(file);
    if (active) return { ...base, group: 'running', reason: `${this.provider(active.live.provider)?.name} is working` };
    if (!page) return { ...base, group: 'needs-you', reason: 'This page cannot be read' };
    const last = page.turns.at(-1);
    const challenged = page.decisions.filter(d => d.state === 'challenged').length;
    const flagged = [...page.decisions, ...page.questions, ...page.next].filter(item => item.checkAgain.length).length;
    // Only the newest answer counts, so proposals the user ignored do not nag for ever.
    const proposals = last?.proposals.filter(p => p.state === 'pending' && p.kind !== 'challenge').length ?? 0;
    const why = [
      challenged && plural(challenged, 'challenge'), flagged && `${flagged} to check again`, proposals && plural(proposals, 'proposal'),
      last?.damaged ? 'Damaged turn' : last?.state === 'interrupted' ? 'Interrupted' : last?.state === 'failed' && 'No answer',
    ].filter(Boolean);
    if (why.length) return { ...base, group: 'needs-you', reason: why.join(', ') };
    if (last?.state === 'waiting') return { ...base, group: 'running', reason: 'May be running on another computer' };
    return { ...base, group: 'quiet', reason: '' };
  }

  private tellWatchers(path: string) { for (const watcher of this.watchers) if (watcher.path === path) void this.tell(watcher); }

  private async tell(watcher: Watcher) {
    const { path } = watcher, file = this.file(path);
    let view: PageView = { path, status: 'missing', why: 'This page was deleted or moved.', page: null, run: null };
    if (file) {
      const text = await this.contents(file);
      if (text === undefined) return;
      const parsed = engine.parse(text);
      const live = this.runOn(file)?.live;
      view = { path: file.path, status: parsed.ok ? 'ready' : 'unreadable', why: parsed.ok ? '' : parsed.why, page: parsed.ok ? parsed.page : null, run: live ? { ...live } : null };
    }
    if (this.watchers.has(watcher) && watcher.path === view.path) watcher.changed(view);
  }

  /** For changes in a run, which are not in the note. */
  private changed(file: TFile) { this.tellWatchers(file.path); void this.read(file); }

  // Writing

  /** The only way a page is changed: one small edit of the text as it is at that moment. */
  private async edit<T>(path: string, act: (text: string) => Edit<T>): Promise<Result<T>> {
    const file = this.file(path);
    if (!file) return no('This page no longer exists.');
    let done: Edit<T> | undefined;
    try {
      await this.app.vault.process(file, text => {
        // Another note may have taken its place while this waited its turn.
        done = this.file(file.path) === file ? act(text) : { ok: false, why: 'This page was deleted or replaced.' };
        return done.ok ? done.text : text;
      });
    } catch (error) { return no(`The page could not be saved. ${reason(error)}`); }
    return done?.ok ? ok(done.value) : no(done?.why ?? 'The page could not be read.');
  }

  private async quiet(path: string, act: (text: string) => Edit<unknown>): Promise<Result> {
    const done = await this.edit(path, act);
    return done.ok ? ok(undefined) : done;
  }

  /** A name no other note has. A second note of the same name could take over the user's [[links]] to the first. */
  private async freePath(title: string) {
    const folder = normalizePath(this.settings.folder.trim() || '/');
    if (folder !== '/' && !(this.app.vault.getAbstractFileByPath(folder) instanceof TFolder)) await this.app.vault.createFolder(folder);
    const name = title.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 100).trim() || 'Untitled page';
    for (let i = 1; ; i++) {
      const free = `${name}${i > 1 ? ` ${i}` : ''}`, path = normalizePath(`${folder}/${free}.md`);
      if (!this.app.metadataCache.getFirstLinkpathDest(free, '') && !await this.app.vault.adapter.exists(path)) return path;
    }
  }

  // Task notes

  private addressee(file: TFile) {
    const to = String(this.app.metadataCache.getFileCache(file)?.frontmatter?.to ?? '').trim().toLowerCase();
    return providers.find(p => p.id === to || p.name.toLowerCase() === to);
  }

  /** Pending notes no page has been started from yet. The page's link to the note is the record. */
  private tasks(): TaskNote[] {
    if (!this.settings.taskFolder.trim()) return [];
    const folder = normalizePath(this.settings.taskFolder.trim());
    const { metadataCache, vault } = this.app;
    const started = new Set([...this.pages.keys()].flatMap(page => Object.keys(metadataCache.resolvedLinks[page.path] ?? {})));
    return vault.getMarkdownFiles()
      .filter(file => file.path.startsWith(`${folder}/`) && !started.has(file.path) && this.addressee(file)
        && String(metadataCache.getFileCache(file)?.frontmatter?.status ?? '').trim().toLowerCase() === 'pending')
      .map(file => ({ path: file.path, title: file.basename, provider: this.addressee(file)!.id }));
  }

  private refreshSnapshot() {
    this.snapshot = {
      ready: this.ready, providers: providers.map(p => this.views.get(p.id)!), tasks: this.tasks(), settings: this.settings,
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

/** Whether this page holds the very turn that run is for. */
const carries = (page: Page, { live, mark }: Active) =>
  page.turns.some(t => t.state === 'waiting' && t.id === live.turn && t.run?.device === mark.device && t.run.until === mark.until);

/** The same for text that may not be readable as a page. The time in the mark is unique to the run. */
const holds = (text: string, active: Active) => {
  const parsed = engine.parse(text);
  return parsed.ok ? carries(parsed.page, active) : text.includes(active.mark.until);
};

/** The note can change between what the user saw and the click. The same ID may then stand for something else. */
function unlessChanged<T>(text: string, id: ItemId | ProposalId, seen: string, act: () => Edit<T>): Edit<T> {
  const parsed = engine.parse(text);
  if (!parsed.ok) return act();
  const { decisions, questions, next, turns } = parsed.page;
  const found = [...decisions, ...questions, ...next, ...turns.flatMap(t => t.proposals)].find(it => it.id === id);
  return found && found.text !== seen ? { ok: false, why: 'This changed in the note just now. Look at it again.' } : act();
}

/** For a note that does not have the items an answer speaks of: what it says about them, in words. */
function apart(answer: CheckedReply, page: Page): CheckedReply {
  const items = [...page.decisions, ...page.questions, ...page.next];
  const called = (id: ItemId) => `${id} "${plain(items.find(item => item.id === id)?.text ?? '')}"`;
  const comments = [...answer.comments];
  for (const { kind, target, text, source, restsOn } of answer.proposals) {
    if (target) comments.push(`${kind === 'challenge' ? 'Challenge to' : 'Answer to'} ${called(target)}: ${text}${source ? ` (source given by the model, not checked: ${source})` : ''}`);
    if (restsOn.length) comments.push(`"${text}" rests on ${restsOn.map(called).join(', ')}`);
  }
  return { ...answer, comments, proposals: answer.proposals.filter(p => !p.target).map(p => ({ ...p, restsOn: [] })) };
}

const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

function explain(outcome: Exclude<Outcome, { status: 'answered' }>) {
  return outcome.mayStillBeRunning
    ? `${outcome.message.replace(/[^.!?]$/, '$&.')} It may still be working in the cloud${outcome.session?.url ? `: ${outcome.session.url}` : ''}. Check there before asking again.`
    : outcome.message;
}

function result(provider: Provider, outcome: Outcome, page: Page): TurnResult {
  if (outcome.status === 'answered') {
    const answer = engine.readReply(outcome.text, page);
    if (answer.reply.trim() || answer.proposals.length || answer.comments.length) return { state: 'answered', answer };
    return { state: 'failed', message: `${provider.name} finished without an answer.`, partial: '' };
  }
  // Half of a JSON reply is not worth showing.
  const partial = outcome.partial && !(provider.structure === 'schema' && outcome.partial.trimStart().startsWith('{'))
    ? engine.readReply(outcome.partial, page).reply : '';
  // "You stopped it" is only said when it is known to have stopped.
  return { state: outcome.status === 'stopped' && !outcome.mayStillBeRunning ? 'stopped' : 'failed', message: explain(outcome), partial };
}
