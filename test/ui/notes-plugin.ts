import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { FileSystemAdapter, Plugin, TFile, TFolder } from 'obsidian';
import { NoteRules, sameForm, recoveryMarker } from '../../src/app/note-rules';
import type { Choice, Notes, Question as Asked } from '../../src/app/notes-contract';
import { neverWhy, pendingIdentity } from '../../src/app/notes-words';
import type { Result } from '../../src/app/store';
import { registerUi } from '../../src/ui';
import { FakeStore } from './fake-store';

type Question = Asked & { unknown?: true };
const attempt = <T>(run: () => T): Result<T> => { try { return { ok: true, value: run() }; } catch (error) { return { ok: false, message: (error as Error).message }; } };

/** The real choices, kept in a real file, with made-up questions in place of the finder's. */
class FakeNotes {
  private listeners = new Set<() => void>();
  calls: unknown[][] = [];
  asked: Question[] = [];
  ready = true;
  guarded: string[] = [];
  folder: string;
  /** What one of the three answers says next, instead of ending the question. */
  next?: boolean | Error;
  /** Every state that could be used by an AI, in the order in which it counted. */
  seen: string[] = [];
  rules: NoteRules;
  constructor(private plugin: Plugin, private store: FakeStore) {
    // LiveStore has restored configured providers before VaultNotes starts.
    // FakeStore.saveOwn fills the list synchronously; only its notification is queued.
    if (process.env.CROSSCHECK_TEST_DEMO === '1') {
      void store.saveOwn({ kind: 'online', name: 'Demo', url: 'https://example.invalid/v1', key: { env: 'UNUSED' } }, 'one', 'own-demo');
    }
    this.folder = path.join((plugin.app.vault.adapter as FileSystemAdapter).getBasePath(), '../private');
    mkdirSync(this.folder, { recursive: true });
    this.rules = new NoteRules({
      folder: () => this.folder,
      existed: { get: () => plugin.app.loadLocalStorage('test-existed') === true, set: on => plugin.app.saveLocalStorage('test-existed', on) },
      target: id => { const view = this.view(id); return view && (view.own ? JSON.stringify(view.own) : id); },
      pendingIdentity: id => pendingIdentity(this.store.get().providers, id),
      changed: () => { if (this.rules) this.seen.push(JSON.stringify(attempt(() => this.rules.bounds()))); },
      unsaved: recoveryMarker(() => plugin.app.loadLocalStorage('test-unsaved'), value => plugin.app.saveLocalStorage('test-unsaved', value)),
    });
    this.rules.load();
    plugin.register(store.subscribe(() => this.rules.checkPending()));
    this.rules.subscribe(() => this.emit());
  }
  emit() { for (const changed of [...this.listeners]) changed(); }
  ask(asked: Question[]) { this.asked = asked; this.emit(); }
  private view(id: string) { return this.store.get().providers.find(p => p.id === id); }

  get() {
    const { choice, cut, problem, cleared } = this.rules;
    this.rules.checkPending(false);
    const pendingAis = this.rules.pendingSave ? this.store.get().providers
      .filter(({ id }) => this.rules.pendingChoice(id)).map(({ id }) => id) : undefined;
    return { choice, cut, problem, cleared, always: this.rules.always(), ready: this.ready, guarded: this.guarded, pendingAis, recoveryWarning: this.rules.recoveryWarning };
  }
  questions() { return structuredClone(this.asked); }
  subscribe(changed: () => void) { this.listeners.add(changed); return () => { this.listeners.delete(changed); }; }
  choose(change: Partial<Choice>) { this.calls.push(['choose', change]); return attempt(() => this.rules.choose(change)); }

  startAgain() { this.calls.push(['startAgain']); return attempt(() => this.rules.startAgain()); }
  retryLoad() { return attempt(() => this.rules.load()); }
  saveAgain(shown?: readonly string[]) { return attempt(() => this.rules.saveAgain(shown)); }
  acknowledgeNone() { return attempt(() => this.rules.acknowledgeNone()); }
  keepExclusions() { return attempt(() => this.rules.keepExclusions()); }

  private async answer(how: string, question: Question, run: () => void): Promise<Result<boolean>> {
    this.calls.push([how, question]);
    const { next } = this;
    this.next = undefined;
    if (next instanceof Error) return { ok: false, message: next.message };
    if (next === false || !this.asked.some(it => it.entry === question.entry && it.print === question.print)) return { ok: true, value: false };
    run();
    if (how === 'correct' && question.unknown) return { ok: true, value: false };
    this.ask(this.asked.filter(it => it.entry !== question.entry));
    return { ok: true, value: true };
  }
  confirm(question: Question) { return this.answer('confirm', question, () => {}); }
  correct(question: Question) {
    const { entry, now, unknown } = question, { excluded } = this.rules.choice;
    return this.answer('correct', question, () => this.rules.choose({ excluded: [...new Set([...excluded.filter(it => unknown || it !== entry), ...now])] }));
  }
  giveUp(question: Question) { return this.answer('giveUp', question, () => this.rules.choose({ excluded: this.rules.choice.excluded.filter(it => !sameForm(it, question.entry)) })); }

  never(id: string, model?: string) { const view = this.view(id); return view ? neverWhy(view, view.model) || neverWhy(view, model) : ''; }
  permission(id: string) { return this.never(id) ? 'never' as const : this.rules.allowed(id) ? 'on' as const : 'off' as const; }
  allow(id: string, on: boolean) { this.calls.push(['allow', id, on]); return attempt(() => this.rules.allow(id, on)); }
  mark(path: string, print: string) { return attempt(() => this.rules.mark(path, print)); }
  unmark(path: string) { return attempt(() => this.rules.unmark(path)); }
  called = '';
  name() { return this.called; }
  setName(name: string) { this.called = name; }
  standing() { return 'yes' as const; }
  async openForUser(path: string) { return { path, name: path, text: 'Made-up text.', print: 'print', hidden: 0, personal: [] }; }
  tree() {
    const all = this.plugin.app.vault.getAllLoadedFiles();
    return { folders: all.filter(it => it instanceof TFolder && !it.isRoot()).map(it => it.path), notes: all.filter(it => it instanceof TFile).map(it => it.path) };
  }
}

/** The real settings on made-up data and real choices about notes. */
export default class NotesTestPlugin extends Plugin {
  fake = new FakeStore(this.app);
  notes = new FakeNotes(this, this.fake);
  async onload() { registerUi(this, this.fake, undefined, undefined, this.notes as unknown as Notes); }
}
