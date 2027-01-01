import { FileSystemAdapter, TFile, TFolder, type Plugin } from 'obsidian';
import path from 'node:path';
import { templateFolders } from '../agent-files/obsidian';
import { formOf } from '../context/named';
import { WITHOUT_NOTES, WITHOUT_NOTES_LOCKED } from '../context/sentences';
import type { Kept, Refusal, Who } from '../context/contract';
import { privateFolder } from './agent-log';
import { fixedPaths } from './fixed-paths';
import { DEFAULT_RECIPIENTS, defaultOffer, liveDefault } from './note-defaults';
import { NoteRules, hasQuestions, recoveryMarker } from './note-rules';
import type { Choices } from './note-shelf';
import type { Notes, Question } from './notes-contract';
import { FOR_NOW, NOT_STARTED, about, changedWords, neverWhy, pendingIdentity } from './notes-words';
import { noteQuestions, notesFailed, refreshNotes, sharedNotes } from './shared-notes';
import type { Result, Store } from './store';
import { PerplexityRoute } from './notes-live';
import { RESTART } from '../context/sentences';

const attempt = <T>(run: () => T): Result<T> => { try { return { ok: true, value: run() }; } catch (error) { return { ok: false, message: (error as Error).message }; } };
const NOT_READY = 'Still reading your notes.';
const NAME = 'your-name', UNSAVED = 'notes-unsaved', EXISTED = 'notes-choices-existed';
type Shared = NonNullable<ReturnType<typeof sharedNotes>>;

/** What the user allowed on this computer, and the way to the shared connector for the screen. */
export class VaultNotes implements Notes {
  private rules: NoteRules;
  private route: PerplexityRoute;
  /** Counts what is not kept in the rules and tells nobody when it changes, such as the template folder of another plugin. */
  private others = '';
  private count = 0;
  private listeners = new Set<() => void>();

  constructor(private plugin: Plugin, private store: Pick<Store, 'get' | 'subscribe' | 'recipient'>) {
    const { adapter } = plugin.app.vault, base = adapter instanceof FileSystemAdapter ? adapter.getBasePath() : '';
    const problem = !base ? 'Notes can only be used from a vault on this computer.' : process.platform === 'win32' ? 'Notes cannot be used on Windows yet.' : '';
    const revision = this.key('perplexity-chat-route-v1');
    this.route = new PerplexityRoute(store, () => plugin.app.loadLocalStorage(revision), value => plugin.app.saveLocalStorage(revision, value));
    this.rules = new NoteRules({
      checkingChat: () => this.route.checking(),
      folder: make => { if (problem) throw new Error(problem); return privateFolder(base, make); },
      existed: {
        get: () => !!plugin.app.loadLocalStorage(this.key(EXISTED)),
        set: on => plugin.app.saveLocalStorage(this.key(EXISTED), on),
      },
      questionsExist: () => hasQuestions(path.join(base, plugin.manifest.dir ?? `${plugin.app.vault.configDir}/plugins/${plugin.manifest.id}`)),
      target: ai => {
        if (ai === 'perplexity') return this.route.target();
        const view = this.view(ai);
        return view && (view.own ? JSON.stringify(view.own) : ai);
      },
      chatConsent: {
        read: () => plugin.app.loadLocalStorage(this.key('perplexity-chat-notes-v1')),
        write: value => plugin.app.saveLocalStorage(this.key('perplexity-chat-notes-v1'), value),
      },
      pendingIdentity: ai => pendingIdentity(this.store.get().providers, ai),
      defaultRecipient: (ai, reviewing) => liveDefault(this.store, ai, reviewing),
      changed: () => refreshNotes(plugin.app),
      // If this cannot be told, the choices may be old ones.
      unsaved: recoveryMarker(() => plugin.app.loadLocalStorage(this.key(UNSAVED)), value => plugin.app.saveLocalStorage(this.key(UNSAVED), value)),
      moves: { read: () => plugin.app.loadLocalStorage(this.key('notes-moves')), write: value => plugin.app.saveLocalStorage(this.key('notes-moves'), value) },
      checkQuestions: () => {
        const { shared } = this;
        if (!shared) throw new Error(NOT_READY);
        if (!shared.ensureQuestionsCurrent()) {
          this.emit();
          throw new Error(RESTART);
        }
      },
    });
  }

  /** For whoever starts the connector. Every answer is read when it is asked for, and an error means that nothing may be used. */
  readonly choices: Choices = {
    bounds: () => {
      const { excluded, ...rest } = this.rules.bounds(), { scope } = this.rules.choice;
      // Off, and there is nothing whose fate has to be watched.
      if (!scope && !excluded.length) return undefined;
      return { ...rest, excluded: [...new Set([...excluded, ...templateFolders(this.plugin.app)])], fixed: this.fixed() };
    },
    about: ai => {
      const view = this.view(ai);
      if (ai === 'perplexity' && view && !view.own) return { chatNotesConsent: this.rules.allowed(ai) };
      if (view && this.rules.setupGrant(ai)) return { ...about(view), setupGrant: true };
      return view && about(view);
    },
    allowed: ai => this.rules.allowed(ai),
    always: () => this.rules.always(),
    // Asked with every question, also while notes are off, so it never fails. That the template folders cannot be told is a state like any other.
    version: () => {
      const { folder, answers } = this.store.get().settings, templates = attempt(() => templateFolders(this.plugin.app)), now = JSON.stringify([folder, answers, templates.ok ? templates.value : 'unknown']);
      if (now !== this.others) { this.others = now; this.count++; }
      return this.count + this.rules.version();
    },
  };

  /** Once the settings are loaded. */
  start() {
    const { plugin, rules } = this, { vault, workspace } = plugin.app;
    rules.load();
    let checking = this.route.checking(), verified = this.route.observed();
    attempt(() => rules.reconcileProviders());
    plugin.register(rules.subscribe(() => this.emit()));
    // The store also speaks up for every step of a run, and each of ours starts a new search.
    // A readiness check can reorder the menu without changing any recipient.
    // Do not clear reviewed notes when the same AIs merely trade places.
    const identity = () => {
      const { providers, settings: { folder, answers } } = this.store.get();
      const targets = [...providers].sort((a, b) => a.id.localeCompare(b.id))
        .map(({ id, name, own, model, file, resolvedFile }) => [id, name, own, model, file, resolvedFile]);
      return JSON.stringify([targets, folder, answers]);
    };
    let last = identity();
    plugin.register(this.store.subscribe(() => {
      const resolved = this.route.observed();
      if ((checking && !this.route.checking()) || verified !== resolved) {
        checking = false;
        verified = resolved;
        attempt(() => rules.reconcileProviders());
        rules.touch();
      }
      const now = identity();
      if (now !== last) { last = now; rules.checkPending(); this.emit(); }
    }));
    workspace.onLayoutReady(() => {
      plugin.registerEvent(vault.on('rename', (file, before) => { attempt(() => rules.renamed(before, file.path)); this.emit(); }));
      plugin.registerEvent(vault.on('delete', () => this.emit()));
      plugin.registerEvent(vault.on('create', file => { if (file instanceof TFolder) this.emit(); }));
      this.emit();
    });
  }
  /** The address, the program or the model of an AI changed, or a folder of Crosscheck. Counted at once, so that a change that is taken back counts too. */
  touch() { this.rules.touch(); }
  beforeProvider(ai: string, revoke: boolean) {
    if (ai === 'perplexity' && revoke && !this.route.invalidate()) return false;
    return this.rules.beforeProvider(ai, revoke);
  }
  version() { return this.choices.version(); }

  private emit() { for (const changed of [...this.listeners]) changed(); }
  private get shared(): Shared | undefined { return sharedNotes(this.plugin.app); }
  private view(ai: string) { return this.store.get().providers.find(p => p.id === ai); }
  private fixed() {
    const { folder, answers } = this.store.get().settings;
    return fixedPaths({ config: this.plugin.app.vault.configDir, chats: folder, answers, more: [] });
  }

  get() {
    const { choice, cut } = this.rules, { app } = this.plugin, failed = notesFailed(app), ready = !!this.shared || failed, on = !!choice.scope && choice.scope !== 'off';
    let { problem } = this.rules, guarded: string[] = [];
    if (this.shared?.needsRestart()) problem = this.rules.pendingSave
      ? RESTART + ' Your change was not saved. After restarting, check your exclusions and permissions before you press Save again.' : RESTART;
    // While notes are off, it is no trouble of his that they could not be used.
    if (!problem && failed && on) problem = NOT_STARTED;
    // Before the other plugins are loaded, nobody can tell which folders hold templates.
    if (!problem && ready) try { this.fixed(); guarded = templateFolders(app); } catch (error) { if (on) problem = `${FOR_NOW} ${(error as Error).message}`; }
    this.rules.checkPending(false);
    const pendingAis = this.rules.pendingSave ? this.store.get().providers
      .filter(({ id }) => this.rules.pendingChoice(id)).map(({ id }) => id) : undefined;
    return { choice, always: this.rules.always(), ready, problem, cut, guarded, cleared: this.rules.cleared, pendingAis, recoveryWarning: this.rules.recoveryWarning };
  }
  /** Fails if the finder cannot tell. */
  questions(): Question[] { return noteQuestions(this.plugin.app) ?? []; }
  subscribe(changed: () => void) { this.listeners.add(changed); return () => { this.listeners.delete(changed); }; }
  wholeVaultOffer() {
    try {
      const { providers, ready } = this.store.get();
      if (!ready || !this.shared || this.shared.needsRestart() || !this.rules.unconfigured() || this.questions().length) return;
      if (!DEFAULT_RECIPIENTS.every(ai => liveDefault(this.store, ai, true))) return;
      this.fixed();
      templateFolders(this.plugin.app);
      return defaultOffer(providers, this.version());
    } catch { return; }
  }
  enableWholeVault(shown: string) {
    return attempt(() => {
      if (!shown || this.wholeVaultOffer() !== shown) throw new Error('Check your note settings again before allowing access.');
      this.rules.enableWholeVault();
    });
  }
  choose(change: Parameters<Notes['choose']>[0]) { return attempt(() => this.rules.choose(change)); }
  startAgain() { return attempt(() => this.rules.startAgain()); }
  retryLoad() { return attempt(() => this.rules.retryLoad()); }
  saveAgain(shown?: readonly string[]) { return attempt(() => this.rules.saveAgain(shown)); }
  acknowledgeNone() { return attempt(() => this.rules.acknowledgeNone()); }
  keepExclusions() { return attempt(() => this.rules.keepExclusions()); }

  confirm({ entry, print }: Question) { return this.ends(shared => shared.confirm(entry, print)); }

  async correct(shown: Question): Promise<Result<boolean>> {
    if (this.shared?.needsRestart()) return { ok: false, message: RESTART };
    // A refused answer takes nothing away either: the question stays, and no notes are used while it does.
    const current = attempt(() => this.rules.checkAnswer());
    if (!current.ok) return current;
    const { entry, now, unknown } = shown, { excluded } = this.rules.choice, places = now.filter(it => it !== entry);
    // Something may have gone where Crosscheck cannot tell, or the entry comes from another plugin's setting. Then the old one stays.
    const keeps = unknown || !excluded.includes(entry), next = keeps ? [...excluded, ...places] : excluded.flatMap(it => it === entry ? now : [it]);
    const saved = this.choose({ excluded: [...new Set(next)] });
    if (!saved.ok || unknown) return saved.ok ? { ok: true, value: false } : saved;
    return this.answered(shown, (shared, print) => shared.corrected(entry, print));
  }

  async giveUp(shown: Question): Promise<Result<boolean>> {
    if (this.shared?.needsRestart()) return { ok: false, message: RESTART };
    const { entry } = shown, { excluded } = this.rules.choice;
    const templates = attempt(() => templateFolders(this.plugin.app));
    if (!excluded.includes(entry) && (!templates.ok || templates.value.includes(entry))) return { ok: false, message: `"${entry}" is the template folder of another plugin. Change it there first.` };
    // Another spelling of it would still protect the same folder, although he gave it up.
    const saved = this.choose({ excluded: excluded.filter(it => formOf(it) !== formOf(entry)) });
    return saved.ok ? this.answered(shown, (shared, print) => shared.drop(entry, print)) : saved;
  }

  /** The list just changed, so the question has a new print. Only one that says the same as the one he saw is answered with it. */
  private answered({ entry, why, now, unknown }: Question, end: (shared: Shared, print: string) => Promise<boolean>): Promise<Result<boolean>> {
    const after = this.questions().find(it => it.entry === entry);
    return this.ends(shared => !after ? Promise.resolve(true) : after.why === why && after.unknown === unknown && after.now.join('\0') === now.join('\0') ? end(shared, after.print) : Promise.resolve(false));
  }

  private async ends(end: (shared: Shared) => Promise<boolean>): Promise<Result<boolean>> {
    const { shared } = this;
    if (shared?.needsRestart()) return { ok: false, message: RESTART };
    try { return { ok: true, value: !!shared && await end(shared) }; }
    // Its error is a fixed sentence without a path.
    catch { return { ok: false, message: shared?.needsRestart() ? RESTART : 'Your answer could not be saved, so the question stays open and no notes are used.' }; }
    finally { this.emit(); }
  }

  never(ai: string, model?: string) { const view = this.view(ai); return view ? neverWhy(view, view.model) || neverWhy(view, model) : ''; }
  permission(ai: string) { return this.never(ai) ? 'never' as const : this.rules.allowed(ai) ? 'on' as const : 'off' as const; }
  reviewPerplexityNotes() {
    const confirm = this.route.review();
    if (!confirm) return;
    return () => attempt(() => {
      if (!confirm()) throw new Error('Perplexity settings changed or could not be verified. Review the warning again.');
      this.rules.confirmPerplexityNotes();
    });
  }
  allow(ai: string, on: boolean): Result<void> { const message = on ? this.never(ai) : ''; return message ? { ok: false, message } : attempt(() => this.rules.allow(ai, on)); }
  mark(path: string, print: string) { return attempt(() => this.rules.mark(path, print)); }
  unmark(path: string) { return attempt(() => this.rules.unmark(path)); }
  removed(chat: string) { return this.rules.removed(chat); }
  setRemoved(chat: string, paths: string[]) { return attempt(() => this.rules.setRemoved(chat, paths)); }
  // Local storage does not sync, and the name is not in any file of the vault.
  private key(name: string) { return `${this.plugin.manifest.id}-${name}`; }
  name() { const name: unknown = this.plugin.app.loadLocalStorage(this.key(NAME)); return typeof name === 'string' ? name : ''; }
  setName(name: string) { this.plugin.app.saveLocalStorage(this.key(NAME), name.trim() || null); }

  mayRead(path: string, who: Who) { return this.shared?.mayRead(path, who) ?? { use: 'no' as const, why: 'unreadable' as const }; }
  async find(who: Who, ask: Parameters<Notes['find']>[1]) {
    const { shared } = this, name = this.name();
    if (!shared) return { state: 'ready' as const, missing: [], unreadable: [], building: true, broad: false, notes: [], refused: [] };
    return shared.find(who, name ? { ...ask, me: [name] } : ask);
  }
  async open(who: Who, path: string) { return this.shared?.open(who, path); }
  async openForUser(path: string) { return this.shared?.openForUser(path); }
  standing(path: string) { return this.shared?.standing(path) ?? 'unreadable'; }
  checking() { return this.shared?.checking() ?? false; }
  async pack(who: Who, kept: Kept[], room?: number) {
    const { shared } = this;
    // A question without notes does not wait for Obsidian to load the vault.
    if (!shared && !kept.length) return { ok: true as const, lead: this.never(who.ai, who.model) ? WITHOUT_NOTES_LOCKED : WITHOUT_NOTES, block: '', notes: [], still: () => undefined };
    return await shared?.pack(who, kept, room) ?? { ok: false as const, changed: kept.map(({ path }) => ({ path, why: 'unreadable' as const })) };
  }

  tree() {
    const folders: string[] = [], notes: string[] = [];
    for (const file of this.plugin.app.vault.getAllLoadedFiles()) {
      if (file instanceof TFolder) { if (!file.isRoot()) folders.push(file.path); }
      else if (file instanceof TFile && file.extension.toLowerCase() === 'md') notes.push(file.path);
    }
    return { folders, notes };
  }

  refused(ai: string, model: string, kept: Kept[]) {
    if (kept.length && !this.shared) return NOT_READY;
    const changed = kept.flatMap(({ path }) => { const may = this.mayRead(path, { kind: 'chat', ai, model }); return may.use === 'no' ? [{ path, why: may.why }] : []; });
    return changed.length ? this.words(changed, ai) : '';
  }
  words(changed: { path: string; why: Refusal | 'changed' }[], ai: string) { return changedWords(changed, this.view(ai)?.name ?? 'This AI'); }
}
