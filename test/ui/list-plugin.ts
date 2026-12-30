import { Plugin } from 'obsidian';
import type { Notes } from '../../src/app/notes-contract';
import { noteName } from '../../src/app/notes-words';
import { versionOf } from '../../src/app/sent-notes';
import type { Ask, Recipient } from '../../src/app/store';
import type { ListGroup } from '../../src/context/contract';
import { registerUi } from '../../src/ui';
import { ContextList } from '../../src/ui/context-list';
import { FakeStore } from './fake-store';
import { fakeEngine } from './fake-voice';

type Found = Awaited<ReturnType<Notes['find']>>;

/** Made-up answers of the search, so that every state of the list can be drawn. It decides nothing about what may be used. */
export class FakeNotes {
  scope = 'whole'; allowed = true; problem = ''; ready = true; never_ = ''; failing = false;
  found: Partial<Found> = {};
  /** For the first of these words that the question holds. */
  answers: Record<string, Partial<Found>> = {};
  /** These AIs may not get any, whatever `allowed` says. */
  off: string[] = [];
  excluded: string[] = [];
  /** How long a search takes. */
  slow = 0;
  taken: string[] = [];
  asked: string[] = [];
  private listeners = new Set<() => void>();
  private changes = 0;
  /** As after a change of the choices or of a note. */
  set(change: Partial<FakeNotes>) { Object.assign(this, { scope: 'whole', allowed: true, problem: '', ready: true, never_: '', failing: false, found: {}, answers: {}, off: [], excluded: [], slow: 0, taken: [], asked: [] }, change); this.changes++; for (const changed of [...this.listeners]) changed(); }

  get() { return { choice: { scope: this.scope, folders: [], excluded: [], chats: false, leftOut: false }, always: [], ready: this.ready, problem: this.problem, cut: false, guarded: [] }; }
  subscribe(changed: () => void) { this.listeners.add(changed); return () => { this.listeners.delete(changed); }; }
  version() { return this.changes; }
  permission(ai: string) { return this.allowed && !this.off.includes(ai) ? 'on' : 'off'; }
  never() { return this.never_; }
  questions() { return []; }
  mayRead() { return { use: 'yes' }; }
  async open(_: unknown, path: string) { const all = [this.found, ...Object.values(this.answers)].flatMap(it => it.notes ?? []), note = all.find(it => it.path === path)!; return { name: note.name, text: note.text, print: note.print, hidden: 0, unseen: false, personal: [] }; }
  /** As the real store: each note is looked at again before it goes. */
  stops({ notes = [], provider }: Ask) { return notes.some(it => this.excluded.includes(it.path) || this.taken.includes(it.path)) ? 'A note can no longer be used.' : notes.length && this.permission(provider) === 'off' ? 'This AI may not get notes.' : ''; }
  tree() { return { folders: [], notes: [] }; }
  removed() { return this.taken; }
  setRemoved(_: string, paths: string[]) { this.taken = paths; return { ok: true, value: undefined }; }
  async find(_: unknown, ask: { question: string }) {
    this.asked.push(ask.question);
    if (this.failing) throw new Error('made up');
    if (this.slow) await new Promise(done => window.setTimeout(done, this.slow));
    const { notes = [], ...rest } = Object.entries(this.answers).find(([word]) => ask.question.includes(word))?.[1] ?? this.found;
    return { state: 'ready', missing: [], unreadable: [], building: false, broad: false, refused: [], ...rest, notes: notes.filter(it => !this.taken.includes(it.path)) };
  }
}

/** The text holds the notes of the question, as in the real store. */
class Store extends FakeStore {
  made = new FakeNotes();
  readonly notes = this.made as unknown as Notes;
  private place(ask: Ask) { this.placed = (ask.notes ?? []).map(({ path, text }) => ({ name: noteName(path), text, version: versionOf(path, text) })); }
  previews = 0;
  /** Every AI gets the same text, as two added ones do. */
  alike = false;
  override async preview(ask: Ask) { this.previews++; const why = this.made.stops(ask); if (why) return { ok: false as const, message: why }; if (this.slow.preview) await new Promise(done => window.setTimeout(done, this.slow.preview)); this.place(ask); const { preview } = this.slow; this.slow.preview = 0; try { return await super.preview(this.alike ? { ...ask, provider: 'claude' } : ask); } finally { this.slow.preview = preview; } }
  override async send(ask: Ask & { packet: string; seen?: boolean }, to: Recipient) { const why = this.made.stops(ask); if (why) return { ok: false as const, message: why }; this.place(ask); return super.send(ask, to); }
}

export default class ListTestPlugin extends Plugin {
  fake = new Store(this.app);
  engine = fakeEngine();
  async onload() { registerUi(this, this.fake, undefined, this.engine); }
  /** Any groups, drawn by the same list. */
  draw(groups: ListGroup[], width: number) {
    const list = new ContextList(() => {}), box = document.body.createDiv({ cls: 'crosscheck-view', attr: { id: 'any-groups' } });
    Object.assign(box.style, { position: 'fixed', top: '60px', left: '20px', width: `${width}px`, zIndex: '99', background: 'var(--background-primary)' });
    box.append(list.el);
    list.set(groups);
  }
}
