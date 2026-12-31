import type { App } from 'obsidian';
import type { Kept } from '../context/contract';
import { RESTART } from '../context/sentences';
import type { Notes } from '../app/notes-contract';
import { TRY_AGAIN, noteName } from '../app/notes-words';
import { versionOf } from '../app/sent-notes';
import type { Ask } from '../app/store';
import { ContextList } from './context-list';
import { LoseEdits, NoteModal, PathPicker, openSettings } from './note-modals';
import { wholeInSight } from './in-sight';
import { BUILDS, NoteSource, type Asked, type Desk } from './note-source';

interface Screen {
  /** One line of chips instead of the full list with its reasons. */
  compact(): boolean;
  changed(): void;
  focus(): void;
  warn(message: string): void;
  /** Asked when a note is opened. What it gives is called once he had every line of it on screen, and counts only if the AI and what is allowed are still the same. */
  reader(): (name: string, version: string) => void;
  /** Drops the text he edited, so that it is built again. */
  drop(): void;
  /** Takes in what he typed up to now, so that it does not count as typed after a change. */
  follow(): void;
}

/** How long a press waits for notes that are still being read. */
const READS = 5000;

/** The notes for the question in one view of a chat. Whether he saw what is about to go is the view's own business. */
export class NotesAbove {
  readonly list: ContextList;
  private source: NoteSource;
  private asked?: Asked;
  private stops: (() => void)[];
  private warned = false;
  /** Why notes are missing as the list says it now, for which AI, and since when it stands there. */
  private why = '';
  private since = 0;
  /** The same as this view had it on screen, as long as that reason lasts. */
  private seen = '';
  private seenFor = '';
  private held?: Kept[];
  private desk: Desk = { warned: () => this.warned, show: path => { void this.show(path); }, remove: path => this.remove(path), pick: () => this.pick(), settings: () => openSettings(this.app) };

  constructor(private app: App, private notes: Notes, private screen: Screen) {
    this.source = new NoteSource(notes);
    this.list = new ContextList(() => screen.focus(), () => screen.compact());
    this.stops = [this.source.subscribe(() => { this.draw(); screen.changed(); }), notes.subscribe(() => { screen.follow(); this.source.again(); })];
  }
  redraw() { this.draw(); }
  close() { for (const stop of this.stops) stop(); this.source.close(); }

  /** Follows the question and the AI as they are now. */
  look(page: Asked['page'], ask: Ask, aiName: string, held?: Kept[]) {
    this.hold(held);
    this.asked = { page, question: ask.question, ai: ask.provider, model: ask.model, aiName };
    this.source.look(this.asked);
    this.draw();
  }
  hold(held?: Kept[]) { this.held = held; this.source.hold(held); }
  again() { this.source.again(); }
  kept(): Kept[] { return this.source.kept(); }

  /** Before sending, until the list is the one for this question. Says why it has to be looked at first, or nothing. Undefined if the question is another one by now. */
  async settle(ask: Ask): Promise<string | undefined> {
    const { asked, source } = this, { sign } = source;
    if (!asked) return '';
    const done = await source.settle({ ...asked, question: ask.question, ai: ask.provider, model: ask.model });
    this.draw();
    if (done === 'moved') return;
    const news = source.news();
    return done === 'slow' ? 'Your notes are still being searched. Send again to send without waiting.' : news || source.sign !== sign ? 'The notes above the text changed. Check them, then send.' : '';
  }
  /** For a press that sends at once: gives a search over notes still being read a little longer, so that it does not go without them unseen. */
  async complete(ask: Ask) {
    const until = Date.now() + READS;
    while (this.source.lack() === BUILDS && this.asked && Date.now() < until) await new Promise(done => { globalThis.setTimeout(done, 200); });
    await this.settle(ask);
  }
  /** Whether he chose notes that this AI was not allowed to get. */
  barred(ai: string, model?: string) {
    const { scope } = this.notes.get().choice;
    return !!scope && scope !== 'off' && !this.notes.never(ai, model) && this.notes.permission(ai) !== 'on';
  }
  /** For the time from the press until the question is on its way. */
  same() { const { source } = this, { presses } = source; return () => source.presses === presses ? '' : 'You changed the notes while the question was being saved, so nothing was sent.'; }
  sent(kept: Kept[]) { this.source.sent(kept); }

  /** While the notice below holds the same warning, it stands there only. */
  warn(there: boolean) { if (there === this.warned) return; this.warned = there; this.draw(); }

  private draw() { this.list.set([this.source.group(this.desk)]); this.keep(); }

  private keep() {
    const lack = this.source.lack(), ai = this.asked?.ai ?? '';
    // The restart notice counts only for the recipient and choices that were actually on screen.
    const why = lack?.key === 'restart' ? JSON.stringify([ai, lack.key, this.asked?.model, this.notes.version()])
      : lack ? JSON.stringify([ai, lack.key]) : '';
    if (why !== this.why) { this.why = why; this.since = Date.now(); }
    // While a new search runs, the reason is only not known. For another AI it is another one.
    if (this.seen && this.seen !== why && (lack !== null || this.seenFor !== ai)) this.seen = '';
  }

  /** Whether he can have read why notes are missing: every word was on screen for a moment. True if it is too early to tell. */
  glance(still: number) {
    const { why, held } = this, lack = this.source.lack(), says = this.list.el.querySelector<HTMLElement>('[data-group="notes"] [data-cc="context-say"]');
    if (!lack || !why || held || this.seen === why || !says) return false;
    if (Date.now() - this.since < still) return true;
    if (wholeInSight(says)) this.saw(why);
    return false;
  }
  private saw(why: string) {
    this.seen = why;
    this.seenFor = this.asked?.ai ?? '';
    const lack = this.source.lack();
    if (lack) this.source.saw(lack);
  }

  /** What was on screen by now, to compare with what `lacks` finds after the press. */
  get known() { return this.seen; }
  /** If a press would go without notes, or without all, for a reason that this view has not shown yet: what to say, and what to call once it is on screen. */
  lacks(known: string, held?: Kept[]) {
    this.keep();
    const lack = this.source.lack(), { why } = this;
    // A text he edited stays as it is, so nothing more could be found for it. Its own notes are checked by the store.
    if (!lack || why === known || held && (held.length || lack === BUILDS)) return;
    const text = lack === BUILDS && this.kept().length ? `${lack.says} Send again to send it as it is.` : `This would go without notes. Send again to send it that way. ${lack.says}`;
    return { key: lack.key, text, saw: () => { if (this.why === why) this.saw(why); } };
  }

  private remove(path: string) {
    const { held } = this, out = () => this.source.remove(path);
    if (!held) { out(); return; }
    // The text may have been sent or edited again while he was asked, but only this note is meant.
    new LoseEdits(this.app, noteName(path), () => { if (this.held) this.screen.drop(); out(); }, this.list.el).open();
  }

  private pick() {
    const { notes } = this, listed = new Set(this.kept().map(it => it.path));
    new PathPicker(this.app, notes.tree().notes.filter(it => it !== this.asked?.page.path && !listed.has(it)), 'Add a note', path => { void this.show(path); }, this.list.el).open();
  }

  /** Every word of it, before it can be added. Opening it changes nothing. */
  private async show(path: string) {
    const { asked, notes, app } = this;
    if (!asked) return;
    const read = this.screen.reader();
    const who = { kind: 'chat' as const, ai: asked.ai, model: asked.model }, may = notes.mayRead(path, who);
    const note = may.use === 'yes' ? await notes.open(who, path) : undefined;
    if (!note) {
      const why = may.use === 'no' ? may.why : notes.checking() ? 'checking' : 'unreadable';
      this.screen.warn(why === 'restart' || notes.get().problem === RESTART ? RESTART : why === 'checking' ? TRY_AGAIN : why === 'excluded' || why === 'folder' ? 'This note may not be used. You can change that in the settings of Crosscheck.' : why === 'missing' ? 'This note no longer exists.' : 'This note could not be read.');
      return;
    }
    // Another AI may have been chosen while it was read, and what he sees here was opened for this one.
    const still = () => this.asked?.ai === asked.ai && this.asked.model === asked.model && this.asked.page === asked.page;
    const listed = this.kept().some(it => it.path === path && it.print === note.print), marked = notes.get().always;
    new NoteModal(app, note, [
      ...listed ? [] : [{ text: 'Add', cta: true, run: () => { if (!still()) return 'The AI or the chat changed. Open the note again.'; this.source.add(path, note.print); return ''; } }],
      ...marked.length > 2 || marked.some(it => it.path === path && it.print === note.print) ? [] : [{ text: 'Always include', run: () => { const done = notes.mark(path, note.print); return done.ok ? '' : done.message; } }],
    ], this.list.el, () => { if (still()) read(noteName(path), versionOf(path, note.text)); }).open();
  }
}
