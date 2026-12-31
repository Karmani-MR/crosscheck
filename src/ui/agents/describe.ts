import { Component, Notice } from 'obsidian';
import { PARTS, fixedLength, namedFolders, namesIn, namesOf, namesSent, reached, recipient, unconfirmed, writtenNames, type Access, type Given, type DraftAnswer, type DraftPart, type DraftWords, type LastExchange, type FolderIdea } from '../../app/agent-draft';
import { DRAFT_SECONDS, type DraftPlan } from '../../app/agent-drafter';
import type { AgentDraft } from '../../app/agents-contract';
import { button, fill, inFront, inUse, list, named, plural } from '../dom';
import { Mic } from '../mic';
import { label, remedy, usable } from '../providers';
import type { Desk, NamesKept, Wish } from './desk';
import { keepWords, takeOwn } from './owned';
import { reveal } from './lines';
import { layout } from './seen';

/** All that this needs from the form it belongs to. It does not know where the fields are, or what they look like. */
export interface DraftForm {
  /** Where a closed tab keeps its unsent words. */
  key: string;
  /** Which form this is, if a closed tab left its fields. */
  own?: object;
  /** What Save would use now. */
  draft(): Readonly<AgentDraft>;
  /** The only way into the form. `folders` comes only from a press on one folder. */
  fill(change: Partial<Pick<AgentDraft, DraftPart | 'folders' | 'ask'>>): void;
  /** The user is in one of its fields, so it must not change under him. */
  inUse(): boolean;
  /** Saved or cancelled. */
  over(): boolean;
}

/** Made up, to press and then change. Each says what to do, in what form, and what to leave alone. */
const EXAMPLES = [
  ['Tidy up trip notes', 'Turn my rough notes from a kayak trip into a clear trip note: date, guide, guests, what went well, what to fix. Leave prices and names exactly as I wrote them.'],
  ['Check the packing list', 'Compare the packing list of a trip with our standard list and add what is missing. Never remove a line. Mark what you added with "new".'],
  ['Prepare booking replies', 'Write a short, friendly reply under each customer question about bookings, using only what is in the notes I give you. If the answer is not there, write "ask the shop".'],
] as const;

const WORDS: Record<DraftPart, string> = { name: 'the name', job: 'the role', instructions: 'the instructions' };
const listed = (parts: DraftPart[]) => list(parts.map(p => WORDS[p]));
const RIGHTS: Record<Access, string> = { read: 'read only', edit: 'read and edit', create: 'read, edit and make new notes' };
const rightOf = ({ edit, create }: { edit: boolean; create: boolean }): Access => create ? 'create' : edit ? 'edit' : 'read';

/** Line by line, because a line break shows by itself. */
const pieces = (text: string) => text.split('\n').flatMap((line, i) => [...i ? [{ text: '\n', code: undefined }] : [], ...reveal(line)]);
const hiddenIn = (text: string) => pieces(text).flatMap(p => p.code ?? []);
/** Writes a text with the code of each character that would not show. */
function mark(to: HTMLElement, text: string) {
  for (const { text: part, code } of pieces(text)) {
    if (code) to.createSpan({ cls: 'crosscheck-code-point', text: code, attr: { title: 'A character that does not show' } }); else to.appendText(part);
  }
}
const codes = (all: string[]) => [...new Set(all)].join(', ');

/** What the user can change besides the words. An answer never touches it, but it does show that he went on. */
const REST = { folders: 'the folders', model: 'the model', enabled: 'the on/off switch' };
const restOf = ({ folders, model, enabled }: Readonly<AgentDraft>) => ({ folders: JSON.stringify(folders.map(f => [f.path, f.edit, f.create])), model, enabled });

/** How long a button that just came, or moved, ignores a press: the second click of a double click was not meant for it. */
const SETTLE = 700;
const RETRY = 'This press sent nothing. Press the button again.';

/** The two tools built into Crosscheck that can write a draft. */
const BUILT_IN = ['claude', 'codex'];
const READY = ['answered', 'signed-in', 'testing'];

/** What a press here works on. A label is the same as its field. */
const control = (el: Element) => {
  const it = el.closest('button, a, summary, select, input, textarea, label');
  return it?.matches('label') ? (it as HTMLLabelElement).control ?? it : it ?? undefined;
};

/** One message of the user, and what came of it. */
interface Entry {
  /** What the AI was told of folders with this message. */
  gave?: Given;
  said: string;
  ai: string;
  /** What `receiver` gave for it. */
  to: string;
  /** The whole draft as it was when this was sent. */
  before: DraftWords & ReturnType<typeof restOf>;
  /** The AI saw folder names, in the list or in the form, so its note may hold some. */
  sawFolders: boolean;
  answer: HTMLElement;
  reply?: DraftAnswer;
  /** The fields it filled in: what was there, and what it wrote. */
  wrote: Partial<Record<DraftPart, { was: string; now: string }>>;
}
/** `named` is a folder the user named himself. It never comes from an answer. */
type Offer = FolderIdea & { named?: boolean };

/**
 * A conversation about one unsaved agent. An AI writes its name, job and instructions, and the user checks them in the form.
 * An answer never goes into a form the user has changed or is typing in, and a folder only counts once he adds it.
 */
export class Describe extends Component {
  readonly el = createDiv({ cls: 'crosscheck-describe' });
  private wish: Wish;
  private readonly hear = (words: string) => this.said(words);
  private waiting: Wish[];
  private log: HTMLElement;
  private asked: HTMLElement;
  private text: HTMLTextAreaElement;
  private examples: HTMLElement;
  private mic: Mic;
  private ai: HTMLSelectElement;
  private fix: HTMLElement;
  private names: HTMLInputElement;
  /** Which AIs are not offered, and why. */
  private others: HTMLElement;
  private sent: HTMLElement;
  private showText: HTMLElement;
  private exact: HTMLElement;
  private unseen: HTMLElement;
  private error: HTMLElement;
  /** Directions for the current Ask, separate from the result of an earlier request. */
  private advice = createSpan();
  private ask: HTMLElement;
  /** Whether the answer goes into the form, while the user has to decide. */
  private choice = createDiv({ cls: 'crosscheck-describe-choice' });
  private offers = createDiv({ cls: 'crosscheck-describe-offers' });
  /** The very plan on screen, or why there is none. */
  private plan?: DraftPlan;
  private problem = '';
  /** Why no AI is chosen, or empty. */
  private missing = '';
  /** The ID of the AI named on Ask, or empty. Undefined before it was drawn. */
  private onAsk?: string;
  /** A press can last longer than the pause after a change. */
  private revision = 0;
  private down?: { id: number; revision: number; read?: boolean; blurred?: boolean };
  /** The press going through now began before everything had been shown. */
  private early = false;
  private control?: AbortController;
  private closed = false;
  private pending?: Entry;
  /** Those whose words are not in the form in any way yet, oldest first: under way, failed, stopped, or with an answer that waits or was not used. */
  private open: Entry[] = [];
  /** The one that was chosen for him, once it was ready. */
  private start = '';
  /** What was used in chats when that was chosen. */
  private startFor = '';
  /** The one from chats, once it was shown as working. */
  private shownChat = '';
  /** An answer that is here, but not in the form. */
  private held?: Entry;
  /** The last answer that went into the form. Only this one can be undone. */
  private placed?: Entry;
  private last?: LastExchange & { sawFolders: boolean };
  /** Folder names an AI wrote, or nobody knows who. One that is in here stays, also when it leaves the form: it can come back by Undo, or by pasting. */
  private notHis: Set<string>;
  /** Folder names confirmed by an answer from each AI, including names it wrote itself. */
  private seen: Map<string, Set<string>>;
  /** One confirmation for the next Ask, only for this recipient, these names and this text. */
  private shown = '';
  /** The part of the exact text that is not fixed directions. */
  private yours?: HTMLElement;
  /** Which of its lines have been on screen, for this very text, recipient and width. */
  private seenLines?: { key: string; lines: Set<number> };
  /** Suggested folders. Never part of the draft: each becomes a right only when the user presses it. */
  private ideas: Offer[] = [];
  private dropped = 0;
  /** Kept, because the engine looks at every folder on the disk. Undefined while the AI may not see them. */
  private folders?: string[];
  /** Since when each button is where it is. */
  private since = new WeakMap<Element, number>();
  /** What the first press of a double click was on. */
  private first?: Element;

  constructor(private desk: Desk, private help: NonNullable<Desk['help']>, private form: DraftForm) {
    super();
    const { el } = this, { wishes } = desk.drafts;
    this.waiting = wishes.get(form.key) ?? [];
    wishes.set(form.key, this.waiting);
    const wish = this.wish = takeOwn<Wish>(this.waiting, form.own, own => ({ own, text: '', provider: '' }));
    wish.hear = this.hear;
    const names: NamesKept | undefined = wish.names, words = this.words();
    this.notHis = names?.notHis ?? new Set();
    this.seen = names?.seen ?? new Map<string, Set<string>>();
    // Words from anywhere else: nobody knows who wrote them.
    if (PARTS.some(p => words[p].trim()) && names?.form !== JSON.stringify(words)) this.blame(words, namesOf(desk.agents.folders()));

    let space: { revision: number; read: boolean } | undefined;
    // Before the button hears of it. Enter and Space come as a click too. Without the mousedown, the focus stays where it is.
    for (const type of ['mousedown', 'click'] as const) el.addEventListener(type, event => {
      const pressed = (event.target as Element).closest('button'), since = pressed && this.since.get(pressed);
      if (typeof since === 'number' && performance.now() - since < SETTLE) {
        if (pressed === this.ask && type === 'click') this.again();
        event.preventDefault();
        event.stopPropagation();
      }
    }, true);

    this.log = el.createDiv({ cls: 'crosscheck-describe-log' });
    this.unseen = el.createDiv({ cls: 'crosscheck-notice', attr: { role: 'status', 'data-unseen': '' } });
    const field = el.createEl('label', { cls: 'crosscheck-field' });
    this.asked = field.createSpan();
    this.text = field.createEl('textarea', { attr: { rows: '3', 'data-field': 'wish' } });
    this.text.value = wish.text;
    this.text.addEventListener('input', () => { this.wrong(''); this.draw('edit'); });
    this.examples = el.createDiv({ cls: 'crosscheck-describe-examples' });
    this.examples.createDiv({ cls: 'crosscheck-faint', text: 'Or start from an example and change it:' });
    for (const [name, words] of EXAMPLES) {
      button(this.examples, { text: name, cls: 'crosscheck-chip', action: 'example', run: () => { this.write(words); this.text.focus(); } });
    }

    const who = el.createEl('label', { cls: 'crosscheck-field crosscheck-describe-ai' });
    who.createSpan({ text: 'AI that writes the draft' });
    this.ai = who.createEl('select', { cls: 'dropdown', attr: { 'data-field': 'draft-ai' } });
    this.ai.addEventListener('change', () => { wish.provider = this.ai.value; this.wrong(''); this.draw('choose'); });
    this.others = el.createDiv({ cls: 'crosscheck-faint', attr: { 'data-others': '' } });
    this.fix = el.createDiv();
    const tick = el.createEl('label', { cls: 'crosscheck-tick' });
    // Off in every new tab. It is a choice about this one conversation, not a setting.
    this.names = tick.createEl('input', { type: 'checkbox', attr: { 'data-field': 'folder-names' } });
    this.names.addEventListener('change', () => { this.look(); this.wrong(''); this.draw('edit'); });
    const about = tick.createDiv();
    about.createDiv({ text: 'Let the AI see folder names' });
    about.createDiv({ cls: 'crosscheck-faint', text: 'It sees where each one is in this vault, such as Bookings/Archive, and can suggest some. You add each one yourself.' });

    this.error = el.createDiv({ cls: 'crosscheck-error' });
    const actions = el.createDiv({ cls: 'crosscheck-actions' });
    this.ask = button(actions, { text: 'Create', cls: 'crosscheck-main', action: 'ask-draft', run: () => { void this.send(); } });
    const begin = () => performance.now() - (this.since.get(this.ask) ?? -SETTLE) < SETTLE ? -1 : this.revision;
    // Whether everything had been shown when the press began. Reading on while the button is held is not enough.
    const read = () => this.showText.getAttribute('aria-expanded') === 'true' && !this.unshown();
    // While another button is held, pressing and releasing the left button both come as pointermove.
    const down = (e: PointerEvent) => {
      if (e.button === 0 && (e.type === 'pointerdown' || (e.buttons & 1))) this.down = { id: e.pointerId, revision: begin(), read: read() };
    };
    this.ask.addEventListener('pointerdown', down);
    this.ask.addEventListener('pointermove', down);
    this.ask.addEventListener('pointercancel', e => { if (this.down?.id === e.pointerId) this.down = undefined; });
    this.ask.addEventListener('click', e => {
      // A keyboard or voice click never consumes a mouse press still in progress.
      const down = this.down, own = down && e.detail && 'pointerId' in e && e.pointerId === down.id;
      const valid = !e.detail || (e.detail === 1 && (!down || !('pointerId' in e) ||
        (own ? !down.blurred && down.revision === this.revision : down.blurred)));
      if (own) this.down = undefined;
      this.early = e.detail ? !!own && !down.read : space?.read === false;
      space = undefined;
      if (!valid) { this.again(); e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
    // Ask moves focus to the message box while Enter may still be down.
    let enter = false;
    el.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      if (!e.repeat) enter = e.target === this.ask;
      else if (enter) e.preventDefault();
    }, true);
    el.addEventListener('keyup', e => { if (e.key === 'Enter') enter = false; });
    this.ask.addEventListener('keydown', e => { if (e.key === ' ' && !e.repeat) space = { revision: begin(), read: read() }; });
    this.ask.addEventListener('keyup', e => { if (e.key === ' ' && space?.revision !== this.revision) { this.again(); e.preventDefault(); } });
    this.mic = this.addChild(new Mic({ voice: help.voice, say: message => desk.say(message), isReading: () => false }, actions, {
      about: this, began: () => this.wrong(''), visible: () => this.mic.visible(), words: text => this.said(text),
    }));
    actions.before(this.mic.line);
    el.createDiv({ cls: 'crosscheck-faint', attr: { 'data-nocopy': '' }, text: 'No copying needed. The button sends exactly the text below, and the answer fills in the form. Nothing is saved until you press Save, and nothing is run. The teammate itself runs on the AI chosen in the form.' });
    this.sent = el.createDiv({ cls: 'crosscheck-describe-sent' });
    this.showText = button(el, { text: 'Show the exact text', cls: 'crosscheck-text', action: 'show-draft-text', run: () => {
      this.openText(this.showText.getAttribute('aria-expanded') !== 'true');
      this.draw();
    } });
    this.openText(true);
    // Not a text field, which could not mark a character that does not show.
    this.exact = el.createDiv({ cls: 'crosscheck-exact-text', attr: { role: 'region', tabindex: '0' } });
    named(this.exact, 'The exact text');
  }

  onload() {
    let stop = this.followPointer();
    this.register(this.el.onWindowMigrated(() => { stop(); stop = this.followPointer(); }));
    this.register(() => stop());
    this.register(this.help.store.subscribe(() => this.draw()));
    // What the first press changes can put something else under the pointer: here, or in the form below.
    const pane = this.el.closest<HTMLElement>('.crosscheck-pane') ?? this.el.parentElement!, second = (event: MouseEvent) => {
      const on = control(event.target as Element);
      if (event.detail > 1 && on !== this.first) { event.preventDefault(); event.stopPropagation(); }
      if (event.detail === 1 && event.type === 'mousedown') this.first = on;
    };
    for (const type of ['mousedown', 'click'] as const) {
      pane.addEventListener(type, second, true);
      this.register(() => pane.removeEventListener(type, second, true));
    }
    this.register(this.help.voice.subscribe(() => this.drawAsk()));
    this.draw();
  }

  private followPointer() {
    const { doc, win } = this.el;
    // The click belongs to this release. If it never comes, forget only this press.
    const up = (e: PointerEvent) => {
      if (e.button !== 0 || (e.buttons & 1)) return;
      if (!this.ask.contains(e.target as Node)) {
        if (this.down?.id === e.pointerId) this.down = undefined;
        return;
      }
      // A release with no known start is not a stand-alone voice click.
      if (!this.down || this.down.blurred) this.down = { id: e.pointerId, revision: -1 };
      const down = this.down;
      if (down.id === e.pointerId) win.setTimeout(() => { if (this.down === down) this.down = undefined; }, 350);
    };
    // An old release must still be refused, but a different voice click can work.
    const blur = () => { if (this.down) this.down.blurred = true; };
    doc.addEventListener('pointerup', up, true);
    doc.addEventListener('pointermove', up, true);
    // The page and the box both scroll, and what passes by has been shown.
    const scrolled = () => { this.unshown(); };
    doc.addEventListener('scroll', scrolled, true);
    win.addEventListener('blur', blur);
    return () => {
      blur();
      doc.removeEventListener('pointerup', up, true);
      doc.removeEventListener('pointermove', up, true);
      doc.removeEventListener('scroll', scrolled, true);
      win.removeEventListener('blur', blur);
    };
  }

  onunload() {
    this.closed = true;
    this.control?.abort();
    const over = this.form.over();
    const words = this.words();
    this.wish.names = { notHis: this.notHis, seen: this.seen, form: JSON.stringify(words) };
    // Also while words are still being written down for it, in this tab or one that was closed before.
    const ours = (this.help.voice.speech?.about as { wish?: Wish } | undefined)?.wish === this.wish, waits = ours && this.help.voice.step !== 'idle';
    if (!over && (waits || this.wish.text || this.wish.provider || this.seen.size || PARTS.some(p => words[p].trim()))) this.waiting.push(this.wish);
    if (over) this.guardNext();
    // Words for a form that was saved or cancelled have nowhere to go.
    if (over && ours) this.help.voice.cancel();
  }

  /** Save and Cancel bring another page under the pointer, where Undo of a run works at once. The rest of that double click is not for it. */
  private guardNext() {
    const { doc } = this.el, rest = (event: MouseEvent) => {
      if (event.detail > 1) { event.preventDefault(); event.stopPropagation(); }
      else if (event.type === 'mousedown') for (const type of ['mousedown', 'click'] as const) doc.removeEventListener(type, rest, true);
    };
    for (const type of ['mousedown', 'click'] as const) doc.addEventListener(type, rest, true);
  }

  focus() { this.text.focus(); }

  /** Whether this tab, or one closed before, already began here. */
  get started() { return !!(this.wish.text || this.wish.provider || this.seen.size); }

  get own() { return this.wish.own; }

  /** For the form to call when anything in its draft changed: typed, a folder added by hand, or another draft loaded. */
  changed() { if (!this.closed) this.draw('edit'); }

  private words(): DraftWords { const { name, job, instructions } = this.form.draft(); return { name, job, instructions }; }

  private write(text: string, from: 'edit' | 'speech' = 'edit') {
    this.text.value = text;
    this.wrong('');
    this.draw(from);
  }

  private hold(...buttons: Element[]) { for (const b of buttons) this.since.set(b, performance.now()); }
  /** After the log changed: any of these may now be where another button was. */
  private settle() { this.hold(this.ask, ...this.log.findAll('[data-action="undo-draft"], [data-action="idea"]')); }

  /** Spoken words go after what is there by now. */
  private said(words: string) {
    const add = (text: string) => [text.trimEnd(), words].filter(Boolean).join(' '), { text } = this, was = text.value;
    if (this.closed) {
      if (keepWords(this.waiting, this.wish, this.hear, words)) new Notice('What you said is kept, and will be there when you open this teammate form again.');
      return;
    }
    if (was && text.doc.activeElement === text) {
      // The user may be in the middle of a word, so the cursor, a selection and every space stay as they are.
      const { scrollTop, selectionStart, selectionEnd, selectionDirection } = text;
      this.write(`${was} ${words}`, 'speech');
      text.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      text.scrollTop = scrollTop;
      return;
    }
    // Cancel is gone by now, and leaves the focus nowhere.
    const { activeElement, body } = text.doc, free = activeElement === body || this.mic.button.parentElement!.contains(activeElement);
    this.write(add(was), 'speech');
    if (free && this.mic.visible() && inFront(this.el)) text.focus();
  }

  private chosen() {
    // One that is gone, or cannot write drafts, is not replaced by another: the user chooses.
    const wanted = this.wanted();
    return this.offered().find(p => p.id === wanted);
  }
  private wanted() {
    if (this.wish.provider) return this.wish.provider;
    // Nothing was picked here. The one from chats if it can write drafts and works, otherwise Claude or Codex if one is ready.
    // An AI that was shown as working stays, so it never changes under a button he has already read.
    const chat = this.help.store.get().settings.provider, offered = this.offered(), mine = offered.find(p => p.id === chat);
    if (mine && (mine.state === 'checking' || this.shownChat === chat)) return chat;
    if (this.start && (!this.startFor || this.startFor === chat)) return this.start;
    if (mine && usable(mine) && mine.state !== 'broken') return this.shownChat = chat;
    // Once one was named here, no other takes its place by itself. If the chats' AI can no longer be used, he chooses.
    if (this.shownChat || this.start) return chat || this.start;
    const ready = offered.find(p => BUILT_IN.includes(p.id) && READY.includes(p.state))
      ?? (chat ? undefined : offered.find(p => READY.includes(p.state)));
    if (!ready) return chat || offered[0]?.id;
    this.startFor = chat;
    return this.start = ready.id;
  }
  private offered() { return this.help.store.get().providers.filter(p => !this.help.drafter.noDrafts(p.id)); }

  /** Why no AI is chosen. The line under the list says why some cannot be. */
  private whyNone() {
    if (!this.offered().length) return 'None of your AIs can write drafts. You can still fill in the form yourself and save it.';
    const { providers, settings } = this.help.store.get(), wanted = this.wanted(), locked = providers.find(p => p.id === wanted);
    const his = this.wish.provider, asked = !!his && his === this.wish.asked;
    if (!locked) return `The AI ${asked ? 'of this conversation' : his ? 'you chose here' : settings.provider ? 'you use in chats' : 'chosen here'} is no longer set up. Choose another one.`;
    const { name } = locked;
    return `${asked ? `This conversation was with ${name}, but it` : his ? `You chose ${name}, but it` : settings.provider ? `You use ${name} in chats, but it` : name} cannot write drafts. Choose another AI for this. Your words stay here.`;
  }

  /** Of these folder names, the ones in the words are not the user's own, unless he wrote them in `his`. */
  private blame(words: Partial<DraftWords>, names: Iterable<string>, his: string[] = []) {
    const all = [...names], own = new Set(his.flatMap(text => namesIn(text, all)));
    for (const text of Object.values(words)) for (const name of namesIn(text, all)) if (!own.has(name)) this.notHis.add(name);
  }
  private foreign() { const words = this.words(); return [...new Set(PARTS.flatMap(p => namesIn(words[p], this.notHis)))]; }
  private receiver(plan: DraftPlan) { return recipient(plan.destination, plan.model); }
  /** Names in the form that no answer from this AI has confirmed yet. */
  private news(plan: DraftPlan) { return unconfirmed(this.foreign(), this.seen.get(this.receiver(plan))); }

  /** Words of an AI that saw other names than this one did are in the form, or may be. */
  private mayMiss(plan: DraftPlan) {
    const words = this.words(), to = this.receiver(plan), seen = this.seen.get(to);
    return PARTS.some(p => words[p].trim()) && (this.news(plan).length > 0 || [...this.seen].some(([ai, names]) => ai !== to && [...names].some(name => !seen?.has(name))));
  }

  private look() { this.folders = this.names.checked ? this.desk.agents.folders() : undefined; }
  /** A note written with the folder names in view may repeat some, so it stays here once he turns them off. */
  private earlier() { const { last } = this; return last && (!last.sawFolders || this.folders) ? last : undefined; }
  private prepare() { return this.help.drafter.prepare({ provider: this.chosen()?.id ?? '', wish: this.text.value, now: this.words(), folders: this.folders, last: this.earlier() }); }

  private openText(open: boolean) {
    this.showText.setAttr('aria-expanded', String(open));
    this.showText.lastElementChild!.setText(open ? 'Hide the exact text' : 'Show the exact text');
  }

  /** Runs at every key, so the text on screen is always the one that would go out. */
  private draw(from?: 'edit' | 'choose' | 'speech') {
    const { providers } = this.help.store.get(), chosen = this.chosen();
    const words = this.words(), filled = PARTS.some(p => words[p].trim());
    const offered = this.offered(), missing = chosen ? '' : this.whyNone(), others = providers.map(p => this.help.drafter.noDrafts(p.id)).filter(Boolean).join(' ');
    // The button below moves.
    if (missing !== this.missing) { this.hold(this.ask); if (missing) this.desk.say(missing); }
    this.missing = missing;
    const id = chosen?.id ?? '', before = this.plan, drawn = this.onAsk !== undefined;
    const other = drawn && this.onAsk !== id;
    this.onAsk = id;
    const { text, folders } = this, last = this.earlier();
    // Messages without an answer in the form come back to the box if the tab closes.
    this.wish.text = [...this.open.map(e => e.said), text.value].filter(Boolean).join('\n');
    const blank = !text.value.trim();
    this.asked.setText(filled ? 'What should change?' : 'What should this teammate do?');
    text.placeholder = filled ? 'Make it shorter. It should also check the dates.' : 'Say it in your own words: what it should do with your notes, how the result should look, and what it must leave alone.';
    this.examples.toggle(!filled && blank && !this.log.hasChildNodes());
    fill(this.ai, [!chosen, offered.map(p => [p.id, label(p)])], () => {
      if (!chosen) this.ai.createEl('option', { value: '', text: offered.length ? 'Choose an AI' : 'No AI can write drafts' });
      for (const p of offered) this.ai.createEl('option', { value: p.id, text: label(p) });
    });
    this.others.setText(others);
    this.others.toggle(!!others);
    if (missing || others) this.ai.setAttr('aria-description', [missing, others].filter(Boolean).join(' ')); else this.ai.removeAttribute('aria-description');
    this.ai.value = chosen?.id ?? '';
    fill(this.fix, chosen ? !usable(chosen) && [chosen.id, chosen.state, chosen.message] : missing, () => {
      if (missing) this.fix.createDiv({ cls: 'crosscheck-notice', text: missing });
      if (chosen && !usable(chosen)) remedy(this.fix.createDiv({ cls: 'crosscheck-notice' }), chosen, this.help.store);
    });

    const unseen = PARTS.map(part => [WORDS[part], codes(hiddenIn(words[part]))] as const).filter(([, found]) => found);
    this.unseen.toggle(!!unseen.length);
    fill(this.unseen, unseen, () => { for (const [part, found] of unseen) this.unseen.createDiv({ text: `In the form, ${part} ${part.endsWith('s') ? 'have' : 'has'} characters that do not show: ${found}.` }); });

    const made = this.prepare(), plan = this.plan = made.ok ? made.value : undefined, problem = this.problem = made.ok ? '' : made.message, hidden = hiddenIn(plan?.text ?? '');
    // Compare with the previous drawing, before a notification can erase the difference.
    const moved = other || !!(before && plan && before.destination !== plan.destination);
    const model = !!(before && plan && before.model !== plan.model);
    const wordsChanged = before?.text !== plan?.text;
    if (moved || model || wordsChanged) { this.revision++; this.seenLines = undefined; }
    if (moved || model || wordsChanged || from) {
      if (this.shown) this.clearAdvice();
      this.shown = '';
    }
    const changed = from !== 'choose' && (moved || model || from === 'speech' || (!from && drawn && wordsChanged));
    if (changed && plan) this.openText(true);
    const names = this.foreign(), notAll = !!plan && this.mayMiss(plan);
    fill(this.sent, [missing, notAll, plan && { ...plan, text: '' }, problem, filled, blank, folders?.length, !!last, plan?.note, hidden], () => {
      if (missing) return;
      if (!plan) { this.sent.createDiv({ cls: blank ? 'crosscheck-faint' : '', text: blank ? 'What is sent, and to whom, shows here once you write something.' : problem }); return; }
      const parts = ['what you wrote here', filled && 'the name, role and instructions now in the form', last && `your last message${plan.note ? ' with the note it got' : ''}`, folders && `the ${plural(plan.folders?.length ?? 0, 'folder name')} in this vault that a teammate may use`, 'fixed directions from Crosscheck'];
      const { provider: chat } = this.help.store.get().settings, used = providers.find(p => p.id === chat);
      if (used && !this.wish.provider && used.id !== id) this.sent.createDiv({ text: `${used.name}, which you use in chats, ${this.help.drafter.noDrafts(used.id) ? 'cannot write drafts' : 'is not ready'}. ${plan.name} is chosen here instead.` });
      this.sent.createDiv({ text: `${plan.name} gets ${list(parts.filter(p => typeof p === 'string'))}.` });
      if (folders && !plan.folders?.length) this.sent.createDiv({ text: `${plan.name} gets no folder names, so it cannot suggest any. You choose the folders in the form.` });
      this.sent.createDiv({ cls: 'crosscheck-faint', text: `Not sent: ${list(['your notes', ...folders ? [] : ['the list of your folders'], ...last && !plan.note ? ['the note you got for your last message'] : [], 'older messages', 'other teammates'])}.` });
      if (hidden.length) this.sent.createDiv({ text: `The text has ${plural(hidden.length, 'character')} that ${hidden.length === 1 ? 'does' : 'do'} not show: ${codes(hidden)}. The exact text marks ${hidden.length === 1 ? 'it' : 'them'}.` });
      this.sent.createDiv({ cls: 'crosscheck-faint', text: `${plan.adds} ${plan.where}.${plan.limits && ` ${plan.limits}`}${plan.model && ` Model: ${plan.model}.`}`.trim() });
      if (notAll) this.sent.createDiv({ text: `An AI that saw your folder names may have written some into the form. Crosscheck asks before ${plan.name} gets one, but it misses other spellings, very short names, and names written only in part. Check the exact text.` });
    });
    this.showText.toggle(!!plan);
    const open = !!plan && this.showText.getAttribute('aria-expanded') === 'true';
    this.exact.toggle(open);
    if (open) {
      const { text: all } = plan!, spots = namesSent(all, words, names);
      fill(this.exact, [all, spots], () => {
        // Folder names in the form are all after the fixed directions.
        let at = fixedLength(all);
        mark(this.exact, all.slice(0, at));
        const yours = this.yours = this.exact.createSpan({ cls: 'crosscheck-yours' });
        for (const { from, to } of spots) {
          mark(yours, all.slice(at, from));
          mark(yours.createEl('mark', { attr: { title: 'A folder name that an AI may have written' } }), all.slice(from, to));
          at = to;
        }
        mark(yours, all.slice(at));
      });
    }
    this.drawAsk();
    this.drawChoice();
    this.drawOffers();
    if (changed) {
      if (plan) {
        const what = moved ? 'The AI or its settings changed.' : model ? 'The model changed.' : from === 'speech' ? 'What you said was added.' : 'What is sent changed just now.';
        this.advise(`${what} Check the exact text, then ask again.`);
      }
      this.hold(this.ask);
    }
    return changed;
  }

  private drawAsk() {
    const words = this.words(), name = this.chosen()?.name ?? 'an AI';
    this.ask.lastElementChild!.setText(PARTS.some(p => words[p].trim()) ? `Change the draft with ${name}` : `Create with ${name}`);
    const disabled = !this.plan || this.mic.busy || !!this.control;
    this.ask.setAttr('aria-disabled', String(disabled));
    if (disabled) this.clearAdvice();
  }

  private clearAdvice() {
    if (!this.advice.parentElement) return;
    this.advice.remove();
    this.error.toggle(!!this.error.textContent);
  }

  private wrong(message: string) {
    this.error.setText(message);
    this.error.toggle(!!message);
    if (message) this.desk.say(message);
  }

  private advise(message: string) {
    this.advice.remove();
    this.advice.setText((this.error.textContent ? ' ' : '') + message);
    this.error.append(this.advice);
    this.error.show();
    this.desk.say(message);
  }

  private again() {
    if (!this.plan || this.control || this.mic.busy) return;
    if (!this.advice.parentElement) {
      this.advice.empty();
      this.error.append(this.advice);
    }
    if (!this.advice.textContent?.endsWith(RETRY)) this.advice.appendText((this.error.textContent ? ' ' : '') + RETRY);
    this.error.show();
    this.desk.say(RETRY);
  }

  private async send() {
    const confirmed = this.shown;
    this.shown = '';
    if (this.control) return;
    if (this.mic.busy) { this.wrong('Finish talking first. What you said is still being written down.'); return; }
    this.look();
    const changed = this.draw();
    const { plan, text } = this, chosen = this.chosen();
    if (this.missing) { this.desk.say(this.missing); return; }
    if (!plan) { this.wrong(this.problem); if (!text.value.trim()) text.focus(); return; }
    if (chosen && !usable(chosen)) { this.wrong(chosen.message); return; }
    const news = this.news(plan), to = this.receiver(plan), key = JSON.stringify([to, news, plan.text]);
    if (news.length && confirmed !== key) {
      this.shown = key;
      this.showFirst(to, plan, `This press sent nothing. The form has folder names that an AI may have written and that ${plan.name} may not have seen: ${writtenNames(this.words(), news).join(', ')}. They are marked in the exact text. Other spellings are not marked. Press again to send them.`);
      this.exact.find('mark')?.scrollIntoView({ block: 'nearest' });
      return;
    }

    if (changed) { this.again(); return; }
    // Nothing of his goes that has not been on screen, line by line. The fixed directions need not be.
    const open = this.showText.getAttribute('aria-expanded') === 'true';
    if (!open || this.unshown() || this.early) {
      this.showFirst(to, plan, 'This press sent nothing. Some of what would be sent has not been on screen yet. Read the exact text below to its end, then press the button again.');
      return;
    }
    // Keep his selection even on failure. Only an answer makes it a conversation.
    const id = this.wish.provider = chosen!.id;
    const control = this.control = new AbortController(), entry = this.pending = this.entry(plan.name, to, text.value), { win } = this.el;
    this.open.push(entry);
    // Only what is in the text. A name that was left out must still be asked about before this AI gets it.
    const names = reached(plan.folders, this.foreign());
    entry.gave = { folders: [...plan.folders ?? []], names: this.foreign() };
    const row = entry.answer.createDiv({ cls: 'crosscheck-describe-run' });
    row.createSpan({ cls: 'crosscheck-ring', attr: { 'aria-hidden': 'true' } });
    row.createSpan({ text: `${plan.name} is writing. It has ${DRAFT_SECONDS / 60} minutes.` });
    const time = row.createSpan({ cls: 'crosscheck-elapsed' }), began = Date.now(), tick = () => {
      const seconds = Math.floor((Date.now() - began) / 1000);
      time.setText(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`);
    };
    const stop = button(row, { text: 'Stop', action: 'stop-draft', run: () => control.abort() }), clock = win.setInterval(tick, 1000);
    tick();
    this.write('');
    // The next change can be written right away, and the answer never moves the focus.
    this.keepBox(() => text.focus());
    this.desk.say(`${plan.name} is writing a draft.`);

    const done = await this.help.drafter.write(plan, control).catch((error: unknown) => ({ ok: false as const, message: `${error instanceof Error ? error.message : String(error)} Nothing was filled in.` }));
    win.clearInterval(clock);
    this.control = this.pending = undefined;
    // Closed tabs share this map. Only an answer confirms that these names arrived.
    if (done.ok) {
      this.wish.asked = id;
      this.seen.set(to, new Set([...this.seen.get(to) ?? [], ...names]));
    }
    if (this.closed) return;
    const active = stop.doc.activeElement, onStop = active === stop;
    const action = done.ok && this.choice.contains(active) && active?.getAttribute('data-action');
    this.keepBox(() => {
      if (!done.ok) this.failed(entry, done.message);
      else {
        if (this.held) {
          this.say(this.held, 'This answer was not used.');
          this.held = undefined;
          this.drawChoice();
        }
        entry.reply = done.value;
        const { note } = done.value.reply;
        if (this.touched(entry).length || this.moved(entry).length || this.form.inUse()) {
          this.held = entry;
          this.say(entry, note);
          entry.answer.append(this.choice);
          this.draw();
          this.desk.say('The answer is here, but not in the form yet. Choose what to do with it.');
        } else this.place(entry);
      }
      // Its button is gone, and the focus would be nowhere.
      if (onStop && inUse(this.el)) text.focus();
      if (action && inUse(this.el)) {
        const choices = this.choice.findAll('button');
        (choices.find(b => b.dataset.action === action) ?? choices[0] ?? text).focus();
      }
    });
    this.settle();
  }

  /** Opens the exact text and brings what was not shown yet into view, in place of sending it. */
  private showFirst(to: string, plan: DraftPlan, why: string) {
    this.openText(true);
    this.draw();
    // Said first: the line stands above the text and pushes it down.
    this.advise(why);
    // One scroll, and nothing counted here: only what gets drawn has been shown. The scroll event counts that.
    const next = this.unshown(false);
    if (next) this.scrollTo(next); else this.exact.scrollIntoView({ block: 'center' });
    this.hold(this.ask);
  }

  /** Returns the first line of the user's part that was never on screen. With `count`, those on screen now are noted: only for a screen that is drawn. */
  private unshown(count = true): { top: number; bottom: number } | undefined {
    const { exact, yours, plan } = this;
    if (!plan || !yours) return undefined;
    const rects = [...yours.getClientRects()].filter(r => r.width >= 1), box = exact.getBoundingClientRect();
    // Another font, size or width wraps the lines elsewhere.
    const key = JSON.stringify([this.receiver(plan), plan.text, layout(exact, exact.clientWidth, rects)]);
    if (this.seenLines?.key !== key) this.seenLines = { key, lines: new Set() };
    const { lines } = this.seenLines, page = exact.ownerDocument, showing = exact.isShown() && page.visibilityState === 'visible';
    const on = (x: number, y: number) => { const at = page.elementFromPoint(x, y); return !!at && exact.contains(at); };
    let first: { top: number; bottom: number } | undefined;
    rects.forEach((r, i) => {
      // Spaces at the end of a wrapped line can stick out of the box.
      const right = Math.min(r.right, box.right - 2);
      if (count && showing && [r.left + 1, (r.left + right) / 2, right - 1].every(x => on(x, r.top + 1) && on(x, r.bottom - 1))) lines.add(i);
      if (!lines.has(i)) first ??= r;
    });
    // Nothing to measure is not the same as all shown.
    return first ?? (rects.length && showing ? undefined : box);
  }

  private scrollTo({ top }: { top: number }) {
    const { exact } = this, at = exact.createDiv();
    // A mark at that line lets the browser scroll the box and every pane around it.
    at.style.cssText = `position: absolute; left: 0; width: 1px; height: 1px; scroll-margin-top: 24px; top: ${top - exact.getBoundingClientRect().top - exact.clientTop + exact.scrollTop}px`;
    at.scrollIntoView({ block: 'start' });
    at.remove();
  }

  private entry(ai: string, to: string, said: string): Entry {
    const box = this.log.createDiv({ cls: 'crosscheck-describe-entry' }), mine = box.createDiv({ cls: 'crosscheck-describe-said' });
    mine.createSpan({ cls: 'crosscheck-unseen', text: 'You: ' });
    mark(mine.createSpan(), said.trim());
    box.createDiv({ cls: 'crosscheck-describe-who', text: ai });
    return { said, ai, to, before: { ...this.words(), ...restOf(this.form.draft()) }, sawFolders: !!this.folders || !!this.foreign().length, answer: box.createDiv({ cls: 'crosscheck-describe-answer' }), wrote: {} };
  }

  /** Starts the answer over with what was said. What the AI wrote is only ever text. */
  private say({ answer }: Entry, ...lines: string[]) {
    answer.empty();
    for (const text of lines) if (text) mark(answer.createDiv(), text);
  }

  /** The words are never lost: they go back into the box, or stay above it if the next ones are there already. */
  private failed(entry: Entry, message: string) {
    if (!this.text.value) {
      this.open = this.open.filter(e => e !== entry);
      entry.answer.parentElement!.remove();
      this.write(entry.said);
      this.wrong(message);
      return;
    }
    this.say(entry, message);
    button(entry.answer, { text: 'Put my words back in the box', cls: 'crosscheck-text', action: 'use-again', run: () => {
      this.open = this.open.filter(e => e !== entry);
      this.write([entry.said, this.text.value].filter(Boolean).join('\n'));
      entry.answer.parentElement!.remove();
      this.settle();
      this.text.focus();
    } });
    this.desk.say(message);
    this.draw();
  }

  /** What the user changed since this was sent, or what another draft brought with it. */
  private touched({ before }: Entry) { const now = this.words(); return PARTS.filter(p => now[p] !== before[p]); }

  private moved({ before }: Entry) { const now = restOf(this.form.draft()); return (['folders', 'model', 'enabled'] as const).filter(k => now[k] !== before[k]); }

  /** The only place where an answer gets into the form. Without `whole`, what the user changed stays. */
  private place(entry: Entry, whole = false) {
    const { reply, ideas } = entry.reply!, now = this.words(), touched = whole ? [] : this.touched(entry), change: Partial<DraftWords> = {}, kept: DraftPart[] = [];
    for (const part of PARTS) {
      if (reply[part] === now[part].trim()) continue;
      if (touched.includes(part)) { kept.push(part); continue; }
      entry.wrote[part] = { was: now[part], now: change[part] = reply[part] };
    }
    // Also every folder of this vault if names were in view: an AI can guess one that was left out of its text.
    this.blame(change, new Set([...[...this.seen.values()].flatMap(names => [...names]), ...namesOf(entry.sawFolders ? this.desk.agents.folders() : [])]), [...Object.values(now), ...PARTS.map(p => entry.before[p]), entry.said]);
    // What it wrote itself is nothing new to it.
    this.seen.set(entry.to, new Set([...this.seen.get(entry.to) ?? [], ...PARTS.flatMap(p => namesIn(reply[p], this.notHis))]));
    // Both are about to go or move, which would leave the focus nowhere.
    const { activeElement } = this.el.doc, undo = this.placed?.answer.find('[data-action="undo-draft"]'), idea = this.offers.contains(activeElement) && activeElement!.closest('[data-idea]')?.getAttribute('data-idea');
    const lost = !!activeElement && (activeElement === undo || !!idea), near = lost && this.inSight(activeElement);
    const real = this.desk.agents.folders(), suggested = ideas.filter(i => real.includes(i.path));
    this.dropped = ideas.length - suggested.length;
    // Only the user's own words are searched, never the answer.
    this.ideas = [...suggested, ...namedFolders(entry.said, real).filter(path => !suggested.some(i => i.path === path)).map(path => ({ path, access: 'read' as const, named: true }))];
    this.held = undefined;
    this.open = this.open.filter(e => e !== entry);
    undo?.remove();
    this.placed = entry;
    this.last = { user: entry.said, note: reply.note, sawFolders: entry.sawFolders, by: entry.to, gave: entry.gave };

    const changed = PARTS.filter(p => entry.wrote[p]), old = changed.filter(p => entry.wrote[p]!.was.trim());
    this.say(entry, reply.note);
    entry.answer.createDiv({ cls: 'crosscheck-describe-did', text: changed.length ? `${old.length ? 'Changed' : 'Filled in'} ${listed(changed)}. Check the form, then save.` : 'Nothing was changed in the form.' });
    if (kept.length) entry.answer.createDiv({ text: `You changed ${listed(kept)} in the meantime, so that stayed as you wrote it.` });
    if (old.length) {
      const box = entry.answer.createEl('details');
      box.createEl('summary', { text: 'What was there before' });
      for (const part of old) {
        box.createDiv({ cls: 'crosscheck-faint', text: WORDS[part].replace('the ', '').replace(/^./, c => c.toUpperCase()) });
        mark(box.createDiv({ cls: 'crosscheck-describe-old' }), entry.wrote[part]!.was);
      }
    }
    entry.answer.append(this.offers);
    if (changed.length) button(entry.answer.createDiv({ cls: 'crosscheck-actions' }), { text: 'Undo', action: 'undo-draft', label: 'Undo what this answer changed', run: () => this.undo(entry) });
    if (changed.length) this.form.fill(change);
    this.draw();
    this.settle();
    if (lost && inUse(this.el)) {
      const to = this.offers.findAll('[data-idea]').find(row => row.dataset.idea === idea)?.find('button') ?? this.text;
      to.focus({ preventScroll: true });
      if (near && !this.inSight(to)) to.scrollIntoView({ block: 'nearest' });
    }
    this.desk.say(changed.length ? 'The draft is in the form. Check it before you save.' : 'The answer changed nothing in the form.');
  }

  private drawChoice() {
    const { held } = this, touched = held && this.touched(held), moved = held && this.moved(held);
    this.choice.toggle(!!held);
    fill(this.choice, [touched, moved], () => {
      if (!held || !touched || !moved) return;
      const changed = [...touched.map(p => WORDS[p]), ...moved.map(k => REST[k])];
      const use = (text: string, action: string, whole: boolean, main = false) => button(actions, { text, action, cls: main ? 'crosscheck-main' : '', run: () => {
        if (this.held !== held) return;
        this.keepBox(() => { this.place(held, whole); this.text.focus(); });
      } });
      this.choice.createDiv({ text: changed.length ? `This is not in the form yet, because ${list(changed)} changed since you asked.` : 'This is not in the form yet, because you were working there.' });
      const actions = this.choice.createDiv({ cls: 'crosscheck-actions' });
      if (!touched.length) use('Put it in the form', 'place-draft', false, true);
      else {
        use('Keep my changes', 'keep-mine', false, true);
        use('Use the whole draft', 'use-whole', true);
      }
      this.hold(...this.choice.findAll('button'));
    });
  }

  private drawOffers() {
    const { folders: has } = this.form.draft(), { ideas, dropped, offers } = this;
    const rows = ideas.map(idea => { const old = has.find(f => f.path === idea.path); return { ...idea, was: old && rightOf(old) }; });
    offers.toggle(!!this.placed);
    const { activeElement } = offers.doc, held = offers.contains(activeElement) && activeElement!.closest('[data-idea]')?.getAttribute('data-idea');
    const old = new Map(offers.findAll('[data-idea]').map(row => [row.dataset.idea, row.find('button')]));
    fill(offers, [rows, dropped, !has.length], () => {
      if (rows.length) offers.createDiv({ text: 'A folder counts only once you add it, and then save:' });
      for (const { path, access, named: own, was } of rows) {
        const row = offers.createDiv({ cls: 'crosscheck-describe-folder', attr: { 'data-idea': path } }), info = row.createDiv();
        const right = !was || was === access ? RIGHTS[access] : `from ${RIGHTS[was]} to ${RIGHTS[access]}`;
        mark(info.createDiv(), path);
        info.createDiv({ cls: 'crosscheck-faint', text: `${was === access ? 'Added: ' : own ? 'You named it: ' : 'Suggested: '}${right}` });
        const text = was === access ? 'Remove' : was ? 'Change' : 'Add';
        const made = button(row, { text, action: 'idea', label: `${text} ${path}, ${right}`, run: () => this.decide(path, access, was) }), before = old.get(path);
        // The other rows are drawn again as well, but they did not move, and the next folder can be pressed at once.
        if (before && old.size === rows.length && before.textContent === text) this.since.set(made, this.since.get(before) ?? -SETTLE); else this.hold(made);
      }
      if (dropped) offers.createDiv({ text: `${plural(dropped, 'suggested folder')} left out, because a teammate cannot use ${dropped === 1 ? 'it or it does' : 'them or they do'} not exist.` });
      if (!rows.length && !has.length) offers.createDiv({ text: 'It still needs a folder. Choose the whole vault or some folders in the form.' });
    });
    if (held && !offers.contains(offers.doc.activeElement)) (offers.findAll('[data-idea]').find(row => row.dataset.idea === held)?.find('button') ?? this.text).focus({ preventScroll: true });
  }

  /** One press on one folder. `was` is the right that was on screen beside the button. */
  private decide(path: string, access: Access, was?: Access) {
    const folders = this.form.draft().folders.map(f => ({ ...f })), old = folders.find(f => f.path === path), right = { edit: access !== 'read', create: access === 'create' };
    if ((old && rightOf(old)) !== was) { this.draw(); return; }
    if (was === access) {
      this.form.fill({ folders: folders.filter(f => f !== old) });
      this.desk.say(`${path} was removed.`);
    // It may have been moved or protected since.
    } else if (!this.desk.agents.folders().includes(path)) {
      this.ideas = this.ideas.filter(i => i.path !== path);
      new Notice(`${path} is no longer a folder a teammate may use.`);
    } else {
      this.form.fill({ folders: old ? folders.map(f => f === old ? { path, ...right } : f) : [...folders, { path, ...right }] });
      this.desk.say(`${path}: ${RIGHTS[access]}. It counts once you save.`);
    }
    this.draw();
  }

  /** Puts back the fields this answer filled in. What was typed since, and folders the user added, stay. */
  private undo(entry: Entry) {
    if (this.placed !== entry) return;
    const now = this.words(), change: Partial<DraftWords> = {}, stay: DraftPart[] = [];
    for (const part of PARTS) {
      const it = entry.wrote[part];
      if (!it) continue;
      if (now[part] === it.now) change[part] = it.was; else stay.push(part);
    }
    this.placed = this.last = undefined;
    this.ideas = [];
    this.dropped = 0;
    const told = [Object.keys(change).length ? 'This was undone.' : 'Nothing was undone.', stay.length ? `You changed ${listed(stay)} since, so that stays.` : ''];
    this.keepBox(() => {
      this.say(entry, entry.reply!.reply.note, ...told);
      if (Object.keys(change).length) this.form.fill(change);
      this.draw();
      this.settle();
      this.text.focus();
    });
    this.desk.say(told.join(' '));
  }

  private inSight(el: Element) { const { top, bottom } = el.getBoundingClientRect(); return top >= 0 && bottom <= this.el.win.innerHeight; }

  /** The log grows above the box. Someone who is writing in it must not lose sight of it, and someone who reads elsewhere is not moved. */
  private keepBox(work: () => void) {
    const { text } = this, { doc } = text, before = this.el.contains(doc.activeElement) && this.inSight(text);
    work();
    if (before && doc.activeElement === text && !this.inSight(text)) text.scrollIntoView({ block: 'nearest' });
  }
}
