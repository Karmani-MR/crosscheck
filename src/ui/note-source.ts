import type { Found } from '../context/index';
import { RESTART } from '../context/sentences';
import type { Kept, ListGroup, ListRow, Refusal } from '../context/contract';
import type { Notes } from '../app/notes-contract';
import { CAN_MISS, FOR_NOW, NOT_STARTED, NO_FOLDER, TRY_AGAIN, mayHold, noteName } from '../app/notes-words';
import { list, plural } from './dom';

/** `page` is the file of the chat. Its path can change at any time, so it is only read at the moment it is needed. */
export interface Asked { page: { readonly path: string }; question: string; ai: string; aiName: string; model: string }
/** Why notes he allowed cannot be used, or not all of them. `key` says whether it is the same reason. */
export interface Lack { key: string; says: string }
/** What the rows ask of the screen. */
export interface Desk { /** The same warning stands below already. */ warned(): boolean; show(path: string): void; /** Asks first if the text was edited. */ remove(path: string): void; pick(): void; settings(): void }

const PAUSE = 500, BUILDING = 700, LONGEST = 3000;
export const BUILDS: Lack = { key: 'building', says: 'More notes may still be found.' };
const characters = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'character' : 'characters'}`;

/** The notes for one unsent question in one view: what was found, what he added and what he took out. What `kept` gives is exactly what the list shows. */
export class NoteSource {
  private asked?: Asked;
  /** The question the list was made for. */
  private key = '';
  private found?: Awaited<ReturnType<Notes['find']>>;
  private added: { path: string; print: string }[] = [];
  private last: { path: string; print: string }[] = [];
  private failed = false;
  /** The notes of a text he edited. Whatever he wrote there, they count as in it until he takes them out. */
  private held?: Kept[];
  /** The list as his own typing and presses last made it. Only while `outside` can it be another one than what he knows. */
  private known?: string;
  private outside = false;
  private timer = 0;
  private run = 0;
  private work?: Promise<void>;
  private listeners = new Set<() => void>();
  constructor(readonly notes: Notes) {}

  close() { this.run++; this.asked = undefined; globalThis.clearTimeout(this.timer); this.listeners.clear(); }
  subscribe(changed: () => void) { this.listeners.add(changed); return () => { this.listeners.delete(changed); }; }
  private emit() { for (const changed of [...this.listeners]) changed(); }

  /** Follows what is typed. The list for one AI is never shown for another. */
  look(asked: Asked, wait = PAUSE) {
    const before = this.asked, key = keyOf(asked);
    this.asked = asked;
    if (before && before.page !== asked.page) this.added = this.last = [];
    if (before && (before.page !== asked.page || before.ai !== asked.ai || before.model !== asked.model)) { this.forget(); wait = 0; }
    if (before && keyOf(before) !== key) this.outside = false;
    if (key === this.key) return;
    this.later(wait);
  }

  /** What may be used changed, or a note did. */
  again() { this.outside = true; this.forget(); this.later(0); }

  private forget() {
    this.run++;
    this.work = undefined;
    this.key = '';
    this.found = undefined;
    this.failed = false;
    this.emit();
  }

  private later(wait: number) {
    globalThis.clearTimeout(this.timer);
    this.timer = globalThis.setTimeout(() => { void this.search(); }, wait) as unknown as number;
  }

  private search() {
    globalThis.clearTimeout(this.timer);
    const { asked, notes } = this;
    if (!asked) return Promise.resolve();
    const run = ++this.run, key = keyOf(asked);
    const work = notes.find({ kind: 'chat', ai: asked.ai, model: asked.model }, {
      question: asked.question, chat: asked.page.path, always: notes.get().always, last: this.last, added: this.added, removed: notes.removed(asked.page.path), written: {},
    }).then(found => ({ found, failed: false }), () => ({ found: undefined, failed: true })).then(({ found, failed }) => {
      if (run !== this.run) return;
      this.work = undefined;
      Object.assign(this, { found, failed, key });
      if (!this.outside) this.known = this.sign;
      if (found?.building) this.later(BUILDING);
      this.emit();
    });
    this.work = work;
    return work;
  }

  /** Until the list is the one for this question. It can take too long, and he can have typed on. */
  async settle(asked: Asked): Promise<'done' | 'slow' | 'moved'> {
    this.asked = asked;
    const until = Date.now() + LONGEST;
    while (this.key !== keyOf(asked)) {
      if (!this.asked || keyOf(this.asked) !== keyOf(asked)) return 'moved';
      const left = until - Date.now();
      // The next press goes with what the list shows by then.
      if (left <= 0) { this.run++; this.work = undefined; this.key = keyOf(asked); return 'slow'; }
      await Promise.race([this.work ?? this.search(), new Promise(done => { globalThis.setTimeout(done, left); })]);
    }
    return 'done';
  }

  hold(held?: Kept[]) {
    if (JSON.stringify(held) === JSON.stringify(this.held)) return;
    this.held = held;
    this.emit();
  }

  kept(): Kept[] { return this.held ? structuredClone(this.held) : this.rows().filter(note => note.state === 'included').map(({ path, print, text }) => ({ path, print, text })); }
  /** Changes with every word that would be sent from notes. That there are none for a reason is said by `lack`. */
  get sign() { return JSON.stringify(this.kept()); }

  /** The AIs that this view has shown as allowed. If one is not any more, that is a change he has to see. */
  private had = new Set<string>();
  /** Undefined if notes are off, not allowed or were simply not found. `null` while nobody knows yet. */
  lack(): Lack | undefined | null {
    const { asked, notes, found } = this;
    if (!asked || notes.never(asked.ai, asked.model)) return;
    const { problem, choice: { scope }, ready } = notes.get(), on = notes.permission(asked.ai) === 'on';
    if (on) this.had.add(asked.ai);
    const had = this.had.has(asked.ai);
    if (scope && scope !== 'off' && (problem === RESTART || found?.refusal === 'restart')) return { key: 'restart', says: RESTART };
    // Choices that cannot be read or saved do not say whether this AI was allowed.
    if (problem && scope !== 'off' && (had || !(problem.startsWith(FOR_NOW) || problem === NOT_STARTED))) return { key: problem, says: problem };
    if (!scope || scope === 'off') return;
    if (!on) return had ? { key: 'ai', says: `${asked.aiName} may not get any notes now.` } : undefined;
    if (this.failed) return { key: 'failed', says: 'Crosscheck could not read the list of notes.' };
    if (!ready) return BUILDS;
    if (!found) return null;
    const { refusal } = found;
    if (refusal === 'not-chosen' || refusal === 'folder') return;
    if (refusal) return { key: refusal, says: refusal === 'confirm' ? 'A question about what you excluded is open in the settings.' : refusal === 'plugin-folder' ? NO_FOLDER : refusal === 'checking' ? 'Your vault just changed.' : 'Notes cannot be used now.' };
    return found.building ? BUILDS : undefined;
  }
  /** He has seen this reason. That an AI may not get notes is nothing new from then on. */
  saw({ key }: Lack) { if (key === 'ai' && this.asked) this.had.delete(this.asked.ai); }

  /** Whether something else than he has changed the list since. Asked once for each press, because he is told then. */
  news() {
    const { known, outside, sign } = this;
    this.outside = false;
    this.known = sign;
    return outside && known !== undefined && known !== sign;
  }

  /** One more with each note he adds or takes out. */
  presses = 0;
  add(path: string, print: string) {
    this.presses++;
    this.outside = false;
    const { path: chat } = this.asked!.page, { notes } = this;
    this.added = [...this.added.filter(it => it.path !== path), { path, print }];
    this.last = this.last.filter(it => it.path !== path);
    notes.setRemoved(chat, notes.removed(chat).filter(it => it !== path));
    this.key = '';
    void this.search();
  }

  remove(path: string) {
    this.presses++;
    this.outside = false;
    const { path: chat } = this.asked!.page, { notes, found } = this;
    this.added = this.added.filter(it => it.path !== path);
    this.last = this.last.filter(it => it.path !== path);
    notes.setRemoved(chat, [...notes.removed(chat), path]);
    // Gone at once. The search only fills its place.
    if (found) this.found = { ...found, notes: found.notes.filter(it => it.path !== path) };
    this.key = '';
    this.emit();
    void this.search();
  }

  /** The next question starts with the same notes. */
  sent(kept: Kept[]) {
    this.last = kept.map(({ path, print }) => ({ path, print }));
    this.added = [];
    this.key = '';
  }

  private rows(): Found[] {
    const { found, notes } = this, off = notes.get().choice.leftOut;
    return (found?.notes ?? []).map(note => off && note.state === 'included' && !['always', 'added', 'last'].includes(note.from) ? { ...note, state: 'left-out' as const } : note);
  }

  group(desk: Desk): ListGroup {
    const { asked, found, notes } = this, { problem, choice, ready } = notes.get();
    const settings = { label: 'Choose what may be used', run: () => desk.settings() }, group: ListGroup = { id: 'notes', label: 'Notes', rows: [] };
    if (!asked) return group;
    const never = notes.never(asked.ai, asked.model);
    if (never) return { ...group, say: never };
    if (choice.scope && choice.scope !== 'off' && (problem === RESTART || found?.refusal === 'restart')) return { ...group, say: RESTART };
    if (problem) return { ...group, say: problem, actions: [settings] };
    const why: Refusal | undefined = !choice.scope ? 'not-chosen' : choice.scope === 'off' ? undefined : notes.permission(asked.ai) !== 'on' ? 'ai' : found?.refusal;
    if (choice.scope === 'off') return { ...group, say: 'Off. None are used.', actions: [settings] };
    if (why === 'not-chosen') return { ...group, say: choice.scope ? 'None are used, because no folder is picked.' : 'None are used until you choose which ones may be.', actions: [settings] };
    if (why === 'confirm') return { ...group, say: 'None are used until you answer a question about what you excluded. It is in the settings.', actions: [settings] };
    if (why === 'plugin-folder') return { ...group, say: NO_FOLDER, actions: [{ label: 'Try again', run: () => this.again() }] };
    if (why === 'checking') return { ...group, say: TRY_AGAIN, actions: [{ label: 'Try again', run: () => this.again() }] };
    if (why) return { ...group, say: `${asked.aiName} may not get any yet.`, actions: [settings] };
    const rows = this.rows(), actions = [{ label: 'Add a note', run: () => desk.pick() }];
    if (this.failed) return { ...group, say: 'Crosscheck could not read the list of notes, so none were added.', actions: [{ label: 'Try again', run: () => this.again() }] };
    if (this.held) return { ...group, rows: this.held.map(({ path, print, text }) => ({
      key: path, name: noteName(path), reason: '', size: text.length, state: 'included' as const, say: found?.notes.some(it => it.path === path && it.print !== print) ? 'It changed after you edited the text.' : 'Counts as in the text you edited.', open: () => desk.show(path), remove: () => desk.remove(path),
    })), say: `The list stays as it is while your edited text is kept.${this.held.length && !desk.warned() ? ` ${CAN_MISS}` : ''}` };
    const refused = found?.refused.length ? `${list(found.refused.map(path => `"${noteName(path)}"`))} may no longer be used. ` : '';
    const state = !ready || found?.building ? 'Still reading your notes, so more may be found.' : !found ? 'Looking for notes…' : found.broad ? 'No note about you is marked. Choose one.'
      : !rows.length && asked.question.trim() ? 'None was found by the words of your question.' : '';
    return { ...group, rows: rows.map(note => this.row(note, desk)), say: `${refused}${state}${rows.some(it => it.state === 'included') && !desk.warned() ? ` ${CAN_MISS}` : ''}`.trim() || undefined, actions };
  }

  private row(note: Found, desk: Desk): ListRow {
    const { path, name, reason, size, state, print, why } = note, show = () => desk.show(path);
    // Whole sentences, the main reason first. What was found is only said if there is no better reason.
    const says = why === 'personal' ? [mayHold(note.personal, list)] : why === 'changed' ? ['It changed since you marked it'] : why === 'unsure' || why === 'other-person' ? ['May be about someone else']
      : why === 'unreadable' ? ['It could not be read'] : why === 'no-room' ? ['No room left'] : [inShort(reason)];
    if (why !== 'unreadable') {
      if (note.shortened) says.push(`Only parts of ${characters(note.whole)}`);
      if (note.hidden) says.push(`${plural(note.hidden, 'likely key')} ${note.hidden === 1 ? 'is' : 'are'} hidden`);
      if (note.unseen) says.push('Has characters that do not show');
      if (note.origin !== 'unknown') says.push(note.origin === 'ai' ? 'Saved from another AI' : 'Saved from a website');
    }
    if (['personal', 'changed', 'unsure', 'other-person'].includes(why ?? '')) says.push('Read it before you add it');
    return {
      key: path, name, reason, size, state, say: says.length > 1 || why ? `${says.join('. ')}.` : says[0], open: show,
      ...(state === 'included' ? { remove: () => desk.remove(path) } : why === 'unreadable' || why === 'no-room' ? {} : { add: why ? show : () => this.add(path, print) }),
    };
  }
}

/** Two of the words that were found are enough to know it by. */
const inShort = (reason: string) => reason.replace(/^(mentions [^,]+, [^,]+), .*$/, '$1');
const keyOf = ({ page, question, ai, model }: Asked) => JSON.stringify([page.path, question, ai, model]);
